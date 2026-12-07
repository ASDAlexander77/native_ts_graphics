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

// -rtx (GL_RTX=1 permutations; not the original's): the sun's shadows ray traced from the terrain and the train in
// the scene's TLAS (examples/golden_line/golden_line_rtx.ts), by inline ray queries; the cascades keep the casters
// not in it. D3D11 has no ray tracing (-rtx throws there).
#if GL_RTX && !defined(TARGET_D3D11)
#define GL_RTX_SHADOWS 1
struct RtxShadowConstants
{
    float4 rtx;     // x: 1 when the shadows are ray traced; y: the sun's angular radius (radians); z: the rays' tMin (m)
    float4 sun;     // xyz: the unit direction toward the sun; w: the frame's index (the jitter's seed)
};
cbuffer c_RtxShadow : register(b1, space1)
{
    RtxShadowConstants rsh;
};
RaytracingAccelerationStructure t_rtxScene : register(t4, space1);

// golden_line_rtx.ts's instance masks: what a shadow ray may hit
#define RTX_MASK_TERRAIN 1
#define RTX_MASK_TRAIN 2

uint rtxHash(uint x)
{
    x ^= x >> 16;
    x *= 0x7feb352dU;
    x ^= x >> 15;
    x *= 0x846ca68bU;
    x ^= x >> 16;
    return x;
}

// 1 where the sun (a disc of rsh.rtx.y radians, sampled once per pixel and frame) is in sight of `world`, 0 where
// the terrain or the train is in the way.
float rtxSunVisibility(float3 world, float2 pixel)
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
    ray.TMin = rsh.rtx.z;
    ray.TMax = 2000.0;
    RayQuery<RAY_FLAG_ACCEPT_FIRST_HIT_AND_END_SEARCH | RAY_FLAG_CULL_NON_OPAQUE | RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES> q;
    q.TraceRayInline(t_rtxScene, RAY_FLAG_NONE, RTX_MASK_TERRAIN | RTX_MASK_TRAIN, ray);
    q.Proceed();
    return q.CommittedStatus() == COMMITTED_TRIANGLE_HIT ? 0.0 : 1.0;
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

// How much of the sun reaches `world` (render space; a material's received-shadow position), as the view
// at `pixel` (SV_Position.xy) sees it: the cascades, and with -rtx the rays to the sun.
float sunShadow(float3 world, float2 pixel)
{
    float ret = cascadesShadow(world, pixel);
#if GL_RTX_SHADOWS
    if (rsh.rtx.x > 0.5 && ret > 0)
    {
        ret *= rtxSunVisibility(world, pixel);
    }
#endif
    return ret;
}

#endif
