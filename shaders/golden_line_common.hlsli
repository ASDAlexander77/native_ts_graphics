// The Golden Line: what the ground, sky and tree shaders share. See golden_line.hlsl for where it comes
// from (golden-line, MIT; three.js r187, MIT).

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
    float4 mirror;           // the water's level, 1 while drawing its mirror image (else 0); z: lamps (0 by day, 1 lit)
    float4 headPos;          // the engine's headlight (origin-relative); w: its intensity, 0 by day
    float4 headDir;          // the beam's axis
};

cbuffer c_Globals : register(b0)
{
    Globals g;
};
Texture2D t_noise : register(t0);
Texture2D t_normal : register(t1);
StructuredBuffer<float4> t_sh : register(t2);
SamplerState s_wrap : register(s0);

#include "golden_line_shadow.hlsli"

// In the water's mirror image only what stands above the water is drawn (three's Reflector clips
// at the plane): the clip distance of a world point.
float mirrorClip(float3 world)
{
    return g.mirror.y > 0.5 ? world.y - g.mirror.x : 1.0;
}

// GLSL's smoothstep, which also falls when e0 > e1.
float sstep(float e0, float e1, float x)
{
    float t = saturate((x - e0) / (e1 - e0));
    return t * t * (3.0 - 2.0 * t);
}

// three's alpha test under alpha to coverage (NodeMaterial's setupDiffuseColor): the alpha eased up from
// the test over its own change across the pixel. At 0 the pixel is dropped; in a multisampled target whose
// pipeline turns alpha to coverage on, the rest is the share of the pixel's samples written; else opaque.
float coverageAlpha(float a, float test)
{
    float w = fwidth(a);
    return w > 0 ? sstep(test, test + w, a) : (a > test ? 1.0 : 0.0);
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

// atmosphere.js's aerialAt: the colour of the air in front of a world point, and how much of it shows through.
float4 aerialAt(float3 world)
{
    float3 v = world - g.cameraPos.xyz;
    float dist = length(v);
    float3 rd = v / max(dist, 1e-4);
    float air = max(dist - 35, 0);
    float depth = g.fogSun.w * air + valleyDepth(g.cameraPos.xyz, rd, dist) * sstep(20, 220, dist);
    float3 T = exp(-float3(0.9, 1.0, 1.16) * (depth * g.valley.z));
    return float4(hazeColor(rd), dot(T, 1.0 / 3.0));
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

#ifndef SKY_IN_COMPUTE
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
#endif

// three's BRDF_GGX (D_GGX, V_GGX_SmithCorrelated, F_Schlick).
// The engine's headlight (train/index.js): three's SpotLight(0xffd29a, intensity, 150 m, 0.45 rad, penumbra 1,
// decay 1.75), casting no shadow. The light arriving at P, and in L the direction toward the lamp.
static const float3 HEAD_COLOR = float3(1.0, 0.64447968196343608, 0.32314320910222849);   // 0xffd29a, linear
static const float HEAD_CONE_COS = 0.90044710235267689;                                      // cos(0.45)
static const float HEAD_REACH = 150.0;
static const float HEAD_DECAY = 1.75;

float3 headlightAt(float3 P, out float3 L)
{
    float3 v = g.headPos.xyz - P;
    float d = length(v);
    L = v / max(d, 1e-6);
    // (the penumbra's cosine is cos(0.45 * (1 - 1)) = 1: the beam feathered all the way in)
    float spot = smoothstep(HEAD_CONE_COS, 1.0, dot(-L, g.headDir.xyz));
    float q = d / HEAD_REACH;
    float cut = saturate(1 - q * q * q * q);
    float falloff = 1.0 / max(pow(d, HEAD_DECAY), 0.01) * cut * cut;
    return HEAD_COLOR * (g.headPos.w * spot * falloff);
}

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

// 0 where a distant ridge hides the sun, 1 where it is seen (terrain-material.js's horizonVisibility);
// horizon is the baked skyline tangent toward the sun.
float horizonVisibility(float horizon)
{
    return sstep(horizon - 0.014, horizon + 0.03, g.sunDir.w);
}
