// The Golden Line's RTX showcase (-rtx, examples/golden_line/golden_line_rtxframe.ts): DLSS Ray Reconstruction's
// albedo guides from the scene's own (golden_line_guides.hlsli: albedo and metalness, normal and roughness), the
// scene's depth at the output's size (for the steam, birds and motes drawn over DLSS-RR's output), and a guide shown
// in the frame's place (-rtxView). Not part of the original page.

#include "golden_line_common.hlsli"

#ifdef SPIRV
#define VK_IMAGE_FORMAT(format) [[vk::image_format(format)]]
#else
#define VK_IMAGE_FORMAT(format)
#endif

#if !RTX_VIEW && !RTX_DEPTH
Texture2D<float4> t_albedoMetal : register(t0);
Texture2D<float4> t_normalRoughness : register(t1);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_diffuseAlbedo : register(u0);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_specularAlbedo : register(u1);

// Karis' fit of the split-sum environment BRDF (Unreal's mobile EnvBRDFApprox).
float3 envBRDFApprox(float3 specularColor, float roughness, float nDotV)
{
    const float4 c0 = float4(-1, -0.0275, -0.572, 0.022);
    const float4 c1 = float4(1, 0.0425, 1.04, -0.04);
    float4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * nDotV)) * r.x + r.y;
    float2 ab = float2(-1.04, 1.04) * a004 + r.zw;
    return specularColor * ab.x + ab.y;
}

// DLSS-RR's diffuse albedo, albedo (1 - metalness), and specular albedo, the environment BRDF of the specular colour
// (0.04 for a dielectric, the albedo for a metal) seen from the camera.
[numthreads(8, 8, 1)]
void albedo_cs(uint2 pixel : SV_DispatchThreadID)
{
    float2 size = g.tone.yz;
    if (pixel.x >= uint(size.x) || pixel.y >= uint(size.y))
    {
        return;
    }
    float4 albedoMetal = t_albedoMetal[pixel];
    float4 normalRoughness = t_normalRoughness[pixel];
    float2 ndc = float2((pixel.x + 0.5) / size.x * 2 - 1, 1 - (pixel.y + 0.5) / size.y * 2);
    float3 view = -normalize(g.cameraForward.xyz + ndc.x * g.cameraRight.xyz + ndc.y * g.cameraUp.xyz);
    float nDotV = saturate(dot(normalize(normalRoughness.xyz), view));
    float3 specularColor = lerp(0.04, albedoMetal.rgb, albedoMetal.a);
    u_diffuseAlbedo[pixel] = float4(albedoMetal.rgb * (1 - albedoMetal.a), 1);
    u_specularAlbedo[pixel] = float4(envBRDFApprox(specularColor, normalRoughness.w, nDotV), 1);
}
#elif RTX_DEPTH

struct DepthPush
{
    float4 scale;            // xy: the scene's size over the output's; zw: the jitter the scene was drawn with (its pixels)
};

DECLARE_PUSH_CONSTANTS(DepthPush, dp, 1, 0);

Texture2D<float> t_renderDepth : register(t0);   // the scene's depth, single sampled (golden_line_guides.ts)

void depth_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

// The nearest scene pixel's depth (reversed) at each output pixel: the scene pixel whose jittered centre lies
// there (the output is unjittered).
float depth_ps(float4 position : SV_Position) : SV_Depth
{
    return t_renderDepth.Load(int3(int2(position.xy * dp.scale.xy + dp.scale.zw), 0));
}
#else

struct ViewPush
{
    float4 mode;             // x: 1 the albedo guide as it is, 2 the normal guide mapped n * 0.5 + 0.5; yz: the guide's
                             // size over the frame's (the scene drawn smaller)
};

DECLARE_PUSH_CONSTANTS(ViewPush, pc, 1, 0);

Texture2D<float4> t_guide : register(t0);

void view_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

// A guide in the frame's place, its values as the bytes read back: decoded here, as the SRGBA8 target encodes them.
float4 view_ps(float4 position : SV_Position) : SV_Target
{
    float4 guide = t_guide.Load(int3(position.xy * pc.mode.yz, 0));
    float3 v = guide.rgb;
    if (pc.mode.x > 5.5)
    {
        // the portable path: the lighting and reflection rays' light the composite put back (its colour, -rtxView 6), or
        // ReBLUR's history length (-rtxView 7: the shorter of the diffuse and specular, 30 frames white)
        v = guide.rgb;
    }
    else if (pc.mode.x > 4.5)
    {
        // the portable path: the sun's shadow the composite put the direct light back with (its alpha), white lit
        v = guide.a;
    }
    else if (pc.mode.x > 3.5)
    {
        // the lighting rays' sky visibility (written in the albedo guide's place, its alpha 0.2: golden_line_rtxlight.hlsli's
        // RTX_LIGHT_VIEW_MARK): white the sky, black hidden; mid grey where nothing traced
        v = abs(guide.a - 0.2) < 0.003 ? guide.rgb : 0.5;
    }
    else if (pc.mode.x > 2.5)
    {
        // the roughness (the normal guide's .w), grey
        v = guide.w;
    }
    else if (pc.mode.x > 1.5)
    {
        v = v * 0.5 + 0.5;
    }
    v = saturate(v);
    return float4(lerp(pow((v + 0.055) / 1.055, 2.4), v / 12.92, step(v, 0.04045)), 1);
}
#endif
