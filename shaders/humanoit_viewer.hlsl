// The character pass of humanoit_viewer: skinning, the studio lights and the materials of a Humanoit
// (github.com/azakhary/humanoit) export. The light rig's directions and colors are Humanoit's portrait
// rig (src/studio/rig-light.js):
//
//   MIT License
//
//   Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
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

PSInput character_vs(VSInput input)
{
    const float4x4 world = Skin(input.joints, input.weights);
    PSInput output;
    output.world = mul(float4(input.position + input.morphPosition, 1), world).xyz;
    output.clip = mul(float4(output.world, 1), g_ViewProj);
    output.normal = mul(input.normal + input.morphNormal, (float3x3)world);
    output.tangent = float4(mul(input.tangent.xyz, (float3x3)world), input.tangent.w);
    output.texCoord = input.texCoord;
    output.color = input.color;
    return output;
}

// --- Shadow map ----------------------------------------------------------------------------------

struct ShadowPSInput
{
    float4 clip : SV_Position;
    float2 texCoord : TEXCOORD;
    float alpha : ALPHA;
};

// VSInput without what the shadow pass has no use for.
struct ShadowVSInput
{
    float3 position : POSITION;
    float2 texCoord : TEXCOORD;
    float4 color : COLOR;
    uint4 joints : JOINTS;
    float4 weights : WEIGHTS;
    float3 morphPosition : MORPHPOSITION;
};

ShadowPSInput shadow_vs(ShadowVSInput input)
{
    ShadowPSInput output;
    output.clip = mul(mul(float4(input.position + input.morphPosition, 1), Skin(input.joints, input.weights)), g_ShadowViewProj);
    output.texCoord = input.texCoord;
    output.alpha = input.color.a;
    return output;
}

void shadow_ps(ShadowPSInput input)
{
    if (g_AlphaMode != 0)
        clip(t_BaseColor.Sample(s_Surface, MapUV(MAP_BASE_COLOR, input.texCoord)).a * g_BaseColor.a * input.alpha - (g_AlphaMode == 1 ? g_AlphaCutoff : 0.5));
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

// --- Light ---------------------------------------------------------------------------------------

float3 Hemisphere(float3 direction)
{
    return lerp(g_GroundColor.rgb, g_SkyColor.rgb, direction.y * 0.5 + 0.5);
}

// The studio as a reflection sees it: the hemisphere, and the key and fill lights as soft boxes whose
// edges the roughness blurs.
float3 Studio(float3 direction, float roughness)
{
    float3 light = Hemisphere(direction) * 0.35;
    for (int i = 0; i < 2; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float3 side = normalize(cross(float3(0, 1, 0), l));
        const float3 up = cross(l, side);
        const float2 p = float2(dot(direction, side), dot(direction, up)) / max(dot(direction, l), 1e-3);
        const float blur = 0.03 + roughness * 0.9;
        const float2 box = smoothstep(0.32 + blur, 0.32 - blur, abs(p));
        light += dot(direction, l) > 0 ? box.x * box.y * g_LightColor[i].rgb * g_LightDirection[i].w * 1.2 / (1 + 12 * blur) : 0;
    }
    return light;
}

// The split sum's second half, fitted (Karis, "Physically Based Shading on Mobile").
float3 EnvironmentBrdf(float3 f0, float roughness, float nDotV)
{
    const float4 c0 = float4(-1, -0.0275, -0.572, 0.022);
    const float4 c1 = float4(1, 0.0425, 1.04, -0.04);
    const float4 r = roughness * c0 + c1;
    const float a004 = min(r.x * r.x, exp2(-9.28 * nDotV)) * r.x + r.y;
    const float2 ab = float2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}

// GGX with Smith's visibility and Schlick's Fresnel, times pi (as the lights' intensities are irradiance).
float3 Specular(float3 n, float3 v, float3 l, float3 f0, float roughness)
{
    const float3 h = normalize(v + l);
    const float nDotL = saturate(dot(n, l));
    const float nDotV = max(dot(n, v), 1e-3);
    const float nDotH = saturate(dot(n, h));
    const float a = roughness * roughness;
    const float a2 = a * a;
    const float d = nDotH * nDotH * (a2 - 1) + 1;
    const float visibility = 0.5 / max(nDotL * sqrt(nDotV * nDotV * (1 - a2) + a2) + nDotV * sqrt(nDotL * nDotL * (1 - a2) + a2), 1e-4);
    const float3 fresnel = f0 + (1 - f0) * pow(1 - saturate(dot(v, h)), 5);
    return fresnel * (a2 / (d * d) * visibility * nDotL);
}

// Kajiya and Kay's highlight along a strand.
float StrandLobe(float3 strand, float3 v, float3 l, float power)
{
    const float tDotH = dot(strand, normalize(v + l));
    return smoothstep(-1, 0, tDotH) * pow(sqrt(saturate(1 - tDotH * tDotH)), power);
}

// --- Character -----------------------------------------------------------------------------------

struct PSOutput
{
    float4 color : SV_Target0;
    // The skin's diffuse light, which scatter_ps blurs; its distance from the camera in alpha, 0 elsewhere.
    float4 diffuse : SV_Target1;
};

// A tangent frame from the screen's derivatives (Mikkelsen), for meshes without tangents.
void DerivativeFrame(float3 n, float3 world, float2 uv, out float3 tangent, out float3 bitangent)
{
    const float3 dx = ddx(world);
    const float3 dy = ddy(world);
    const float2 ux = ddx(uv);
    const float2 uy = ddy(uv);
    const float3 px = cross(dy, n);
    const float3 py = cross(n, dx);
    tangent = px * ux.x + py * uy.x;
    bitangent = px * ux.y + py * uy.y;
    const float scale = rsqrt(max(max(dot(tangent, tangent), dot(bitangent, bitangent)), 1e-30));
    tangent *= scale;
    bitangent *= scale;
}

PSOutput character_ps(PSInput input, bool front : SV_IsFrontFace)
{
    const float4 texel = t_BaseColor.Sample(s_Surface, MapUV(MAP_BASE_COLOR, input.texCoord));
    float4 base = texel * g_BaseColor * input.color;
    if (g_AlphaMode == 0)
        base.a = 1;
    if (g_AlphaMode == 1)
        clip(base.a - g_AlphaCutoff);
    if (g_AlphaMode == 2)
        clip(g_Draw.solidPass ? base.a - 0.75 : base.a - 0.004);

    const float3 v = normalize(g_CameraPosition.xyz - input.world);
    float3 geometric = normalize(input.normal);
    if (!front)
        geometric = -geometric;

    float3 tangent, bitangent;
    if (input.tangent.w != 0)
    {
        tangent = normalize(input.tangent.xyz - geometric * dot(geometric, input.tangent.xyz));
        bitangent = cross(geometric, tangent) * (input.tangent.w * (front ? 1 : -1));
    }
    else
        DerivativeFrame(geometric, input.world, input.texCoord, tangent, bitangent);

    float3 n = geometric;
    if (g_HasNormalMap)
    {
        float3 map = t_Normal.Sample(s_Surface, MapUV(MAP_NORMAL, input.texCoord)).xyz * 2 - 1;
        map.xy *= g_NormalScale;
        n = normalize(tangent * map.x + bitangent * map.y + geometric * max(map.z, 1e-3));
    }

    const float4 mr = t_MetallicRoughness.Sample(s_Surface, MapUV(MAP_METALLIC_ROUGHNESS, input.texCoord));
    float metallic = g_Metallic * mr.b;
    float roughness = clamp(g_Roughness * mr.g, 0.08, 1);
    int materialClass = g_Class;
    float3 color = base.rgb;
    if (g_ViewMode == VIEW_CLAY)
    {
        color = 0.42;
        metallic = 0;
        roughness = 0.62;
        materialClass = CLASS_STANDARD;
    }

    PSOutput output;
    output.diffuse = 0;
    if (g_ViewMode == VIEW_NORMALS)
    {
        output.color = float4(pow(n * 0.5 + 0.5, 2.2), base.a);
        return output;
    }

    // Normal maps and interpolation can turn a normal away from the viewer.
    const float nDotV = max(dot(n, v), 1e-3);
    float3 f0 = lerp(materialClass == CLASS_SKIN ? 0.028 : 0.04, color, metallic);
    const float3 albedo = color * (1 - metallic);
    const float key = KeyLight(input.world, geometric, materialClass == CLASS_EYE ? 5 : 2.5, input.clip.xy);

    float3 diffuse = Hemisphere(n);
    float3 specular = 0;
    float3 strand = 0;
    if (materialClass == CLASS_HAIR)
    {
        // The anisotropy map: the direction of the highlight's wide axis, across the strand.
        const float3 map = t_Anisotropy.Sample(s_Surface, MapUV(MAP_ANISOTROPY, input.texCoord)).xyz;
        float s, c;
        sincos(g_AnisotropyRotation, s, c);
        const float2 d = map.xy * 2 - 1;
        const float2 across = float2(d.x * c - d.y * s, d.x * s + d.y * c);
        const float3 wide = tangent * across.x + bitangent * across.y;
        strand = cross(geometric, dot(wide, wide) > 1e-4 ? normalize(wide) : tangent);
    }

    for (int i = 0; i < 4; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float3 light = g_LightColor[i].rgb * g_LightDirection[i].w * (i == 0 ? key : 1);
        const float nDotL = dot(n, l);
        if (materialClass == CLASS_HAIR)
        {
            // Light wraps around the strands; two highlights, the second tinted by the hair.
            diffuse += light * saturate(nDotL * 0.65 + 0.35) * 0.8;
            const float visible = saturate(dot(geometric, l) * 2 + 0.6);
            specular += light * visible * (0.10 * StrandLobe(normalize(strand + geometric * 0.08), v, l, 90)
                + 0.45 * color * StrandLobe(normalize(strand - geometric * 0.12), v, l, 24));
        }
        else if (materialClass == CLASS_FIBER)
            diffuse += light * saturate(nDotL * 0.6 + 0.4);
        else
        {
            diffuse += light * saturate(nDotL);
            if (materialClass == CLASS_SKIN)
                // Two lobes: the skin's surface, and the oil over it.
                specular += light * (0.7 * Specular(n, v, l, f0, roughness) + 0.3 * Specular(n, v, l, f0, roughness * 0.6));
            else if (materialClass != CLASS_EYE)
                specular += light * Specular(n, v, l, f0, roughness);
            if (materialClass == CLASS_FABRIC)
                // The fuzz of the fibers at grazing angles.
                specular += light * saturate(nDotL) * 0.35 * albedo * pow(1 - nDotV, 3);
        }
    }

    const float3 r = reflect(-v, n);
    // Grazing reflections of what's below the surface.
    const float horizon = saturate(1 + dot(r, geometric));
    if (materialClass == CLASS_EYE)
    {
        // The iris under a smooth cornea; the lids shade the top of the ball.
        const float lids = lerp(0.55, 1, saturate(1 - geometric.y * 1.6));
        diffuse *= lids;
        const float fresnel = 0.025 + 0.975 * pow(1 - nDotV, 5);
        specular = Studio(reflect(-v, geometric), 0.02) * min(fresnel, 0.35) * lerp(0.25, 1, key);
    }
    else if (materialClass != CLASS_FIBER && materialClass != CLASS_HAIR)
        specular += Studio(r, roughness) * EnvironmentBrdf(f0, roughness, nDotV) * horizon * horizon * (metallic > 0.5 ? 1 : 0.6);

    // The mouth hides the studio from the teeth: what the key light doesn't reach reflects little.
    if (materialClass == CLASS_TEETH)
        specular *= lerp(0.06, 1, key) * dot(input.color.rgb, 1.0 / 3);

    if (materialClass == CLASS_SKIN)
    {
        output.color = float4(specular, 1);
        output.diffuse = float4(diffuse * albedo, dot(input.world - g_CameraPosition.xyz, g_CameraForward.xyz));
    }
    else
    {
        output.color = float4(diffuse * albedo + specular, base.a);
        // What blends over the skin covers its diffuse light as well (the pipeline keeps its distance).
        output.diffuse = float4(0, 0, 0, g_AlphaMode == 2 && !g_Draw.solidPass ? base.a : 0);
    }
    return output;
}

// --- Backdrop ------------------------------------------------------------------------------------

struct BackdropPSInput
{
    float4 clip : SV_Position;
    float2 ndc : NDC;
};

BackdropPSInput backdrop_vs(uint vertex : SV_VertexID)
{
    BackdropPSInput output;
    output.ndc = float2(vertex == 1 ? 3 : -1, vertex == 2 ? 3 : -1);
    output.clip = float4(output.ndc, 0, 1);
    return output;
}

// A glow behind the character, and a floor that only its shadow shows.
PSOutput backdrop_ps(BackdropPSInput input)
{
    const float4 nearPoint = mul(float4(input.ndc, 1, 1), g_ClipToWorld);
    const float3 direction = normalize(nearPoint.xyz / nearPoint.w - g_CameraPosition.xyz);
    float3 color = lerp(g_BackdropCenter.rgb, g_BackdropEdge.rgb, smoothstep(0, 1.25, length(input.ndc * float2(0.75, 0.9))));
    const float t = (g_BackdropCenter.w - g_CameraPosition.y) / min(direction.y, -1e-4);
    if (direction.y < 0 && t > 0)
    {
        const float3 ground = g_CameraPosition.xyz + direction * t;
        const float fade = saturate(1 - length(ground.xz - g_Focus.xz) / g_BackdropEdge.w);
        const float key = KeyLight(ground, float3(0, 1, 0), 9, input.clip.xy);
        color *= 1 + fade * 0.25;
        color *= lerp(1, 0.42, (1 - key) * smoothstep(0, 0.5, fade));
    }
    PSOutput output;
    output.color = float4(color, 1);
    output.diffuse = 0;
    return output;
}
