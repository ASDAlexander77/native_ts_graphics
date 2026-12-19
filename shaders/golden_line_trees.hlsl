// The Golden Line's trees: a port of golden-line's src/vegetation/trees.js, impostor.js and shading.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), with
// three.js r187's PhysicalLightingModel (MIT License, Copyright (c) 2010-2025 three.js authors).
//
// Every loaded tree lives in one buffer (a fixed slot per chunk). cull_cs sorts them each frame into
// per-prototype, per-level lists drawn indirectly: full detail near, merged cards in the middle distance,
// photographs (impostors, captured at start-up by capture_*) to the horizon, plus a caster list for each
// of the sun's shadow cascades, so trees outside the view that throw long shadows into it still cast. Not
// ported: the rules that keep a camera rig's view open.

#include "golden_line_common.hlsli"

static const uint PROTOS = 10;
static const uint SLOT_CAP = 6144;
static const uint VIEWS = 8;

static const float NEAR_FADE0 = 47;
static const float NEAR_FADE1 = 58;
static const float MID_SWITCH0 = 158;
static const float MID_SWITCH1 = 190;
static const float MID_SPLIT = 96;
static const float FAR_SPLIT0 = 430;
static const float FAR_SPLIT1 = 1050;
static const float FAR_MAX = 2900;
// Past this range a third of the impostors are dropped and the rest drawn wider.
static const float THIN_FROM = 1150;

// Buckets: near[PROTOS], mid band 0 [PROTOS], mid band 1 [PROTOS], far bands 0..2, the casters of
// cascades 0..3 [PROTOS each].
static const uint B_NEAR = 0;
static const uint B_MID = PROTOS;
static const uint B_FAR = 3 * PROTOS;
static const uint B_SHADOW = 3 * PROTOS + 3;
static const uint BUCKETS = 7 * PROTOS + 3;
// Draws: per prototype near wood, near leaves, mid band 0, mid band 1; then the far bands; then per
// cascade, per prototype, its casters.
static const uint DRAWS = 8 * PROTOS + 3;

uint bucketCap(uint b)
{
    if (b >= B_SHADOW)
    {
        uint c = (b - B_SHADOW) / PROTOS;
        return c == 0 ? 220 : c == 1 ? 520 : c == 2 ? 2000 : 8000;
    }
    return b < B_MID ? 420 : b < 2 * PROTOS ? 900 : b < B_FAR ? 1400 : b == B_FAR ? 14000 : b == B_FAR + 1 ? 22000 : 48000;
}

uint bucketOffset(uint b)
{
    uint o = 0;
    for (uint i = 0; i < b; i++)
    {
        o += bucketCap(i);
    }
    return o;
}

uint drawBucket(uint d)
{
    if (d >= 4 * PROTOS + 3)
    {
        return B_SHADOW + d - (4 * PROTOS + 3);
    }
    if (d >= 4 * PROTOS)
    {
        return B_FAR + d - 4 * PROTOS;
    }
    uint p = d / 4;
    uint k = d % 4;
    return k < 2 ? B_NEAR + p : k == 2 ? B_MID + p : B_MID + PROTOS + p;
}

struct TreeGlobals
{
    float4 planes[6];        // the view frustum, inside where dot(xyz, p) + w > 0
    float4 camLod;           // camera position; w: the level-of-detail scale (narrow lenses keep detail further)
    float4 wind;             // xy: direction; z: time (seconds, wrapped); w: strength
    float4 cascades[4];      // the view-depth slice each shadow cascade covers, as a sphere (centre, radius)
    float4 sun;              // xyz: away from the sun; w: the slope of its rays (rise over run, at least 0.035)
    // The rule that keeps a viewpoint open (trees.js's clearA, clearB). A: camera x, render z, sight slope,
    // eye height. B: mode (0 none, 1 a still view, 2 the drone), reach in metres, the camera's offset from
    // the line, rail height.
    float4 clearA;
    float4 clearB;
};

static const float LATERAL_BIAS = 2600;

cbuffer c_Trees : register(b2)
{
    TreeGlobals tg;
};

// Per prototype: dims (height, radius, 0, autumn share), frame (impostor half width, half height,
// centre height, 0); then per prototype the nine palette entries (eight leaf colours and the bark's).
StructuredBuffer<float4> t_protos : register(t10);

float4 protoDims(uint p) { return t_protos[p]; }
float4 protoFrame(uint p) { return t_protos[PROTOS + p]; }
float3 palette(uint p, uint k) { return t_protos[2 * PROTOS + p * 9 + k].xyz; }

// Per tree two float4s: (x, y, z within the chunk, scale), (lateral offset packed with the yaw, tint,
// prototype + seed, skyline tangent toward the sun). Per slot (chunk): (chunk z - origin z, count).
StructuredBuffer<float4> t_trees : register(t3);
StructuredBuffer<float4> t_slots : register(t4);

struct Instance
{
    float3 base;
    uint proto;
    float rnd;
    float widthJitter;
    float scale;
    float yaw;
    float tint;
    float horizon;
};

// 1 for trees in the foreground of a wide static view (the viaduct shot, which holds reach 190).
float wideView(float3 base)
{
    return step(0.5, tg.clearB.x) * step(tg.clearB.x, 1.5) * step(100, tg.clearB.y) * sstep(230, 170, length(base.xz - tg.clearA.xy));
}

// Tree idx as drawn (its place in render space, size, yaw, colours); the draws' readInstance and -rtx's
// instances (rtx_trees_cs) alike.
Instance treeInstance(uint idx)
{
    float4 a = t_trees[idx * 2];
    float4 b = t_trees[idx * 2 + 1];
    float4 slot = t_slots[idx / SLOT_CAP];
    Instance inst;
    inst.base = float3(a.x, a.y, a.z + slot.x);
    inst.proto = (uint)floor(b.z);
    inst.rnd = frac(b.z) / 0.99;
    inst.widthJitter = frac(inst.rnd * 7.31) * 0.24 + 0.88;
    // b.x packs the offset from the line (half metres) with the yaw.
    float packed = floor(b.x / 8);
    inst.yaw = b.x - packed * 8;
    float lateral = packed * 0.5 - LATERAL_BIAS;
    // A tree that would wall off the view grows only as high as the sight line allows, so the ground in
    // front of a viewpoint stays wooded with young growth. The shadow casters follow the same rule.
    float4 cA = tg.clearA, cB = tg.clearB;
    float H = protoDims(inst.proto).x * a.w;
    float level = length(inst.base.xz - cA.xy);
    float radialTop = cA.w + level * cA.z;
    float across = lateral / cB.z;                      // 0 on the line, 1 level with the camera
    // (kept well under the lens's line to the wheels, so no crown ever stands across the running gear)
    float planeTop = cB.w + 1.2 + (cA.w - cB.w - 1.5) * saturate(across) * 0.72;
    float inBand = sstep(-0.25, 0.0, across) * (1 - sstep(abs(cB.z) + 10, abs(cB.z) + 16, abs(lateral)));
    bool chase = cB.x > 1.5;
    // The camera looks down, so a crown just under the drone's own flight line still fills the bottom of
    // the frame. In that strip (again by distance from the track only) tops stay well below the lens.
    float underLens = sstep(abs(cB.z) - 26, abs(cB.z) - 17, abs(lateral));
    float chaseTop = lerp(planeTop, min(planeTop, cB.w + max((cA.w - cB.w) * 0.34, 2.8)), underLens);
    float allowed = (chase ? chaseTop : radialTop) - inst.base.y;
    float weight = saturate((cB.y - level) / (chase ? 90.0 : 24.0)) * (chase ? inBand : 1.0) * step(0.5, cB.x);
    float shrink = lerp(1, clamp(allowed / max(H, 0.1), 0.16, 1), weight);
    // The trees right under a long viewpoint are seen as a row of crowns: give them very unlike heights.
    float uneven = frac(inst.rnd * 23.17) * 0.58 + 0.64;
    inst.scale = a.w * shrink * lerp(1, uneven, wideView(inst.base) * (weight > 0.01 ? 0.45 : 1.0));
    inst.widthJitter *= (1 - shrink) * 1.3 + 1;
    inst.tint = b.y;
    inst.horizon = b.w;
    return inst;
}

// ---------------------------------------------------------------------------------------------
// Culling (trees.js's reset, cull and finalize)

#ifdef TREES_CULL

RWStructuredBuffer<uint> u_visible : register(u0);
RWStructuredBuffer<uint> u_counters : register(u1);
RWByteAddressBuffer u_args : register(u2);

void append(uint bucket, uint id)
{
    uint k;
    InterlockedAdd(u_counters[bucket], 1, k);
    if (k < bucketCap(bucket))
    {
        u_visible[bucketOffset(bucket) + k] = id;
    }
}

[numthreads(64, 1, 1)]
void cull_cs(uint id : SV_DispatchThreadID)
{
    float4 slot = t_slots[id / SLOT_CAP];
    if (id % SLOT_CAP >= (uint)slot.y)
    {
        return;
    }
    float4 a = t_trees[id * 2];
    float4 b = t_trees[id * 2 + 1];
    uint proto = (uint)floor(b.z);
    float4 dim = protoDims(proto);
    float H = dim.x * a.w;
    float R = dim.y * a.w;
    float3 centre = float3(a.x, a.y + H * 0.5, a.z + slot.x);
    float radius = length(float2(H * 0.5, R)) + 0.5;
    float dist = length(centre - tg.camLod.xyz);
    float lodDist = dist * tg.camLod.w;
    bool inside = dist < FAR_MAX;
    [unroll]
    for (int k = 0; k < 6; k++)
    {
        inside = inside && dot(tg.planes[k].xyz, centre) + tg.planes[k].w > -radius;
    }
    if (inside)
    {
        if (lodDist < NEAR_FADE1)
        {
            append(B_NEAR + proto, id);
        }
        // The step down to impostors happens at a different distance for every tree.
        float swap = frac(frac(b.z) * 41.7) * (MID_SWITCH1 - MID_SWITCH0) + MID_SWITCH0;
        if (lodDist > NEAR_FADE0 && lodDist < swap)
        {
            uint band = lodDist < MID_SPLIT ? 0 : 1;
            append(B_MID + band * PROTOS + proto, id);
        }
        bool kept = lodDist < frac(frac(b.z) * 17.9) * 500 + THIN_FROM || frac(frac(b.z) * 63.3) > 0.34;
        if (lodDist >= swap && kept)
        {
            uint band = lodDist < FAR_SPLIT0 ? 0 : lodDist < FAR_SPLIT1 ? 1 : 2;
            append(B_FAR + band, id);
        }
    }
    // Casters: sweep the crown away from the sun and keep it if that streak touches the cascade.
    if (dist < 960)
    {
        float3 away = tg.sun.xyz;
        float streak = min(H / tg.sun.w, 520);
        [unroll]
        for (uint c = 0; c < 4; c++)
        {
            float4 sphere = tg.cascades[c];
            float t = clamp(dot(sphere.xyz - centre, away), 0, streak);
            float gap = length(sphere.xyz - (centre + away * t));
            if (gap < sphere.w + radius)
            {
                append(B_SHADOW + c * PROTOS + proto, id);
            }
        }
    }
}

// The instance count of every draw (its other arguments are written once, at start-up).
[numthreads(64, 1, 1)]
void finalize_cs(uint d : SV_DispatchThreadID)
{
    if (d >= DRAWS)
    {
        return;
    }
    uint bucket = drawBucket(d);
    u_args.Store(d * 20 + 4, min(u_counters[bucket], bucketCap(bucket)));
}

#elif TREES_RTX

// ---------------------------------------------------------------------------------------------
// -rtx (golden_line_rtxtrees.ts; not the original's): the trees in reach as instances of the ray-tracing
// scene's TLAS, written after the CPU's (the chunks, the train) in its instance buffer. Placed as the
// draws place them (treeInstance), without the wind; within RTX_TREE_NEAR at the raster's level of detail (its
// lodDist: the distance scaled by the lens) as their full mesh (the leaves in opacity micromaps), beyond it to
// RTX_TREE_FAR as their solid far caster. Past that, out to the raster's own reach (FAR_MAX) and thinned as its
// impostors are (cull_cs's `kept`), the band: far casters again, in a room of their own after the trees' (rp.bandCap),
// seen by the reflection and lighting rays, not the shadow rays (RTX_MASK_TREES_FAR: theirs reach 2000 m).

struct RtxTreesPush
{
    uint base;       // the first tree instance's index in the buffer
    uint cap;        // the instances the trees may take from there
    uint bandCap;    // the band's, from base + cap on
    uint pad1;
};

DECLARE_PUSH_CONSTANTS(RtxTreesPush, rp, 1, 0);

// per prototype its near BLAS's GPU address, then per prototype its far one's
StructuredBuffer<uint2> t_rtxBlas : register(t11);
// 64 bytes an instance (D3D12_RAYTRACING_INSTANCE_DESC, VkAccelerationStructureInstanceKHR)
RWByteAddressBuffer u_instances : register(u0);
// near, far, taken, the band's taken (this frame); overflowed, near trees given the far caster, the band's trees that
// didn't fit its room, the most the band took in a frame (since the start: -test's checks, the band's sizing)
RWStructuredBuffer<uint> u_rtxCounters : register(u1);

static const float RTX_TREE_NEAR = 190;     // MID_SWITCH1: the raster draws real geometry to here
static const float RTX_TREE_FAR = 960;      // the cascades' caster reach (cull_cs)
static const uint RTX_MASK_TREES = 4;       // golden_line_rtx.ts's
static const uint RTX_MASK_TREES_FAR = 32;  // golden_line_shadow.hlsli's: the band (not the shadow rays)
static const uint RTX_ID_TREE = 1u << 20;   // golden_line_rtx.ts's instance ID kind (RTX_KIND_TREE << RTX_ID_KIND_SHIFT)
static const uint RTX_INSTANCE_NO_CULL = 1; // nvrhi::rt::InstanceFlags::TriangleCullDisable

// The trees' part of the buffer made inactive (a 0 BLAS address), before rtx_trees_cs fills it.
[numthreads(64, 1, 1)]
void rtx_trees_clear_cs(uint k : SV_DispatchThreadID)
{
    if (k >= rp.cap + rp.bandCap)
    {
        return;
    }
    uint at = (rp.base + k) * 64;
    [unroll]
    for (uint i = 0; i < 64; i += 16)
    {
        u_instances.Store4(at + i, uint4(0, 0, 0, 0));
    }
}

// Instance k of the trees' part: tree inst as its near (far 0) or far (1) BLAS, seen by the rays of mask.
void writeRtxTree(Instance inst, uint k, uint far, uint mask)
{
    // tree_vs's placement: scaled (wider by widthJitter), turned by the yaw about y, moved to the base
    float c = cos(inst.yaw);
    float s = sin(inst.yaw);
    float sx = inst.scale * inst.widthJitter;
    float sy = inst.scale;
    uint at = (rp.base + k) * 64;
    u_instances.Store4(at, asuint(float4(c * sx, 0, s * sx, inst.base.x)));
    u_instances.Store4(at + 16, asuint(float4(0, sy, 0, inst.base.y)));
    u_instances.Store4(at + 32, asuint(float4(-s * sx, 0, c * sx, inst.base.z)));
    uint2 address = t_rtxBlas[inst.proto + far * PROTOS];
    u_instances.Store4(at + 48, uint4((RTX_ID_TREE | inst.proto | far << 4) | mask << 24, RTX_INSTANCE_NO_CULL << 24, address.x, address.y));
}

[numthreads(64, 1, 1)]
void rtx_trees_cs(uint id : SV_DispatchThreadID)
{
    float4 slot = t_slots[id / SLOT_CAP];
    if (id % SLOT_CAP >= (uint)slot.y)
    {
        return;
    }
    Instance inst = treeInstance(id);
    float H = protoDims(inst.proto).x * inst.scale;
    float dist = length(inst.base + float3(0, H * 0.5, 0) - tg.camLod.xyz);
    uint k;
    if (dist >= RTX_TREE_FAR)
    {
        // the band: the trees the raster draws out there (its impostors' thinning, by the same per-tree numbers)
        float rnd = frac(t_trees[id * 2 + 1].z);
        bool kept = dist * tg.camLod.w < frac(rnd * 17.9) * 500 + THIN_FROM || frac(rnd * 63.3) > 0.34;
        if (dist >= FAR_MAX || !kept || rp.bandCap == 0)
        {
            return;
        }
        InterlockedAdd(u_rtxCounters[3], 1, k);
        InterlockedMax(u_rtxCounters[7], k + 1);
        if (k >= rp.bandCap)
        {
            InterlockedAdd(u_rtxCounters[6], 1);
            return;
        }
        writeRtxTree(inst, rp.cap + k, 1, RTX_MASK_TREES_FAR);
        return;
    }
    // (near at the raster's level of detail: narrow lenses keep their real geometry further out, cull_cs's lodDist)
    uint far = dist * tg.camLod.w < RTX_TREE_NEAR ? 0 : 1;
    InterlockedAdd(u_rtxCounters[2], 1, k);
    if (k >= rp.cap)
    {
        InterlockedAdd(u_rtxCounters[4], 1);
        return;
    }
    InterlockedAdd(u_rtxCounters[far], 1);
    // (a tree the raster draws as geometry, near or as cards, at the lens's level of detail, must be its full mesh)
    if (far == 1 && dist * tg.camLod.w < RTX_TREE_NEAR)
    {
        InterlockedAdd(u_rtxCounters[5], 1);
    }
    writeRtxTree(inst, k, far, RTX_MASK_TREES);
}

#else

// ---------------------------------------------------------------------------------------------
// Drawing

struct TreeDraw
{
    uint offset;     // where this draw's instances start in the visible list
    uint mode;       // MODE_*
    uint pad0;
    uint pad1;
};

DECLARE_PUSH_CONSTANTS(TreeDraw, draw, 1, 0);

static const uint MODE_BARK = 0;
static const uint MODE_NEAR = 1;
static const uint MODE_MID = 2;

StructuredBuffer<uint> t_visible : register(t5);
Texture2D t_foliage : register(t6);
Texture2D t_bark : register(t7);
Texture2D t_impostorAlbedo : register(t8);
Texture2D t_impostorNormal : register(t9);
SamplerState s_clamp : register(s1);

Instance readInstance(uint instance)
{
    return treeInstance(t_visible[draw.offset + instance]);
}

// Rolling gusts in 0..1 at a render-space position; tiles of 128 m and 32 m survive origin shifts.
float gustAt(float2 xz)
{
    float2 drift = tg.wind.xy * tg.wind.z;
    float a = t_noise.SampleLevel(s_wrap, (xz - drift * 5.2) / 128, 0).g;
    float b = t_noise.SampleLevel(s_wrap, (xz - drift * 7.4) / 32 + float2(0.37, 0.61), 0).g;
    return saturate((a * 0.72 + b * 0.28 - 0.34) * 2.6);
}

// Slow whole-tree lean growing with height, plus leaf flutter, both pushed harder inside a gust.
float3 windOffset(Instance inst, float3 world, float localY, float flutter)
{
    float H = protoDims(inst.proto).x * inst.scale;
    float t = tg.wind.z;
    float phase = inst.rnd * 40 + inst.base.x * 0.13 + inst.base.z * 0.17;
    float gust = gustAt(inst.base.xz);
    float lean = (sin(t * 1.12 + phase) * 0.5 + sin(t * 2.37 + phase * 1.7) * 0.2 + gust * 0.9) * 0.0075 * tg.wind.w;
    float h01 = saturate(localY * inst.scale / max(H, 0.1));
    float push = lean * H * h01 * h01;
    float shiver = sin(t * 5.1 + phase + dot(world, float3(2.7, 1.9, 3.1))) * flutter * (gust * 0.05 + 0.016);
    return float3(tg.wind.x * push + shiver * 0.6, shiver, tg.wind.y * push + shiver * 0.5);
}

// 0 while a tree is drawn in full detail, rising to 1 across the hand-over to the merged mid mesh.
float handOver(Instance inst)
{
    float3 centre = inst.base + float3(0, protoDims(inst.proto).x * inst.scale * 0.5, 0);
    return sstep(NEAR_FADE0, NEAR_FADE1, length(centre - g.cameraPos.xyz) * tg.camLod.w);
}

// The two leaf colours of an instance: its species' palette by tint, the odd autumn crown, and broad
// drifts of tone across whole stands, so distant woodland reads as many trees, not one paint.
void instanceColours(Instance inst, out float3 colA, out float3 colB)
{
    uint p = inst.proto;
    // (the same goes for the yellowest tints of birch and poplar in the foreground of a wide view)
    float wide = wideView(inst.base);
    float tone = inst.tint * (1 - wide * 0.62);
    float t1 = sstep(0.0, 0.55, tone);
    float t2 = sstep(0.55, 1.0, tone);
    float3 A = lerp(lerp(palette(p, 0), palette(p, 2), t1), palette(p, 4), t2);
    float3 B = lerp(lerp(palette(p, 1), palette(p, 3), t1), palette(p, 5), t2);
    // No blazing autumn crown in the foreground of a wide view: at the edge of the frame it reads as a card.
    bool autumn = frac(inst.rnd * 13.71) < protoDims(p).w * (1 - wide);
    float4 drift = t_noise.SampleLevel(s_wrap, inst.base.xz / 256, 0);
    float4 drift2 = t_noise.SampleLevel(s_wrap, inst.base.xz / 64 + float2(0.31, 0.12), 0);
    float bright = (frac(inst.rnd * 29.37) * 0.34 + 0.82) * ((drift.g - 0.5) * 0.7 + (drift2.r - 0.5) * 0.45 + 1);
    float3 warm = 1 + float3(0.3, 0.1, -0.12) * (drift.r - 0.5);
    colA = (autumn ? palette(p, 6) : A) * bright * warm;
    // Under the wide view the leaves are turned toward olive: a yellow crown cut by the frame reads as a card.
    float3 lighter = lerp(B, float3(B.y * 0.55, B.y * 0.7, B.z), wide);
    colB = (autumn ? palette(p, 7) : lighter) * bright * warm;
}

struct TreeVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 data : DATA;       // ambient occlusion, flutter, how far out in the crown, bark flag
    float3 color : COLOR;     // leaves: hue, brightness jitter, hand-over order; bark: its colour
};

// trees.js's casterMaterial: the tree as drawn (its yaw, size and wind), double sided, depth only.
// (the casters read only what they use: Vulkan wants every attribute of the input layout read)
struct CasterVertex
{
    float3 position : POSITION;
    float4 data : DATA;
};

struct OutlineVertex
{
    float3 position : POSITION;
};

void tree_shadow_vs(CasterVertex v, uint instance : SV_InstanceID, out float4 position : SV_Position)
{
    Instance inst = readInstance(instance);
    float c = cos(inst.yaw), s = sin(inst.yaw);
    float3 local = v.position * float3(inst.scale * inst.widthJitter, inst.scale, inst.scale * inst.widthJitter);
    float3 wp = float3(local.x * c + local.z * s, local.y, local.z * c - local.x * s) + inst.base;
    wp += windOffset(inst, wp, v.position.y, v.data.y * (1 - v.data.w));
    position = mul(g.worldToClip, float4(wp, 1));
}

// The far casters: one outline per tree turned square to the sun, whose heading never changes.

void tree_far_shadow_vs(OutlineVertex v, uint instance : SV_InstanceID, out float4 position : SV_Position)
{
    Instance inst = readInstance(instance);
    float across = v.position.x * inst.scale * inst.widthJitter;
    float3 wp = inst.base + float3(across * cos(SUN_AZIMUTH), v.position.y * inst.scale, -across * sin(SUN_AZIMUTH));
    position = mul(g.worldToClip, float4(wp, 1));
}

struct TreeVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float2 uv : TEXCOORD;
    float3 normal : NORMAL;
    float3 colA : COLORA;
    float3 colB : COLORB;
    float3 bark : BARK;
    float4 data : DATA;
    float2 hue : HUE;
    float horizon : HORIZON;
    float clip : SV_ClipDistance;
};

void tree_vs(TreeVertex v, uint instance : SV_InstanceID, out TreeVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    Instance inst = readInstance(instance);
    float c = cos(inst.yaw);
    float s = sin(inst.yaw);
    float3 local = v.position * float3(inst.scale * inst.widthJitter, inst.scale, inst.scale * inst.widthJitter);
    float3 turned = float3(local.x * c + local.z * s, local.y, local.z * c - local.x * s);
    float3 wp = turned + inst.base;
    float flutter = draw.mode == MODE_BARK ? 0.0 : v.data.y * (1 - v.data.w);
    wp += windOffset(inst, wp, v.position.y, flutter);
    // Near and mid hand over card by card (the trunk at the halfway point), so nothing turns see-through.
    float shift = handOver(inst);
    float order = v.data.w > 0.5 ? 0.5 : v.color.z;
    bool here = draw.mode == MODE_MID ? order < shift : order >= shift;
    wp = here ? wp : inst.base;
    o.position = mul(g.worldToClip, float4(wp, 1));
    o.world = wp;
    o.uv = v.uv;
    o.normal = float3(v.normal.x * c + v.normal.z * s, v.normal.y, v.normal.z * c - v.normal.x * s);
    instanceColours(inst, o.colA, o.colB);
    o.hue = v.color.xy;
    o.bark = v.color;
    o.data = v.data;
    o.horizon = inst.horizon;
    o.clip = mirrorClip(wp);
}

// ---------------------------------------------------------------------------------------------
// Lighting: MeshStandardNodeMaterial, and shading.js's ThinMaterial (light through the leaf)

struct Surface
{
    float3 albedo;
    float3 normal;
    float roughness;
    float ao;
    float3 emissive;
    // thin: the transmitted light's colour and its wrap; 0 for a solid (bark)
    float3 transmit;
    float wrap;
    bool thin;
    float shadow;    // the sun's cascades, read at the material's received-shadow position
#if GL_RTX_SHADOWS
    // -rtx: the lighting ray's seed (SV_Position.xy), and whether it is cast (the leaves and the bark; not impostors)
    float2 pixel;
    bool rayLight;
#endif
};

// trees.js's shadowReceiver: out along the normal (further with distance), then toward the sun.
float3 shadowReceiver(float3 world, float3 normal, float toSun)
{
    float depth = dot(world - g.cameraPos.xyz, g.cameraForward.xyz);
    return world + normalize(normal) * max(0.1, depth * 0.003) + g.lightDir.xyz * toSun;
}

float3 shade(Surface s, float3 world, float horizon)
{
    float3 n = normalize(s.normal);
    float3 dxy = max(abs(ddx(s.normal)), abs(ddy(s.normal)));
    float roughness = min(max(s.roughness, 0.045) + max(dxy.x, max(dxy.y, dxy.z)), 1.0);
    float3 albedo = s.albedo;
    GL_SET_GUIDES(albedo, 0, n, roughness);
    float3 f0 = 0.04;
    float3 V = normalize(g.cameraPos.xyz - world);
    float dotNV = saturate(dot(n, V));
    float2 dfg = DFG(roughness, dotNV);
    float Ess = dfg.x + dfg.y;
    float3 multiScatteringCompensation = f0 * (1 / Ess - 1) + 1;
    float3 FssEss = f0 * dfg.x + dfg.y;
    float Ems = 1 - Ess;
    float3 Favg = f0 + (1 - f0) * 0.047619;
    float3 Fms = FssEss * Favg / (1 - Ems * Favg);

    // The sun, carrying the baked shadows of distant hills.
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * horizonVisibility(horizon) * s.shadow;
    float3 L = g.lightDir.xyz;
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * lightColor;
    float3 F = F_Schlick(f0, 1.0, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * albedo / PI * (1 - F);
    float3 directSpecular = irradiance * BRDF_GGX(L, V, n, f0, roughness) * multiScatteringCompensation;
    float sheen = 1.0;
    if (s.thin)
    {
        // (0.12 squared: ThinLightingModel scales the specular summed so far after each light, the sun's again
        // after the headlight's, which three runs after it, by day too at intensity 0)
        directSpecular *= 0.12 * 0.12;
        // Looking toward the sun through the leaf, plus a soft wrap onto the side facing away from it.
        float through = pow(saturate(dot(V, -L)), 3.0);
        float back = saturate(dot(n, L) * -0.7 + 0.3);
        directDiffuse += lightColor * s.transmit * (through + back * s.wrap);
        // Rough leaves have no mirror-like sky sheen at grazing angles.
        sheen = 0.18;
    }
    // The engine's headlight after dusk, through the same model (the light through a leaf too), no shadow.
    if (g.headPos.w > 0)
    {
        float3 Lh;
        float3 headColor = headlightAt(world, Lh);
        float3 headIrradiance = saturate(dot(n, Lh)) * headColor;
        float3 Fh = F_Schlick(f0, 1.0, saturate(dot(V, normalize(Lh + V))));
        directDiffuse += headIrradiance * albedo / PI * (1 - Fh);
        float3 headSpecular = headIrradiance * BRDF_GGX(Lh, V, n, f0, roughness) * multiScatteringCompensation;
        if (s.thin)
        {
            headSpecular *= 0.12;
            float through = pow(saturate(dot(V, -Lh)), 3.0);
            float back = saturate(dot(n, Lh) * -0.7 + 0.3);
            directDiffuse += headColor * s.transmit * (through + back * s.wrap);
        }
        directSpecular += headSpecular;
    }

    // The hemisphere light and the environment.
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * albedo / PI * (1 - (FssEss + Fms * Ems));
    float3 env = envRadiance(n) * g.bounce.w;
    indirectDiffuse += albedo * (1 - (FssEss + Fms * Ems)) * env;
    float3 indirectSpecular = (env * FssEss + Fms * Ems * env) * sheen;
#if GL_RTX_SHADOWS
    // -rtx with the lighting on: the sky's share by a ray, and the light it brings back
    if (s.rayLight)
    {
        // (past the crown's sway, as the shadow rays: the TLAS holds the trees unswayed)
        indirectDiffuse = rtxAmbient(indirectDiffuse, albedo * (1 - (FssEss + Fms * Ems)), world, n, s.pixel, RTX_TREE_TMIN);
    }
#endif
    float aoExp = exp2(-(1 + 16 * roughness));
    float aoSpecular = saturate(s.ao - (1 - pow(dotNV + s.ao, aoExp)));
    indirectDiffuse *= s.ao;
    indirectSpecular *= aoSpecular;

    float3 color = max(directDiffuse + indirectDiffuse + directSpecular + indirectSpecular + s.emissive, 0);
    return applyFog(color, world);
}

float intoSun(float3 world)
{
    return pow(saturate(dot(normalize(world - g.cameraPos.xyz), g.sunDir.xyz)), 5);
}

float3 rimGlow(float3 albedo, float amount, float3 world, float horizon)
{
    return albedo * float3(2.1, 1.45, 0.42) * g.sunColor.rgb * (g.sunColor.w * 0.2) * g.lightDir.w * horizonVisibility(horizon)
        * intoSun(world) * amount;
}

// Leaves in shade are still lit by the open sky and by light bouncing between them.
float3 skyFill(float3 albedo, float ao)
{
    return albedo * (g.mid.rgb + g.groundBounce.rgb * 0.5) * (ao * 0.7 + 0.3) * 0.42;
}

float sharpAlpha(float a, float cut)
{
    return saturate((a - cut) / max(fwidth(a), 0.02) + 0.5);
}

float4 leaf_ps(TreeVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float4 t = t_foliage.Sample(s_clamp, i.uv);
    float alpha = coverageAlpha(sharpAlpha(t.a, 0.45), 0.5);
    if (alpha <= 0)
    {
        discard;
    }
    float yellow = saturate(t.g + i.hue.x * 0.2);
    float3 leaf = lerp(i.colA, i.colB, yellow) * (t.r * 1.55 + 0.14 + i.hue.y * 0.07);
    float3 twig = float3(0.075, 0.05, 0.03) * (t.r * 1.4 + 0.2);
    float3 col = lerp(leaf, twig, step(0.5, t.b));
    col = lerp(col, i.bark * (t.r * 0.9 + 0.45), i.data.w);
    float3 albedo = col * lerp(0.5, 1.0, i.data.x);

    Surface s;
    s.albedo = albedo;
    s.normal = i.normal;
    s.roughness = 0.88;
    s.ao = i.data.x * 0.6 + 0.4;
    s.transmit = albedo * float3(1.5, 1.2, 0.42) * (i.data.z * 0.65 + 0.35) * (1 - i.data.w) * 0.42;
    s.wrap = 0.22;
    s.thin = true;
#if GL_RTX_SHADOWS
    // (-rtx: past the sway of the crown the rays see unswayed)
    s.shadow = sunShadowRays(shadowReceiver(i.world, i.normal, 0.5), i.position.xy, RTX_MASK_ALL, max(rsh.rtx.z, RTX_TREE_TMIN));
    s.pixel = i.position.xy;
    s.rayLight = true;
#else
    s.shadow = sunShadow(shadowReceiver(i.world, i.normal, 0.5), i.position.xy);
#endif
    s.emissive = rimGlow(albedo, i.data.z * (1 - i.data.w) * 0.85, i.world, i.horizon) + skyFill(albedo, i.data.x);
    return float4(shade(s, i.world, i.horizon), alpha);
}

float4 bark_ps(TreeVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    // (the strips sit side by side across u, which the original clamps)
    float2 uv = float2(clamp(i.uv.x, 0.5 / 1024, 1 - 0.5 / 1024), i.uv.y);
    float4 t = t_bark.Sample(s_wrap, uv);
    float3 albedo = i.bark * (t.r * 1.25 + 0.22) * lerp(0.45, 1.0, i.data.x);
    Surface s;
    s.albedo = albedo;
    s.normal = i.normal;
    s.roughness = 0.95;
    s.ao = 1;
    s.transmit = 0;
    s.wrap = 0;
    s.thin = false;
#if GL_RTX_SHADOWS
    s.shadow = sunShadowRays(i.world + g.lightDir.xyz * 0.4, i.position.xy, RTX_MASK_ALL, max(rsh.rtx.z, RTX_TREE_TMIN));
    s.pixel = i.position.xy;
    s.rayLight = true;
#else
    s.shadow = sunShadow(i.world + g.lightDir.xyz * 0.4, i.position.xy);
#endif
    s.emissive = skyFill(albedo, i.data.x);
    return float4(shade(s, i.world, i.horizon), 1);
}

// ---------------------------------------------------------------------------------------------
// Impostors: a quad turned to the camera, showing the photograph taken nearest to this heading.

struct ImpostorVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float2 uv : TEXCOORD;
    float2 yaw : YAW;
    float3 normal : NORMAL;
    float4 crown : CROWN;     // across (-1..1), height share, species group + seed, how far
    float3 colA : COLORA;
    float3 colB : COLORB;
    float3 bark : BARK;
    float2 aux : AUX;         // skyline tangent, mirrored
    float clip : SV_ClipDistance;
};

// The impostor quad: only its uv is read.
struct ImpostorVertex
{
    float2 uv : TEXCOORD;
};

void impostor_vs(ImpostorVertex v, uint instance : SV_InstanceID, out ImpostorVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    Instance inst = readInstance(instance);
    float4 frame = protoFrame(inst.proto);
    float2 toCam = g.cameraPos.xz - inst.base.xz;
    float2 dir = toCam / max(length(toCam), 0.001);
    float3 right = float3(dir.y, 0, -dir.x);
    float2 q = v.uv;
    // Broader with distance, so far crowns run together into a canopy instead of standing as separate pegs.
    float3 wp = inst.base + right * ((q.x - 0.5) * 2 * frame.x * inst.scale * inst.widthJitter * (sstep(600, 1600, length(toCam)) * 0.34 + 1))
        + float3(0, (frame.z + (q.y - 0.5) * 2 * frame.y) * inst.scale, 0);
    float lean = gustAt(inst.base.xz) * 0.006 * tg.wind.w * q.y * q.y * (frame.y * 2 * inst.scale);
    wp.x += tg.wind.x * lean;
    wp.z += tg.wind.y * lean;
    float c = cos(inst.yaw);
    float s = sin(inst.yaw);
    bool mirrored = frac(inst.rnd * 3.17) < 0.5;
    float lx = dir.x * c - dir.y * s;
    float lz = dir.x * s + dir.y * c;
    float heading = atan2(lx, lz) * (mirrored ? -1 : 1);
    float f = frac(heading / (PI * 2) + 1) * VIEWS;
    float view = fmod(floor(f + frac(inst.rnd * 5.71)), VIEWS);
    float u = clamp(mirrored ? 1 - q.x : q.x, 0.006, 0.994);
    float vv = clamp(1 - q.y, 0.004, 0.996);
    o.uv = float2((view + u) / VIEWS, (inst.proto + vv) / PROTOS);
    o.yaw = float2(c, s);
    o.normal = float3(dir.x, 0, dir.y);
    float tall = protoDims(inst.proto).x;
    float share = (frame.z + (q.y - 0.5) * 2 * frame.y) / tall;
    // 0 spire (spruce), 1 round-topped (pine, oak, beech), 2 spindle (poplar, birch), 3 low mound (bush)
    float group = inst.proto < 2 ? 0 : inst.proto < 6 ? 1 : inst.proto < 8 ? 2 : 3;
    o.crown = float4((q.x - 0.5) * 2, share, group + inst.rnd * 0.9, sstep(560, 1000, length(toCam)));
    instanceColours(inst, o.colA, o.colB);
    o.bark = palette(inst.proto, 8);
    o.aux = float2(inst.horizon, mirrored ? -1 : 1);
    o.position = mul(g.worldToClip, float4(wp, 1));
    o.world = wp;
    o.clip = mirrorClip(wp);
}

// Far off, each tree takes a true outline of its kind: pointed or rounded at the top, ragged at the
// edge, and solid down to the ground.
float outline(float4 crown, float cover)
{
    float group = floor(crown.z);
    float rnd = frac(crown.z);
    float h = crown.y;
    float x = abs(crown.x);
    float spire = pow(max(1 - h, 0), 0.85) * 0.9 * sstep(0.02, 0.16, h);
    float round = sqrt(max(1 - pow((h - 0.62) / 0.4, 2), 0)) * 0.86;
    float spindle = pow(max(sin(pow(clamp(h, 0, 1), 0.78) * PI), 0), 0.8) * 0.74;
    float mound = sqrt(max(1 - pow((h - 0.34) / 0.66, 2), 0)) * 0.9;
    float wide = group < 0.5 ? spire : group < 1.5 ? round : group < 2.5 ? spindle : mound;
    float teeth = sin(h * 37 + rnd * 40 + crown.x * 3) * 0.07 + sin(h * 83 + rnd * 90) * 0.045;
    float edge = wide * (teeth + 1);
    // the photograph, cut back to the outline, over a solid core that reaches the ground
    float crownCut = sstep(edge + 0.07, edge - 0.05, x);
    float core = sstep(edge * 0.78 + 0.04, edge * 0.62, x);
    float foot = sstep(0.34, 0.22, x) * step(h, 0.55) * step(-0.08, h);
    return max(max(core, foot), min(crownCut, saturate(cover * 2.4)));
}

float4 impostor_ps(ImpostorVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float4 t = t_impostorAlbedo.Sample(s_clamp, i.uv);
    float4 nt = t_impostorNormal.Sample(s_clamp, i.uv);
    float alpha = sharpAlpha(t.a, 0.42);
    if (i.crown.w > 0.001)
    {
        alpha = lerp(alpha, outline(i.crown, t.a), i.crown.w);
    }
    alpha = coverageAlpha(alpha, 0.5);
    if (alpha <= 0)
    {
        discard;
    }
    // Where the far crown fills in beyond the photograph there is no photographed colour: plain leaf.
    float lum = lerp(t.r * 2, max(t.r * 2, 0.52), i.crown.w * (1 - t.a));
    float3 albedo = lerp(lerp(i.colA, i.colB, lerp(0.35, t.g, max(t.a, 1 - i.crown.w))), i.bark, t.b * (1 - i.crown.w)) * lum;
    float3 n = nt.xyz * 2 - 1;
    n.x *= i.aux.y;
    float3 turned = float3(n.x * i.yaw.x + n.z * i.yaw.y, n.y, n.z * i.yaw.x - n.x * i.yaw.y);

    Surface s;
    s.albedo = albedo;
    s.normal = normalize(turned + i.normal * 0.12 + float3(0, 0.08, 0));
    s.roughness = 0.9;
    s.ao = saturate(t.r * 1.1 + 0.3);
    s.transmit = albedo * float3(1.45, 1.2, 0.42) * 0.26;
    s.wrap = 0.25;
    s.thin = true;
    // (read 14 m toward the sun: a far crown is shaded by what stands between it and the sun, not itself)
#if GL_RTX_SHADOWS
    // (-rtx: an impostor's card stands inside its tree's crown, which the rays mustn't see: the trees not hit)
    s.shadow = sunShadowRays(i.world + g.lightDir.xyz * 14, i.position.xy, RTX_MASK_TERRAIN | RTX_MASK_TRAIN, rsh.rtx.z);
    // (its card stands inside a crown the rays mustn't see: the raster's ambient)
    s.pixel = i.position.xy;
    s.rayLight = false;
#else
    s.shadow = sunShadow(i.world + g.lightDir.xyz * 14, i.position.xy);
#endif
    s.emissive = rimGlow(albedo, 0.34, i.world, i.aux.x) + skyFill(albedo, saturate(t.r));
    return float4(shade(s, i.world, i.aux.x), alpha);
}

// ---------------------------------------------------------------------------------------------
// The impostor photographs (impostor.js): each near prototype from eight headings, albedo
// (leaf luminance / 2, yellowness, bark flag) and tree-space normals at once. Drawn at start-up, when
// a draw can't take vertex buffers: the vertices are read from the meshes' buffers by SV_VertexID,
// every prototype and heading in one draw, each clipped to its cell of the atlas.

static const float CAPTURE_ELEVATION = 0.15707963267948966;  // 9 degrees
static const float CAPTURE_W = 2048;                          // CELL_W * VIEWS * SS
static const float CAPTURE_H = 3840;                          // CELL_H * PROTOS * SS

ByteAddressBuffer t_vertices : register(t11);
ByteAddressBuffer t_indices : register(t12);
// Per prototype, for the leaves then the wood: first index, index count, start in the draw, 0.
StructuredBuffer<uint4> t_captureParts : register(t13);

struct CaptureVaryings
{
    float4 position : SV_Position;
    float4 clip : SV_ClipDistance;
    float2 uv : TEXCOORD;
    float3 normal : NORMAL;
    float4 data : DATA;
    float3 color : COLOR;
};

float3 loadFloat3(uint byteOffset)
{
    return asfloat(t_vertices.Load3(byteOffset));
}

CaptureVaryings capture(uint vid, uint kind)
{
    uint4 last = t_captureParts[kind * PROTOS + PROTOS - 1];
    uint total = last.z + last.y;
    uint view = vid / total;
    uint r = vid % total;
    uint proto = 0;
    for (uint p = 1; p < PROTOS; p++)
    {
        proto = r >= t_captureParts[kind * PROTOS + p].z ? p : proto;
    }
    uint4 part = t_captureParts[kind * PROTOS + proto];
    uint index = t_indices.Load((part.x + r - part.z) * 4);
    uint at = index * 60;
    float3 pos = loadFloat3(at);
    float3 nrm = loadFloat3(at + 12);
    float2 uv = asfloat(t_vertices.Load2(at + 24));
    float4 data = asfloat(t_vertices.Load4(at + 32));
    float3 col = loadFloat3(at + 48);

    // An orthographic camera 80 m out, 9 degrees up, looking at the crown's middle (three's lookAt).
    float4 frame = protoFrame(proto);
    float a = view / (float)VIEWS * PI * 2;
    float3 z = float3(sin(a) * cos(CAPTURE_ELEVATION), sin(CAPTURE_ELEVATION), cos(a) * cos(CAPTURE_ELEVATION));
    float3 x = normalize(cross(float3(0, 1, 0), z));
    float3 y = cross(z, x);
    float3 rel = pos - float3(0, frame.z, 0);
    float2 cell = float2(dot(rel, x) / frame.x, dot(rel, y) / frame.y);
    float depth = 80 - dot(rel, z);

    CaptureVaryings o;
    float px = (view + (cell.x + 1) * 0.5) * (CAPTURE_W / VIEWS);
    float py = (proto + (1 - cell.y) * 0.5) * (CAPTURE_H / PROTOS);
    // Reversed depth, from the camera's near (0.1) to far (200) plane.
    o.position = float4(px / CAPTURE_W * 2 - 1, 1 - py / CAPTURE_H * 2, (200 - depth) / 199.9, 1);
    o.clip = float4(cell.x + 1, 1 - cell.x, cell.y + 1, 1 - cell.y);
    o.uv = uv;
    o.normal = nrm;
    o.data = data;
    o.color = col;
    return o;
}

CaptureVaryings capture_leaf_vs(uint vid : SV_VertexID)
{
    return capture(vid, 0);
}

CaptureVaryings capture_wood_vs(uint vid : SV_VertexID)
{
    return capture(vid, 1);
}

struct CaptureTargets
{
    float4 albedo : SV_Target0;
    float4 normal : SV_Target1;
};

CaptureTargets capture_leaf_ps(CaptureVaryings i)
{
    float4 tex = t_foliage.Sample(s_clamp, i.uv);
    if (!(tex.a > 0.45))
    {
        discard;
    }
    float isBark = i.data.w;
    float ao = lerp(0.5, 1.0, i.data.x);
    float twig = max(step(0.5, tex.b), isBark);
    float lum = lerp(tex.r * 1.55 + 0.14, tex.r * 0.9 + 0.45, isBark) * ao + i.color.y * 0.07 * (1 - isBark);
    float yellow = saturate(tex.g + i.color.x * 0.2) * (1 - isBark);
    CaptureTargets o;
    o.albedo = float4(lum * 0.5, yellow, twig, 1);
    o.normal = float4(normalize(i.normal) * 0.5 + 0.5, 1);
    return o;
}

CaptureTargets capture_wood_ps(CaptureVaryings i)
{
    float4 tex = t_bark.Sample(s_wrap, float2(clamp(i.uv.x, 0.5 / 1024, 1 - 0.5 / 1024), i.uv.y));
    float lum = (tex.r * 1.1 + 0.3) * lerp(0.45, 1.0, i.data.x);
    CaptureTargets o;
    o.albedo = float4(lum * 0.5, 0, 1, 1);
    o.normal = float4(normalize(i.normal) * 0.5 + 0.5, 1);
    return o;
}

#endif

// -rtx: the entries that write DLSS Ray Reconstruction's guides too (golden_line_guides.hlsli)
#if GL_RTX
GL_RTX_ENTRIES(leaf, TreeVaryings)
GL_RTXP_ENTRIES(leaf, TreeVaryings)
GL_RTX_ENTRIES(bark, TreeVaryings)
GL_RTXP_ENTRIES(bark, TreeVaryings)
GL_RTX_ENTRIES(impostor, ImpostorVaryings)
GL_RTXP_ENTRIES(impostor, ImpostorVaryings)
#endif
