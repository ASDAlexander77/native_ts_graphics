// What humanoit_viewer's looks share (humanoit_viewer.hlsl, humanoit_viewer_anime.hlsl): the bindings, the skinning
// and the key light's shadow.
//
// Matrices are by columns for column vectors, as glTF's: read as row-major, they're for mul(vector, matrix).
#pragma pack_matrix(row_major)

#include <donut/shaders/binding_helpers.hlsli>

static const float PI = 3.14159265;

// humanoit_viewer.ts' MaterialClass.
#define CLASS_STANDARD 0
#define CLASS_SKIN 1
#define CLASS_EYE 2
#define CLASS_FIBER 3
#define CLASS_HAIR 4
#define CLASS_FABRIC 5
#define CLASS_TEETH 6

// humanoit_viewer.ts' ViewMode.
#define VIEW_CLAY 1
#define VIEW_NORMALS 2
#define VIEW_ANIME 3

cbuffer c_Frame : register(b0)
{
    float4x4 g_ViewProj;
    float4x4 g_ShadowViewProj;
    float4x4 g_ClipToWorld;
    float4 g_CameraPosition; // w: exposure
    float4 g_CameraForward;  // w: the shadow map's texel, in world units
    float4 g_LightDirection[4]; // towards the key, fill, edge and back lights; w: intensity
    float4 g_LightColor[4];
    float4 g_SkyColor;       // the hemisphere light's, times its intensity
    float4 g_GroundColor;
    float4 g_BackdropCenter; // w: the floor's height
    float4 g_BackdropEdge;   // w: the floor's radius
    float4 g_Focus;          // the character's middle; w: whether shadows are on
    float g_ViewMode;
    float3 g_FramePadding;
    float4 g_ViewRight;
    float4 g_ViewUp;
    float4 g_HeadCenter;     // w: the head's radius
    // The anime look: shadow strength, softness, warmth and line weight; highlights, bands and inner lines.
    float4 g_Anime0;
    float4 g_Anime1;
};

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
    int3 g_MaterialPadding;
    // Of the base color, metallic-roughness, normal and anisotropy maps' coordinates: two rows (x, y, offset) each.
    float4 g_MapTransforms[8];
};

struct DrawConstants
{
    uint firstJoint; // the draw's matrices in the palette
    uint solidPass;  // a blended material's first pass: only its opaque part, with depth
    uint2 padding;
};
DECLARE_PUSH_CONSTANTS(DrawConstants, g_Draw, 2, 0);

StructuredBuffer<float4> t_Palette : register(t0);
Texture2D t_BaseColor : register(t1);
Texture2D t_MetallicRoughness : register(t2);
Texture2D t_Normal : register(t3);
Texture2D t_Anisotropy : register(t4);
Texture2D<float> t_Shadow : register(t5);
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

struct PSOutput
{
    float4 color : SV_Target0;
    // The skin's diffuse light, which scatter_ps blurs; its distance from the camera in alpha, 0 elsewhere.
    float4 diffuse : SV_Target1;
};
