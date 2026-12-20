// The Golden Line's grass, wheat, wildflowers and reeds: a port of golden-line's src/vegetation/grass.js,
// reeds.js and shading.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)), with three.js r187's lighting model (MIT License, Copyright (c) 2010-2025 three.js
// authors).
//
// place_cs walks three rings of world-fixed candidate cells around the camera, reads the crop masks of
// the chunks' ground strips under each, and appends the survivors to per-type, per-ring draw lists;
// finalize_cs writes the indirect draws' instance counts. grass_vs turns each clump's ribbons to the
// camera, sways them in the wind and colours them; the pixel shaders light them as a thin standing crop
// (shading.js's BladeMaterial). Not ported: shadows.

#include "golden_line_common.hlsli"

static const uint WINDOW = 8;
static const float HALF_D = 128;
static const uint COLS = 257;
static const float ROW_STEP = 2;
static const uint ROWS = 101;
static const uint TEXELS = COLS * ROWS;
static const float CHUNK = 200;

static const uint WHEAT = 0;
static const uint GRASS = 1;
static const uint FLOWER = 2;

static const uint BUCKETS = 8;
static const uint DRAWS = 10;

uint bucketCap(uint b)
{
    return b == 2 ? 1200 : b == 5 ? 2400 : b < 2 ? 7000 : 9000;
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

struct GrassGlobals
{
    float4 planes[6];        // the view frustum, inside where dot(xyz, p) + w > 0
    float4 cam;              // camera position (render space); w: the ground's height under it
    float4 snaps01;          // the camera's cell in rings 0 and 1
    float4 snaps2;           // xy: its cell in ring 2; z: origin z modulo the chunk length; w: the origin's chunk
    float4 cells;            // xyz: the origin's z in cells of each ring; w: density
    float4 wind;             // xy: direction; z: time (seconds, wrapped); w: strength
    float4 reeds;            // x: the reeds' anchor z (render space)
};

cbuffer c_Grass : register(b2)
{
    GrassGlobals gg;
};

float hash(uint seed)
{
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28) + 4)) ^ state) * 277803737u;
    return float((word >> 22) ^ word) * (1.0 / 4294967296.0);
}

float4 N0(float2 uv) { return t_noise.SampleLevel(s_wrap, uv, 0); }

// Rolling gusts in 0..1 at a render-space position; tiles of 128 m and 32 m survive origin shifts.
float gustAt(float2 xz)
{
    float2 drift = gg.wind.xy * gg.wind.z;
    float a = N0((xz - drift * 5.2) / 128).g;
    float b = N0((xz - drift * 7.4) / 32 + float2(0.37, 0.61)).g;
    return saturate((a * 0.72 + b * 0.28 - 0.34) * 2.6);
}

// ---------------------------------------------------------------------------------------------
// Placement (grass.js's reset, ring passes and finalize)

#ifdef GRASS_PLACE

StructuredBuffer<float4> t_groundA : register(t3);   // height, wheat, grass, field kind + tint
StructuredBuffer<float4> t_groundB : register(t4);   // ground colour, skyline tangent
StructuredBuffer<float> t_rowX : register(t5);       // the line's x per row
StructuredBuffer<float4> t_slotInfo : register(t6);  // x: the chunk a slot holds
RWStructuredBuffer<float4> u_records : register(u0);
RWStructuredBuffer<uint> u_counters : register(u1);
RWByteAddressBuffer u_args : register(u2);

static const uint GRID[3] = { 116, 168, 220 };
static const float SPACING[3] = { 0.32, 0.64, 1.28 };
static const float INNER0[3] = { 0, 13, 43 };
static const float INNER1[3] = { 0, 17.5, 52 };
static const float OUTER0[3] = { 13, 43, 108 };
static const float OUTER1[3] = { 17.5, 52, 138 };

float4 bilinear(StructuredBuffer<float4> buffer, uint texel, float fc, float fr)
{
    return lerp(lerp(buffer[texel], buffer[texel + 1], fc), lerp(buffer[texel + COLS], buffer[texel + COLS + 1], fc), fr);
}

[numthreads(64, 1, 1)]
void place_cs(uint id : SV_DispatchThreadID)
{
    uint r = 0;
    uint local = 0;
    if (id < 116 * 116)
    {
        r = 0;
        local = id;
    }
    else if (id < 116 * 116 + 168 * 168)
    {
        r = 1;
        local = id - 116 * 116;
    }
    else if (id < 116 * 116 + 168 * 168 + 220 * 220)
    {
        r = 2;
        local = id - 116 * 116 - 168 * 168;
    }
    else
    {
        return;
    }
    uint N = GRID[r];
    float half_ = float(N / 2);
    float2 snap = r == 0 ? gg.snaps01.xy : r == 1 ? gg.snaps01.zw : gg.snaps2.xy;
    float originCells = r == 0 ? gg.cells.x : r == 1 ? gg.cells.y : gg.cells.z;
    float spacing = SPACING[r];
    float gx = float(local % N) - half_ + snap.x;
    float gz = float(local / N) - half_ + snap.y;
    uint seed = uint(gx + 1048576) * 7919u + uint(gz + originCells + 4194304) * 104729u + r * 15485863u;
    float h1 = hash(seed);
    float h2 = hash(seed + 1);
    float h3 = hash(seed + 2);
    float px = (gx + (h1 * 0.92 + 0.04)) * spacing;
    float pz = (gz + (h2 * 0.92 + 0.04)) * spacing;
    float flat = length(float2(px - gg.cam.x, pz - gg.cam.z));
    float dist = length(float2(flat, max(gg.cam.y - gg.cam.w - 2.5, 0)));
    // Rings hand over to each other by thinning stochastically across the overlap.
    float fadeIn = INNER1[r] > 0 ? sstep(INNER0[r], INNER1[r], dist) : 1.0;
    float fadeOut = 1 - sstep(OUTER0[r], OUTER1[r], dist);
    if (!(h3 < fadeIn * fadeOut * gg.cells.w))
    {
        return;
    }
    float chunkF = (pz + gg.snaps2.z) / CHUNK;
    float ci = floor(chunkF);
    int chunk = int(ci) + int(gg.snaps2.w);
    uint slot = uint(chunk & int(WINDOW - 1));
    if (t_slotInfo[slot].x != float(chunk))
    {
        return;
    }
    float row = (chunkF - ci) * (CHUNK / ROW_STEP);
    float r0 = clamp(floor(row), 0, ROWS - 2);
    float fr = saturate(row - r0);
    uint rowBase = slot * ROWS + uint(r0);
    float lineX = lerp(t_rowX[rowBase], t_rowX[rowBase + 1], fr);
    float lateral = px - lineX;
    float side = abs(lateral);
    // Never on the track: clumps keep their whole footprint clear of the ballast shoulder.
    if (!(side > 3.55 && side < HALF_D - 1))
    {
        return;
    }
    float col = lateral + HALF_D;
    float c0 = floor(col);
    float fc = col - c0;
    uint texel = slot * TEXELS + uint(r0) * COLS + uint(c0);
    float4 ground = bilinear(t_groundA, texel, fc, fr);
    // The chunk masks ignore steepness, so read it from the heights: bare rock stays bare.
    float h00 = t_groundA[texel].x;
    float h10 = t_groundA[texel + 1].x;
    float h01 = t_groundA[texel + COLS].x;
    float h11 = t_groundA[texel + COLS + 1].x;
    float slope = length(float2((h10 - h00 + (h11 - h01)) * 0.5, (h01 - h00 + (h11 - h10)) * 0.25));
    float bare = sstep(0.52, 0.8, slope);
    float4 albedo = bilinear(t_groundB, texel, fc, fr);
    float kindTint = t_groundA[texel + (fr > 0.5 ? COLS : 0)].w;
    float kind = floor(kindTint);
    float fieldTint = frac(kindTint);
    float h4 = hash(seed + 3);
    float h5 = hash(seed + 4);
    float h6 = hash(seed + 5);
    // Stubble is a dense short pile, not a scatter of lone stalks.
    bool stubble = kind == 2;
    float wheatShare = min(ground.y * (stubble ? 2.65 : 1.0), 1);
    // A few short, tough tufts creep out into the cinders, so the strip has no ruled edge.
    float creeping = sstep(3.55, 3.8, side) * (1 - sstep(4.4, 5.1, side))
        * sstep(0.42, 0.7, N0(float2(px, pz) / 8 + float2(0.29, 0.41)).g);
    float grassShare = max(ground.z, creeping * 0.5);
    bool isWheat = h4 < wheatShare;
    bool isGrass = !isWheat && h4 < wheatShare + grassShare;
    if (!((isWheat || isGrass) && hash(seed + 7) >= bare))
    {
        return;
    }
    float2 renderXZ = float2(px, pz);
    float4 patchy = N0(renderXZ / 16);
    float4 broad = N0(renderXZ / 64 + float2(0.19, 0.53));
    float verge = sstep(15, 8, side);
    // Heights: standing wheat is even, stubble short, meadow tall, pasture grazed with rank tufts.
    float wheatH = kind == 2 ? 0.17 : 0.84 + (broad.g - 0.5) * 0.22 + (fieldTint - 0.5) * 0.12;
    // (kind 5, a green leaf crop, stands knee-high and even)
    float meadowH = kind == 4 ? 0.52 : kind == 1 ? 0.19 : kind == 5 ? 0.36 : 0.27;
    // No rank tufts in cut stubble: from any height they read as straw patches stamped on bare ground.
    float rank = sstep(0.52, 0.74, patchy.g) * (kind == 2 || kind == 5 ? 0.0 : 1.0);
    meadowH += rank * (kind == 1 ? 0.12 : 0.24);
    meadowH = lerp(meadowH, 0.4 + sstep(0.35, 0.75, patchy.r) * 0.4, verge);
    // A trimmed shoulder right beside the ballast.
    meadowH *= sstep(3.4, 5.4, side) * 0.46 + 0.54;
    // Turf grows in thick patches and thin ones, and no two tufts stand the same height.
    float thick = N0(renderXZ / 8 + float2(0.13, 0.67)).g;
    meadowH *= sstep(0.3, 0.72, thick) * 0.42 + 0.81;
    float height = isWheat ? wheatH * (h5 * 0.18 + 0.91) : meadowH * (h5 * h5 * 0.8 + 0.77);
    // Keep blades out of the lens when the camera sits down in the grass.
    float lowCamera = sstep(2.6, 1.0, gg.cam.y - ground.x);
    height *= lerp(1.0, sstep(0.8, 4.4, flat) * 0.56 + 0.44, lowCamera);
    if (r == 2)
    {
        height *= 1 - sstep(104, 140, dist) * 0.45;
    }
    float3 centre = float3(px, ground.x + height * 0.5, pz);
    float reach = (r == 2 ? 1.35 : r == 1 ? 0.75 : 0.55) + height * 0.5;
    bool inside = flat > lerp(0.0, 0.42, lowCamera);
    // Seen from far off, stubble and grazed turf are flat: the terrain carries them better than cards.
    if (r == 2)
    {
        inside = inside && height > (isWheat ? 0.3 : hash(seed + 8) * 0.34 + 0.2);
    }
    // The stubble's own pile ends well short of the horizon; the ground's drill rows carry on from there.
    if (r > 0)
    {
        inside = inside && (kind != 2 || dist < h5 * 16 + 24 || (verge > 0.35 && dist < h6 * 34 + 28));
    }
    if (r == 2)
    {
        float lookingDown = (gg.cam.y - ground.x) / max(flat, 1);
        inside = inside && (isWheat || lookingDown < h6 * 0.1 + 0.15);
    }
    [unroll]
    for (int k = 0; k < 6; k++)
    {
        inside = inside && dot(gg.planes[k].xyz, centre) + gg.planes[k].w > -reach;
    }
    if (!inside)
    {
        return;
    }
    // Wildflowers gather in drifts, thickest on the verge and in hay meadows.
    float4 drift = N0(renderXZ / 32 + float2(0.71, 0.11));
    float bloom = sstep(0.56, 0.74, drift.g) * (verge * 0.7 + (kind == 4 ? 0.75 : 0.12));
    // A flower head close to a low lens reads as a flat paper shape, so none grow within a few metres.
    float underLens = lerp(1.0, sstep(4.5, 9.0, flat), lowCamera);
    bool isFlower = isGrass && h6 < bloom * (r == 0 ? 0.5 : 0.7) * underLens && r < 2;
    uint type = isWheat ? WHEAT : isFlower ? FLOWER : GRASS;
    uint bucket = r == 0 ? type : r == 1 ? 3 + type : 6 + (isWheat ? 0 : 1);
    uint k2;
    InterlockedAdd(u_counters[bucket], 1, k2);
    if (k2 >= bucketCap(bucket))
    {
        return;
    }
    uint at = (bucketOffset(bucket) + k2) * 4;
    float flowerKind = floor(frac(N0(renderXZ / 64 + float2(0.43, 0.87)).g * 5.3 + hash(seed + 6) * 0.22) * 5);
    // Heads ride down among the blades rather than standing clear on top of them.
    float tall = isFlower ? height * 0.82 + 0.05 : height;
    u_records[at] = float4(px, ground.x, pz, tall);
    u_records[at + 1] = float4(h6, albedo.w, isFlower ? flowerKind : kind, verge);
    u_records[at + 2] = float4(albedo.xyz, fieldTint);
    // Everything that is the same for the whole clump: gust, roll of the wave, broad tone drifts.
    float gust = gustAt(renderXZ);
    float swellPhase = broad.r * 7;
    float n256 = N0(renderXZ / 256).r;
    float n32 = N0(renderXZ / 32).g;
    float drifts = ((n256 - 0.5) * 0.42 + 1) * ((n32 - 0.5) * 0.36 + 1);
    // Crop: thick and thin places a few metres across. Turf: broad dry patches.
    float dryPatch = N0(renderXZ / 64 + float2(0.81, 0.27)).g;
    u_records[at + 3] = float4(gust, swellPhase, drifts, isWheat ? thick : dryPatch);
}

static const uint DRAW_BUCKET[DRAWS] = { 0, 0, 1, 1, 2, 3, 4, 5, 6, 7 };

// The instance count of every draw (its other arguments are written once, at start-up).
[numthreads(64, 1, 1)]
void finalize_cs(uint d : SV_DispatchThreadID)
{
    if (d >= DRAWS)
    {
        return;
    }
    uint bucket = DRAW_BUCKET[d];
    u_args.Store(d * 20 + 4, min(u_counters[bucket], bucketCap(bucket)));
}

#else

// ---------------------------------------------------------------------------------------------
// Drawing

struct GrassDraw
{
    uint offset;     // where this draw's records start
    uint type;       // WHEAT, GRASS, FLOWER
    uint ring;
    uint alpha;      // the atlas's alpha-tested heads (else plain stems)
};

DECLARE_PUSH_CONSTANTS(GrassDraw, draw, 1, 0);

StructuredBuffer<float4> t_records : register(t7);
Texture2D t_atlas : register(t8);
StructuredBuffer<float4> t_reeds : register(t9);
SamplerState s_clamp : register(s1);

float lamps() { return g.mirror.z; }
float sunVisible() { return g.lightDir.w; }
float groundFill() { return g.cloudShade.w; }

// shading.js's BladeLightingModel: Lambert, the light through the blade, rim light along the sunward
// edges, and an analytic sky in place of the environment; then three's fog.
struct Blade
{
    float3 albedo;
    float3 normal;
    float ao;
    float3 emissive;
    float3 transmit;
    float wrap;
    float3 sky;
    float3 rim;
    float depth;     // the share of the low sun that gets down to this height
    float fill;      // the share of the open sky
};

// shadow: the sun's cascades at the blade (sunShadow at the material's received-shadow position)
float3 shadeBlade(Blade b, float3 world, float horizon, float shadow)
{
    float3 n = normalize(b.normal);
    // (blades: matte)
    GL_SET_GUIDES(b.albedo, 0, n, 0.9);
    float3 V = normalize(g.cameraPos.xyz - world);
    float3 L = g.lightDir.xyz;
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * horizonVisibility(horizon) * b.depth * shadow;
    float3 direct = lightColor * b.rim;
    direct += lightColor * saturate(dot(n, L)) * b.albedo / PI;
    float through = pow(saturate(dot(V, -L)), 3.0);
    float back = saturate(dot(n, L) * -0.7 + 0.3);
    direct += lightColor * b.transmit * (through + back * b.wrap);
    // The engine's headlight after dusk, as deep into the crop as the sun gets (no rim: that is sunlight).
    if (g.headPos.w > 0)
    {
        float3 Lh;
        float3 headColor = headlightAt(world, Lh) * b.depth;
        direct += headColor * saturate(dot(n, Lh)) * b.albedo / PI;
        float throughH = pow(saturate(dot(V, -Lh)), 3.0);
        float backH = saturate(dot(n, Lh) * -0.7 + 0.3);
        direct += headColor * b.transmit * (throughH + backH * b.wrap);
    }
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirect = (hemi / PI * b.fill + b.sky) * b.albedo * b.ao;
    return applyFog(max(direct + indirect + b.emissive, 0), world);
}

// The sun reaching a blade (sunShadow); with -rtx its rays start RTX_GRASS_TMIN out: the blades sway in the raster
// and face the camera, in the TLAS they face the sun.
float grassSunShadow(float3 world, float2 pixel)
{
#if GL_RTX_SHADOWS
    return sunShadowRays(world, pixel, RTX_MASK_ALL, max(rsh.rtx.z, RTX_GRASS_TMIN));
#else
    return sunShadow(world, pixel);
#endif
}

float sharpAlpha(float a)
{
    return saturate((a - 0.4) / max(fwidth(a), 0.03) + 0.5);
}

struct GrassVertex
{
    float3 position : POSITION;
    float3 tangent : TANGENT;
    float4 blade : BLADE;     // half width (signed, metres), height fraction, part, random
    float2 uv : TEXCOORD;
};

struct GrassVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 color : COLOR;
    float3 normal : NORMAL;
    float4 info : INFO;       // horizon, height fraction, part, petal blend
    float3 petal : PETAL;
    float2 uv : TEXCOORD;
    float melt : MELT;
    float deep : DEEP;
};

float3 turnBy(float3 v, float cs, float sn)
{
    return float3(v.x * cs + v.z * sn, v.y, v.z * cs - v.x * sn);
}

// A clump vertex where the wind has it (render space; before its ribbon is turned to face anything): its position
// (x, z metres around the clump, y in units of its height), height fraction t and blade random; the clump's type and
// records A (base, height) and D (gust, wave phase); its yaw's cosine and sine, the wave and the gust for the colour.
// grass_vs's, and the ray-traced grass' (GRASS_RTX), so their blades sway alike.
float3 grassSwayedPosition(float3 position, float t, float bladeRnd, uint type, float4 A, float rnd, float4 D, out float cs,
    out float sn, out float wave, out float gust)
{
    float3 base = A.xyz;
    float H = A.w;
    float yaw = frac(rnd * 17.31) * 6.2832;
    cs = cos(yaw);
    sn = sin(yaw);
    float spread = frac(rnd * 5.77) * 0.28 + 0.88;
    float3 local = position * float3(spread, H, spread);
    float3 world = turnBy(local, cs, sn) + base;
    // Grass clumps lean and splay each its own way; standing wheat stays upright.
    if (type == GRASS)
    {
        float heel = frac(rnd * 29.17) * 6.2832;
        float f = frac(rnd * 43.7);
        float slump = f * f * 0.55 * H * (t * t);
        world.x += cos(heel) * slump;
        world.z += sin(heel) * slump;
    }

    // Wind: gusts roll across the crop in waves; each stalk adds its own quick flutter.
    float2 dir = gg.wind.xy;
    float time = gg.wind.z;
    gust = D.x;
    wave = sin(dot(base.xz, dir) * 0.42 - time * 2.5 + D.y) * 0.5 + 0.5;
    float press = gust * (wave * 0.7 + 0.5);
    float bend = (press * 0.26 + 0.035) * H * gg.wind.w * (t * t);
    float flutter = sin(time * 4.4 + bladeRnd * 31 + t * 2.2) * 0.016 * (gust + 0.35) * (t * t);
    world.x += dir.x * bend - dir.y * flutter;
    world.z += dir.y * bend + dir.x * flutter;
    world.y -= bend * bend * 0.55 / max(H, 0.12);
    return world;
}

void grass_vs(GrassVertex v, uint instance : SV_InstanceID, out GrassVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    uint type = draw.type;
    uint ring = draw.ring;
    uint at = (draw.offset + instance) * 4;
    float4 A = t_records[at];
    float4 Bi = t_records[at + 1];
    float4 C = t_records[at + 2];
    float4 D = t_records[at + 3];
    float3 base = A.xyz;
    float H = A.w;
    float rnd = Bi.x;
    float horizon = Bi.y;
    float kind = Bi.z;
    float verge = Bi.w;
    float3 groundColor = C.xyz;
    float fieldTint = C.w;
    float t = v.blade.y;
    float part = v.blade.z;
    float bladeRnd = frac(v.blade.w * 7.13 + rnd * 3.7);

    float cs;
    float sn;
    float wave;
    float gust;
    float3 world = grassSwayedPosition(v.position, t, bladeRnd, type, A, rnd, D, cs, sn, wave, gust);

    // Turn ribbons and cards to the camera, never letting a blade fall below about one pixel.
    float3 toCam = g.cameraPos.xyz - world;
    float camDist = max(length(toCam), 0.05);
    float3 view = toCam / camDist;
    float minHalf = camDist * g.cameraForward.w * 0.52;
    bool isHead = part == 2;
    float3 along = turnBy(v.tangent, cs, sn) + float3(0, 1e-4, 0);
    float3 sideRaw = cross(normalize(along), view);
    float3 side = sideRaw / max(length(sideRaw), 0.05);
    float sign_ = v.blade.x > 0 ? 1.0 : v.blade.x < 0 ? -1.0 : 0.0;
    float halfWidth = abs(v.blade.x);
    float widened = part == 0 ? max(halfWidth, minHalf) : halfWidth * max(1.0, minHalf / 0.016);
    float own3 = frac(bladeRnd * 23.7) * 6.2832;
    float3 o3 = float3(cos(own3), 0, sin(own3));
    float3 cardSide = normalize(lerp(side, o3 * (dot(o3, side) < 0 ? -1.0 : 1.0), 0.55));
    float3 ribbonOffset = (part == 3 ? cardSide : side) * sign_ * widened;
    // Flower heads: a billboard tipped to face the sky.
    float3 facing = normalize(view + float3(0, 1.25, 0));
    float3 hx = normalize(cross(float3(0, 1, 0), facing) + float3(1e-4, 0, 0));
    float3 hy = cross(facing, hx);
    float grow = max(1.0, minHalf / 0.012);
    float3 headOffset = (hx * v.tangent.x + hy * v.tangent.y) * grow;
    world += isHead ? headOffset : ribbonOffset;

    // ---- colour, root dark to tip bright ----
    float tone = (bladeRnd * 0.42 + 0.8) * (frac(rnd * 11.3) * (type == WHEAT ? 0.46 : 0.24) + (type == WHEAT ? 0.74 : 0.88));
    // The terrain's own broad drifts of tone, so the crop and the bare ground agree.
    float drifts = D.z;
    float3 colour = 0;
    float petalMix = 0;
    o.petal = 0;
    if (type == WHEAT)
    {
        float pale = sstep(0.4, 0.95, fieldTint);
        float3 root = float3(0.016, 0.01, 0.0025);
        float3 straw = lerp(float3(0.092, 0.052, 0.009), float3(0.125, 0.074, 0.015), pale);
        float3 upper = lerp(float3(0.235, 0.128, 0.021), float3(0.31, 0.188, 0.04), pale);
        float3 ear = lerp(float3(0.39, 0.212, 0.033), float3(0.49, 0.305, 0.07), pale);
        // Ripeness differs across a field: a few greener stalks among the gold.
        float unripe = sstep(0.84, 1.0, bladeRnd);
        colour = lerp(root, straw, sstep(0.04, 0.46, t));
        colour = lerp(colour, upper, sstep(0.46, 0.92, t));
        if (ring < 2)
        {
            colour = part == 1 ? ear * (sstep(0.66, 1.12, t) * 0.46 + 0.66) * (1 - lamps() * 0.42) : colour;
        }
        else
        {
            colour = lerp(colour, ear, sstep(0.6, 0.86, t));
        }
        colour = lerp(colour, colour * float3(0.72, 0.9, 0.6), unripe);
        colour *= tone * ((wave - 0.5) * gust * sstep(0.4, 1.0, t) * 0.55 + 1);
        colour *= sstep(0.3, 0.72, D.w) * 0.5 + 0.74;
    }
    else
    {
        float patchA = D.w;
        float dryness = saturate((patchA - 0.5) * 3.3 + verge * 0.42 + (kind == 4 ? 0.5 : 0.0) + (kind == 1 ? -0.12 : 0.22)
            + (bladeRnd - 0.5) * 1.15 - (kind == 5 ? 1.0 : 0.0));
        float3 green = lerp(float3(0.016, 0.028, 0.0042), float3(0.125, 0.19, 0.03), sstep(0.02, 0.9, t));
        float3 olive = lerp(float3(0.034, 0.031, 0.006), float3(0.29, 0.245, 0.048), sstep(0.02, 0.9, t));
        float3 dry = lerp(float3(0.075, 0.046, 0.012), float3(0.58, 0.41, 0.135), sstep(0.0, 0.86, t));
        colour = lerp(green, olive, sstep(0.1, 0.52, dryness));
        colour = lerp(colour, dry, sstep(0.52, 0.9, dryness));
        // Take the hue of the land underneath: heath stays brown, meadow stays olive.
        colour = lerp(colour, groundColor * (sstep(0.0, 0.9, t) * 1.5 + 0.25), kind == 1 ? 0.42 : 0.24);
        float3 headColour = lerp(float3(0.52, 0.36, 0.13), float3(0.24, 0.11, 0.05), step(0.72, bladeRnd));
        colour = part == 1 ? headColour : colour;
        colour *= part == 1 ? 1 - lamps() * 0.58 : 1.0;
        colour *= tone;
        if (type == FLOWER)
        {
            float3 leafGreen = lerp(float3(0.02, 0.035, 0.005), float3(0.11, 0.165, 0.028), t);
            colour = leafGreen * tone;
            // 0 oxeye daisy, 1 hawkbit, 2 poppy, 3 scabious, 4 ragwort
            float3 petals = kind == 0 ? float3(0.54, 0.52, 0.44) : kind == 1 ? float3(0.6, 0.38, 0.03)
                : kind == 2 ? float3(0.3, 0.03, 0.012) : kind == 3 ? float3(0.17, 0.11, 0.3) : float3(0.54, 0.33, 0.022);
            // As the light goes, colour goes out of the petals first: by dusk they are dim grey-mauve shapes.
            float3 grey = dot(petals, float3(0.3, 0.55, 0.15));
            o.petal = lerp(petals, grey * float3(0.92, 0.9, 1.05), lamps() * 0.72) * (bladeRnd * 0.3 + 0.82) * (1 - lamps() * 0.62);
            petalMix = isHead ? 1.0 : 0.0;
        }
    }
    colour *= drifts * 0.65 + 0.35;
    if (ring == 2)
    {
        colour *= 0.86;
    }
    // Cut stubble is nearly the colour of its field, with only a little relief of its own.
    colour = lerp(colour, groundColor * drifts * (t * 0.75 + 0.5), kind == 2 && type < 2 ? 0.6 : 0.0);
    // Far away the blades melt into the colour of the ground they stand on, so no ring edge shows.
    float melt = sstep(34, 122, camDist);
    // Looking down on turf, each blade is a thin stroke over the soil: blend those into it much sooner.
    if (type == GRASS)
    {
        float lookDown = sstep(0.1, 0.45, view.y) * sstep(14, 34, camDist);
        melt = max(melt, lookDown * 0.82);
    }
    colour = lerp(colour, groundColor * drifts * (t * 0.46 + (type == GRASS ? 0.74 : 0.62)), melt * 0.92);
    // Looking toward the sun the lens sees the shaded sides and the dark foot of the crop; with the sun
    // behind, every stalk shows its lit face, so the shade all but goes and the ears are a paler gold.
    float against = sstep(-0.35, 0.55, dot(normalize(-toCam.xz + float2(1e-4, 0)), SUN_FLAT));
    if (type == WHEAT)
    {
        colour *= (1 - against) * 0.26 + 1;
    }
    // Nothing is lost once the blades melt into the bare ground far off, or once the lamps are lit.
    float up01 = saturate(t);
    float inCrop = type == WHEAT ? lerp(sstep(0.3, 0.92, up01) * 0.84 + 0.16, 0.86, melt)
        : lerp(sstep(0.05, 0.7, up01) * 0.62 + 0.38, 1.0, melt);
    o.deep = lerp(lerp(inCrop * 0.4 + 0.66, inCrop, against), 1.0, lamps());
    o.color = colour;
    o.melt = melt;

    // Light like a standing crop: mostly from above, leaning to catch the low sun.
    float3 jitter = float3(bladeRnd - 0.5, 0, frac(bladeRnd * 13.7) - 0.5) * 0.55;
    float3 flatView = float3(view.x, 0, view.z);
    o.normal = normalize(float3(0, 0.9, 0) + float3(SUN_FLAT.x, 0, SUN_FLAT.y) * 0.55 + flatView * 0.22 + jitter);
    float2 cell = isHead ? float2((kind == 4 ? 1.0 : kind) * (128.0 / 1024.0), 0) : 0;
    o.uv = v.uv + cell;
    o.info = float4(horizon, t, part, petalMix);
    o.world = world;
    o.position = mul(g.worldToClip, float4(world, 1));
}

float4 grassShade(GrassVaryings i, float3 surface, float mask, bool alpha)
{
    uint type = draw.type;
    float lift = saturate(i.info.y);
    // The crop shades its own feet.
    float floorAo = type == WHEAT ? 0.28 : 0.46;
    float glow = lift * lift * (type == WHEAT ? 0.4 : 0.5);
    if (type == WHEAT && alpha)
    {
        float awn = sstep(0.62, 0.74, mask) * (1 - sstep(0.86, 0.96, mask));
        // The whiskers carry the light; the plump grain between them lets far less through.
        glow *= awn * 2.3 + 0.46;
    }
    // Translucency, rim and sky fill fade out with the melt: the bare terrain has none of them.
    float own = 1 - i.melt * 0.86;
    float bloomDim = type == FLOWER ? 1 - i.info.w * 0.75 : 1.0;
    float into = pow(saturate(dot(normalize(i.world - g.cameraPos.xyz), g.sunDir.xyz)), 4);
    Blade b;
    b.albedo = surface;
    b.normal = i.normal;
    b.ao = lerp(sstep(0.0, 0.75, lift) * (1 - floorAo) + floorAo, 1.0, i.melt);
    b.transmit = surface * float3(1.35, 1.12, 0.5) * glow * own * (1 - lamps() * 0.78);
    b.wrap = 0.24;
    // The sky over the crop, warmed by the light the sunlit crop all round throws back.
    b.sky = (lerp(g.mid.rgb, g.zenith.rgb, 0.2) * 0.5 + g.horizonSun.rgb * (sunVisible() * 0.1 + 0.1) + g.bounce.rgb * 1.4)
        * groundFill();
    b.rim = surface * float3(1.7, 1.28, 0.46) * (sunVisible() * 0.2) * into * pow(max(lift, 1e-6), 2.6)
        * (draw.ring == 2 ? 0.16 : 0.4) * (sstep(0.2, 0.03, g.sunDir.y) * 1.5 + 1) * own * bloomDim;
    b.depth = i.deep;
    b.fill = groundFill() * 0.5 + 0.5;
    b.emissive = surface * lerp(g.mid.rgb, g.horizonSun.rgb, sunVisible() * 0.45) * 0.2 * (lift * 0.8 + 0.2) * bloomDim * own
        * groundFill();
    // (grass.js: read 7 cm up, clear of the ground's own shadow)
    return float4(shadeBlade(b, i.world, i.info.x, grassSunShadow(i.world + float3(0, 0.07, 0), i.position.xy)), 1);
}

float4 grass_ps(GrassVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    return grassShade(i, i.color, 0, false);
}

float4 grass_alpha_ps(GrassVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float4 tx = t_atlas.Sample(s_clamp, i.uv);
    float alpha = coverageAlpha(sharpAlpha(tx.a), 0.5);
    if (alpha <= 0)
    {
        discard;
    }
    float3 col = i.color * (tx.r * 0.95 + 0.34);
    if (draw.type == WHEAT)
    {
        // Plump grain reads darker and browner; the fine awns (mask 0.8) stay pale straw.
        float grain = sstep(0.86, 0.98, tx.g);
        col *= lerp(1.0, float3(0.84, 0.76, 0.66), grain);
    }
    if (draw.type == FLOWER)
    {
        float3 petal = i.petal * (tx.r * 0.75 + 0.35);
        float3 heart = float3(0.62, 0.36, 0.015) * (tx.r + 0.2);
        col = lerp(col, lerp(petal, heart, tx.b), i.info.w);
    }
    float4 o = grassShade(i, col, tx.g, true);
    o.a = alpha;
    return o;
}

// ---------------------------------------------------------------------------------------------
// The reeds (reeds.js)

struct ReedVertex
{
    float3 position : POSITION;
    float4 blade : BLADE;
    float2 uv : TEXCOORD;
};

struct ReedVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 color : COLOR;
    float2 uv : TEXCOORD;
    float height : HEIGHT;
};

// A reed vertex where the wind has it (from the reeds' anchor z; before its blade is turned to face anything): its
// position and blade, the clump's (x, y, z from the anchor, horizontal scale) and (vertical scale, yaw); t its height
// fraction. reed_vs's, and the ray-traced reeds' (GRASS_RTX).
float3 reedSwayedPosition(float3 position, float4 blade, float4 a, float4 b, out float t)
{
    float cs = cos(b.y);
    float sn = sin(b.y);
    float anchorZ = gg.reeds.x;
    t = saturate(blade.y / 1.9);                       // reed heights are in metres
    float3 world3 = turnBy(position * float3(a.w, b.x, a.w), cs, sn) + a.xyz;
    float2 flat = world3.xz + float2(0, anchorZ);
    float gust = gustAt(flat);
    float bend = (gust * 0.2 + 0.04) * gg.wind.w * (t * t);
    float flutter = sin(gg.wind.z * 3.1 + blade.w * 31 + world3.x * 1.7) * 0.03 * (t * t);
    world3.x += gg.wind.x * bend + flutter;
    world3.z += gg.wind.y * bend - flutter * 0.6;
    return world3;
}

void reed_vs(ReedVertex v, uint instance : SV_InstanceID, out ReedVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    // Per clump: (x, y, z from the anchor, horizontal scale), (vertical scale, yaw).
    float4 a = t_reeds[instance * 2];
    float4 b = t_reeds[instance * 2 + 1];
    float anchorZ = gg.reeds.x;
    float t;
    float3 world3 = reedSwayedPosition(v.position, v.blade, a, b, t);
    float rnd = hash(instance + 7);
    float3 toCam = g.cameraPos.xyz - (world3 + float3(0, 0, anchorZ));
    float dist = max(length(toCam), 0.1);
    float3 sideRaw = cross(float3(0, 1, 0), toCam / dist);
    float3 side = sideRaw / max(length(sideRaw), 0.05);
    float sign_ = v.blade.x > 0 ? 1.0 : v.blade.x < 0 ? -1.0 : 0.0;
    float half_ = v.blade.z == 0 ? max(abs(v.blade.x), dist * 0.00048) : abs(v.blade.x);
    world3 += side * sign_ * half_;
    float tone = (v.blade.w * 0.5 + 0.75) * (rnd * 0.3 + 0.85);
    float3 leaf = lerp(float3(0.022, 0.028, 0.006), lerp(float3(0.17, 0.19, 0.036), float3(0.46, 0.32, 0.09),
        sstep(0.35, 0.8, v.blade.w)), sstep(0.0, 0.85, t));
    float3 plume = lerp(float3(0.5, 0.34, 0.17), float3(0.2, 0.09, 0.045), sstep(0.72, 0.8, v.blade.w));
    o.color = (v.blade.z == 1 ? plume : leaf) * tone;
    o.height = t;
    o.uv = v.uv;
    o.world = world3 + float3(0, 0, anchorZ);
    o.position = mul(g.worldToClip, float4(o.world, 1));
}

float4 reed_ps(ReedVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float4 tx = t_atlas.Sample(s_clamp, i.uv);
    float alpha = coverageAlpha(sharpAlpha(tx.a), 0.5);
    if (alpha <= 0)
    {
        discard;
    }
    float3 albedo = i.color * (tx.r * 0.9 + 0.36);
    Blade b;
    b.albedo = albedo;
    b.normal = float3(SUN_FLAT.x * 0.5, 0.85, SUN_FLAT.y * 0.5);
    b.ao = sstep(0.0, 0.7, i.height) * 0.65 + 0.35;
    b.transmit = albedo * float3(1.4, 1.15, 0.5) * pow(max(i.height, 1e-6), 1.6) * 0.7;
    b.wrap = 0.25;
    b.sky = lerp(g.mid.rgb, g.zenith.rgb, 0.3) * 0.72;
    b.rim = 0;
    b.depth = 1;
    b.fill = 1;
    b.emissive = albedo * float3(1.7, 1.28, 0.46) * g.sunColor.rgb * (g.sunColor.w * 0.2) * sunVisible()
        * pow(saturate(dot(normalize(i.world - g.cameraPos.xyz), g.sunDir.xyz)), 4) * pow(max(i.height, 1e-6), 2.4) * 0.35;
    // (the reeds carry no baked hill shadow)
    // (reeds.js: the shadows read 15 cm up)
    return float4(shadeBlade(b, i.world, -100.0, grassSunShadow(i.world + float3(0, 0.15, 0), i.position.xy)), alpha);
}


// ---------------------------------------------------------------------------------------------
// -rtx: the grass in the ray-tracing scene (examples/golden_line/golden_line_rtxgrass.ts), RTX Mega Geometry's
// clusters instantiated from templates every frame. rtx_grass_bin_cs takes the placed clumps of the near and middle
// rings and the reeds within the radius, allots their clusters and vertices, and counts them into square tiles
// around the camera; rtx_grass_scan_cs makes the tiles' cluster ranges and a cluster BLAS's arguments per non-empty
// tile; rtx_grass_write_cs writes each clump's swayed vertices (as grass_vs and reed_vs sway them, the blades
// turned to the sun) and its template clusters' instantiate arguments in its tile's range; after the CPU's
// instantiation and BLAS builds, rtx_grass_instances_cs writes a TLAS instance per non-empty tile.

#ifdef GRASS_RTX

struct RtxGrassParams
{
    uint4 counts;    // the TLAS's first grass instance, reeds, the clusters' and the vertices' caps
    uint4 limits;    // the clumps' cap; the CLAS address array's address (lo, hi); the vertices' address lo
    uint4 more;      // the vertices' address hi
    uint4 reach;     // x: the radius (mm; 0: no grass); y: the tile (mm)
};

cbuffer c_RtxGrass : register(b3)
{
    RtxGrassParams rp;
};

StructuredBuffer<uint> t_bucketCounts : register(t10);   // the placement's counters, per bucket
// per clump type (9: draws 0..7, the reeds): first template cluster, clusters, vertices; then per template cluster:
// its first vertex in t_rtxTemplateVertices, its vertices
ByteAddressBuffer t_rtxTemplates : register(t11);
// per template vertex: position (xyz), tangent (xyz), blade (xyzw): 10 floats
ByteAddressBuffer t_rtxTemplateVertices : register(t12);
ByteAddressBuffer t_rtxTemplateAddresses : register(t13);   // the templates' GPU addresses (8 bytes each)
ByteAddressBuffer t_rtxBlasAddresses : register(t14);       // the tiles' cluster BLASes' (8 bytes each)
// 0 clumps, 1 clusters, 2 vertices, 3 overflowed (since the start), 4 non-empty tiles, 5 clusters placed;
// from byte 32: the tiles' clusters, cursors, first clusters, then the non-empty tiles in order
RWByteAddressBuffer u_rtxState : register(u0);
RWByteAddressBuffer u_rtxItems : register(u1);              // per clump: source, tile, first vertex
RWByteAddressBuffer u_rtxInstantiate : register(u2);        // 32 bytes per cluster
RWByteAddressBuffer u_rtxVertices : register(u3);           // float3 per vertex
RWByteAddressBuffer u_rtxBlasArgs : register(u4);           // 16 bytes per non-empty tile
RWByteAddressBuffer u_rtxInstances : register(u5);          // the TLAS's instance buffer
RWByteAddressBuffer u_rtxInstantiateCount : register(u6);
RWByteAddressBuffer u_rtxBlasCount : register(u7);

static const uint RTX_GRASS_TILE_SIDE = 15;
static const uint RTX_GRASS_TILES = RTX_GRASS_TILE_SIDE * RTX_GRASS_TILE_SIDE;
static const uint RTX_STATE_TILES = 8 * 4;
static const uint RTX_STATE_CURSORS = RTX_STATE_TILES + RTX_GRASS_TILES * 4;
static const uint RTX_STATE_FIRST = RTX_STATE_CURSORS + RTX_GRASS_TILES * 4;
static const uint RTX_STATE_NONEMPTY = RTX_STATE_FIRST + RTX_GRASS_TILES * 4;
static const uint RTX_REED_TYPE = 8;
static const uint RTX_ID_GRASS = 2u << 20;   // golden_line_rtx.ts's instance ID kind (RTX_KIND_GRASS << RTX_ID_KIND_SHIFT)
static const uint RTX_MASK_GRASS = 8;
static const uint RTX_GRASS_NO_CULL = 1;

// The clump types a record of bucket b draws (golden_line_grasscore.ts's GRASS_DRAW_BUCKET): the first and how many.
void bucketTypes(uint b, out uint first, out uint count)
{
    first = b == 0 ? 0 : b == 1 ? 2 : b + 2;
    count = b < 2 ? 2 : 1;
}

// A clump type's material (GRASS_DRAW_TYPE): WHEAT, GRASS, FLOWER.
uint typeMaterial(uint type)
{
    return type < 2 ? WHEAT : type < 4 ? GRASS : type == 4 ? FLOWER : type - 5;
}

uint4 typeInfo(uint type)
{
    return t_rtxTemplates.Load4(type * 16);
}

// The source of item: its bucket (6: the reeds) and index; its render-space base.
bool sourceOf(uint id, out uint bucket, out uint index, out float3 base)
{
    uint at = id;
    for (uint b = 0; b < 6; b++)
    {
        uint cap = bucketCap(b);
        if (at < cap)
        {
            bucket = b;
            index = at;
            base = t_records[(bucketOffset(b) + at) * 4].xyz;
            return at < min(t_bucketCounts[b], cap);
        }
        at -= cap;
    }
    bucket = 6;
    index = at;
    base = 0;
    // (the dispatch's last threads lie past the reeds' buffer: read only the reeds near the camera)
    if (at >= rp.counts.y)
    {
        return false;
    }
    base = t_reeds[at * 2].xyz + float3(0, 0, gg.reeds.x);
    return true;
}

[numthreads(64, 1, 1)]
void rtx_grass_bin_cs(uint id : SV_DispatchThreadID)
{
    uint bucket;
    uint index;
    float3 base;
    if (!sourceOf(id, bucket, index, base))
    {
        return;
    }
    float2 d = base.xz - gg.cam.xz;
    float radius = rp.reach.x * 0.001;
    if (rp.reach.x == 0 || dot(d, d) > radius * radius)
    {
        return;
    }
    int2 cell = int2(floor(d / (rp.reach.y * 0.001))) + int(RTX_GRASS_TILE_SIDE / 2);
    if (any(cell < 0) || any(cell >= int(RTX_GRASS_TILE_SIDE)))
    {
        return;
    }
    uint tile = uint(cell.y) * RTX_GRASS_TILE_SIDE + uint(cell.x);
    uint first;
    uint count;
    if (bucket == 6)
    {
        first = RTX_REED_TYPE;
        count = 1;
    }
    else
    {
        bucketTypes(bucket, first, count);
    }
    uint clusters = 0;
    uint vertices = 0;
    for (uint k = 0; k < count; k++)
    {
        uint4 info = typeInfo(first + k);
        clusters += info.y;
        vertices += info.z;
    }
    uint item;
    uint cluster0;
    uint vertex0;
    u_rtxState.InterlockedAdd(0, 1, item);
    u_rtxState.InterlockedAdd(4, clusters, cluster0);
    u_rtxState.InterlockedAdd(8, vertices, vertex0);
    if (item >= rp.limits.x || cluster0 + clusters > rp.counts.z || vertex0 + vertices > rp.counts.w)
    {
        uint ignored;
        u_rtxState.InterlockedAdd(12, 1, ignored);
        if (item < rp.limits.x)
        {
            // (an item slot no clump fills)
            u_rtxItems.Store4(item * 16, uint4(0xFFFFFFFF, 0, 0, 0));
        }
        return;
    }
    uint ignored2;
    u_rtxState.InterlockedAdd(RTX_STATE_TILES + tile * 4, clusters, ignored2);
    u_rtxItems.Store4(item * 16, uint4(bucket << 24 | index, tile, vertex0, 0));
}

[numthreads(1, 1, 1)]
void rtx_grass_scan_cs()
{
    uint start = 0;
    uint nonEmpty = 0;
    for (uint tile = 0; tile < RTX_GRASS_TILES; tile++)
    {
        uint n = u_rtxState.Load(RTX_STATE_TILES + tile * 4);
        u_rtxState.Store(RTX_STATE_FIRST + tile * 4, start);
        if (n > 0)
        {
            // the tile's cluster BLAS: its CLASes' count, their addresses' stride and array (its range's)
            uint offset = start * 8;
            uint lo = rp.limits.y + offset;
            uint hi = rp.limits.z + (lo < rp.limits.y ? 1 : 0);
            u_rtxBlasArgs.Store4(nonEmpty * 16, uint4(n, 8, lo, hi));
            u_rtxState.Store(RTX_STATE_NONEMPTY + nonEmpty * 4, tile);
            nonEmpty++;
        }
        start += n;
    }
    u_rtxState.Store(16, nonEmpty);
    u_rtxState.Store(20, start);
    u_rtxInstantiateCount.Store(0, start);
    u_rtxBlasCount.Store(0, nonEmpty);
}

// A grass vertex's position for the rays: swayed as grass_vs sways it, its ribbon turned to the sun (L) at its own
// width (no pixel's widening).
float3 rtxGrassVertex(float3 position, float3 tangent, float4 blade, uint material, float4 A, float4 Bi, float4 D, float3 L)
{
    float rnd = Bi.x;
    float t = blade.y;
    float part = blade.z;
    float bladeRnd = frac(blade.w * 7.13 + rnd * 3.7);
    float cs;
    float sn;
    float wave;
    float gust;
    float3 world = grassSwayedPosition(position, t, bladeRnd, material, A, rnd, D, cs, sn, wave, gust);
    bool isHead = part == 2;
    float3 along = turnBy(tangent, cs, sn) + float3(0, 1e-4, 0);
    float3 sideRaw = cross(normalize(along), L);
    float3 side = sideRaw / max(length(sideRaw), 0.05);
    float sign_ = blade.x > 0 ? 1.0 : blade.x < 0 ? -1.0 : 0.0;
    float halfWidth = abs(blade.x);
    float own3 = frac(bladeRnd * 23.7) * 6.2832;
    float3 o3 = float3(cos(own3), 0, sin(own3));
    float3 cardSide = normalize(lerp(side, o3 * (dot(o3, side) < 0 ? -1.0 : 1.0), 0.55));
    float3 ribbonOffset = (part == 3 ? cardSide : side) * sign_ * halfWidth;
    float3 facing = normalize(L + float3(0, 1.25, 0));
    float3 hx = normalize(cross(float3(0, 1, 0), facing) + float3(1e-4, 0, 0));
    float3 hy = cross(facing, hx);
    float3 headOffset = hx * tangent.x + hy * tangent.y;
    return world + (isHead ? headOffset : ribbonOffset);
}

// A reed vertex's for the rays: swayed as reed_vs sways it, its blade turned to the sun.
float3 rtxReedVertex(float3 position, float4 blade, float4 a, float4 b, float3 L)
{
    float t;
    float3 world3 = reedSwayedPosition(position, blade, a, b, t);
    float3 sideRaw = cross(float3(0, 1, 0), L);
    float3 side = sideRaw / max(length(sideRaw), 0.05);
    float sign_ = blade.x > 0 ? 1.0 : blade.x < 0 ? -1.0 : 0.0;
    return world3 + side * sign_ * abs(blade.x) + float3(0, 0, gg.reeds.x);
}

[numthreads(64, 1, 1)]
void rtx_grass_write_cs(uint id : SV_DispatchThreadID)
{
    if (id >= min(u_rtxState.Load(0), rp.limits.x))
    {
        return;
    }
    uint4 item = u_rtxItems.Load4(id * 16);
    if (item.x == 0xFFFFFFFF)
    {
        return;
    }
    uint bucket = item.x >> 24;
    uint index = item.x & 0xFFFFFF;
    uint tile = item.y;
    uint vertex = item.z;
    float3 L = normalize(g.sunDir.xyz);
    float4 A = 0;
    float4 Bi = 0;
    float4 D = 0;
    float4 ra = 0;
    float4 rb = 0;
    uint first;
    uint count;
    if (bucket == 6)
    {
        ra = t_reeds[index * 2];
        rb = t_reeds[index * 2 + 1];
        first = RTX_REED_TYPE;
        count = 1;
    }
    else
    {
        uint at = (bucketOffset(bucket) + index) * 4;
        A = t_records[at];
        Bi = t_records[at + 1];
        D = t_records[at + 3];
        bucketTypes(bucket, first, count);
    }
    uint tileFirst = u_rtxState.Load(RTX_STATE_FIRST + tile * 4);
    for (uint k = 0; k < count; k++)
    {
        uint type = first + k;
        uint4 info = typeInfo(type);
        for (uint c = 0; c < info.y; c++)
        {
            uint cluster = info.x + c;
            uint2 tc = t_rtxTemplates.Load2((9 + cluster) * 16);
            uint local;
            u_rtxState.InterlockedAdd(RTX_STATE_CURSORS + tile * 4, 1, local);
            uint arg = tileFirst + local;
            // D3D12_RTAS_OPERATION_INSTANTIATE_CLUSTER_TEMPLATES_ARGS / VkClusterAccelerationStructureInstantiateClusterInfoNV
            // (offsets 0: their first two words' order differs, both 0 here)
            uint offset = vertex * 12;
            uint lo = rp.limits.w + offset;
            uint hi = rp.more.x + (lo < rp.limits.w ? 1 : 0);
            u_rtxInstantiate.Store4(arg * 32, uint4(0, 0, t_rtxTemplateAddresses.Load2(cluster * 8)));
            u_rtxInstantiate.Store4(arg * 32 + 16, uint4(lo, hi, 12, 0));
            for (uint j = 0; j < tc.y; j++)
            {
                uint src = (tc.x + j) * 40;
                float3 position = asfloat(t_rtxTemplateVertices.Load3(src));
                float3 tangent = asfloat(t_rtxTemplateVertices.Load3(src + 12));
                float4 blade = asfloat(t_rtxTemplateVertices.Load4(src + 24));
                float3 world = bucket == 6 ? rtxReedVertex(position, blade, ra, rb, L)
                    : rtxGrassVertex(position, tangent, blade, typeMaterial(type), A, Bi, D, L);
                u_rtxVertices.Store3((vertex + j) * 12, asuint(world));
            }
            vertex += tc.y;
        }
    }
}

[numthreads(64, 1, 1)]
void rtx_grass_instances_cs(uint slot : SV_DispatchThreadID)
{
    if (slot >= RTX_GRASS_TILES)
    {
        return;
    }
    uint at = (rp.counts.x + slot) * 64;
    if (slot < u_rtxState.Load(16))
    {
        uint tile = u_rtxState.Load(RTX_STATE_NONEMPTY + slot * 4);
        uint2 address = t_rtxBlasAddresses.Load2(slot * 8);
        // render space already: the identity
        u_rtxInstances.Store4(at, asuint(float4(1, 0, 0, 0)));
        u_rtxInstances.Store4(at + 16, asuint(float4(0, 1, 0, 0)));
        u_rtxInstances.Store4(at + 32, asuint(float4(0, 0, 1, 0)));
        u_rtxInstances.Store4(at + 48, uint4((RTX_ID_GRASS | tile) | RTX_MASK_GRASS << 24, RTX_GRASS_NO_CULL << 24, address.x, address.y));
    }
    else
    {
        u_rtxInstances.Store4(at, uint4(0, 0, 0, 0));
        u_rtxInstances.Store4(at + 16, uint4(0, 0, 0, 0));
        u_rtxInstances.Store4(at + 32, uint4(0, 0, 0, 0));
        u_rtxInstances.Store4(at + 48, uint4(0, 0, 0, 0));
    }
}

#endif

#endif

// -rtx: the entries that write DLSS Ray Reconstruction's guides too (golden_line_guides.hlsli)
#if GL_RTX
GL_RTX_ENTRIES(grass, GrassVaryings)
GL_RTXP_ENTRIES(grass, GrassVaryings)
GL_RTX_ENTRIES(grass_alpha, GrassVaryings)
GL_RTXP_ENTRIES(grass_alpha, GrassVaryings)
GL_RTX_ENTRIES(reed, ReedVaryings)
GL_RTXP_ENTRIES(reed, ReedVaryings)
#endif
