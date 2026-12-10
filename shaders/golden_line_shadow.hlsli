// The Golden Line's sun shadows: render/lighting.js's four cascades (three.js's CSMShadowNode with its fade
// between cascades) filtered as three's PCFShadowMap filters them (five hardware-compared taps on a Vogel
// disk, turned per pixel by interleaved gradient noise). golden-line (MIT); three.js r187 (MIT).
// Bound in register space 1 by every pipeline that receives shadows (golden_line_shadows.ts).

#ifndef GOLDEN_LINE_SHADOW_HLSLI
#define GOLDEN_LINE_SHADOW_HLSLI

struct ShadowConstants
{
    float4x4 worldToShadow[4];  // render space to the cascade's clip space (x, y in -1..1; z the depth, 0..1)
    float4 cascades[4];         // the cascade's span of the view's linear depth (from, to), its bias, its radius (texels)
    float4 eye;                 // the view's eye (render space); w: its near plane
    float4 forward;             // the view's forward; w: the shadows' far end (min(maxFar, camera far))
    float4 params;              // x: 1 when shadows are cast; y: the map's size in texels
};

// (D3D11 has no register spaces: there the shadows take registers of their own, which this example's
// binding sets don't fill: it doesn't run on D3D11.)
#ifdef TARGET_D3D11
#define SHADOW_CB register(b12)
#define SHADOW_SAMPLER register(s12)
#define SHADOW_SRV0 register(t60)
#define SHADOW_SRV1 register(t61)
#define SHADOW_SRV2 register(t62)
#define SHADOW_SRV3 register(t63)
#else
#define SHADOW_CB register(b0, space1)
#define SHADOW_SAMPLER register(s0, space1)
#define SHADOW_SRV0 register(t0, space1)
#define SHADOW_SRV1 register(t1, space1)
#define SHADOW_SRV2 register(t2, space1)
#define SHADOW_SRV3 register(t3, space1)
#endif

cbuffer c_Shadow : SHADOW_CB
{
    ShadowConstants sh;
};

Texture2D<float> t_shadow0 : SHADOW_SRV0;
Texture2D<float> t_shadow1 : SHADOW_SRV1;
Texture2D<float> t_shadow2 : SHADOW_SRV2;
Texture2D<float> t_shadow3 : SHADOW_SRV3;
SamplerComparisonState s_shadow : SHADOW_SAMPLER;

// -rtx (GL_RTX=1 permutations; not the original's): the sun's shadows ray traced from the terrain, the train, the
// trees and the grass near the camera in the scene's TLAS (examples/golden_line/golden_line_rtx.ts,
// golden_line_rtxtrees.ts, golden_line_rtxgrass.ts), by inline ray queries; the cascades keep the casters not in it.
// The trees' leaves are cut out by their opacity micromaps, and the micro-triangles those leave unknown by the
// foliage's alpha; the grass' blades by its atlas' alpha. D3D11 has no ray tracing (-rtx throws there).

// -rtx's portable path splits the rays' signals from the rest (golden_line_guides.hlsli's <base>_rtxp_ps runs a
// material four times): gl_sunPass 0 is the whole material (the rays' shadow in it), 1 the sun unshadowed by the rays
// (its shadow ray traced once, its distance in gl_sunHitT, for the composite and NRD's SIGMA), 2 no sun, 3 no sun and
// no lighting rays' light (rtxAmbient: neither the sky they see nor the bounce), 4 nor the reflection rays' light
// (rtxReflect). Every ray is traced in pass 1 and its result reused in the later passes (gl_rayCache, by the order of
// the calls): the passes differ in the signals alone, and only the first traces.
static int gl_sunPass = 0;
// the sun ray's hit distance (pass 1), RTX_SUN_MISS where it reached the sun or wasn't traced
#define RTX_SUN_MISS 65504.0
static float gl_sunHitT = RTX_SUN_MISS;
// the last lighting and reflection rays' hit distances (pass 1), RTX_SUN_MISS where none was traced or it missed
static float gl_diffHitT = RTX_SUN_MISS;
static float gl_specHitT = RTX_SUN_MISS;
#define GL_RAY_CACHE 4
static int gl_rayCall = 0;
static float4 gl_rayCache[GL_RAY_CACHE];

// A ray function's slot in the cache this call (the passes call them in the same order).
int glRaySlot()
{
    int slot = gl_rayCall;
    gl_rayCall++;
    return slot;
}

#if GL_RTX && !defined(TARGET_D3D11)
#define GL_RTX_SHADOWS 1
struct RtxShadowConstants
{
    float4 rtx;     // x: 1 when the shadows are ray traced; y: the sun's angular radius (radians); z: the rays' tMin (m)
    float4 sun;     // xyz: the unit direction toward the sun; w: the frame's index (the jitter's seed)
    float4 leafFirst[3]; // per tree prototype (10) its leaves' first index in t_rtxTreeIndices
    float4 light;   // the lighting rays (golden_line_rtxlight.hlsli): x 1 when on; y their reach, z their tMin (m);
                    // w 1 to show their sky visibility (-rtxView 4)
    float4 budget;  // x: the roughest paint the reflection rays reflect from (-rtxReflectRoughness; rougher keeps the
                    // raster's environment terms)
};
cbuffer c_RtxShadow : register(b1, space1)
{
    RtxShadowConstants rsh;
};
RaytracingAccelerationStructure t_rtxScene : register(t4, space1);
// the trees' meshes (all the prototypes'; 32-bit indices, two floats of texture coordinates a vertex) and the foliage
ByteAddressBuffer t_rtxTreeIndices : register(t5, space1);
ByteAddressBuffer t_rtxTreeTexCoords : register(t6, space1);
Texture2D t_rtxFoliage : register(t7, space1);
SamplerState s_rtxFoliage : register(s1, space1);
// the grass' templates (golden_line_rtxgrass.ts): its table (uint4 entries; per template cluster from entry 9: first
// vertex, vertices, first UV, triangles), its triangles' corners' UVs (float2 each) and the clumps' atlas
ByteAddressBuffer t_rtxGrassTemplates : register(t8, space1);
ByteAddressBuffer t_rtxGrassUVs : register(t9, space1);
Texture2D t_rtxGrassAtlas : register(t10, space1);

// golden_line_rtx.ts's instance masks: what a shadow ray may hit (every receiver but the impostor trees: all of it)
#define RTX_MASK_TERRAIN 1
#define RTX_MASK_TRAIN 2
#define RTX_MASK_TREES 4
#define RTX_MASK_GRASS 8
#define RTX_MASK_ALL 15
// (the structures: only the reflection rays hit them, golden_line_rtxhit.hlsli's RTX_MASK_REFLECT)
#define RTX_MASK_STRUCTURES 16
// (the trees past the shadow rays' reach, out to the raster's: golden_line_trees.hlsl's band; the reflection and the
// lighting rays', not RTX_MASK_ALL: the shadows stay as the cascades' reach left them)
#define RTX_MASK_TREES_FAR 32
// golden_line_rtx.ts's instance ID kinds: the ID's bits from RTX_ID_KIND_SHIFT on (the payload below them)
#define RTX_ID_KIND_SHIFT 20
#define RTX_KIND_SOLID 0
#define RTX_KIND_TREE 1
#define RTX_KIND_GRASS 2
#define RTX_KIND_TRAIN 3
#define RTX_KIND_STRUCTURE 4
// the rays from the trees' own leaves and bark start this far out (m): the crown sways in the raster, not in the TLAS
static const float RTX_TREE_TMIN = 0.35;
// leaf_ps's cut
static const float RTX_LEAF_CUT = 0.45;
// the rays from the grass' own blades start this far out (m: a blade's sway between the raster's facing and the rays')
static const float RTX_GRASS_TMIN = 0.08;
// grass_alpha_ps's and reed_ps's cut (sharpAlpha's half way)
static const float RTX_GRASS_CUT = 0.4;

uint rtxHash(uint x)
{
    x ^= x >> 16;
    x *= 0x7feb352dU;
    x ^= x >> 15;
    x *= 0x846ca68bU;
    x ^= x >> 16;
    return x;
}

// Whether a tree's candidate leaf triangle (one its opacity micromap left unknown) is solid where the ray crosses it:
// the foliage's alpha at its texture coordinates.
bool rtxTreeLeafSolid(uint instanceID, uint primitive, float2 barycentrics)
{
    uint proto = instanceID & 15;
    uint first = (uint)rsh.leafFirst[proto >> 2][proto & 3] + primitive * 3;
    uint3 v = t_rtxTreeIndices.Load3(first * 4);
    float2 uv0 = asfloat(t_rtxTreeTexCoords.Load2(v.x * 8));
    float2 uv1 = asfloat(t_rtxTreeTexCoords.Load2(v.y * 8));
    float2 uv2 = asfloat(t_rtxTreeTexCoords.Load2(v.z * 8));
    float2 uv = uv0 * (1 - barycentrics.x - barycentrics.y) + uv1 * barycentrics.x + uv2 * barycentrics.y;
    return t_rtxFoliage.SampleLevel(s_rtxFoliage, uv, 0).a >= RTX_LEAF_CUT;
}

// Whether a grass candidate triangle (of an instantiated template cluster: its geometry index the template's) is
// solid where the ray crosses it: the atlas' alpha at its UVs.
bool rtxGrassSolid(uint geometry, uint primitive, float2 barycentrics)
{
    uint firstUV = t_rtxGrassTemplates.Load4((9 + geometry) * 16).z;
    uint at = (firstUV + primitive * 3) * 8;
    float2 uv0 = asfloat(t_rtxGrassUVs.Load2(at));
    float2 uv1 = asfloat(t_rtxGrassUVs.Load2(at + 8));
    float2 uv2 = asfloat(t_rtxGrassUVs.Load2(at + 16));
    float2 uv = uv0 * (1 - barycentrics.x - barycentrics.y) + uv1 * barycentrics.x + uv2 * barycentrics.y;
    return t_rtxGrassAtlas.SampleLevel(s_rtxFoliage, uv, 0).a >= RTX_GRASS_CUT;
}

// Whether a non-opaque candidate hit is solid, by its instance's kind: a tree's leaf where the foliage's alpha reaches
// leaf_ps's cut, a grass blade where the atlas' reaches the grass' cut; anything else is.
bool rtxCandidateSolid(uint instanceID, uint geometry, uint primitive, float2 barycentrics)
{
    uint kind = instanceID >> RTX_ID_KIND_SHIFT;
    if (kind == RTX_KIND_TREE)
    {
        return rtxTreeLeafSolid(instanceID, primitive, barycentrics);
    }
    if (kind == RTX_KIND_GRASS)
    {
        return rtxGrassSolid(geometry, primitive, barycentrics);
    }
    return true;
}

// The distance to what of `mask` (RTX_MASK_*) is in the way of the sun (a disc of rsh.rtx.y radians, sampled once per
// pixel and frame) from `world`, from tMin on; RTX_SUN_MISS where nothing is.
float rtxSunHitDistance(float3 world, float2 pixel, uint mask, float tMin)
{
    float3 L = normalize(rsh.sun.xyz);
    uint seed = rtxHash(uint(pixel.x) + uint(pixel.y) * 4099U + uint(rsh.sun.w) * 6151U);
    float u = (seed & 0xFFFF) / 65536.0;
    float v = (seed >> 16) / 65536.0;
    float3 t = normalize(abs(L.y) < 0.99 ? cross(L, float3(0, 1, 0)) : cross(L, float3(1, 0, 0)));
    float3 b = cross(L, t);
    float r = sqrt(u) * rsh.rtx.y;
    float phi = v * 6.28318530718;
    RayDesc ray;
    ray.Origin = world;
    ray.Direction = normalize(L + (t * cos(phi) + b * sin(phi)) * r);
    ray.TMin = tMin;
    ray.TMax = 2000.0;
    // (D3D12's ray queries resolve the micromaps only when asked: shader model 6.9; Vulkan's always do)
#ifdef SPIRV
    RayQuery<RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES> q;
#else
    RayQuery<RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES, RAYQUERY_FLAG_ALLOW_OPACITY_MICROMAPS> q;
#endif
    q.TraceRayInline(t_rtxScene, RAY_FLAG_NONE, mask, ray);
    while (q.Proceed())
    {
        if (q.CandidateType() == CANDIDATE_NON_OPAQUE_TRIANGLE
            && rtxCandidateSolid(q.CandidateInstanceID(), q.CandidateGeometryIndex(), q.CandidatePrimitiveIndex(),
                q.CandidateTriangleBarycentrics()))
        {
            q.CommitNonOpaqueTriangleHit();
        }
    }
    return q.CommittedStatus() == COMMITTED_TRIANGLE_HIT ? q.CommittedRayT() : RTX_SUN_MISS;
}

// 1 where the sun is in sight of `world`, 0 where something of `mask` is in the way from tMin on.
float rtxSunVisibility(float3 world, float2 pixel, uint mask, float tMin)
{
    return rtxSunHitDistance(world, pixel, mask, tMin) < RTX_SUN_MISS ? 0.0 : 1.0;
}
#endif

float shadowCompare(int i, float2 uv, float z)
{
    // (bilinear compares, clamped: three's PCF depth texture filters linearly)
    if (i == 0)
    {
        return t_shadow0.SampleCmpLevelZero(s_shadow, uv, z);
    }
    if (i == 1)
    {
        return t_shadow1.SampleCmpLevelZero(s_shadow, uv, z);
    }
    if (i == 2)
    {
        return t_shadow2.SampleCmpLevelZero(s_shadow, uv, z);
    }
    return t_shadow3.SampleCmpLevelZero(s_shadow, uv, z);
}

// ShadowFilterNode.js's PCFShadowFilter for cascade i, 1 outside its map (ShadowNode's frustum test).
float cascadeShadow(int i, float3 world, float2 pixel)
{
    float4 p = mul(sh.worldToShadow[i], float4(world, 1));
    float3 coord = float3(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5, p.z + sh.cascades[i].z);
    if (!(coord.x >= 0 && coord.x <= 1 && coord.y >= 0 && coord.y <= 1 && coord.z <= 1))
    {
        return 1;
    }
    float phi = frac(52.9829189 * frac(dot(pixel, float2(0.06711056, 0.00583715)))) * 6.28318530718;
    float radius = sh.cascades[i].w / sh.params.y;
    float sum = 0;
    [unroll]
    for (int k = 0; k < 5; k++)
    {
        float r = sqrt((k + 0.5) / 5.0);
        float theta = k * 2.399963229728653 + phi;
        sum += shadowCompare(i, coord.xy + float2(cos(theta), sin(theta)) * (r * radius), coord.z);
    }
    return sum / 5.0;
}

// The cascades' part of sunShadow: CSMShadowNode's fade between cascades, 1 beyond the last.
float cascadesShadow(float3 world, float2 pixel)
{
    if (sh.params.x < 0.5)
    {
        return 1;
    }
    float near = sh.eye.w;
    float linearDepth = (dot(world - sh.eye.xyz, sh.forward.xyz) - near) / (sh.forward.w - near);
    float ret = 1;
    [unroll]
    for (int i = 0; i < 4; i++)
    {
        float2 cascade = sh.cascades[i].xy;
        float center = (cascade.x + cascade.y) / 2.0;
        float closestEdge = linearDepth < center ? cascade.x : cascade.y;
        float margin = 0.25 * closestEdge * closestEdge;
        float csmX = cascade.x - margin / 2.0;
        float csmY = i == 3 ? cascade.y : cascade.y + margin / 2.0;
        if (linearDepth >= csmX && linearDepth <= csmY)
        {
            float dist = min(linearDepth - csmX, csmY - linearDepth);
            float ratio = saturate(dist / margin);
            if (i == 0)
            {
                // no fade at the nearest edge
                ratio = linearDepth > center ? ratio : 1;
            }
            ret -= (1 - cascadeShadow(i, world, pixel)) * ratio;
        }
    }
    return ret;
}

#if GL_RTX_SHADOWS
// Same as sunShadow, the rays hitting only `mask` (RTX_MASK_*) from tMin on (the trees' own surfaces).
float sunShadowRays(float3 world, float2 pixel, uint mask, float tMin)
{
    // (the split's passes: 2 on no sun; 1 the cascades alone, the ray's distance kept for the composite)
    if (gl_sunPass >= 2)
    {
        return 0;
    }
    float ret = cascadesShadow(world, pixel);
    if (rsh.rtx.x > 0.5 && ret > 0)
    {
        if (gl_sunPass == 1)
        {
            gl_sunHitT = rtxSunHitDistance(world, pixel, mask, tMin);
        }
        else
        {
            ret *= rtxSunVisibility(world, pixel, mask, tMin);
        }
    }
    return ret;
}
#endif

// How much of the sun reaches `world` (render space; a material's received-shadow position), as the view
// at `pixel` (SV_Position.xy) sees it: the cascades, and with -rtx the rays to the sun.
float sunShadow(float3 world, float2 pixel)
{
#if GL_RTX_SHADOWS
    return sunShadowRays(world, pixel, RTX_MASK_ALL, rsh.rtx.z);
#else
    return cascadesShadow(world, pixel);
#endif
}

#endif
