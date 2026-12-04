// The Golden Line's ground and sky: a port of golden-line's three.js node materials
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)):
// src/render/terrain-material.js (the ground's albedo, normal and low-sun lighting),
// src/render/groundlight.js (SunlitGroundModel), src/render/atmosphere.js (sky, clouds, aerial
// perspective), src/render/ridges.js (the far ridges painted into the sky), with the lighting of
// three.js r187's MeshStandardNodeMaterial (src/nodes/functions/PhysicalLightingModel.js,
// BSDF/*.js, lighting/HemisphereLightNode.js, EnvironmentNode.js; MIT License, Copyright (c)
// 2010-2025 three.js authors) and its ACES Filmic tone mapping (display/ToneMappingFunctions.js).
//
// Differences from the original: the environment light is the sky's L2 spherical harmonics
// (env_cs) instead of a PMREM cube map; the DFG term is an analytic fit instead of three's 16 x 16
// LUT; no cascaded shadow maps (the baked hill shadows are kept), no bloom, no MSAA.
//
// Positions are in the floating-origin world: true world x and y, z less the origin's z (a multiple
// of 1024 m, which every world-space noise tile divides).

#include <donut/shaders/binding_helpers.hlsli>

#pragma pack_matrix(row_major)

static const float PI = 3.141592653589793;

struct Globals
{
    float4x4 worldToClip;
    float4 cameraPos;        // xyz; w: time (seconds)
    float4 cameraRight;      // xyz * tan(horizontal half fov)
    float4 cameraUp;         // xyz * tan(vertical half fov)
    float4 cameraForward;    // xyz; w: one pixel's width in radians (the ridges' soft edge)
    float4 sunDir;           // true direction toward the sun; w: tan(true elevation)
    float4 lightDir;         // direction of the key light (never below 1.8 degrees); w: sunVisible
    float4 sunColor;         // linear; w: intensity
    float4 zenith;
    float4 mid;
    float4 horizonSun;
    float4 horizonAway;
    float4 glow;             // w: glowStrength
    float4 fogSun;           // w: fogDensity
    float4 fogAway;          // w: valleyDensity
    float4 valley;           // valleyBase, valleyFalloff, hazeScale, cloudAmount
    float4 cloudLit;         // w: stars
    float4 cloudShade;       // w: groundFill
    float4 cloudShift;       // xy
    float4 groundBounce;
    float4 bounce;           // w: the environment's intensity
    float4 hemiSky;          // color * intensity
    float4 hemiGround;       // color * intensity
    float4 ridgeShift01;     // layers 0 and 1
    float4 ridgeShift23;     // layers 2 and 3
    float4 tone;             // exposure, width, height
};

cbuffer c_Globals : register(b0)
{
    Globals g;
};

struct DrawConstants
{
    float4 offset;           // added to the chunk's positions (its z relative to the origin)
};

DECLARE_PUSH_CONSTANTS(DrawConstants, draw, 1, 0);

Texture2D t_noise : register(t0);
Texture2D t_normal : register(t1);
StructuredBuffer<float4> t_sh : register(t2);
SamplerState s_wrap : register(s0);

// GLSL's smoothstep, which also falls when e0 > e1.
float sstep(float e0, float e1, float x)
{
    float t = saturate((x - e0) / (e1 - e0));
    return t * t * (3.0 - 2.0 * t);
}

float4 N(float2 uv) { return t_noise.Sample(s_wrap, uv); }

static const float SUN_AZIMUTH = 38.0 * PI / 180.0;
static const float2 SUN_FLAT = float2(0.6156614753256583, 0.7880107536067219);   // sin, cos of SUN_AZIMUTH

// ---------------------------------------------------------------------------------------------
// The atmosphere (atmosphere.js)

// Colour of the air looking along rd: what distant things fade into.
float3 hazeColor(float3 rd)
{
    float2 flat = normalize(rd.xz + float2(1e-5, 0));
    float toward = max(dot(flat, SUN_FLAT), 0);
    float side = pow(toward, 3);
    float3 base = lerp(g.fogAway.rgb, g.fogSun.rgb, side);
    float mu = max(dot(rd, g.sunDir.xyz), 0);
    base += g.glow.rgb * (pow(mu, 7) * 0.2 + pow(mu, 48) * 0.45) * g.glow.w;
    return base;
}

// Optical depth of the valley mist integrated analytically along the view ray.
float valleyDepth(float3 ro, float3 rd, float dist)
{
    float k = g.valley.y;
    float x = max(k * rd.y * dist, -40.0);
    bool flat = abs(x) < 1e-3;
    float safeX = flat ? 1.0 : x;
    float factor = flat ? 1.0 - x * 0.5 : (1.0 - exp(-safeX)) / safeX;
    float atEye = exp(min(-k * (ro.y - g.valley.x), 2.2));
    return g.fogAway.w * atEye * dist * factor;
}

// three's fog: the lit colour seen through the air to a world point.
float3 applyFog(float3 color, float3 world)
{
    float3 v = world - g.cameraPos.xyz;
    float dist = length(v);
    float3 rd = v / max(dist, 1e-4);
    float air = max(dist - 35, 0);
    float depth = g.fogSun.w * air + valleyDepth(g.cameraPos.xyz, rd, dist) * sstep(20, 220, dist);
    float3 T = exp(-float3(0.9, 1.0, 1.16) * (depth * g.valley.z));
    return color * T + hazeColor(rd) * (1 - T);
}

float cloudDensity(float2 p, float level)
{
    float a = t_noise.SampleLevel(s_wrap, p, level).r;
    float b = t_noise.SampleLevel(s_wrap, p * 3.17 + float2(0.31, 0.77), level).g;
    float c = t_noise.SampleLevel(s_wrap, p * 9.3, level).b;
    return a * 0.68 + b * 0.24 + c * 0.08;
}

// The cloud textures' level of detail: from the derivatives in a pixel shader, fixed in compute.
#ifdef SKY_IN_COMPUTE
#define SKY_SAMPLE(uv) t_noise.SampleLevel(s_wrap, uv, 2.0)
float cloudDensityAuto(float2 p) { return cloudDensity(p, 2.0); }
#else
#define SKY_SAMPLE(uv) t_noise.Sample(s_wrap, uv)
float cloudDensityAuto(float2 p)
{
    float a = t_noise.Sample(s_wrap, p).r;
    float b = t_noise.Sample(s_wrap, p * 3.17 + float2(0.31, 0.77)).g;
    float c = t_noise.Sample(s_wrap, p * 9.3).b;
    return a * 0.68 + b * 0.24 + c * 0.08;
}
#endif

// ---------------------------------------------------------------------------------------------
// The far ridges (ridges.js)

struct RidgeLayer
{
    float ring;
    float base;
    float rise;
    float air;
    float woods;
};

static const RidgeLayer RIDGES[4] = {
    { 0.52, 0.040, 0.038, 0.31, 0.0030 },
    { 0.60, 0.056, 0.046, 0.53, 0.0017 },
    { 0.46, 0.071, 0.056, 0.72, 0.0 },
    { 0.40, 0.084, 0.068, 0.86, 0.0 },
};

// No crest, with its woods, reaches this elevation.
static const float RIDGE_HIGHEST = 0.152 + 0.004;

float2 ridgeShift(int i)
{
    return i == 0 ? g.ridgeShift01.xy : i == 1 ? g.ridgeShift01.zw : i == 2 ? g.ridgeShift23.xy : g.ridgeShift23.zw;
}

float3 paintRidges(float3 rd, float3 sky, float pixel)
{
    float2 flat = normalize(rd.xz + float2(1e-5, 0));
    float toward = dot(flat, SUN_FLAT);
    float nearSun = pow(max(toward, 0.0), 5);
    float3 air = hazeColor(rd);
    float mu = max(dot(rd, g.sunDir.xyz), 0);
    float el = rd.y;
    // Dark wooded hill colour before the air gets to it.
    float3 land = g.groundBounce.rgb * 0.42 + g.fogAway.rgb * 0.07;
    float3 colour = sky;
    if (el < RIDGE_HIGHEST)
    {
        [unroll]
        for (int i = 3; i >= 0; i--)
        {
            RidgeLayer layer = RIDGES[i];
            float2 p = flat * layer.ring + ridgeShift(i);
            float4 s = t_noise.SampleLevel(s_wrap, p, i < 2 ? 1.0 : 1.4);
            float broad = sstep(0.22, 0.8, s.r);
            float peaks = 1 - abs(s.g * 2 - 1);
            float shape = broad * 0.78 + peaks * peaks * 0.22;
            // The ranges step down into a saddle under the sun, so the glow pours through the gap.
            float saddle = 1 - exp((toward - 1) * 16) * 0.46;
            float height = (shape * layer.rise + layer.base) * saddle;
            float serrated = height;
            if (layer.woods > 0)
            {
                serrated = height + (t_noise.SampleLevel(s_wrap, p * 7, 0.6).b - 0.45) * (layer.woods * 2.2)
                    * (sstep(0.34, 0.62, s.g) * 0.75 + 0.25);
            }
            float under = height - el;
            float cover = sstep(-pixel, pixel, serrated - el);
            float amount = layer.air + nearSun * ((1 - layer.air) * 0.42);
            float3 ground = land;
            if (i < 2)
            {
                ground = land * ((t_noise.SampleLevel(s_wrap, p * 5 + float2(el * 9.0, el * -23.0), 1.0).g - 0.5) * 1.1 + 1);
            }
            float3 body = lerp(ground, air, amount);
            // Mist pooled in the valley at its foot.
            float3 mist = air * 1.06 + g.glow.rgb * nearSun * 0.05;
            float pooled = i == 0 ? 0.46 : i == 1 ? 0.6 : i == 2 ? 0.72 : 0.74;
            float patchy = t_noise.SampleLevel(s_wrap, p * 2.3 + float2(el * 5.0, el * -11.0), 1.2).r * 0.7 + 0.65;
            body = lerp(body, mist, saturate(sstep(0.003, 0.03 + i * 0.004, under) * pooled * patchy));
            // A breath of light along the crest where it stands against the sun.
            body += g.glow.rgb * g.glow.w * pow(mu, 22) * exp(max(under, 0) * -420) * ((1 - layer.air) * 0.42);
            // Nothing keeps its own colour at the horizon itself.
            body = lerp(body, air, sstep(0.011, -0.002, el));
            colour = lerp(colour, body, cover);
        }
    }
    return colour;
}

// ---------------------------------------------------------------------------------------------
// The sky (atmosphere.js makeSky)

// Sky radiance toward rd (linear HDR). disc: the sun and stars. clouds: cumulus and cirrus.
// ground: the lower hemisphere as lit land (the environment). bars: the long low cloud bars.
// far: the distant ridge lines.
float3 skyColor(float3 dirIn, bool disc, bool clouds, bool ground, bool bars, bool far, float pixel)
{
    float3 rd = normalize(dirIn);
    float el = rd.y;
    float up = max(el, 0);
    float2 flat = normalize(rd.xz + float2(1e-5, 0));
    float side = pow(max(dot(flat, SUN_FLAT) * 0.5 + 0.5, 0.0), 3.2);
    float3 horizon = lerp(g.horizonAway.rgb, g.horizonSun.rgb, side);
    float3 col = lerp(horizon, g.mid.rgb, sstep(0.0, 0.24, up));
    col = lerp(col, g.zenith.rgb, sstep(0.08, 0.78, up));

    float mu = max(dot(rd, g.sunDir.xyz), 0);
    // The wide soft glare around a low sun, widening into a warm band along the horizon.
    float glare = pow(mu, 5) * 0.2 + pow(mu, 28) * 0.42 + pow(mu, 240) * 1.1;
    col += g.glow.rgb * glare * g.glow.w;
    col += g.glow.rgb * exp(up * -13) * side * 0.22 * g.glow.w;

    if (clouds)
    {
        // Fair-weather cumulus: shape from broad noise, lit by comparing density a step toward the sun.
        float2 proj = rd.xz / (up + 0.11);
        float2 p = proj * 0.115 + g.cloudShift.xy;
        float d0 = cloudDensityAuto(p);
        float d1 = cloudDensityAuto(p + SUN_FLAT * 0.012);
        float cover = g.valley.w;
        float body = sstep(0.74 - cover * 0.34, 0.9 - cover * 0.26, d0);
        float lit = saturate((d0 - d1) * 7 + 0.45);
        float thin = body * (1 - body) * 4;
        float3 cumulus = lerp(g.cloudShade.rgb, g.cloudLit.rgb, lit);
        cumulus += g.glow.rgb * (pow(mu, 10) * thin * 1.5 + pow(mu, 3) * 0.1);
        float fade = sstep(0.012, 0.2, up);
        col = lerp(col, cumulus, body * fade * 0.92);

        // High streaks of cirrus catch the last light.
        float2 q = proj * float2(0.032, 0.115) + g.cloudShift.xy * 0.4 + float2(0.37, 0.13);
        float streak = SKY_SAMPLE(q).g * 0.7 + SKY_SAMPLE(q * 4.1).b * 0.3;
        float veil = sstep(0.56, 0.86, streak) * sstep(0.05, 0.3, up) * 0.5 * (1 - body);
        col = lerp(col, g.cloudLit.rgb * 1.08 + g.glow.rgb * pow(mu, 4) * 0.35, veil);
    }

    if (bars)
    {
        // Long thin bars of cloud low in the sky, lying across the sun's bearing.
        float reach = up + 0.085;
        float along = dot(rd.xz, SUN_FLAT) / reach;
        float across = (rd.x * SUN_FLAT.y - rd.z * SUN_FLAT.x) / reach;
        float2 drift = g.cloudShift.xy * 0.55;
        float field = SKY_SAMPLE(float2(across * 0.042, along * 0.21) + drift).g * 0.68
            + SKY_SAMPLE(float2(across * 0.15, along * 0.62) + drift * 1.6 + float2(0.43, 0.29)).b * 0.32;
        float body = sstep(0.545, 0.72, field);
        float band = sstep(0.03, 0.085, up) * sstep(0.46, 0.17, up);
        float3 burning = g.cloudLit.rgb * 1.1 + g.glow.rgb * (pow(mu, 3) * 0.42 + pow(mu, 16) * 0.75) * g.glow.w;
        float3 dull = lerp(col, g.cloudShade.rgb, 0.42);
        float3 bar = lerp(dull, burning, sstep(0.6, 0.76, field));
        col = lerp(col, bar, body * band * 0.78);
    }

    // Meet the haze exactly at the horizon so there is never a seam between land and sky.
    col = lerp(hazeColor(rd), col, sstep(0.0, 0.075, up));

    if (ground)
    {
        col = lerp(col, g.groundBounce.rgb, sstep(0.0, 0.22, -el));
    }
    else
    {
        col = lerp(col, hazeColor(rd), el <= 0 ? 1.0 : 0.0);
    }

    if (disc)
    {
        // A white-hot core that melts into a wide halo, the way a lens sees a low sun.
        float ang = length(rd - g.sunDir.xyz);
        float core = exp(ang * ang * (-1 / (0.0082 * 0.0082))) * 24;
        float halo = exp(ang * (-1 / 0.019)) * 2.6 + exp(ang * (-1 / 0.075)) * 0.42;
        float3 tint = lerp(g.sunColor.rgb, float3(1.0, 0.93, 0.82), exp(ang * -70) * 0.55);
        col += tint * (core + halo) * g.lightDir.w * sstep(-0.004, 0.006, el);
        // Stars once the sky is deep enough.
        float3 cell = rd * 380;
        float h = frac(sin(dot(floor(cell), float3(12.9898, 78.233, 37.719))) * 43758.5453);
        float dotShape = sstep(0.38, 0.0, length(frac(cell) - 0.5));
        float twinkle = sin(g.cameraPos.w * 2.3 + h * 400) * 0.25 + 0.75;
        col += float3(0.75, 0.82, 1.0) * (sstep(0.9965, 1.0, h) * dotShape * twinkle * g.cloudLit.w * sstep(0.06, 0.35, up) * 1.6);
    }

    if (far)
    {
        col = paintRidges(rd, col, pixel);
        // Veiling glare washes back over whatever stands under the sun.
        col += g.glow.rgb * (pow(mu, 60) * 0.16 + pow(mu, 12) * 0.035) * g.glow.w * g.lightDir.w;
    }
    return col;
}

// ---------------------------------------------------------------------------------------------
// The environment light: the sky (with its lit ground below the horizon) projected onto L2
// spherical harmonics, convolved with the cosine lobe: 9 irradiance coefficients.

float shBasis(int i, float3 d)
{
    switch (i)
    {
    case 0: return 0.282095;
    case 1: return 0.488603 * d.y;
    case 2: return 0.488603 * d.z;
    case 3: return 0.488603 * d.x;
    case 4: return 1.092548 * d.x * d.y;
    case 5: return 1.092548 * d.y * d.z;
    case 6: return 0.315392 * (3 * d.z * d.z - 1);
    case 7: return 1.092548 * d.x * d.z;
    default: return 0.546274 * (d.x * d.x - d.y * d.y);
    }
}

#ifdef SKY_IN_COMPUTE

RWStructuredBuffer<float4> u_sh : register(u0);

static const uint ENV_THREADS = 256;
static const uint ENV_PER_THREAD = 16;
groupshared float3 s_sh[ENV_THREADS][9];

[numthreads(ENV_THREADS, 1, 1)]
void env_cs(uint i : SV_GroupIndex)
{
    float3 acc[9];
    for (int k = 0; k < 9; k++)
    {
        acc[k] = 0;
    }
    const uint count = ENV_THREADS * ENV_PER_THREAD;
    for (uint j = 0; j < ENV_PER_THREAD; j++)
    {
        // Evenly spread directions: a Fibonacci sphere.
        uint index = i * ENV_PER_THREAD + j;
        float y = 1 - (index + 0.5) * 2.0 / count;
        float r = sqrt(max(0, 1 - y * y));
        float phi = index * 2.399963229728653;
        float3 d = float3(cos(phi) * r, y, sin(phi) * r);
        float3 L = skyColor(d, false, true, true, true, false, 0);
        for (int k = 0; k < 9; k++)
        {
            acc[k] += L * shBasis(k, d);
        }
    }
    for (int k = 0; k < 9; k++)
    {
        s_sh[i][k] = acc[k];
    }
    GroupMemoryBarrierWithGroupSync();
    for (uint stride = ENV_THREADS / 2; stride > 0; stride >>= 1)
    {
        if (i < stride)
        {
            for (int k = 0; k < 9; k++)
            {
                s_sh[i][k] += s_sh[i + stride][k];
            }
        }
        GroupMemoryBarrierWithGroupSync();
    }
    if (i == 0)
    {
        // Monte Carlo weight, then the cosine lobe's convolution per band.
        float w = 4 * PI / count;
        for (int k = 0; k < 9; k++)
        {
            float band = k == 0 ? PI : k < 4 ? 2 * PI / 3 : PI / 4;
            u_sh[k] = float4(s_sh[0][k] * w * band, 0);
        }
    }
}

#else

// The environment's radiance as three's PMREM gives it at roughness 1 (a heavily blurred sky): the
// irradiance over pi.
float3 envRadiance(float3 n)
{
    float3 e = 0;
    [unroll]
    for (int k = 0; k < 9; k++)
    {
        e += t_sh[k].rgb * shBasis(k, n);
    }
    return max(e, 0) / PI;
}

// ---------------------------------------------------------------------------------------------
// The sky dome: a full-screen triangle at the far plane, behind the ground.

struct SkyVaryings
{
    float4 position : SV_Position;
    float2 ndc : TEXCOORD0;
};

void sky_vs(uint id : SV_VertexID, out SkyVaryings o)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    o.ndc = float2(uv.x * 2 - 1, 1 - uv.y * 2);
    // Reversed depth: the far plane is 0.
    o.position = float4(o.ndc, 0, 1);
}

float4 sky_ps(SkyVaryings i) : SV_Target
{
    float3 rd = g.cameraForward.xyz + g.cameraRight.xyz * i.ndc.x + g.cameraUp.xyz * i.ndc.y;
    return float4(skyColor(rd, true, true, false, true, true, g.cameraForward.w), 1);
}

// ---------------------------------------------------------------------------------------------
// The ground (terrain-material.js on groundlight.js's SunlitGroundModel)

struct TerrainVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 weights : WEIGHTS;   // grass, wheat, forest floor, rock
    float4 extra : EXTRA;       // ballast, shore, road, the baked skyline tangent toward the sun
    float2 field : FIELD;       // how clearly drill rows show, their direction
};

struct TerrainVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 weights : WEIGHTS;
    float4 extra : EXTRA;
    float2 field : FIELD;
};

void terrain_vs(TerrainVertex v, out TerrainVaryings o)
{
    float3 world = v.position + draw.offset.xyz;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.color = v.color;
    o.weights = v.weights;
    o.extra = v.extra;
    o.field = v.field;
}

float3 terrainAlbedo(TerrainVaryings i, float viewDepth)
{
    float2 xz = i.world.xz;
    float4 weights = i.weights;
    float4 extra = i.extra;
    float2 field = i.field;
    float grass = weights.x;
    float wheat = weights.y;
    float forest = weights.z;
    float rock = weights.w;
    // The mesh only knows the cinder edge to about a metre. Break it up per pixel into ragged tongues.
    float cinder = sstep(0.34, 0.66, (extra.x + (N(xz / 4).g - 0.5) * 0.9 + (N(xz / 2).r - 0.5) * 0.35) * sstep(0.02, 0.14, extra.x));
    float wet = extra.y;
    float road = extra.z;
    float3 c = i.color;
    float4 n2 = N(xz / 2);
    float4 n8 = N(xz / 8);
    float4 n32 = N(xz / 32);
    float4 n256 = N(xz / 256);

    // Broad drifts of tone so no field reads as one flat colour; two turned lattices break up the
    // repeat of any single tile.
    float4 turnedA = N(float2(xz.x + xz.y * 2, xz.x * 2 - xz.y) / 512);
    float4 turnedB = N(float2(xz.x * 3 - xz.y, xz.x + xz.y * 3) / 256);
    c *= (n256.r - 0.5) * 0.42 + 1;
    c *= (n32.g - 0.5) * 0.22 + 1;
    c *= (turnedB.g - 0.5) * 0.3 + 1;

    // Grass: tufts and shadowed gaps, with straw showing through in irregular patches.
    float tuft = (n8.g - 0.5) * 0.75 + (n2.b - 0.5) * 0.8;
    c *= 1 + tuft * grass;
    float strawed = turnedB.r * 0.62 + turnedA.g * 0.38;
    c = lerp(c, c * float3(1.34, 1.16, 0.68), sstep(0.5, 0.72, strawed) * grass * 0.7);
    // Damp hollows and green regrowth in big soft-edged patches across stubble and turf.
    float green = sstep(0.53, 0.72, turnedA.r) * max(grass, field.x) * 0.55;
    c = lerp(c, c * float3(0.74, 0.9, 0.62), green);

    // Standing crop: grain in clumps, drawn out along the drills.
    float turn = step(0.5, field.y);
    float2 run = lerp(xz, float2(xz.y, -xz.x), turn);
    float drill = N(run * float2(1.0 / 2, 1.0 / 16)).b;
    c *= 1 + (drill - 0.5) * wheat * 0.55 * sstep(0.2, 0.6, wheat);
    c *= 1 + (n8.a - 0.5) * wheat * 0.34;

    // Drill rows about a metre apart along each field's own direction.
    float along = lerp((xz.x * 4 - xz.y) * 0.25, (xz.x + xz.y * 4) * 0.25, turn);
    float row = along + (n8.g - 0.5) * 0.22 + (n32.r - 0.5) * 0.55;
    float fine = fwidth(along);
    float shown = sstep(0.46, 0.16, fine) * field.x;
    // A row is a string of tufts, not a painted line.
    float clumps = (n2.a - 0.5) * 1.5 + (n2.b - 0.5) * 0.9;
    float straw = sstep(-0.55, 0.7, cos(row * PI * 2) + clumps);
    float broken = sstep(0.24, 0.72, turnedB.b * 0.55 + n8.r * 0.45);
    c *= lerp(1, lerp(float3(0.7, 0.65, 0.58), float3(1.18, 1.15, 1.08), straw), shown * broken);
    // A windrow of loose straw every eight rows.
    float swathe = row * (PI / 4);
    float wide = sstep(2.2, 0.7, fine) * field.x;
    float swathIndex = floor(swathe / (PI * 2) + 0.5);
    swathIndex -= 32 * floor(swathIndex / 32);
    float weight = min(frac(swathIndex * 0.381966 + n32.g * 0.35) * 1.25, 1);
    float windrow = (broken * 0.55 + 0.45) * weight * sstep(360, 150, viewDepth) * sstep(0.035, 0.012, 1 - i.normal.y);
    float heap = sstep(0.89, 0.96, cos(swathe) + (n2.b - 0.5) * 0.2) * min(n2.g * 0.9 + 0.55, 1);
    c *= lerp(1, float3(1.32, 1.28, 1.15), heap * wide * windrow);
    c *= 1 - sstep(0.92, 0.985, cos(swathe + 0.66) + (n2.b - 0.5) * 0.12) * wide * windrow * 0.3;
    // Clumps of regrowth and bare scuffed soil a few metres across.
    float clump = n32.b * 0.45 + n8.g * 0.55;
    c *= 1 + (clump - 0.5) * field.x * 0.6;
    c = lerp(c, float3(0.19, 0.125, 0.06), sstep(0.6, 0.74, clump * 0.6 + n8.r * 0.4) * field.x * 0.5);
    // Chaff and bare soil between the stalks.
    c *= 1 + (n2.a - 0.5) * field.x * 0.45;
    // Pairs of wheel tracks every sixteen rows.
    float tram = sstep(0.972, 0.996, abs(cos(along * (PI / 16)))) * field.x * sstep(0.9, 0.35, fine) * sstep(700, 140, viewDepth);
    c *= 1 - tram * 0.2;

    // Tussocks and thin places a few metres across, which still read at half a kilometre.
    float tussock = N(float2(xz.x + xz.y, xz.y - xz.x) / 64).b;
    float thin = N(float2(xz.x * 2 + xz.y, xz.y * 2 - xz.x) / 128).g;
    float cover = max(grass, wheat * 0.7);
    c *= 1 + (tussock - 0.5) * cover * 0.55;
    c = lerp(c, c * float3(0.68, 0.66, 0.55), sstep(0.58, 0.74, thin) * cover * 0.65);

    // Rough hillsides: rust bracken, dark olive scrub, and rock showing through the turf.
    float steep = sstep(0.012, 0.085, 1 - i.normal.y) * (1 - wheat) * (1 - cinder) * (1 - field.x);
    float bracken = sstep(0.52, 0.66, turnedB.r * 0.55 + tussock * 0.45);
    c = lerp(c, float3(0.17, 0.082, 0.021) * (n8.g + 0.5), bracken * steep * 0.85);
    float scrub = sstep(0.55, 0.68, thin * 0.5 + n32.g * 0.5);
    c = lerp(c, float3(0.036, 0.047, 0.013) * (n8.b * 1.4 + 0.35), scrub * steep * 0.85);
    float outcrop = sstep(0.62, 0.76, turnedA.g * 0.6 + turnedB.r * 0.4 + rock * 0.1);
    c = lerp(c, float3(0.2, 0.18, 0.15) * (n8.a * 1.1 + 0.35), outcrop * steep * 0.8);

    // Far crop is a deeper gold: out there the eye looks into the standing stalks and their shade,
    // deepest looking into the sun.
    float away = sstep(45, 170, viewDepth);
    float into0 = sstep(-0.35, 0.55, dot(normalize(i.world.xz - g.cameraPos.xz + float2(1e-4, 0)), SUN_FLAT));
    c *= lerp(1, lerp(float3(0.86, 0.74, 0.52), float3(0.74, 0.6, 0.37), into0), wheat * away);
    // Wind lays the standing crop over in long travelling patches.
    float2 blow = float2(0.86, 0.51) * g.cameraPos.w;
    float gust = N(float2(xz.x + xz.y * 0.5, xz.y * 2 - xz.x) / 64 - blow * 0.045).g;
    c *= 1 + (gust - 0.5) * wheat * 0.72;
    // Grain that holds right out to the horizon.
    c *= 1 + (turnedB.b - 0.5) * max(wheat, field.x * 0.7) * 0.55 * away;
    // Scalds and wet corners.
    float scald = n256.g * 0.7 + turnedA.r * 0.3;
    float worked = max(field.x, wheat * 0.6);
    c = lerp(c, c * float3(0.62, 0.5, 0.38), sstep(0.56, 0.7, scald) * worked * 0.8);
    c = lerp(c, c * float3(1.2, 1.18, 1.08), sstep(0.4, 0.26, scald) * worked * 0.7);
    // Sprayer wheelings every sixteen metres, and lodged patches.
    float wheelings = sstep(0.95, 0.99, abs(cos(along * (PI / 16)))) * wheat * sstep(2.4, 0.6, fwidth(along));
    c *= 1 - wheelings * 0.42;
    // Strips of the field ripen at different rates.
    float strip = sin(along * (PI / 32) + n256.g * 7);
    c *= lerp(1, lerp(float3(0.84, 0.86, 0.82), float3(1.14, 1.1, 1.02), sstep(-0.5, 0.5, strip)), wheat * away);
    float lodged = sstep(0.6, 0.76, turnedA.g * 0.5 + n32.r * 0.5);
    c = lerp(c, c * float3(1.2, 1.18, 1.12), lodged * wheat * 0.7);

    // Woodland floor: leaf litter flecks over dark soil.
    float litter = sstep(0.58, 0.82, n2.g) * forest;
    c = lerp(c, float3(0.13, 0.072, 0.024), litter * 0.6);
    c *= 1 + (n8.r - 0.5) * forest * 0.7;

    // Rock: bedding planes stretched along the slope.
    float bed = N(float2((xz.x + xz.y) / 64, i.world.y / 8)).g;
    c = lerp(c, c * (bed * 1.5 + 0.25), rock);
    c = lerp(c, float3(0.21, 0.2, 0.17), sstep(0.62, 0.86, n8.r) * rock * 0.45);

    // Cinders beside the track and gravel on the roads: two sizes of stone.
    float pebble = N(xz / 4).a;
    float grit = N(xz).a;
    c *= lerp(1, pebble * 0.7 + 0.7, max(cinder, road * 0.45));
    c *= lerp(1, grit * 0.34 + 0.86, cinder);
    c = lerp(c, c * float3(1.5, 1.14, 0.72), cinder * sstep(0.42, 0.72, n8.g));
    // The cinders' ragged outer edge.
    float toe = extra.x * (1 - extra.x) * 4;
    c = lerp(c, float3(0.19, 0.135, 0.065), toe * sstep(0.38, 0.68, n2.g) * 0.9);
    c = lerp(c, float3(0.17, 0.128, 0.058) * (n2.b + 0.5), saturate(max(extra.x - cinder, 0.0) * 1.4));

    // Seen close, the soil between the blades lies in their shade.
    float under = max(grass, wheat * 0.75) * (1 - cinder) * sstep(75, 24, viewDepth);
    c *= lerp(1, float3(0.6, 0.62, 0.5), under);
    float soil = sstep(0.45, 0.9, wheat) * (1 - cinder) * sstep(96, 34, viewDepth);
    c = lerp(c, float3(0.055, 0.037, 0.013) * (n2.b + 0.55), soil * 0.88);

    c *= 1 - wet * 0.42;
    return c;
}

// three's BRDF_GGX (D_GGX, V_GGX_SmithCorrelated, F_Schlick).
float3 F_Schlick(float3 f0, float f90, float dotVH)
{
    float fresnel = exp2((-5.55473 * dotVH - 6.98316) * dotVH);
    return f0 * (1 - fresnel) + f90 * fresnel;
}

float3 BRDF_GGX(float3 L, float3 V, float3 n, float3 f0, float roughness)
{
    float alpha = max(roughness, 0.045);
    alpha *= alpha;
    float3 h = normalize(L + V);
    float dotNL = saturate(dot(n, L));
    float dotNV = saturate(dot(n, V));
    float dotNH = saturate(dot(n, h));
    float dotVH = saturate(dot(V, h));
    float3 F = F_Schlick(f0, 1.0, dotVH);
    float a2 = alpha * alpha;
    float gv = dotNL * sqrt(a2 + (1 - a2) * dotNV * dotNV);
    float gl = dotNV * sqrt(a2 + (1 - a2) * dotNL * dotNL);
    float Vis = 0.5 / max(gv + gl, 1e-6);
    float denom = 1 - dotNH * dotNH * (1 - a2);
    float D = a2 / (denom * denom) / PI;
    return F * Vis * D;
}

// The DFG term (scale, bias) at roughness and dot(N, V): Karis' analytic fit in place of three's LUT.
float2 DFG(float roughness, float dotNV)
{
    const float4 c0 = float4(-1, -0.0275, -0.572, 0.022);
    const float4 c1 = float4(1, 0.0425, 1.04, -0.04);
    float4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * dotNV)) * r.x + r.y;
    return float2(-1.04, 1.04) * a004 + r.zw;
}

float4 terrain_ps(TerrainVaryings i) : SV_Target
{
    float3 toCamera = g.cameraPos.xyz - i.world;
    float viewDepth = dot(-toCamera, g.cameraForward.xyz);
    float2 xz = i.world.xz;
    float3 albedo = terrainAlbedo(i, viewDepth);
    float4 weights = i.weights;
    float4 extra = i.extra;
    float3 sunFlat = float3(SUN_FLAT.x, 0, SUN_FLAT.y);

    // The normal: slopes of the medium noise close up and far, and standing crop leaning toward the sun.
    float nearN = sstep(320, 30, viewDepth);
    float2 a = t_normal.Sample(s_wrap, xz / 8).xy - 0.5;
    float2 b = t_normal.Sample(s_wrap, xz / 64).xy - 0.5;
    // Broad bumps on bare cinders catch a grazing sun like ripples on water, so they are kept flat.
    float bump = 0.55 + weights.w * 1.4 - extra.x * 0.4;
    float3 n = i.normal;
    n += float3(a.x, 0, a.y) * nearN * bump + float3(b.x, 0, b.y) * bump * 0.55;
    float standing = weights.y * 0.85 + weights.x * 0.55;
    n += sunFlat * (standing * 0.6);
    n = normalize(n);

    // MeshStandardNodeMaterial's roughness, with three's geometry roughness.
    float3 dxy = max(abs(ddx(i.normal)), abs(ddy(i.normal)));
    float roughness = min(max(1 - extra.y * 0.42, 0.045) + max(dxy.x, max(dxy.y, dxy.z)), 1.0);
    float3 f0 = 0.04;
    float3 V = normalize(toCamera);
    float dotNV = saturate(dot(n, V));
    float2 dfg = DFG(roughness, dotNV);
    float Ess = dfg.x + dfg.y;
    float3 multiScatteringCompensation = f0 * (1 / Ess - 1) + 1;
    float3 FssEss = f0 * dfg.x + dfg.y;
    float Ems = 1 - Ess;
    float3 Favg = f0 + (1 - f0) * 0.047619;
    float3 Fms = FssEss * Favg / (1 - Ems * Favg);
    float3 singleScattering = FssEss;
    float3 multiScattering = Fms * Ems;

    // The sunlit ground's parameters (terrain-material.js).
    float4 n2 = N(xz / 2);
    float standingCover = min(max(weights.x, weights.y) * 0.85 + i.field.x * 0.6, 1);
    float stones = (n2.a - 0.5) * 0.5;
    float lift = (lerp(0.13, 0.46, standingCover) + extra.x * (stones + 0.2))
        * (1 - weights.w) * (1 - weights.z * 0.8) * (1 - extra.y * 0.6);
    float specularShare = lerp(0.07, 1, extra.y);
    float into = pow(max(dot(-V, g.sunDir.xyz), 0), 5);
    float3 glowTerm = albedo * (into * (weights.y + weights.x * 0.6) * 0.11) * g.lightDir.w;

    // The sun, its light carrying the baked shadows of distant hills.
    float horizon = sstep(extra.w - 0.014, extra.w + 0.03, g.sunDir.w);
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * horizon;
    float3 L = g.lightDir.xyz;
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * lightColor;
    float3 F = F_Schlick(f0, 1.0, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * albedo / PI * (1 - F);
    float3 directSpecular = irradiance * BRDF_GGX(L, V, n, f0, roughness) * multiScatteringCompensation;
    directSpecular *= specularShare;
    // SunlitGroundModel: blades and stones that stand up catch the sun on their sides.
    directDiffuse += lightColor * albedo * max(lift - dotNL, 0) / PI;
    directDiffuse += lightColor * glowTerm;

    // The hemisphere light and the environment.
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * albedo / PI * (1 - (singleScattering + multiScattering));
    float3 env = envRadiance(n) * g.bounce.w;
    indirectDiffuse += albedo * (1 - (singleScattering + multiScattering)) * env;
    float3 indirectSpecular = env * singleScattering + multiScattering * env;
    indirectSpecular *= specularShare;
    // The ambient occlusion: how much of the sky light reaches ground and crop.
    float ao = g.cloudShade.w;
    float aoExp = exp2(-(1 + 16 * roughness));
    float aoSpecular = saturate(ao - (1 - pow(dotNV + ao, aoExp)));
    indirectDiffuse *= ao;
    indirectSpecular *= aoSpecular;

    // Warm light thrown back by the sunlit country all round.
    float3 emissive = albedo * g.bounce.rgb * 0.75;
    float3 color = max(directDiffuse + indirectDiffuse + directSpecular + indirectSpecular + emissive, 0);
    return float4(applyFog(color, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Tone mapping: three's ACES Filmic, into the 8-bit sRGB output.

Texture2D<float4> t_hdr : register(t0);

void tonemap_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

float3 RRTAndODTFit(float3 v)
{
    float3 a = v * (v + 0.0245786) - 0.000090537;
    float3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}

float4 tonemap_ps(float4 position : SV_Position) : SV_Target
{
    float3 color = t_hdr.Load(int3(position.xy, 0)).rgb;
    // The matrices by rows (each input row sums to 1), as dot products: a local float3x3 under
    // pack_matrix(row_major) came out transposed.
    color = color * g.tone.x / 0.6;
    color = float3(dot(float3(0.59719, 0.35458, 0.04823), color),
                   dot(float3(0.07600, 0.90834, 0.01566), color),
                   dot(float3(0.02840, 0.13383, 0.83777), color));
    color = RRTAndODTFit(color);
    color = float3(dot(float3(1.60475, -0.53108, -0.07367), color),
                   dot(float3(-0.10208, 1.10813, -0.00605), color),
                   dot(float3(-0.00327, -0.07276, 1.07602), color));
    // Into an SRGBA8 target: the hardware applies the sRGB transfer three applies on output.
    return float4(saturate(color), 1);
}

#endif
