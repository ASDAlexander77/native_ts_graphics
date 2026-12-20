// The Golden Line: what the ground, sky and tree shaders share. See golden_line.hlsl for where it comes
// from (golden-line, MIT; three.js r187, MIT).

#include <donut/shaders/binding_helpers.hlsli>

#pragma pack_matrix(row_major)

// Screen-space derivatives are coarse (one per 2x2 quad) on every API, as D3D's ddx/ddy/fwidth are and
// as the page gets them through Chrome's D3D12 backend. SPIR-V's plain OpDPdx leaves the choice to the
// driver, which may take fine ones: the wires' and alpha-tested edges' coverage then differed between
// D3D12 and Vulkan.
#define ddx ddx_coarse
#define ddy ddy_coarse
#define fwidth(x) (abs(ddx_coarse(x)) + abs(ddy_coarse(x)))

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
    float4 cloudShift;       // xy; zw: the projection's jitter in ndc (-rtx; 0 without), which the sky's rays take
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

#if defined(GL_MULTIVIEW) && __SHADER_TARGET_MAJOR >= 6
// Both eyes in one pass (golden_line_nri_vr, layer-based multiview): the Globals of each eye (0 left,
// 1 right), and g the one of the view drawn, set by GL_VIEW_BEGIN at the start of each entry point
// from its SV_ViewID (GL_VIEW_PARAM). (DXBC, shader model 5, has no SV_ViewID: one eye there.)
cbuffer c_Globals : register(b0)
{
    Globals g_eyes[2];
};
static Globals g;
#define GL_VIEW_PARAM , uint glViewId : SV_ViewID = 0
#define GL_VIEW_BEGIN g = g_eyes[glViewId];
#else
cbuffer c_Globals : register(b0)
{
    Globals g;
};
#define GL_VIEW_PARAM
#define GL_VIEW_BEGIN
#endif
Texture2D t_noise : register(t0);
Texture2D t_normal : register(t1);
StructuredBuffer<float4> t_sh : register(t2);
SamplerState s_wrap : register(s0);

#include "golden_line_shadow.hlsli"
#include "golden_line_guides.hlsli"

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

// three's DFG table (DFGLUT.js: 16 x 16 RG16F, 4096 samples a texel): the specular's scale and bias, columns by
// roughness, rows by dot(N, V).
static const float2 DFG_LUT[256] = {
    float2(0.147094727, 0.852050781), float2(0.165527344, 0.787597656), float2(0.244384766, 0.638671875), float2(0.370849609, 0.51953125), float2(0.496826172, 0.415527344), float2(0.602050781, 0.326416016), float2(0.684082031, 0.25390625), float2(0.74609375, 0.197509766), float2(0.790527344, 0.154296875), float2(0.822265625, 0.121643066), float2(0.843261719, 0.0969848633), float2(0.856445312, 0.0784301758), float2(0.86328125, 0.0643920898), float2(0.865722656, 0.0537109375), float2(0.864257812, 0.0454406738), float2(0.859863281, 0.0390319824),
    float2(0.388671875, 0.611328125), float2(0.393066406, 0.600585938), float2(0.412353516, 0.545898438), float2(0.456542969, 0.448242188), float2(0.527832031, 0.352539062), float2(0.607421875, 0.273925781), float2(0.678710938, 0.211425781), float2(0.733398438, 0.162597656), float2(0.770996094, 0.125366211), float2(0.793457031, 0.0972900391), float2(0.803222656, 0.0762329102), float2(0.803710938, 0.0603637695), float2(0.796386719, 0.0484313965), float2(0.785644531, 0.0393676758), float2(0.771972656, 0.032409668), float2(0.754882812, 0.0269775391),
    float2(0.572265625, 0.427490234), float2(0.573730469, 0.424072266), float2(0.579589844, 0.403564453), float2(0.591796875, 0.354492188), float2(0.616210938, 0.288085938), float2(0.655273438, 0.224853516), float2(0.698730469, 0.172607422), float2(0.735351562, 0.131835938), float2(0.759277344, 0.100891113), float2(0.770019531, 0.0774536133), float2(0.771972656, 0.0599365234), float2(0.766113281, 0.0468444824), float2(0.751953125, 0.0369873047), float2(0.732421875, 0.0295410156), float2(0.709472656, 0.0238342285), float2(0.68359375, 0.0194396973),
    float2(0.708984375, 0.291015625), float2(0.708984375, 0.289794922), float2(0.709960938, 0.28125), float2(0.709960938, 0.258544922), float2(0.711425781, 0.220458984), float2(0.719726562, 0.176879883), float2(0.734375, 0.137084961), float2(0.748046875, 0.104797363), float2(0.755859375, 0.0798950195), float2(0.759765625, 0.0610046387), float2(0.753417969, 0.0468444824), float2(0.738769531, 0.0362243652), float2(0.717773438, 0.0282592773), float2(0.691894531, 0.0222625732), float2(0.661132812, 0.0177001953), float2(0.628417969, 0.0141983032),
    float2(0.808105469, 0.191772461), float2(0.807617188, 0.19128418), float2(0.806152344, 0.187988281), float2(0.801757812, 0.178100586), float2(0.79296875, 0.158691406), float2(0.783691406, 0.132202148), float2(0.775390625, 0.104858398), float2(0.768554688, 0.0811157227), float2(0.764648438, 0.0619812012), float2(0.755371094, 0.0472717285), float2(0.740234375, 0.0361633301), float2(0.71875, 0.0277557373), float2(0.690917969, 0.021484375), float2(0.658203125, 0.0167388916), float2(0.622070312, 0.0131607056), float2(0.583984375, 0.0104141235),
    float2(0.878417969, 0.121704102), float2(0.877929688, 0.121704102), float2(0.875, 0.120605469), float2(0.869140625, 0.116943359), float2(0.856933594, 0.108032227), float2(0.837890625, 0.09375), float2(0.814941406, 0.0769042969), float2(0.795898438, 0.0606994629), float2(0.776367188, 0.046875), float2(0.756347656, 0.0359191895), float2(0.732421875, 0.0274505615), float2(0.703125, 0.0210266113), float2(0.668945312, 0.0161743164), float2(0.630371094, 0.012512207), float2(0.589355469, 0.00974273682), float2(0.546386719, 0.00763320923),
    float2(0.926269531, 0.0737915039), float2(0.92578125, 0.0739135742), float2(0.922851562, 0.0739135742), float2(0.916992188, 0.0731201172), float2(0.903808594, 0.0698242188), float2(0.881347656, 0.0631103516), float2(0.851074219, 0.0538024902), float2(0.821289062, 0.0437011719), float2(0.791015625, 0.0343933105), float2(0.761230469, 0.0266113281), float2(0.728027344, 0.0204467773), float2(0.691894531, 0.0156555176), float2(0.650878906, 0.012008667), float2(0.607421875, 0.00925445557), float2(0.561035156, 0.00715637207), float2(0.514160156, 0.00556564331),
    float2(0.957519531, 0.0423278809), float2(0.95703125, 0.0424499512), float2(0.954589844, 0.0428161621), float2(0.94921875, 0.043182373), float2(0.937011719, 0.0426635742), float2(0.913085938, 0.0402526855), float2(0.881835938, 0.0357971191), float2(0.844726562, 0.0301361084), float2(0.806152344, 0.0243377686), float2(0.767089844, 0.0191497803), float2(0.7265625, 0.0148544312), float2(0.682617188, 0.0114212036), float2(0.636230469, 0.00877380371), float2(0.586914062, 0.00674057007), float2(0.536621094, 0.00519943237), float2(0.486083984, 0.00402069092),
    float2(0.977539062, 0.0226287842), float2(0.977050781, 0.0227508545), float2(0.975097656, 0.0231933594), float2(0.969726562, 0.0239105225), float2(0.959472656, 0.0244903564), float2(0.936035156, 0.0241241455), float2(0.905273438, 0.0225219727), float2(0.865234375, 0.0197601318), float2(0.821777344, 0.0165100098), float2(0.774414062, 0.0132904053), float2(0.7265625, 0.0104598999), float2(0.676269531, 0.00813293457), float2(0.624023438, 0.0062789917), float2(0.569824219, 0.00482559204), float2(0.515136719, 0.00371360779), float2(0.461425781, 0.0028629303),
    float2(0.988769531, 0.0110702515), float2(0.988769531, 0.0111618042), float2(0.986816406, 0.0115127563), float2(0.982910156, 0.0122146606), float2(0.973144531, 0.0129928589), float2(0.953125, 0.0135192871), float2(0.922851562, 0.0132827759), float2(0.882324219, 0.012260437), float2(0.834960938, 0.0106582642), float2(0.783203125, 0.00885009766), float2(0.728515625, 0.0071144104), float2(0.671875, 0.00560760498), float2(0.613769531, 0.00436019897), float2(0.5546875, 0.00337219238), float2(0.496337891, 0.00259971619), float2(0.439453125, 0.00200462341),
    float2(0.995117188, 0.00479888916), float2(0.995117188, 0.00486373901), float2(0.993652344, 0.00509643555), float2(0.990234375, 0.00560379028), float2(0.981445312, 0.00633239746), float2(0.964355469, 0.0069770813), float2(0.936035156, 0.00729751587), float2(0.896484375, 0.00712585449), float2(0.846679688, 0.00649261475), float2(0.791503906, 0.00559616089), float2(0.731445312, 0.00462722778), float2(0.668945312, 0.00371742249), float2(0.60546875, 0.0029296875), float2(0.541503906, 0.00228118896), float2(0.479248047, 0.00176620483), float2(0.419677734, 0.00136566162),
    float2(0.998046875, 0.00176048279), float2(0.998046875, 0.00179386139), float2(0.996582031, 0.00192928314), float2(0.994140625, 0.00223922729), float2(0.986328125, 0.00272941589), float2(0.971679688, 0.00325012207), float2(0.945800781, 0.00366973877), float2(0.907714844, 0.00381851196), float2(0.858398438, 0.00368118286), float2(0.799316406, 0.00332069397), float2(0.735351562, 0.00284385681), float2(0.667480469, 0.00234413147), float2(0.598632812, 0.00187969208), float2(0.530273438, 0.00148296356), float2(0.464111328, 0.00115871429), float2(0.402099609, 0.00089931488),
    float2(0.999511719, 0.000501155853), float2(0.999511719, 0.000515460968), float2(0.998046875, 0.000583648682), float2(0.996582031, 0.000750541687), float2(0.989257812, 0.00101470947), float2(0.976074219, 0.00134658813), float2(0.952636719, 0.00165271759), float2(0.916015625, 0.00185585022), float2(0.8671875, 0.00190544128), float2(0.807617188, 0.00181674957), float2(0.739257812, 0.00162124634), float2(0.666992188, 0.00137996674), float2(0.593261719, 0.00113582611), float2(0.520019531, 0.000912189484), float2(0.450439453, 0.000721931458), float2(0.385986328, 0.000565052032),
    float2(1, 9.31620598e-05), float2(1, 9.78708267e-05), float2(0.999023438, 0.000125408173), float2(0.997070312, 0.000192165375), float2(0.990722656, 0.00031042099), float2(0.979003906, 0.000469923019), float2(0.957519531, 0.000647068024), float2(0.923339844, 0.000791549683), float2(0.875488281, 0.000876903534), float2(0.814941406, 0.000886917114), float2(0.744140625, 0.000832557678), float2(0.667480469, 0.000738620758), float2(0.588378906, 0.000626564026), float2(0.511230469, 0.000516891479), float2(0.438232422, 0.000416517258), float2(0.37109375, 0.000331163406),
    float2(1, 7.27176666e-06), float2(1, 8.16583633e-06), float2(0.999023438, 1.69873238e-05), float2(0.997558594, 3.79085541e-05), float2(0.9921875, 7.59363174e-05), float2(0.981445312, 0.000137448311), float2(0.961425781, 0.000207543373), float2(0.929199219, 0.00028014183), float2(0.8828125, 0.000334501266), float2(0.821777344, 0.000362634659), float2(0.749023438, 0.000362157822), float2(0.668457031, 0.000338077545), float2(0.585449219, 0.000299692154), float2(0.50390625, 0.000255823135), float2(0.427001953, 0.000211715698), float2(0.357666016, 0.000172019005),
    float2(1, 0), float2(1, 5.96046448e-08), float2(0.999511719, 1.25169754e-06), float2(0.997558594, 5.30481339e-06), float2(0.993164062, 1.50799751e-05), float2(0.982910156, 2.85506248e-05), float2(0.964355469, 4.74452972e-05), float2(0.934082031, 6.84261322e-05), float2(0.889160156, 8.893013e-05), float2(0.828125, 0.000104248524), float2(0.75390625, 0.000112175941), float2(0.670410156, 0.00011241436), float2(0.583007812, 0.000106275082), float2(0.497070312, 9.58442688e-05), float2(0.416992188, 8.33272934e-05), float2(0.345214844, 7.05122948e-05)
};

// The DFG term (scale, bias) at roughness and dot(N, V): three's table, filtered linearly with clamped edges as its
// texture is.
float2 DFG(float roughness, float dotNV)
{
    float2 p = saturate(float2(roughness, dotNV)) * 16 - 0.5;
    float2 f = frac(p);
    int2 i0 = clamp(int2(floor(p)), 0, 15);
    int2 i1 = clamp(int2(floor(p)) + 1, 0, 15);
    float2 a = lerp(DFG_LUT[i0.y * 16 + i0.x], DFG_LUT[i0.y * 16 + i1.x], f.x);
    float2 b = lerp(DFG_LUT[i1.y * 16 + i0.x], DFG_LUT[i1.y * 16 + i1.x], f.x);
    return lerp(a, b, f.y);
}

// 0 where a distant ridge hides the sun, 1 where it is seen (terrain-material.js's horizonVisibility);
// horizon is the baked skyline tangent toward the sun.
float horizonVisibility(float horizon)
{
    return sstep(horizon - 0.014, horizon + 0.03, g.sunDir.w);
}

// -rtx: the reflection rays and their hits' material (nothing without GL_RTX)
#include "golden_line_rtxhit.hlsli"
// -rtx: the lighting rays (sky visibility, one bounce; nothing without GL_RTX)
#include "golden_line_rtxlight.hlsli"
