// The Golden Line's structures: a port of golden-line's src/structures/materials.js (the built material,
// instanced and merged, the weathered masonry of the bridges, the track, the telegraph wires) and
// lineside.js (straw and grit)
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), lit by
// three's MeshStandardNodeMaterial lighting model and the SunlitGroundModel of render/groundlight.js
// (PhysicalLightingModel, MIT License, Copyright (c) 2010-2025 three.js authors).
//
// Instances live in t_instances: four float4 per instance, the three rows of its local-to-world matrix
// and its data (seed, horizon tangent, tunnel depth, tint). A draw names its first instance, its z offset
// (the anchor of its positions less the origin) and its material by push constant.

#include "golden_line_common.hlsli"

struct DrawConstants
{
    float4 p;   // x: first instance, y: z offset, z: material (0 built, 1 straw, 2 grit), w: 1 merged (not instanced)
};
DECLARE_PUSH_CONSTANTS(DrawConstants, draw, 1, 0);

struct StructGlobals
{
    float4 tunnel;   // the nearest bore's entrance and exit z (origin-relative), the eye inside one (0..1),
                     // the brightness of the cold dark in a bore seen from daylight
    float4 cab;      // the engine's firebox glow (origin-relative), 1 while the engine is in the bore
    float4 head;     // its headlamp (origin-relative)
};
cbuffer c_Structures : register(b2)
{
    StructGlobals sg;
};

// textures.js's surface layers: tone, joint, grain, cavity / slope u, slope v, hue, height
Texture2D t_sa0 : register(t3);
Texture2D t_sa1 : register(t4);
Texture2D t_sa2 : register(t5);
Texture2D t_sa3 : register(t6);
Texture2D t_sa4 : register(t7);
Texture2D t_sa5 : register(t8);
Texture2D t_sa6 : register(t9);
Texture2D t_sa7 : register(t10);
Texture2D t_sn0 : register(t11);
Texture2D t_sn1 : register(t12);
Texture2D t_sn2 : register(t13);
Texture2D t_sn3 : register(t14);
Texture2D t_sn4 : register(t15);
Texture2D t_sn5 : register(t16);
Texture2D t_sn6 : register(t17);
Texture2D t_sn7 : register(t18);
StructuredBuffer<float4> t_instances : register(t19);
StructuredBuffer<float4> t_wires : register(t20);   // per span: start xyz + sag, end xyz + thickness
Texture2D t_ivy : register(t21);                   // textures.js's createIvyTexture (sRGB, straight alpha)
SamplerState s_aniso : register(s1);

float4 surfAlbedo(int layer, float2 st, float2 dx, float2 dy)
{
    switch (layer)
    {
    case 0: return t_sa0.SampleGrad(s_aniso, st, dx, dy);
    case 1: return t_sa1.SampleGrad(s_aniso, st, dx, dy);
    case 2: return t_sa2.SampleGrad(s_aniso, st, dx, dy);
    case 3: return t_sa3.SampleGrad(s_aniso, st, dx, dy);
    case 4: return t_sa4.SampleGrad(s_aniso, st, dx, dy);
    case 5: return t_sa5.SampleGrad(s_aniso, st, dx, dy);
    case 6: return t_sa6.SampleGrad(s_aniso, st, dx, dy);
    default: return t_sa7.SampleGrad(s_aniso, st, dx, dy);
    }
}

float4 surfNormal(int layer, float2 st, float2 dx, float2 dy)
{
    switch (layer)
    {
    case 0: return t_sn0.SampleGrad(s_aniso, st, dx, dy);
    case 1: return t_sn1.SampleGrad(s_aniso, st, dx, dy);
    case 2: return t_sn2.SampleGrad(s_aniso, st, dx, dy);
    case 3: return t_sn3.SampleGrad(s_aniso, st, dx, dy);
    case 4: return t_sn4.SampleGrad(s_aniso, st, dx, dy);
    case 5: return t_sn5.SampleGrad(s_aniso, st, dx, dy);
    case 6: return t_sn6.SampleGrad(s_aniso, st, dx, dy);
    default: return t_sn7.SampleGrad(s_aniso, st, dx, dy);
    }
}

// materials.js's KINDS: (layer, 1 / metres, tone, grain), (joint colour, joint amount),
// (roughness, metalness, normal strength, cavity), (hue, weathering)
static const float4 KIND0[20] = {
    float4(6.0, 0.25, 0.16, 0.14),
    float4(1.0, 0.5, 0.34, 0.3),
    float4(0.0, 0.25, 0.28, 0.32),
    float4(2.0, 0.5, 0.3, 0.2),
    float4(3.0, 0.5, 0.36, 0.28),
    float4(6.0, 0.25, 0.05, 0.06),
    float4(6.0, 0.25, 0.0, 0.0),
    float4(6.0, 0.25, 0.1, 0.12),
    float4(7.0, 0.5, 0.28, 0.4),
    float4(7.0, 0.769230769, 0.12, 0.62),
    float4(6.0, 1.0, 0.35, 0.3),
    float4(6.0, 0.25, 0.0, 0.05),
    float4(5.0, 0.333333333, 0.2, 0.32),
    float4(6.0, 0.25, 0.05, 0.1),
    float4(4.0, 1.42857143, 0.22, 0.4),
    float4(7.0, 1.11111111, 0.25, 0.55),
    float4(6.0, 0.25, 0.0, 0.0),
    float4(5.0, 0.416666667, 0.14, 0.34),
    float4(4.0, 1.42857143, 0.3, 0.3),
    float4(6.0, 0.25, 0.2, 0.2),
};
static const float4 KIND1[20] = {
    float4(0.254152094, 0.223227957, 0.174647404, 0.0),
    float4(0.391572478, 0.323143209, 0.238397574, 0.85),
    float4(0.40197778, 0.337163615, 0.242281122, 0.8),
    float4(0.0168073758, 0.0185002201, 0.0231533662, 0.75),
    float4(0.0684781698, 0.0251868596, 0.0129830323, 0.7),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.00699541019, 0.0051815167, 0.00367650732, 0.85),
    float4(0.00242821587, 0.0018211619, 0.00151763492, 0.9),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.0722718507, 0.0612460542, 0.0451862044, 0.85),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.102241733, 0.05612849, 0.010329823, 0.55),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.102241733, 0.086500462, 0.0648032667, 0.5),
    float4(0.0231533662, 0.0176419545, 0.0116122452, 0.35),
    float4(0.0, 0.0, 0.0, 0.0),
};
static const float4 KIND2[20] = {
    float4(0.93, 0.0, 0.9, 0.0),
    float4(0.93, 0.0, 1.0, 0.6),
    float4(0.94, 0.0, 1.0, 0.75),
    float4(0.62, 0.0, 1.0, 0.85),
    float4(0.82, 0.0, 1.0, 0.8),
    float4(0.55, 0.0, 0.2, 0.0),
    float4(0.07, 0.55, 0.12, 0.0),
    float4(0.48, 0.45, 0.3, 0.0),
    float4(0.88, 0.0, 1.0, 0.6),
    float4(0.9, 0.0, 1.2, 0.7),
    float4(0.7, 0.35, 0.6, 0.0),
    float4(0.3, 0.0, 0.0, 0.0),
    float4(0.92, 0.0, 1.0, 0.5),
    float4(0.62, 0.0, 0.2, 0.0),
    float4(0.93, 0.0, 0.7, 0.25),
    float4(0.96, 0.0, 1.3, 0.55),
    float4(0.35, 0.0, 0.0, 0.0),
    float4(0.9, 0.0, 0.8, 0.35),
    float4(0.95, 0.0, 0.8, 0.45),
    float4(0.5, 0.35, 0.4, 0.0),
};
static const float4 KIND3[20] = {
    float4(0.1, 0.35, 0.0, 0.0),
    float4(0.55, 0.35, 0.0, 0.0),
    float4(0.45, 0.45, 0.0, 0.0),
    float4(0.35, 0.3, 0.0, 0.0),
    float4(0.5, 0.5, 0.0, 0.0),
    float4(0.0, 0.2, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.1, 0.25, 0.0, 0.0),
    float4(0.2, 0.35, 0.0, 0.0),
    float4(0.25, 0.5, 0.0, 0.0),
    float4(0.4, 0.5, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.25, 0.45, 0.0, 0.0),
    float4(0.0, 0.3, 0.0, 0.0),
    float4(0.3, 0.3, 0.0, 0.0),
    float4(0.3, 0.35, 0.0, 0.0),
    float4(0.0, 0.0, 0.0, 0.0),
    float4(0.2, 0.45, 0.0, 0.0),
    float4(0.3, 0.45, 0.0, 0.0),
    float4(0.1, 0.4, 0.0, 0.0),
};

float3 hexLin(uint hex)
{
    float3 c = float3((hex >> 16) & 255, (hex >> 8) & 255, hex & 255) / 255.0;
    float3 lo = c / 12.92, hi = pow((c + 0.055) / 1.055, 2.4);
    return float3(c.x <= 0.04045 ? lo.x : hi.x, c.y <= 0.04045 ? lo.y : hi.y, c.z <= 0.04045 ? lo.z : hi.z);
}

// materials.js's house palettes, picked by an instance's tint: renders, brick batches, roofs and doors (sRGB)
static const uint HOUSE_RENDERS[8] = { 0xe4dccb, 0xd9c7a0, 0xcfab74, 0xc7a291, 0xaeb29c, 0xe9e6de, 0xbfa98c, 0xd6d0c2 };
static const uint HOUSE_BRICKS[8] = { 0x9a4f34, 0x8a4a35, 0xa9603c, 0x7c4636, 0x93593f, 0xa05a45, 0x86503a, 0x995038 };
static const uint HOUSE_ROOFS[8] = { 0x93543e, 0x7d4636, 0x59606b, 0x9a6548, 0x4c525c, 0x765045, 0x626772, 0x876152 };
static const uint HOUSE_DOORS[8] = { 0x234a37, 0x6d2621, 0x233a5e, 0xd8d2c0, 0x3b3028, 0x2c5551, 0x5a1f2b, 0x1d3026 };

// Bend a world-space geometric normal by the baked slopes (materials.js's bumped).
float3 bumped(float3 nw, float2 slope, float strength)
{
    bool flat = abs(nw.y) > 0.93;
    float3 tangent = normalize(flat ? float3(1, 0, 0) : float3(nw.z, 0, -nw.x) + float3(1e-5, 0, 0));
    float3 bitangent = flat ? float3(0, 0, 1) : cross(nw, tangent);
    float2 s = (slope - 0.5) * (strength * 4);
    return normalize(nw + tangent * s.x + bitangent * s.y);
}

float3 portalLight() { return lerp(g.fogAway.rgb, g.fogSun.rgb, 0.55) * 0.9 + g.horizonSun.rgb * 0.22; }

// Daylight let in by the two mouths of the nearest bore, at a depth z.
float mouthSpill(float z)
{
    float dOut = max(sg.tunnel.y - z, 0);
    float dIn = max(z - sg.tunnel.x, 0);
    return 70 / (dOut * dOut * 1.1 + 70) + 30 / (dIn * dIn * 1.5 + 30);
}

// ---------------------------------------------------------------------------------------------
// three's MeshStandardNodeMaterial under the sun (its light carrying the baked hill shadow), the
// hemisphere light and the sky's environment; with SunlitGroundModel's lift, glow and specular share.

struct Surface
{
    float3 albedo;
    float roughness;
    float metalness;
    float3 n;            // shading normal (world)
    float3 geometric;    // geometric normal (world), for the geometry roughness
    float horizon;       // how much of the sun the skyline lets through
    float ao;
    float3 emissive;
    float lift;
    float3 glow;
    float specular;      // share of the mirror-like response kept
    bool receive;        // whether the sun's shadow cascades darken it (three's receiveShadow)
    float3 shadowAt;     // where it reads them (the material's receivedShadowPositionNode)
    float2 pixel;        // SV_Position.xy (the filter's noise)
};

Surface newSurface()
{
    Surface s = (Surface)0;
    s.roughness = 1;
    s.horizon = 1;
    s.ao = 1;
    s.specular = 1;
    s.receive = false;
    return s;
}

// The surface receives the sun's shadows, read at `at` (render space), for the pixel at `pixel`.
void receiveAt(inout Surface s, float3 at, float2 pixel)
{
    s.receive = true;
    s.shadowAt = at;
    s.pixel = pixel;
}

// three's offset receiver for thin things: out along the geometric normal, further with distance.
float3 normalOffset(float3 world, float3 normal)
{
    float depth = dot(world - g.cameraPos.xyz, g.cameraForward.xyz);
    return world + normalize(normal) * max(0.14, depth * 0.003);
}

float3 envSpecular(float3 R, float roughness)
{
    float3 sharp = skyColor(normalize(R), false, true, true, true, false, 0);
    float3 blurred = envRadiance(R);
    return lerp(sharp, blurred, sstep(0.05, 0.75, roughness));
}

float3 shade(Surface s, float3 world)
{
    float3 V = normalize(g.cameraPos.xyz - world);
    float3 dxy = max(abs(ddx(s.geometric)), abs(ddy(s.geometric)));
    float r = min(max(s.roughness, 0.0525) + max(max(dxy.x, dxy.y), dxy.z), 1.0);
    float3 n = s.n;
    float metal = s.metalness;
    float3 albedo = s.albedo;
    GL_SET_GUIDES(albedo, metal, n, r);
    float dotNV = saturate(dot(n, V));
    float3 specularColor = 0.04;
    float3 specularBlended = lerp(specularColor, albedo, metal);
    float3 diffuseColor = albedo * (1 - metal);
    float2 dfg = DFG(r, dotNV);
    float Ess = dfg.x + dfg.y;
    float3 msComp = specularBlended * (1 / Ess - 1) + 1;
    float Ems = 1 - Ess;
    float3 FssEssD = specularColor * dfg.x + dfg.y;
    float3 FavgD = specularColor + (1 - specularColor) * 0.047619;
    float3 singleD = FssEssD;
    float3 multiD = FssEssD * FavgD / (1 - Ems * FavgD) * Ems;
    float3 FssEssM = albedo * dfg.x + dfg.y;
    float3 FavgM = albedo + (1 - albedo) * 0.047619;
    float3 single_ = lerp(singleD, FssEssM, metal);
    float3 multi = lerp(multiD, FssEssM * FavgM / (1 - Ems * FavgM) * Ems, metal);

    float3 L = g.lightDir.xyz;
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * s.horizon * (s.receive ? sunShadow(s.shadowAt, s.pixel) : 1);
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * lightColor;
    float3 F = F_Schlick(specularColor, 1.0, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * diffuseColor / PI * (1 - F);
    // (the share squared for the sun: SunlitGroundModel scales the specular summed so far after each light, the
    // sun's again after the headlight's, which three runs after it, by day too at intensity 0)
    float3 directSpecular = irradiance * BRDF_GGX(L, V, n, specularBlended, r) * msComp * s.specular * s.specular;
    // SunlitGroundModel: stones and blades that stand up catch the sun on their sides
    directDiffuse += lightColor * diffuseColor * max(s.lift - dotNL, 0) / PI;
    directDiffuse += lightColor * s.glow;
    // the engine's headlight after dusk: plain physical shading, no shadow (the lift and glow are the sun's)
    if (g.headPos.w > 0)
    {
        float3 Lh;
        float3 headColor = headlightAt(world, Lh);
        float3 headIrradiance = saturate(dot(n, Lh)) * headColor;
        float3 Fh = F_Schlick(specularColor, 1.0, saturate(dot(V, normalize(Lh + V))));
        directDiffuse += headIrradiance * diffuseColor / PI * (1 - Fh);
        directSpecular += headIrradiance * BRDF_GGX(Lh, V, n, specularBlended, r) * msComp * s.specular;
    }

    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * diffuseColor / PI * (1 - (singleD + multiD));
    float3 cosineIrradiance = envRadiance(n) * g.bounce.w;
    indirectDiffuse += diffuseColor * (1 - (singleD + multiD)) * cosineIrradiance;
    float3 R = reflect(-V, n);
    float3 indirectSpecular = (envSpecular(R, r) * g.bounce.w * single_ + multi * cosineIrradiance) * s.specular;
#if GL_RTX_SHADOWS
    // -rtx with the lighting on: the sky's share by a ray, and the light it brings back
    indirectDiffuse = rtxAmbient(indirectDiffuse, diffuseColor * (1 - (singleD + multiD)), world, n, s.pixel, 0.0);
#endif
    float aoExp = exp2(-(1.0 + 16.0 * r));
    float aoSpecular = saturate(s.ao - (1 - pow(dotNV + s.ao, aoExp)));
    indirectDiffuse *= s.ao;
    indirectSpecular *= aoSpecular;
    float3 color = directDiffuse + indirectDiffuse + directSpecular + indirectSpecular + s.emissive;
    return applyFog(max(color, 0), world);
}

// ---------------------------------------------------------------------------------------------
// Instanced prefabs: built things (sleepers, fittings, poles, fences, mileposts, walls, stones),
// bales (straw) and the grit at the ballast's foot.

struct BuiltVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float3 color : COLOR;
    float4 info : INFO;      // kind, id, mode, horizon
    uint instance : SV_InstanceID;
};

struct BuiltVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float3 color : COLOR;
    nointerpolation float4 info : INFO;
    nointerpolation float4 data : DATA;   // seed, horizon, tunnel, tint
    float clip : SV_ClipDistance;
};

void built_vs(BuiltVertex v, out BuiltVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    uint i = (uint(draw.p.x) + v.instance) * 4;
    float4 r0 = t_instances[i], r1 = t_instances[i + 1], r2 = t_instances[i + 2];
    float4 data = t_instances[i + 3];
    float3 local = v.position;
    // Sleepers and loose stones deep in a bore are drawn in to nothing for an eye out in the daylight.
    if (data.z > 0.97 && sg.tunnel.z < 0.5)
    {
        local = 0;
    }
    float3 world = float3(dot(r0, float4(local, 1)), dot(r1, float4(local, 1)), dot(r2, float4(local, 1)));
    world.z += draw.p.y;
    // the instance's normal matrix: the cofactors of its 3x3 (normalised after)
    float3 c0 = float3(r0.x, r1.x, r2.x), c1 = float3(r0.y, r1.y, r2.y), c2 = float3(r0.z, r1.z, r2.z);
    float3 n = cross(c1, c2) * v.normal.x + cross(c2, c0) * v.normal.y + cross(c0, c1) * v.normal.z;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = normalize(n);
    o.uv = v.uv;
    o.color = v.color;
    o.info = v.info;
    o.data = data;
    o.clip = mirrorClip(world);
}

float4 built_ps(BuiltVaryings i, bool front : SV_IsFrontFace GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float3 nw = normalize(i.normal);
    float mode = draw.p.z;
    Surface s = newSurface();
    receiveAt(s, i.world, i.position.xy);
    s.geometric = nw;
    float seed = i.data.x;
    if (mode > 1.5)
    {
        // lineside.js's gritMaterial: a stone this small is never black on its shaded side
        float3 colour = i.color * (frac(seed * 17.3) * 0.5 + 0.72);
        s.albedo = colour;
        s.roughness = 0.96;
        s.n = nw;
        s.horizon = horizonVisibility(i.data.y);
        s.emissive = colour * (g.bounce.rgb * 0.8 + g.mid.rgb * 0.13);
        return float4(shade(s, i.world), 1);
    }
    if (mode > 0.5)
    {
        // lineside.js's strawMaterial (double sided): strands wound round the bale, bounce off the field
        nw = front ? nw : -nw;
        float wound = N(i.uv * float2(1.7, 0.23) + float2(seed, seed * 3.7)).b;
        float clumps = N(i.uv * float2(0.55, 0.4) + float2(seed * 5.1, seed)).g;
        float batch = (frac(seed * 13.7) - 0.5) * 0.3 + 1;
        float3 colour = i.color * ((wound - 0.5) * 1.25 + 1) * ((clumps - 0.5) * 0.55 + 1) * batch;
        float horizon = horizonVisibility(i.data.y);
        float3 toEye = normalize(g.cameraPos.xyz - i.world);
        float grazing = pow(saturate(1 - abs(dot(nw, toEye))), 2);
        float into = pow(saturate(dot(-toEye, g.sunDir.xyz)), 3);
        float3 fringe = colour * g.sunColor.rgb * (g.sunColor.w * 0.2) * into * grazing * horizon * g.lightDir.w * 1.9;
        s.albedo = colour;
        s.roughness = 0.97;
        s.n = nw;
        s.geometric = nw;
        s.horizon = horizon;
        s.emissive = fringe + colour * g.bounce.rgb * 1.05 + colour * g.horizonSun.rgb * 0.09;
        return float4(shade(s, i.world), 1);
    }

    // materials.js's makeBuilt(true), or makeBuilt(false) for a merged mesh (no instance: no tint, no tunnel)
    bool merged = draw.p.w > 0.5;
    int kind = int(i.info.x + 0.5);
    float4 p0 = KIND0[kind], p1 = KIND1[kind], p2 = KIND2[kind], p3 = KIND3[kind];
    float2 st = i.uv * p0.y;
    int layer = int(p0.x + 0.5);
    float2 dx = ddx(st), dy = ddy(st);
    float4 a = surfAlbedo(layer, st, dx, dy);
    float4 b = surfNormal(layer, st, dx, dy);
    float3 colour = i.color;
    // Values constant over a surface still arrive with rounding noise once interpolated, and a hash blows
    // that noise up into per-pixel speckle: snap them to whole numbers before using them as keys.
    float tintKey = floor(i.data.w * 997 + 0.5) / 997;
    float seedKey = floor(seed * 997 + 0.5);
    if (!merged)
    {
        // each house takes its own render colour, brick batch, roof and paintwork from its tint
        float mode = i.info.z;
        if (abs(mode - 1) < 0.5)
        {
            colour = hexLin(HOUSE_RENDERS[int(frac(tintKey * 7.31) * 7.999)]);
        }
        if (abs(mode - 2) < 0.5)
        {
            colour = hexLin(HOUSE_BRICKS[int(frac(tintKey * 7.31 + 0.37) * 7.999)]);
        }
        if (abs(mode - 3) < 0.5)
        {
            colour = hexLin(HOUSE_ROOFS[int(frac(tintKey * 7.31 + 0.61) * 7.999)]);
        }
        if (abs(mode - 4) < 0.5)
        {
            colour = hexLin(HOUSE_DOORS[int(frac(tintKey * 7.31 + 0.83) * 7.999)]);
        }
        // sleepers: some fresh and black with creosote, others bleached silver-grey by years of weather
        if (abs(mode - 5) < 0.5)
        {
            colour = lerp(i.color, hexLin(0x7a6f62), sstep(0.25, 0.92, frac(seed * 7.7)));
        }
        colour *= (frac(seed * 13.7) - 0.5) * 0.2 + 1;
    }
    float3 P = i.world;
    float weather = N((P.xz + float2(P.y * 0.8, P.y * 0.37)) / 8).g - 0.5;
    float3 c = colour * ((a.r - 0.5) * (p0.z * 2) + 1);
    c *= (a.b - 0.5) * (p0.w * 2) + 1;
    c *= 1 + float3(0.34, 0.04, -0.3) * ((b.z - 0.5) * p3.x);
    c = lerp(c, p1.xyz, a.g * p1.w);
    c *= lerp(1, a.a, p2.w);
    c *= weather * p3.y + 1;
    // Window glass: dark and mirror-like by day; at dusk some panes light from within, with soft pools of
    // light and shade in the room and a drawn curtain in some, never a flat slab of colour.
    float lamps = g.mirror.z;
    float h1 = frac(sin(floor(i.info.y + 0.5) * 12.9898 + seedKey * 0.7853) * 43758.5453);
    float h2 = frac(h1 * 17.31 + 0.27);
    float lit = h1 <= 0.46 ? 1 : 0;
    float drape = N(i.uv * float2(0.19, 0.11) + float2(h2, h1)).r;
    float3 room = lerp(float3(1.0, 0.47, 0.14), float3(1.0, 0.66, 0.3), h2) * ((drape * 0.9 + 0.45) * (h2 * 0.8 + 0.5));
    float3 glow = 0;
    glow = kind == 6 ? room * (lit * lamps * 1.05) : kind == 11 ? float3(1.0, 0.6, 0.22) * (lamps * 5.5) : glow;
    glow = kind == 16 ? i.color * (lamps * 3.2 + 0.25) : glow;
    float tun = i.data.z;
    s.albedo = c;
    s.roughness = p2.x + (a.b - 0.5) * 0.12;
    s.metalness = p2.y;
    s.n = bumped(nw, b.xy, p2.z);
    // inside a bore the only daylight on the permanent way comes from the two mouths
    s.emissive = glow + (merged ? 0 : c * portalLight() * (mouthSpill(P.z) * tun * 0.55) + c * (tun * 0.011));
    s.ao = 1 - tun * 0.9;
    s.horizon = horizonVisibility(i.data.y) * (1 - tun);
    return float4(shade(s, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Merged meshes (the bridges): positions already in the bridge's frame, at the push constant's z offset.
// The masonry carries aStone (in COLOR and INFO.x) and aWall (INFO.yzw); the iron its colour and info.

struct MergedVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float3 color : COLOR;
    float4 info : INFO;
};

void merged_vs(MergedVertex v, out BuiltVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.color = v.color;
    o.info = v.info;
    o.data = float4(0, v.info.w, 0, 0);
    o.clip = mirrorClip(world);
}

// materials.js's masonry: weathered ashlar for the viaducts and bridges (streaks, moss, soot)
float4 masonry_ps(BuiltVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    // aStone: x = metres below the ledge above (streaks), y = metres above ground (damp), z = occlusion, w = soot
    // aWall:  x = warmth 0..1, y = horizon tangent, z = part (0 wall, 1 dressed stone, 2 coping, 3 deck,
    //         4 pitching, 5 arch reveal, 7 rock-faced stone and natural rock)
    float4 st4 = float4(i.color, i.info.x);
    float3 wall = i.info.yzw;
    float part = wall.z;
    bool dressed = abs(part - 1) < 0.5 || abs(part - 5) < 0.5;
    bool coping = abs(part - 2) < 0.5;
    bool deck = abs(part - 3) < 0.5;
    bool pitched = abs(part - 4) < 0.5;
    bool rubble = abs(part - 7) < 0.5;
    float2 uv = i.uv;
    float2 st = rubble ? uv * 0.31 : deck ? uv : pitched ? uv * float2(0.074, 0.148) : (dressed || coping) ? uv * 0.19 : uv * 0.25;
    int layer = (deck || pitched || rubble) ? 4 : (dressed || coping) ? 5 : 0;
    float2 dx = ddx(st), dy = ddy(st);
    float4 a = surfAlbedo(layer, st, dx, dy);
    float4 b = surfNormal(layer, st, dx, dy);
    float3 c = lerp(hexLin(0x858279), hexLin(0x8f8272), wall.x);
    c *= (a.r - 0.5) * (rubble ? 0.3 : dressed ? 0.34 : pitched ? 0.95 : 0.62) + 1;
    c *= (a.b - 0.5) * 0.62 + 1;
    c *= 1 + float3(0.22, 0.03, -0.2) * ((b.z - 0.5) * 0.55);
    // here and there a rust-brown or dark replacement block
    c = lerp(c, c * float3(1.12, 0.86, 0.66), sstep(0.84, 0.95, b.z) * 0.6);
    c = lerp(c, c * 0.55, sstep(0.82, 0.95, a.r) * 0.8);
    // dressed joints are pale lime mortar; rubble joints are packed with dark soil
    c = lerp(c, (pitched || rubble) ? hexLin(0x5a5340) : hexLin(0xaaa598), a.g * (rubble ? 0.22 : dressed ? 0.4 : pitched ? 0.42 : 0.68));
    c *= lerp(1, a.a, (pitched || rubble) ? 0.44 : 0.72);
    c = dressed ? c * 1.3 : c;
    // quarried rock: browner and darker than the dressed work, blotched with iron and green with growth
    float growth = N(uv / float2(4, 2) + float2(0.53, 0.19)).g * 0.68 + N(uv).g * 0.32;
    c = rubble ? lerp(c * float3(0.47, 0.43, 0.35), hexLin(0x33351a), sstep(0.5, 0.67, growth) * 0.85) : c;

    // Broad weathering: soot-brown blotches and pale lichen, at two scales that never line up.
    float3 P = i.world;
    float2 flat2 = float2(P.x + P.z * 0.71, P.y);
    float big = N(flat2 / 32).g;
    float mid = N(flat2 / float2(8, 8) + float2(0.37, 0.19)).g;
    float huge = N((P.xz + float2(P.y * 0.31, 0)) / 128).r;
    c *= (huge - 0.5) * 0.42 + 1;
    c = lerp(c, c * float3(0.55, 0.52, 0.5), sstep(0.52, 0.76, big) * 0.75);
    c = lerp(c, hexLin(0xb3ae98), sstep(0.66, 0.84, mid) * sstep(0.35, 0.65, 1 - big) * 0.42);

    // Water runs from every ledge and weep hole: pale lime streaks and dark damp ones.
    float run = uv.x + P.x * 0.13;
    float streakA = N(float2(run / 5.2, P.y / 48)).g;
    float streakB = N(float2(run / 2.9 + 0.43, P.y / 24)).b;
    float streakC = N(float2(run / 7.4 + 0.71, P.y / 64)).g;
    float under = exp(st4.x * -0.085) * step(part, 0.5) * (pitched ? 0 : 1);
    float pale = sstep(0.52, 0.72, streakA * 0.65 + streakB * 0.35) * under;
    float dark = sstep(0.5, 0.7, streakC * 0.7 + streakB * 0.3) * (under * 0.8 + 0.22);
    c = lerp(c, c * 0.4, dark * 0.85);
    // (fainter on the face of a portal, which the exit shot sees in full sun: there they read as paint runs)
    bool portalFace = abs(part - 0.3) < 0.1;
    c = lerp(c, hexLin(0xc9c5b8), pale * (portalFace ? 0.34 : 0.7));
    // black crust gathers just beneath every projecting course
    c *= 1 - exp(st4.x * -1.9) * 0.42 * step(part, 0.5);
    // stone pitching on the cutting sides: darker, rubbly, with grass and moss thick in its joints
    float sod = N(uv / float2(8, 8) + float2(0.13, 0.57)).g * 0.5
        + N(uv / 2).b * 0.25 + N(uv / 16 + float2(0.71, 0.3)).r * 0.36
        + a.g * 0.2 + sstep(0.5, 0.75, big) * 0.08;
    c = pitched ? c * 0.62 * float3(0.97, 0.99, 1.0) : c;
    float course = sstep(0.9, 0.97, frac(uv.y / 0.62 + N(uv / 8).g * 0.35));
    c *= 1 - course * (pitched ? 0.4 : 0);
    c = lerp(c, lerp(hexLin(0x34351a), hexLin(0x756a36), N(uv).b), sstep(0.55, 0.8, sod) * (pitched ? 0.95 : 0));

    // Moss and black algae on the tops, under the string courses and where the piers stand in damp ground.
    float3 nw = normalize(i.normal);
    float mossNoise = N((P.xz + P.y * 0.5) / 4).g * 0.6 + N(P.xz + P.y).b * 0.4;
    float up = sstep(0.55, 0.9, nw.y);
    float footing = sstep(4.5, 0.3, st4.y);
    float capMoss = (coping ? 0.34 : 0) + up * 0.5;
    float mossMask = sstep(0.66, 0.84, mossNoise + capMoss * 0.2 + footing * 0.2 + sstep(1.2, 0.1, st4.x) * 0.09);
    float mossAmount = mossMask * max(max(capMoss, footing), sstep(2.5, 0.2, st4.x) * 0.45) * (deck ? 0 : 1);
    float3 mossColour = lerp(hexLin(0x343620), hexLin(0x5d582e), mossNoise);
    c = lerp(c, mossColour, clamp(mossAmount, 0, 0.8));
    // lichen speckle and dark weather on the tops
    c = lerp(c, c * 0.62, up * sstep(0.4, 0.7, mid) * (deck ? 0 : 0.7));

    // Deck: oily cinders beside the ballast.
    c = deck ? hexLin(0x514a42) * ((a.r - 0.5) * 0.7 + 1) * a.a : c;
    // Locomotive soot above the mouth of a bore.
    c = lerp(c, float3(0.012, 0.011, 0.01), clamp(st4.w * (mid * 0.7 + 0.5), 0, 0.9));

    bool reveal = abs(part - 5) < 0.5;
    Surface s = newSurface();
    receiveAt(s, i.world, i.position.xy);
    s.geometric = nw;
    s.albedo = c * st4.z;
    s.roughness = 0.94 - dark * 0.12;
    s.n = bumped(nw, b.xy, rubble ? 0.5 : pitched ? 0.62 : 1.15);
    s.ao = st4.z;
    s.emissive = reveal ? c * portalLight() * (sg.tunnel.z * 0.05) : 0;
    // No direct sun on the arch reveal: the reveal keeps the soft glow from the mouth.
    s.horizon = reveal ? 0 : horizonVisibility(wall.y);
    return float4(shade(s, P), 1);
}

// ---------------------------------------------------------------------------------------------
// The track: ballast and rails, one mesh per chunk (materials.js's track, a SunlitGroundMaterial)

struct TrackVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 track : TRACK;    // kind (0 ballast, 1 running surface, 2 rail, 3 fishplate, 4/5 head sides, 6 web), horizon, tunnel, d
    float2 side : SIDE;      // a rail vertex's lateral offset from the rail centre (x, z)
};

struct TrackVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 track : TRACK;
    float widen : WIDEN;
    float clip : SV_ClipDistance;
};

void track_vs(TrackVertex v, out TrackVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    // A rail narrower than a pixel is widened to about one, and dimmed in proportion: one steady line.
    float viewZ = dot(world - g.cameraPos.xyz, g.cameraForward.xyz);
    float pixel = max(viewZ, 0.5) * 2 * length(g.cameraUp.xyz) / g.tone.z;
    float widen = clamp(pixel * 0.85 / 0.075, 1, 3.4);
    world += float3(v.side.x, 0, v.side.y) * (widen - 1);
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.track = v.track;
    o.widen = widen;
    o.clip = mirrorClip(world);
}

// The track into a sun cascade: as laid, unwidened (materials.js's castShadowPositionNode).
void track_shadow_vs(float3 at : POSITION, out float4 position : SV_Position)
{
    float3 world = at;
    world.z += draw.p.y;
    position = mul(g.worldToClip, float4(world, 1));
}

float4 track_ps(TrackVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float kind = i.track.x;
    bool isBallast = kind < 0.5;
    bool isTop = abs(kind - 1) < 0.5;
    bool isHeadSide = abs(kind - 4) < 0.5;
    bool isHeadOuter = abs(kind - 5) < 0.5;
    bool isPlate = abs(kind - 3) < 0.5;
    bool isWeb = abs(kind - 6) < 0.5;
    float d = i.track.w;
    float tun = i.track.z;
    float3 P = i.world;
    float2 st = i.uv;
    float2 dx = ddx(st), dy = ddy(st);
    float4 a = surfAlbedo(4, st, dx, dy);
    float4 b = surfNormal(4, st, dx, dy);
    float broad = N(P.xz / 16).g;
    float fine = N(P.xz / 2).b;

    // In a bore, seen from daylight, the ballast is lost in the dark after a few paces and left off.
    float inBore = min(sg.tunnel.y - P.z, P.z - sg.tunnel.x);
    float fromIn = P.z - sg.tunnel.x, toOut = sg.tunnel.y - P.z;
    float yards = g.cameraPos.z > sg.tunnel.y ? toOut : g.cameraPos.z < sg.tunnel.x ? fromIn : min(fromIn, toOut);
    bool lost = inBore > 0 && yards > (isBallast ? 18 : 30) && sg.tunnel.z < 0.5;
    float edge = abs(d) + (N(P.xz / 2).g - 0.5) * 1.1 + (a.a - 0.6) * -0.22;
    bool keep = (!isBallast || edge < 3.02 || (tun > 0.0005 && abs(d) < 2.95)) && !lost;
    if (!keep)
    {
        discard;
    }

    float3 stone = hexLin(0x918270) * ((a.r - 0.5) * 0.92 + 1) * ((a.b - 0.5) * 0.5 + 1);
    // drifts of different size and weathering: pale new ballast, dark oily patches, hand-sized clumps
    float drift = N(P.xz / float2(4, 4) + float2(0.17, 0.71)).b;
    float lump = N(P.xz / 2).a;
    stone *= ((drift - 0.5) * 0.7 + 1) * ((lump - 0.45) * 0.75 + 1);
    stone *= 1 + float3(0.42, 0.06, -0.34) * (b.z - 0.5);
    float brake = sstep(0.55, 0.06, abs(abs(d) - 0.75));
    stone = lerp(stone, stone * float3(1.05, 0.72, 0.5), brake * 0.85);
    stone *= 1 - sstep(0.42, 0.08, abs(d)) * 0.34 * (broad + 0.45);
    stone *= sstep(1.55, 2.3, abs(d)) * 0.16 + 1;
    stone *= (a.a * 0.86 + 0.14) * ((broad - 0.5) * 0.34 + 1);
    // beyond the reach of the real sleepers they are painted into the ballast, filtered against shimmer
    float dist = length(P - g.cameraPos.xyz);
    float phase = frac(st.x / 0.65);
    float blur = fwidth(st.x / 0.65);
    float bar = lerp(step(phase, 0.39), 0.39, sstep(0.18, 0.55, blur));
    float farSleeper = bar * step(abs(d), 1.28) * sstep(300, 380, dist);
    stone = lerp(stone, hexLin(0x3a2d22), farSleeper);

    float grime = N(float2(P.x * 2, P.z) / 4).g;
    float3 rust = lerp(hexLin(0x5c3822), hexLin(0x7c4a28), grime) * ((fine - 0.5) * 0.6 + 1);
    float3 headSide = lerp(rust, hexLin(0x9a8c7c), sstep(0.35, 0.65, grime) * 0.65);
    float3 steel = lerp(hexLin(0xcdc4b6), hexLin(0xa8998a), sstep(0.45, 0.75, broad));
    float jointPhase = frac(st.x / 18.3) * 18.3;
    float gap = step(jointPhase, 0.014);
    float3 headOuter = lerp(rust, hexLin(0x80654e), sstep(0.3, 0.7, grime) * 0.5);
    float3 metalColour = isTop ? steel : isHeadSide ? headSide : isHeadOuter ? headOuter : isPlate ? rust * 0.62 : isWeb ? rust * 0.3 : rust;
    metalColour *= 1 - gap * (isTop || isHeadSide ? 0.85 : 0);
    float thinned = 1 - 1 / i.widen;
    // seen from afar the head is the line that matters: it takes on the shine of the running surface
    bool farHead = (isHeadSide || isHeadOuter) && i.widen > 1.02;
    float farShine = sstep(1.05, 1.9, i.widen);
    metalColour = farHead ? lerp(metalColour, steel * 0.8, farShine) : metalColour;
    metalColour = lerp(metalColour, hexLin(0x8a7d70), thinned * 0.3);

    // to an eye out in the daylight the way into a bore goes black within a few yards, track and all
    float gone = sstep(0.1, 0.85, tun) * (1 - sg.tunnel.z);
    float seen = 1 - gone * 0.93;
    Surface s = newSurface();
    receiveAt(s, i.world, i.position.xy);
    float3 ng = normalize(i.normal);
    s.geometric = ng;
    s.albedo = (isBallast ? stone : metalColour) * seen;
    float sideRough = farHead ? lerp(0.5, 0.3, farShine) : isHeadSide ? 0.4 : 0.74;
    float sideMetal = farHead ? lerp(0.5, 0.92, farShine) : isHeadSide ? 0.72 : 0.3;
    s.roughness = isBallast ? 0.95 : isTop ? broad * 0.16 + 0.2 : sideRough;
    s.metalness = isBallast ? 0 : isTop ? 0.96 : sideMetal;
    s.n = isBallast ? bumped(ng, b.xy, 1.2) : ng;
    s.horizon = horizonVisibility(i.track.y) * (1 - tun);
    s.ao = (1 - tun * 0.9) * (isBallast ? g.cloudShade.w * 0.7 + 0.3 : 1);
    // broken stone catches the low sun on its upturned faces, whichever way the shoulder slopes
    float stoneFace = clamp((b.x - 0.5) * 1.5 + (b.z - 0.5) * 0.7 + 0.46, 0.04, 0.9);
    s.lift = isBallast ? stoneFace * (1 - tun) : 0;
    s.specular = isBallast ? 0.12 : 1;
    // the crown of a rail is rounded, so it carries a sliver of sun far along the line: the bright thread
    float3 toEye = normalize(g.cameraPos.xyz - P);
    float3 halfV = normalize(toEye + g.sunDir.xyz);
    float along = halfV.z;
    float lobe = exp(along * along * -120) + exp(along * along * -9) * 0.16;
    float glint = lobe * sstep(0.92, 0.35, abs(halfV.x)) * step(0, halfV.y);
    float grazing = pow(1 - saturate(toEye.y), 2) * 0.8 + 0.2;
    float glintShare = glint * grazing * 0.46 * g.lightDir.w * (1 - tun);
    float spill = mouthSpill(P.z);
    float dOut = max(sg.tunnel.y - P.z, 0);
    // far down the bore the running surfaces still catch the daylight ahead
    float thread = exp(dOut * -0.018) * 0.2 + spill * 0.7;
    float3 threadLight = portalLight() * (thread * tun) * (isTop ? 1.1 : isBallast ? 0 : 0.05);
    float3 stoneSpill = isBallast ? stone * (portalLight() * (spill * 0.6) + 0.006) * tun : 0;
    // low sun reaching in at the way out: the last yards of rail blaze and the ballast between warms
    float run = dOut / max(g.sunDir.z, 0.3);
    float mx = d + g.sunDir.x * run, my = (isBallast ? -0.3 : 0) + g.sunDir.y * run;
    float arch = my < 3 ? 5 - abs(mx) : 5 - length(float2(mx, my - 3));
    float soft = run * 0.02 + 0.16;
    float reach = sstep(-soft, soft, arch) * g.lightDir.w * tun;
    float3 sunBeam = g.sunColor.rgb * g.sunColor.w / PI;
    float3 sunOnBed = sunBeam * reach * (isBallast ? stone * 0.55 : isTop ? steel * (glint * 1.8 + 0.2) : metalColour * 0.25);
    // a thread of sky light stays on the crown whatever the angle, as on any polished rail
    float3 sheen = g.horizonSun.rgb * (sstep(40, 6, dist) * 0.13 + 0.07) * (1 - tun);
    float headShare = isTop ? 1 - thinned * 0.35 : farHead ? farShine * 0.35 : 0;
    s.glow = glintShare * headShare;
    s.emissive = (sheen * headShare + threadLight + stoneSpill + sunOnBed) * seen;
    return float4(shade(s, P), 1);
}

// ---------------------------------------------------------------------------------------------
// Telegraph wires: a strip of 12 segments per span, sagging, turned to face the camera and never
// thinner than a pixel; the coverage of a wire thinner than that is its alpha.

struct WireVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float cover : COVER;
    float clip : SV_ClipDistance;
};

void wire_vs(uint id : SV_VertexID, uint instance : SV_InstanceID, out WireVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float4 A = t_wires[instance * 2], B = t_wires[instance * 2 + 1];
    float t = float(id >> 1) / 12.0;
    float s = (id & 1) ? 1.0 : -1.0;
    float3 a = A.xyz + float3(0, 0, draw.p.y), b = B.xyz + float3(0, 0, draw.p.y);
    float sag = A.w * t * (1 - t) * 4;
    float3 pos = lerp(a, b, t) - float3(0, sag, 0);
    float3 dirT = b - a - float3(0, A.w * (1 - t * 2) * 4, 0);
    float3 toCam = g.cameraPos.xyz - pos;
    float3 sideDir = normalize(cross(dirT, toCam) + float3(0, 1e-5, 0));
    float viewZ = dot(pos - g.cameraPos.xyz, g.cameraForward.xyz);
    float pixel = max(viewZ, 0.3) * 2 * length(g.cameraUp.xyz) / g.tone.z;
    float halfW = max(B.w * 0.5, pixel * 0.5);
    float3 world = pos + sideDir * (s * halfW);
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.cover = saturate(B.w / (halfW * 2));
    o.clip = mirrorClip(world);
}

float4 wire_ps(WireVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    Surface s = newSurface();
    // (materials.js: the world direction (0, 0.8, -0.6), up and away from the sun, as the normal)
    float3 n = normalize(float3(0, 0.8, -0.6));
    s.albedo = hexLin(0x2e2a26);
    s.roughness = 0.45;
    s.metalness = 0.6;
    s.n = n;
    s.geometric = n;
    float3 color = shade(s, i.world);
#if WIRE_COVERAGE
    // (in a multisampled target: opaque, its coverage the share of the pixel's samples, as three's wire)
    return float4(color, i.cover);
#else
    return float4(color * i.cover, i.cover);
#endif
}

// ---------------------------------------------------------------------------------------------
// The tunnels (materials.js's lining, ivy, straw and turf): the bore's lining, unlit but for the daylight
// let in by its mouths, its oil lamps and the engine's own lights; the ivy and scrub over a portal, the
// rough turf on the slopes of its cutting and the long grass hanging on its banks.

// How much of the sun reaches a point of the bore through the way out: follow the ray toward the sun to
// the plane of the mouth and see whether it passes under the arch (metres short of that plane, lateral
// and height from the rail). The edge softens the further the light has come.
float mouthSun(float toExit, float lateral, float height)
{
    float run = max(toExit, 0) / max(g.sunDir.z, 0.3);
    float x = lateral + g.sunDir.x * run, y = height + g.sunDir.y * run;
    float arch = y < 3 ? 5 - abs(x) : 5 - length(float2(x, y - 3));
    float soft = run * 0.02 + 0.16;
    return sstep(-soft, soft, arch) * g.lightDir.w;
}

float3 sunBeam() { return g.sunColor.rgb * (g.sunColor.w / PI); }

// The yards of bore between a point and the mouth the viewer looks in at (the nearer one from inside).
float yardsIn(float fromIn, float toOut)
{
    return g.cameraPos.z > sg.tunnel.y ? toOut : g.cameraPos.z < sg.tunnel.x ? fromIn : min(fromIn, toOut);
}

struct LiningVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 ln : LINE;        // metres from the entrance, metres to the exit, lateral, height above rail
    float part : PART;       // 0 brickwork, 1 rib, 2 floor, 3 iron pipe, 4 recess, 5 lamp glass, 6 dressed stone, 7 drain ledge
};

struct LiningVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 ln : LINE;
    float part : PART;
};

void lining_vs(LiningVertex v, out LiningVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.ln = v.ln;
    o.part = v.part;
}

// The light of one mouth on the lining: its opening's solid angle falls with distance, plus a faint long
// bounce; and its reflection in the wet brick.
float2 mouthLight(float dz, float forward, float strength, float4 l, float3 n, float3 bounced, float wet, float4 a)
{
    float dd = max(dz, 0);
    float3 toMouth = normalize(float3(-l.z * 0.8, (3.6 - l.w) * 0.8, forward * (dd + 2.5)));
    float near = 40 / (dd * dd * 1.6 + 40);
    float bounce = exp(dd * -0.03) * 0.036;
    float facing = clamp(dot(n, toMouth) * 0.85 + 0.22, 0, 1);
    float glance = pow(max(dot(bounced, toMouth), 0), 18) * (wet * 0.9 + 0.1);
    // light thrown about between the walls close to a mouth reaches faces that cannot see it
    float diffuse = (near * 0.5 + bounce * 2.2) * facing + exp(dd * -0.14) * 0.04;
    // each brick takes the shine a little differently, which breaks the reflection into courses
    float course = (sstep(0.25, 0.8, a.r) * 0.8 + 0.35) * (1 - a.g);
    return float2(diffuse, glance * course * (near * 0.17 + exp(dd * -0.022) * 0.1)) * strength;
}

static const float LAMP_FREE = 100;   // tunnel.js's LAMP_FREE

float4 lining_ps(LiningVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float4 l = i.ln;
    float part = i.part;
    bool rib = abs(part - 1) < 0.5, floor_ = abs(part - 2) < 0.5, pipe = abs(part - 3) < 0.5;
    bool recess = abs(part - 4) < 0.5, glass = abs(part - 5) < 0.5, stone = abs(part - 6) < 0.5;
    bool ledge = abs(part - 7) < 0.5;
    float2 uv = i.uv;
    float3 P = i.world;
    float2 st = uv * 0.5;
    float2 dx = ddx(st), dy = ddy(st);
    float4 a = surfAlbedo(1, st, dx, dy);
    float4 b = surfNormal(1, st, dx, dy);
    // On the walls and vault uv is [metres along the bore, metres of arc round the section], so a pattern
    // narrow in u and long in v runs the way water does: down the lining from the joints that let it in.
    float big = N(uv / float2(16, 8)).g;
    float seep = N(float2(uv.x / 6.2, uv.y / 46) + float2(0.21, 0.4)).g;
    float rill = N(float2(uv.x / 2.6, uv.y / 34) + float2(0.62, 0.11)).g;
    float blotch = N(uv / float2(11, 17) + float2(0.37, 0.71)).r;
    float3 c = hexLin(0x55423a) * ((a.r - 0.5) * 1.05 + 1) * ((a.b - 0.5) * 0.55 + 1);
    c = lerp(c, hexLin(0x575047), a.g * 0.42);
    c *= lerp(1, a.a, 0.9);
    // iron seeping through the joints stains the brick rust-brown in broad patches
    c = lerp(c, c * float3(1.5, 0.92, 0.55), sstep(0.55, 0.78, blotch) * 0.7);
    // generations of locomotive soot: densest along the crown, in great uneven patches, and at the foot
    float soot = clamp(sstep(2.6, 7.4, l.w) * 0.58 + sstep(0.42, 0.72, big) * 0.5 + sstep(0.5, -0.6, l.w) * 0.4, 0, 0.9);
    c = lerp(c, float3(0.019, 0.017, 0.015), soot);
    // black grime in hand-sized to yard-sized patches, so no stretch of wall reads as new work
    float grime = sstep(0.43, 0.68, N(uv / float2(3.4, 5.2) + float2(0.19, 0.83)).g * 0.7 + N(uv / float2(1.3, 1.9)).g * 0.3);
    c *= 1 - grime * 0.55;
    // water runs down through it in dark glossy tongues, with a soft grey bloom of lime where they dry
    float wetness = seep * 0.72 + rill * 0.28;
    float wet = sstep(0.54, 0.72, wetness);
    float lime = sstep(0.56, 0.8, 1 - blotch) * sstep(0.35, 0.65, 1 - big) * (1 - wet);
    c = lerp(c, hexLin(0x6f685c), lime * 0.22);
    c *= 1 - wet * 0.55;
    // the ribs are courses of dressed stone, jointed every half metre round the arch
    float joint = sstep(0.43, 0.49, abs(frac(uv.y / 0.52) - 0.5));
    float3 dressed = hexLin(0x6e665a) * ((a.b - 0.5) * 0.7 + 1) * ((blotch - 0.5) * 0.9 + 1)
        * (1 - joint * 0.62) * (1 - soot * 0.55) * (1 - wet * 0.35);
    c = (rib || stone) ? lerp(c, lerp(dressed, dressed / (1 - joint * 0.62), 1 - sg.tunnel.z), 0.8) : c;
    float cinders = N(uv).a * 0.9 + N(uv / 4).g * 0.9 + 0.1;
    c = floor_ ? hexLin(0x3c352e) * cinders : c;
    // drain flags: each stone its own tone (v carries which one it is), with ash drifted over them
    float flagTone = frac(sin(floor(uv.y / 10) * 12.9898) * 43758.5453) * 0.62 + 0.62;
    float ash = sstep(0.46, 0.7, N(P.xz / 2).g);
    c = ledge ? lerp(hexLin(0x50545a) * flagTone, hexLin(0x262523), ash * 0.55) * (N(P.xz).b * 0.45 + 0.76) * (big * 0.5 + 0.72) : c;
    c = pipe ? hexLin(0x25211f) : c;
    c = recess ? c * 0.18 : c;

    float3 nw = normalize(i.normal);
    // (the flags take none of it: squeezed across a flag, the brick courses drew it as planking)
    float2 slope = (b.xy - 0.5) * 2.6 * (ledge ? 0 : floor_ ? 0.3 : 1);
    bool flatN = abs(nw.y) > 0.93;
    float3 tangent = normalize(flatN ? float3(1, 0, 0) : float3(nw.z, 0, -nw.x) + float3(1e-5, 0, 0));
    float3 lean = tangent * slope.x + (flatN ? float3(0, 0, 1) : cross(nw, tangent)) * slope.y;
    float3 n = normalize(nw + lean);
    // the film of water lies smoother than the brick under it, so its reflections hold together
    float3 gloss = normalize(nw + lean * 0.35);
    float3 toEye = normalize(g.cameraPos.xyz - P);
    float3 bounced = reflect(-toEye, gloss);
    float2 exitL = mouthLight(l.y, 1, 1, l, n, bounced, wet, a);
    float2 entryL = mouthLight(l.x, -1, 0.45, l, n, bounced, wet, a);
    float3 sky = portalLight();
    float3 lit = c * (sky * (exitL.x + entryL.x) + float3(0.0088, 0.0092, 0.011));
    lit += sky * (exitL.y + entryL.y) * (pipe ? 0.5 : 0.16);
    // the low sun itself, slanting in at the way out: a warm raking patch on the wet brick, edged by the arch
    float3 sun = sunBeam() * (mouthSun(l.y, l.z, l.w) * exp(max(l.y, 0) * -0.06));
    float rake = max(dot(n, g.sunDir.xyz), 0);
    float sunGloss = pow(max(dot(bounced, g.sunDir.xyz), 0), 24) * (wet * 0.85 + 0.15);
    lit += sun * (c * (rake * 0.5) + sunGloss * 0.03);
    // To an eye out in the daylight the bore is blue-black: only the first yards of brick inside a mouth
    // read at all, and beyond them there is nothing but a cold, faint dark (in which the brickwork still
    // ghosts, the ribs catch a little, and which deepens with every yard further in).
    float yards = yardsIn(l.x, l.y);
    float deep = sstep(0.6, 6.5, yards);
    float dayEye = 1 - sg.tunnel.z;
    float ghost = ((a.r - 0.5) * 0.55 + 1) * (a.a * 0.22 + 0.82) * (blotch * 0.9 + 0.55)
        * (rib ? 1.25 : 1) * lerp(1.3, 0.45, sstep(2, 30, yards));
    float3 cold = float3(0.0068, 0.0105, 0.0172) * (ghost * deep * sg.tunnel.w);
    lit = lerp(lit, lit * lerp(0.8, float3(0.075, 0.09, 0.12), deep) + cold, dayEye);

    // Oil lamps in iron brackets every 36 m, on alternate walls (none on the camera's wall near the way out).
    float cell = floor(l.x / 36);
    float lampSide = frac(cell * 0.5) * 4 - 1;
    float dz = (frac(l.x / 36) - 0.5) * 36;
    float lampOn = (lampSide < 0 && l.y + dz < LAMP_FREE) ? 0 : 1;
    float lx = l.z - lampSide * 4.72, ly = l.w - 2.55;
    float r2 = lx * lx + ly * ly + dz * dz;
    lit += (c + 0.012) * float3(1.0, 0.5, 0.17) * (0.3 / (r2 * r2 * 0.35 + r2 * 0.5 + 0.32) * lampOn);

    // The engine carries its own light: firebox glow from the cab and the headlamp ahead.
    float3 cab = P - sg.cab.xyz;
    float cab2 = dot(cab, cab);
    lit += (c + 0.01) * float3(1.0, 0.36, 0.09) * (3.6 / (cab2 * cab2 * 0.06 + cab2 + 5) * sg.cab.w);
    // the same fire thrown wide off the steam, on the wall beyond the engine: its black shape stands out on it
    float beyond = sstep(-1.0, 3.6, l.z);
    lit += (c + 0.016) * float3(1.0, 0.52, 0.24) * (1.5 / (cab2 * 0.035 + 3) * beyond * sg.cab.w);
    float3 head = P - sg.head.xyz;
    float reach = max(head.z, 0);
    float spread = length(head.xy) / (reach * 0.42 + 2.4);
    float beam = sstep(1.1, 0.2, spread) * sstep(0.5, 5, reach) * exp(reach * -0.05);
    lit += c * float3(1.0, 0.78, 0.48) * (beam * sg.cab.w * (g.mirror.z * 0.6 + 0.34));

    // the flame is brightest low in the glass
    lit = glass ? float3(1.0, 0.5, 0.13) * (0.7 - (l.w - 2.47) * 1.6) : lit;
    // Seen from outside, a little of the evening air hangs in front of the first yards inside a mouth (none
    // of it on the brick deeper in, which it would lift to a slate grey).
    float4 air = aerialAt(P);
    return float4(lerp(lit, air.rgb, (1 - air.a) * 0.4 * (1 - deep)), 1);
}

// The portal's planting: ivy and scrub (aLeaf: tint, horizon) and turf (aTurf: cover, horizon) in EXTRA.xy;
// the long bank grass (aStraw: colour, horizon) in a float4.

struct LeafVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float2 extra : EXTRA;
};

struct BankVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 extra : EXTRA;
};

struct LeafVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float4 extra : EXTRA;
};

void leaf_vs(LeafVertex v, out LeafVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.extra = float4(v.extra, 0, 0);
}

void bank_vs(BankVertex v, out LeafVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.extra = v.extra;
}

// The ivy into a sun cascade: its alpha test alone.
void ivy_shadow_ps(LeafVaryings i)
{
    if (t_ivy.Sample(s_aniso, float2(i.uv.x, 1 - i.uv.y)).a < 0.45)
    {
        discard;
    }
}

// materials.js's ivy (double sided, alpha tested): deep green, gold-green or rust, lit through by a low sun
float4 ivy_ps(LeafVaryings i, bool front : SV_IsFrontFace GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    // (a canvas texture: rows from the top)
    float4 tex = t_ivy.Sample(s_aniso, float2(i.uv.x, 1 - i.uv.y));
    float alpha = coverageAlpha(tex.a, 0.45);
    if (alpha <= 0)
    {
        discard;
    }
    float tint = i.extra.x;
    float3 green = lerp(float3(0.62, 0.68, 0.55), float3(1.14, 0.93, 0.56), saturate(tint));
    float3 c = tex.rgb * lerp(green, float3(1.75, 0.76, 0.32), saturate(tint - 1)) * 0.7;
    float3 nw = normalize(i.normal);
    nw = front ? nw : -nw;
    float horizon = horizonVisibility(i.extra.y);
    float into = pow(max(dot(normalize(i.world - g.cameraPos.xyz), g.sunDir.xyz), 0), 4);
    Surface s = newSurface();
    receiveAt(s, normalOffset(i.world, i.normal), i.position.xy);
    s.albedo = c;
    s.roughness = 0.78;
    s.n = nw;
    s.geometric = nw;
    s.horizon = horizon;
    s.emissive = c * float3(1.4, 1.05, 0.35) * g.sunColor.rgb * ((into * 0.75 + 0.02) * g.lightDir.w * horizon);
    return float4(shade(s, i.world), alpha);
}

// materials.js's turf: rough grass on the slopes of the cutting, worn through where the cover thins
float4 turf_ps(LeafVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float2 st = i.uv;   // metres along the line, metres down the slope
    // pushed about so that nothing in it ever lines up into a weave
    float2 bent = st + (N(st / float2(1.7, 2.3) + float2(0.07, 0.41)).rg - 0.5) * 0.9;
    float broad = N(st / float2(11, 7) + float2(0.17, 0.53)).g;
    float mid = N(st / float2(2.2, 1.6) + float2(0.31, 0.77)).g;
    float thatch = N(float2(bent.x / 0.62, bent.y / 0.78)).b;   // dead grass lying down the slope
    float tuft = N(bent / 0.8 + float2(0.63, 0.11)).a;
    if (!(i.extra.x + (mid - 0.5) * 1.5 + (thatch - 0.5) * 0.5 > 0.42))
    {
        discard;
    }
    float3 c = lerp(hexLin(0x2e2314), hexLin(0x7c6836), sstep(0.34, 0.66, mid + (thatch - 0.5) * 0.5));
    c = lerp(c, lerp(hexLin(0x1c2610), hexLin(0x56602a), thatch), sstep(0.47, 0.6, broad + (mid - 0.5) * 0.45));
    c = lerp(c, hexLin(0x5a3519), sstep(0.6, 0.72, N(st / float2(6, 4) + float2(0.71, 0.29)).g) * 0.7);
    c *= ((thatch - 0.5) * 0.35 + 1) * (sstep(0.05, 0.75, tuft) * 0.75 + 0.5);
    float3 nw = normalize(i.normal);
    Surface s = newSurface();
    receiveAt(s, i.world, i.position.xy);
    s.albedo = c;
    s.roughness = 0.97;
    s.n = bumped(nw, t_normal.Sample(s_wrap, bent / 1.3).xy, 1.1);
    s.geometric = nw;
    s.horizon = horizonVisibility(i.extra.y);
    return float4(shade(s, i.world), 1);
}

// materials.js's straw: long grass hanging on the cutting banks (double sided, one soft normal for both
// faces: a blade is lit through, whichever side is seen)
float4 strawbank_ps(LeafVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float3 tone = saturate(i.extra.xyz);
    float along = saturate(i.uv.y);
    float3 nw = normalize(i.normal);
    float horizon = horizonVisibility(i.extra.w);
    // dry blades pass the low sun through, brightest toward their tips
    float into = pow(max(dot(normalize(i.world - g.cameraPos.xyz), g.sunDir.xyz), 0), 3);
    Surface s = newSurface();
    receiveAt(s, normalOffset(i.world, i.normal), i.position.xy);
    s.albedo = tone;
    s.roughness = 0.82;
    s.n = nw;
    s.geometric = nw;
    s.horizon = horizon;
    s.emissive = tone * g.sunColor.rgb * ((into * 0.9 + 0.04) * along * g.lightDir.w * horizon);
    return float4(shade(s, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// The station town: the enamel name boards (materials.js's signMaterials over textures.js's
// createSignTexture) and the warm pools of light under the lamps at dusk (materials.js's glow).

StructuredBuffer<float4> t_signs : register(t22);   // per board slot, 64 rows: golden_line_signs.ts's sgLayout
Texture2D t_glyphs : register(t23);                 // the name lettering (coverage), mipped

static const float SIGN_ATLAS_W = 6336;
static const float SIGN_ATLAS_H = 320;
static const float SIGN_PAD = 40;

struct PlainVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
};

struct PlainVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float2 uv : TEXCOORD;
    float clip : SV_ClipDistance;
};

void plain_vs(PlainVertex v, out PlainVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position;
    world.z += draw.p.y;
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.normal = v.normal;
    o.uv = v.uv;
    o.clip = mirrorClip(world);
}

// How much of a box filter `fw` wide about p falls inside [a, b] (one axis).
float boxCover(float p, float fw, float a, float b)
{
    return saturate((min(p + fw * 0.5, b) - max(p - fw * 0.5, a)) / fw);
}

float rectCover(float2 p, float2 fw, float4 r)
{
    return boxCover(p.x, fw.x, r.x, r.z) * boxCover(p.y, fw.y, r.y, r.w);
}

// A colour as the canvas holds it (sRGB, blended there), and the decoding the texture sampler does.
float3 hexS(uint hex)
{
    return float3((hex >> 16) & 255, (hex >> 8) & 255, hex & 255) / 255.0;
}

float3 srgbLin(float3 c)
{
    float3 lo = c / 12.92, hi = pow((c + 0.055) / 1.055, 2.4);
    return float3(c.x <= 0.04045 ? lo.x : hi.x, c.y <= 0.04045 ? lo.y : hi.y, c.z <= 0.04045 ? lo.z : hi.z);
}

// The board as the canvas draws it (in sRGB, y down, 1024 x 192 px), filtered over the pixel's footprint.
float3 signBoard(float2 uv, uint slot)
{
    // three flips a canvas texture: v = 0 is the canvas's bottom row
    float2 p = float2(uv.x, 1 - uv.y) * float2(1024, 192);
    float2 fw = max(fwidth(p), 1.0);
    float3 c = hexS(0xe9e1c8);
    float3 green = hexS(0x1f3a2c);
    // c.strokeRect(13, 13, 998, 166) at 14 px, then (30, 30, 964, 132) at 3 px
    float outer = rectCover(p, fw, float4(6, 6, 1018, 186)) - rectCover(p, fw, float4(20, 20, 1004, 172));
    c = lerp(c, green, outer);
    float inner = rectCover(p, fw, float4(28.5, 28.5, 995.5, 163.5)) - rectCover(p, fw, float4(31.5, 31.5, 992.5, 160.5));
    c = lerp(c, green, inner);
    // the name, centred on (512, 101) with its middle baseline
    uint base = slot * 64;
    float4 head = t_signs[base];
    float s = head.y;
    float2 dx = ddx(p) / s / float2(SIGN_ATLAS_W, SIGN_ATLAS_H);
    float2 dy = ddy(p) / s / float2(SIGN_ATLAS_W, SIGN_ATLAS_H);
    float ink = 0;
    float ay = SIGN_ATLAS_H * 0.5 + (p.y - 101) / s;
    if (ay > 0 && ay < SIGN_ATLAS_H)
    {
        for (uint k = 0; k < uint(head.x); k++)
        {
            float4 gl = t_signs[base + 1 + k];
            float ax = (p.x - gl.x) / s + SIGN_PAD;
            if (gl.w > 0 && ax > 0 && ax < gl.z)
            {
                float a = t_glyphs.SampleGrad(s_aniso, float2(gl.y + ax, ay) / float2(SIGN_ATLAS_W, SIGN_ATLAS_H), dx, dy).a;
                ink = max(ink, a);
            }
        }
    }
    c = lerp(c, hexS(0x1d2f25), ink);
    // years of rain: grime toward the bottom, and rust spots
    float grime = 0.3 * saturate((p.y - 110) / 82) * boxCover(p.y, fw.y, 110, 192);
    c = lerp(c, hexS(0x5a4628), grime);
    for (uint j = 0; j < 26; j++)
    {
        float4 spot = t_signs[base + 25 + j];
        float cover = saturate((spot.z - length(p - spot.xy)) / max(fw.x, fw.y) + 0.5);
        c = lerp(c, hexS(0x783e18), spot.w * cover);
    }
    return srgbLin(c);
}

float4 sign_ps(PlainVaryings i, bool front : SV_IsFrontFace GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float3 tex = signBoard(i.uv, uint(draw.p.z));
    float lamps = g.mirror.z;
    Surface s = newSurface();
    receiveAt(s, i.world, i.position.xy);
    s.albedo = tex * 0.78;
    s.roughness = 0.42;
    s.metalness = 0;
    s.n = normalize(front ? i.normal : -i.normal);
    s.geometric = s.n;
    s.emissive = tex * float3(1.0, 0.7, 0.4) * (lamps * 0.16);
    return float4(shade(s, i.world), 1);
}

// The pools of lamp light: added over the ground, faded by the air between (never fogged).
float4 glow_ps(PlainVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float r = length((i.uv - 0.5) * 2);
    float fall = pow(max(1 - r * r, 0), 2.2);
    float4 air = aerialAt(i.world);
    return float4(float3(1.0, 0.55, 0.2) * (fall * g.mirror.z * 0.2) * air.a, 0);
}

// -rtx: the entries that write DLSS Ray Reconstruction's guides too (golden_line_guides.hlsli)
#if GL_RTX
GL_RTX_ENTRIES_FACE(built, BuiltVaryings)
GL_RTXP_ENTRIES_FACE(built, BuiltVaryings)
GL_RTX_ENTRIES(track, TrackVaryings)
GL_RTXP_ENTRIES(track, TrackVaryings)
GL_RTX_ENTRIES(masonry, BuiltVaryings)
GL_RTXP_ENTRIES(masonry, BuiltVaryings)
GL_RTX_ENTRIES_FACE(ivy, LeafVaryings)
GL_RTXP_ENTRIES_FACE(ivy, LeafVaryings)
GL_RTX_ENTRIES(turf, LeafVaryings)
GL_RTXP_ENTRIES(turf, LeafVaryings)
GL_RTX_ENTRIES(strawbank, LeafVaryings)
GL_RTXP_ENTRIES(strawbank, LeafVaryings)
GL_RTX_ENTRIES_FACE(sign, PlainVaryings)
GL_RTXP_ENTRIES_FACE(sign, PlainVaryings)
#endif
