// What humanoit_viewer's looks share (humanoit_viewer.hlsl, humanoit_viewer_anime.hlsl): the bindings, the skinning
// and the key light's shadow.

#include "humanoit_viewer_frame.hlsli"

static const float PI = 3.14159265;

// humanoit_viewer.ts' MaterialClass.
#define CLASS_STANDARD 0
#define CLASS_SKIN 1
#define CLASS_EYE 2
#define CLASS_FIBER 3
#define CLASS_HAIR 4
#define CLASS_FABRIC 5
#define CLASS_TEETH 6
#define CLASS_LASH 7

// humanoit_viewer.ts' ViewMode.
#define VIEW_CLAY 1
#define VIEW_NORMALS 2
#define VIEW_ANIME 3

cbuffer c_Material : register(b1)
{
    float4 g_BaseColor;
    float g_Metallic;
    float g_Roughness;
    float g_NormalScale;
    float g_AlphaCutoff;
    float g_AnisotropyStrength;
    float g_AnisotropyRotation;
    int g_Class;
    int g_HasNormalMap;
    int g_AlphaMode; // 0 opaque, 1 mask, 2 blend
    int g_Cloth;     // what a garment is made of (humanoit_viewer_cloth.hlsli)
    int2 g_MaterialPadding;
    // Of the base color, metallic-roughness, normal and anisotropy maps' coordinates: two rows (x, y, offset) each.
    float4 g_MapTransforms[8];
    // An eye's (gltf_character.cpp's ReadEye): the iris' radius, the depth of the chamber before it, the wetness, and what its
    // relief is: 0 the base color's alpha, 1 that, made of a normal map, 2 a normal map of Epic's.
    float4 g_Eye;
};

struct DrawConstants
{
    uint firstJoint; // the draw's matrices in the palette
    uint solidPass;  // a blended material's first pass: only its opaque part, with depth
    uint withoutMorphs; // the expressions don't move the draw
    uint padding;
};
DECLARE_PUSH_CONSTANTS(DrawConstants, g_Draw, 2, 0);

StructuredBuffer<float4> t_Palette : register(t0);
Texture2D t_BaseColor : register(t1);
Texture2D t_MetallicRoughness : register(t2);
Texture2D t_Normal : register(t3);
Texture2D t_Anisotropy : register(t4);
Texture2D<float> t_Shadow : register(t5);
Texture3D t_HairVolume : register(t6); // the fine strands' density
SamplerState s_Surface : register(s0);
SamplerState s_Shadow : register(s1);

#define MAP_BASE_COLOR 0
#define MAP_METALLIC_ROUGHNESS 1
#define MAP_NORMAL 2
#define MAP_ANISOTROPY 3

// The texture coordinates of a map.
float2 MapUV(int map, float2 uv)
{
    const float3 p = float3(uv, 1);
    return float2(dot(g_MapTransforms[map * 2].xyz, p), dot(g_MapTransforms[map * 2 + 1].xyz, p));
}

struct VSInput
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float4 tangent : TANGENT;
    float2 texCoord : TEXCOORD;
    float4 color : COLOR;
    uint4 joints : JOINTS;
    float4 weights : WEIGHTS;
    // How much the garment's folds, and the layers over it, hide from the light; the skin's place on the makeup's chart.
    float4 shade : SHADE;
    float thickness : THICKNESS; // of the skin's body there, in millimetres
    // What the expressions add.
    float3 morphPosition : MORPHPOSITION;
    float3 morphNormal : MORPHNORMAL;
};

struct PSInput
{
    float4 clip : SV_Position;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float4 tangent : TANGENT;
    float2 texCoord : TEXCOORD;
    float4 color : COLOR;
    float3 rest : REST;         // the position before the skeleton moves it
    float3 neutral : NEUTRAL;   // and before the expressions do
    float4 shade : SHADE;
    centroid float thickness : THICKNESS;
    // An eye's right and front.
    nointerpolation float3 eyeRight : EYERIGHT;
    nointerpolation float3 eyeFront : EYEFRONT;
};

// A matrix of the palette. (Read as float4x4, it isn't the same matrix on D3D12 and Vulkan.)
float4x4 Joint(uint joint)
{
    const uint at = (g_Draw.firstJoint + joint) * 4;
    return float4x4(t_Palette[at], t_Palette[at + 1], t_Palette[at + 2], t_Palette[at + 3]);
}

float4x4 Skin(uint4 joints, float4 weights)
{
    return Joint(joints.x) * weights.x + Joint(joints.y) * weights.y + Joint(joints.z) * weights.z + Joint(joints.w) * weights.w;
}

// Whether the material has another color than the export's: hair cards, brows or lashes. And that: the cards' texture is darker than the
// hair, which their vertices make up for (hair_locks.ts' CARD_GAIN).
bool IsDyed()
{
    return (g_Class == CLASS_HAIR && g_HairDye.w > 0) || (g_Class == CLASS_FIBER && g_BrowDye.w > 0)
        || (g_Class == CLASS_LASH && g_LashDye.w > 0);
}

float3 Dye(float3 vertexColor)
{
    return g_Class == CLASS_HAIR ? g_HairDye.rgb * 1.18 : (g_Class == CLASS_LASH ? g_LashDye.rgb : g_BrowDye.rgb) * vertexColor;
}

static const float2 POISSON[16] = {
    float2(-0.94201624, -0.39906216), float2(0.94558609, -0.76890725), float2(-0.09418410, -0.92938870),
    float2(0.34495938, 0.29387760), float2(-0.91588581, 0.45771432), float2(-0.81544232, -0.87912464),
    float2(-0.38277543, 0.27676845), float2(0.97484398, 0.75648379), float2(0.44323325, -0.97511554),
    float2(0.53742981, -0.47373420), float2(-0.26496911, -0.41893023), float2(0.79197514, 0.19090188),
    float2(-0.24188840, 0.99706507), float2(-0.81409955, 0.91437590), float2(0.19984126, 0.78641367),
    float2(0.14383161, -0.14100790)
};

// The share of the key light that reaches a point: 16 taps on a disk turned per pixel, each compared
// bilinearly, radius texels wide.
float KeyLight(float3 world, float3 normal, float radius, float2 pixel)
{
    if (g_Focus.w == 0)
        return 1;
    world += normal * g_CameraForward.w * (1.0 + radius);
    const float4 clip = mul(float4(world, 1), g_ShadowViewProj);
    const float2 uv = float2(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
    if (any(uv < 0) || any(uv > 1) || clip.z > 1)
        return 1;
    float2 size;
    t_Shadow.GetDimensions(size.x, size.y);
    const float angle = 6.2831853 * frac(52.9829189 * frac(dot(pixel, float2(0.06711056, 0.00583715))));
    float s, c;
    sincos(angle, s, c);
    float lit = 0;
    for (int i = 0; i < 16; i++)
    {
        const float2 p = float2(POISSON[i].x * c - POISSON[i].y * s, POISSON[i].x * s + POISSON[i].y * c) * radius;
        const float2 texel = uv * size + p - 0.5;
        const float2 f = frac(texel);
        // Gather: (0, 1), (1, 1), (1, 0), (0, 0).
        const float4 depths = t_Shadow.GatherRed(s_Shadow, (floor(texel) + 1) / size);
        const float4 unblocked = step(clip.z - 0.0004, depths);
        lit += lerp(lerp(unblocked.w, unblocked.z, f.x), lerp(unblocked.x, unblocked.y, f.x), f.y);
    }
    return lit / 16;
}

// The same of a wide source (g_Studio.w): sharp where what's in the way is close, and softer the farther it is. After Humanoit
// (github.com/azakhary/humanoit, src/studio/softbox.js; more samples here), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under
// the MIT License: humanoit_viewer.hlsl has its text.
float SoftKeyLight(float3 world, float3 normal, float2 pixel)
{
    if (g_Focus.w == 0)
        return 1;
    const float4 clip = mul(float4(world + normal * g_CameraForward.w * 1.5, 1), g_ShadowViewProj);
    const float2 uv = float2(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
    if (any(uv < 0) || any(uv > 1) || clip.z > 1)
        return 1;
    float2 size;
    t_Shadow.GetDimensions(size.x, size.y);
    const float across = g_CameraForward.w * size.x; // the shadow map's width in metres, and its depth
    const float reach = 0.1 * g_Studio.w;            // how wide the shadow's edge is of something 10 cm away
    // The receiver's own plane, for it not to be in its own light: depth = slope.x * x + slope.y * y in metres, y down the map.
    const float3 along = mul(float4(normal, 0), g_ShadowViewProj).xyz;
    const float3 n = normalize(float3(along.x, -along.y, 2 * along.z));
    const float2 slope = clamp(-n.xy / (abs(n.z) < 1e-3 ? 1e-3 : n.z), -4, 4);
    // The map has one depth a texel, off by the slope across it.
    const float off = 0.0004 * across + (abs(slope.x) + abs(slope.y)) * g_CameraForward.w;
    const float angle = 6.2831853 * frac(52.9829189 * frac(dot(pixel, float2(0.06711056, 0.00583715))));
    float2 way;
    sincos(angle, way.y, way.x);
    const float2x2 turn = float2x2(-0.737369, 0.675490, -0.675490, -0.737369);
    float2 blockers = 0;
    for (int i = 0; i < 32; i++)
    {
        const float t = i / 31.0;
        const float2 d = way * (1.8 * reach * t * t);
        const float gap = (clip.z - t_Shadow.SampleLevel(s_Shadow, uv + d / across, 0).r) * across + dot(slope, d) - off;
        const float weight = smoothstep(0.0005, 0.0032, gap) * smoothstep(0.3, 1, gap * 10 / max(0.01, 1.8 * t * t));
        blockers += float2(gap, 1) * weight;
        way = mul(turn, way);
    }
    // At least as wide as the other rigs' shadows' edges.
    const float spread = max(2.5 * g_CameraForward.w, blockers.y < 0.01 ? 0 : min(2.2, 10 * blockers.x / blockers.y) * reach);
    float lit = 0;
    for (int j = 0; j < 64; j++)
    {
        const float2 d = way * spread * sqrt((j + 0.5) / 64);
        const float gap = (clip.z - t_Shadow.SampleLevel(s_Shadow, uv + d / across, 0).r) * across + dot(slope, d) - off;
        lit += step(gap, 0);
        way = mul(turn, way);
    }
    return lit / 64;
}

// How much light the fine strands let through to a point of the skin or the clothes: the four lights'. access: all
// around. After Humanoit (github.com/azakhary/humanoit, src/hair-studio/strand-shadow.js), Copyright (c) 2026 Avetis
// Zakharyan and Humanoit contributors, under the MIT License: humanoit_viewer.hlsl has its text.
float HairMass(float3 q)
{
    return 2 * t_HairVolume.SampleLevel(s_Shadow, q, 0).r;
}

float4 HairLight(float3 world, float3 normal, out float access)
{
    access = 1;
    if (g_HairGrid.w == 0)
        return 1;
    const float3x3 toWorld = (float3x3)g_HairToWorld;
    const float scale = dot(toWorld[0], toWorld[0]);
    const float3 rest = mul(toWorld, world - g_HairToWorld[3].xyz) / scale;
    float3 size;
    t_HairVolume.GetDimensions(size.x, size.y, size.z);
    const float3 cell = 1 / size;
    float3 q = ((rest - g_HairGrid.xyz) * g_HairGrid.w + 0.5) * cell;
    if (any(abs(q - 0.5) > 0.5 + 14 * cell))
        return 1;
    const float stepSize = min(1, 0.0062 * g_HairGrid.w);
    const float3 stepUV = stepSize * cell;
    const float3 n = normalize(mul(toWorld, normal) + 1e-7);
    const float3 d = n * stepUV;
    const float3 sky = normalize(n + float3(0.05, 0.82, 0)) * stepUV;
    q += 0.2 * d;
    const float ambient = 1.46 * HairMass(q + 0.8 * d) + 2.4 * HairMass(q + 2.55 * d) + 2.75 * HairMass(q + 5.3 * d) + 1.7 * HairMass(q + 3.5 * sky);
    float3 side = float3(-n.z, 0, n.x);
    side *= rsqrt(max(dot(side, side), 1e-5));
    float sides = 0;
    for (int s = 0; s < 2; s++)
    {
        const float3 e = normalize(n + (s == 0 ? -side : side)) * stepUV;
        sides += exp(-2.9 * stepSize * (3 * HairMass(q + 1.65 * e) + 4.3 * HairMass(q + 4.9 * e)));
    }
    access = 0.1 + 0.9 * (0.5 * exp(-2.9 * stepSize * ambient) + 0.25 * sides);
    float4 lamps;
    for (int i = 0; i < 4; i++)
    {
        const float3 l = normalize(mul(toWorld, g_LightDirection[i].xyz));
        const float3 e = l * stepUV;
        const float tau = 1.36 * HairMass(q + 0.9 * e) + 2.05 * HairMass(q + 2.8 * e) + 3.12 * HairMass(q + 5.5 * e) + 3.92 * HairMass(q + 9.3 * e);
        const float beam = (0.1 + 0.9 * exp(-2.9 * stepSize * tau)) * (0.8 + 0.2 * access);
        lamps[i] = lerp(access, beam, smoothstep(-0.1, 0, dot(n, l)));
    }
    return lamps;
}

struct PSOutput
{
    float4 color : SV_Target0;
    // The skin's diffuse light, which scatter_ps blurs; its distance from the camera in alpha, 0 elsewhere.
    float4 diffuse : SV_Target1;
};
