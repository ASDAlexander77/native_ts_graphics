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

#include "golden_line_common.hlsli"

struct DrawConstants
{
    float4 offset;           // added to the chunk's positions (its z relative to the origin)
};

DECLARE_PUSH_CONSTANTS(DrawConstants, draw, 1, 0);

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

// ---------------------------------------------------------------------------------------------
// The sky dome: a full-screen triangle at the far plane, behind the ground.

struct SkyVaryings
{
    float4 position : SV_Position;
    float2 ndc : TEXCOORD0;
};

void sky_vs(uint id : SV_VertexID, out SkyVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float2 uv = float2((id << 1) & 2, id & 2);
    o.ndc = float2(uv.x * 2 - 1, 1 - uv.y * 2);
    // Reversed depth: the far plane is 0.
    o.position = float4(o.ndc, 0, 1);
    // (-rtx: each pixel's ray through the unjittered projection, as the jittered one drew the rest)
    o.ndc -= g.cloudShift.zw;
}

float4 sky_ps(SkyVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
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
    float clip : SV_ClipDistance;
};

void terrain_vs(TerrainVertex v, out TerrainVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position + draw.offset.xyz;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.color = v.color;
    o.weights = v.weights;
    o.extra = v.extra;
    o.field = v.field;
    o.clip = mirrorClip(world);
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


float4 terrain_ps(TerrainVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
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
    GL_SET_GUIDES(albedo, 0, n, roughness);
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

    // The sun, its light carrying the baked shadows of distant hills and the shadow cascades.
    float horizon = horizonVisibility(extra.w) * sunShadow(i.world, i.position.xy);
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * horizon;
    float3 L = g.lightDir.xyz;
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * lightColor;
    float3 F = F_Schlick(f0, 1.0, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * albedo / PI * (1 - F);
    float3 directSpecular = irradiance * BRDF_GGX(L, V, n, f0, roughness) * multiScatteringCompensation;
    // (squared: SunlitGroundModel scales the specular summed so far after each light, and three runs the sun
    // before the headlight, which is in the scene by day too at intensity 0)
    directSpecular *= specularShare * specularShare;
    // SunlitGroundModel: blades and stones that stand up catch the sun on their sides.
    directDiffuse += lightColor * albedo * max(lift - dotNL, 0) / PI;
    directDiffuse += lightColor * glowTerm;
    // The engine's headlight after dusk: plain physical shading (the sunlit ground's lift and glow are the
    // sun's alone), its specular share kept down as the sun's is.
    if (g.headPos.w > 0)
    {
        float3 Lh;
        float3 headColor = headlightAt(i.world, Lh);
        float3 headIrradiance = saturate(dot(n, Lh)) * headColor;
        float3 Fh = F_Schlick(f0, 1.0, saturate(dot(V, normalize(Lh + V))));
        directDiffuse += headIrradiance * albedo / PI * (1 - Fh);
        directSpecular += headIrradiance * BRDF_GGX(Lh, V, n, f0, roughness) * multiScatteringCompensation * specularShare;
    }

    // The hemisphere light and the environment.
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * albedo / PI * (1 - (singleScattering + multiScattering));
    float3 env = envRadiance(n) * g.bounce.w;
    indirectDiffuse += albedo * (1 - (singleScattering + multiScattering)) * env;
    float3 indirectSpecular = env * singleScattering + multiScattering * env;
    indirectSpecular *= specularShare;
#if GL_RTX_SHADOWS
    // -rtx with the lighting on: the sky's share by a ray, and the light it brings back
    indirectDiffuse = rtxAmbient(indirectDiffuse, albedo * (1 - (singleScattering + multiScattering)), i.world, n, i.position.xy, 0.0);
#endif
    // The ambient occlusion: how much of the sky light reaches ground and crop.
    float ao = g.cloudShade.w;
    float aoExp = exp2(-(1 + 16 * roughness));
    float aoSpecular = saturate(ao - (1 - pow(dotNV + ao, aoExp)));
    indirectDiffuse *= ao;
    indirectSpecular *= aoSpecular;

    // Warm light thrown back by the sunlit country all round.
    float3 emissive = albedo * g.bounce.rgb * 0.75;
#if GL_RTX_SHADOWS
    // (-rtx: the country's light reaches what sees the sky)
    emissive *= rtxLightShare();
#endif
    float3 color = max(directDiffuse + indirectDiffuse + directSpecular + indirectSpecular + emissive, 0);
    return float4(applyFog(color, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Tone mapping: three's ACES Filmic, into the 8-bit sRGB output.

Texture2D<float4> t_hdr : register(t0);
Texture2D<float4> t_glow : register(t1);     // the bloom, at half size (examples/golden_line/golden_line_bloom.ts)
SamplerState s_glow : register(s1);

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

float3 toneMap(float3 color)
{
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
    return saturate(color);
}

float4 tonemap_ps(float4 position : SV_Position) : SV_Target
{
    // the image and its glow (pipeline.js's color.add(glow)), before the exposure
    float3 color = t_hdr.Load(int3(position.xy, 0)).rgb + t_glow.SampleLevel(s_glow, position.xy / g.tone.yz, 0).rgb;
    return float4(toneMap(color), 1);
}

// The scene rendered smaller than the output (golden_line_nri's -scale): the image sampled across the output
// as the glow is, by where on the screen (uv 0..1 over the output, whatever the two sizes round to).
void tonemap_scaled_vs(uint id : SV_VertexID, out float4 position : SV_Position, out float2 screen : SCREEN)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
    screen = uv;
}

float4 tonemap_scaled_ps(float4 position : SV_Position, float2 screen : SCREEN) : SV_Target
{
    float3 color = t_hdr.SampleLevel(s_glow, screen, 0).rgb + t_glow.SampleLevel(s_glow, screen, 0).rgb;
    return float4(toneMap(color), 1);
}

#if RTX_SPLIT
// golden_line -rtx -rtxSharpCheck: DLSS-RR's output (t_hdr) in the top half, and in the bottom half the same top half
// of the scene it was given (t_scene: the output's size, at DLAA), with the same glow, tone mapped alike.
Texture2D<float4> t_scene : register(t2);

float4 tonemap_split_ps(float4 position : SV_Position) : SV_Target
{
    float2 size = g.tone.yz;
    float half = floor(size.y * 0.5);
    bool below = position.y >= half;
    float2 p = position.xy - float2(0, below ? half : 0);
    float3 color = below ? t_scene.Load(int3(p, 0)).rgb : t_hdr.Load(int3(p, 0)).rgb;
    color += t_glow.SampleLevel(s_glow, p / size, 0).rgb;
    return float4(toneMap(color), 1);
}
#endif


#endif

// -rtx: the entries that write DLSS Ray Reconstruction's guides too (golden_line_guides.hlsli)
#if GL_RTX
GL_RTX_ENTRIES(terrain, TerrainVaryings)
GL_RTXP_ENTRIES(terrain, TerrainVaryings)
#endif
