// The Golden Line's RTX showcase, the portable path (-rtx on a GPU that isn't NVIDIA's; examples/golden_line/
// golden_line_rtxframe.ts): NRD's inputs for SIGMA and ReBLUR, packed by NRD's own NRD.hlsli (fetched with
// WITH_NRD_SDK: this file is compiled only then, golden_line_nrd.cfg), and the composite with their denoised signals.
// Not part of the original page.

#include <donut/shaders/binding_helpers.hlsli>
#include "NRD.hlsli"
#include "golden_line_rtxp.hlsli"

// the lighting and reflection rays' light is demodulated by these (golden_line_rtxframe.hlsl's albedo_cs, from the
// guides) for ReBLUR, and the composite multiplies it back by the same: each channel at least RTXP_ALBEDO_MIN
Texture2D<float4> t_diffuseAlbedo : register(t7);
Texture2D<float4> t_specularAlbedo : register(t8);
#define RTXP_ALBEDO_MIN 0.01

float3 rtxpDiffuseAlbedo(uint2 p)
{
    return max(t_diffuseAlbedo[p].rgb, RTXP_ALBEDO_MIN);
}

float3 rtxpSpecularAlbedo(uint2 p)
{
    return max(t_specularAlbedo[p].rgb, RTXP_ALBEDO_MIN);
}

#if NRD_PREP
// the scene's guides at the render size: the normal (world) and roughness (golden_line_guides.hlsli), the depth
// (reversed), the rays' distances and the lighting and reflection rays' light (golden_line_rtxp.hlsli's t_rays, t2,
// t_depth, t3, t_diffuse, t5, and t_specular, t6, shared with the composite)
Texture2D<float4> t_normalRoughnessGuide : register(t4);
VK_IMAGE_FORMAT("rgb10a2") RWTexture2D<float4> u_nrdNormalRoughness : register(u1);
VK_IMAGE_FORMAT("r32f") RWTexture2D<float> u_viewZ : register(u2);
VK_IMAGE_FORMAT("r16f") RWTexture2D<float> u_penumbra : register(u3);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_diffuseRadiance : register(u4);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_specularRadiance : register(u5);

struct PrepPush
{
    float4 projection;  // the unjittered viewToClip's (row vectors) [2][2], [2][3], [3][2], [3][3]
    float4 sun;         // x: the tangent of the sun's angular radius (the disc the shadow rays sample); y: a view z past
                        // NRD's denoising range (nothing to denoise there)
    float4 hit;         // ReBLUR's hit distance normalization (core/nrd's setReblur: A, B, C)
};
DECLARE_PUSH_CONSTANTS(PrepPush, pp, 0, 0);

[numthreads(8, 8, 1)]
void nrd_prep_cs(uint2 p : SV_DispatchThreadID)
{
    uint width;
    uint height;
    t_depth.GetDimensions(width, height);
    if (p.x >= width || p.y >= height)
    {
        return;
    }
    float4 guide = t_normalRoughnessGuide[p];
    u_nrdNormalRoughness[p] = NRD_FrontEnd_PackNormalAndRoughness(normalize(guide.xyz), guide.w, 0);
    // the view's depth from the reversed depth, positive in front (NRD turns a right-handed view, as Donut's here,
    // left-handed: its view Z is the depth); past the range for the sky and where the surface in front isn't the one
    // that wrote the signals (the glass, the coach's interior: none of their own), so NRD leaves them alone
    float depth = t_depth[p];
    float viewZ = abs((pp.projection.z - depth * pp.projection.w) / (depth * pp.projection.y - pp.projection.x));
    bool signals = depth > 0 && rtxpSunSurfaceInFront(p);
    u_viewZ[p] = signals ? viewZ : pp.sun.y;
    float4 rays = t_rays[p];
    u_penumbra[p] = SIGMA_FrontEnd_PackPenumbra(rays.x, pp.sun.x);
    // ReBLUR's: the light demodulated, with its ray's hit distance normalized (a miss: the farthest)
    float3 diffuse = signals ? t_diffuse[p].rgb / rtxpDiffuseAlbedo(p) : 0;
    float3 specular = signals ? t_specular[p].rgb / rtxpSpecularAlbedo(p) : 0;
    float diffuseHit = REBLUR_FrontEnd_GetNormHitDist(rays.z, viewZ, pp.hit.xyz, 1.0);
    float specularHit = REBLUR_FrontEnd_GetNormHitDist(rays.w, viewZ, pp.hit.xyz, guide.w);
    u_diffuseRadiance[p] = REBLUR_FrontEnd_PackRadianceAndNormHitDist(diffuse, diffuseHit, true);
    u_specularRadiance[p] = REBLUR_FrontEnd_PackRadianceAndNormHitDist(specular, specularHit, true);
}
#endif

// (RTXP_VIEW_INDIRECT: the composite's -rtxView 6 entry)
#if NRD_COMPOSITE || RTXP_VIEW_INDIRECT
// SIGMA's output (OUT_SHADOW_TRANSLUCENCY) and ReBLUR's (OUT_DIFF_RADIANCE_HITDIST, OUT_SPEC_RADIANCE_HITDIST)
Texture2D<float> t_shadow : register(t4);
Texture2D<float4> t_diffuseDenoised : register(t9);
Texture2D<float4> t_specularDenoised : register(t10);

struct CompositePush
{
    float4 denoised;    // x: SIGMA's shadow (else the rays' raw visibility); y: ReBLUR's light (else the raw light);
                        // z (-rtxView 7, with RTXP_VIEW_INDIRECT): ReBLUR's history length instead (the shorter of
                        // the diffuse and specular), 30 frames white
};
DECLARE_PUSH_CONSTANTS(CompositePush, cp, 0, 0);

// (-rtxView 6: nrd_indirect_cs, the same with RTXP_VIEW_INDIRECT)
#if RTXP_VIEW_INDIRECT
#define NRD_COMPOSITE_ENTRY nrd_indirect_cs
#else
#define NRD_COMPOSITE_ENTRY nrd_composite_cs
#endif

[numthreads(8, 8, 1)]
void NRD_COMPOSITE_ENTRY(uint2 p : SV_DispatchThreadID)
{
    uint width;
    uint height;
    t_base.GetDimensions(width, height);
    if (p.x >= width || p.y >= height)
    {
        return;
    }
    float shadow = cp.denoised.x > 0.5 ? SIGMA_BackEnd_UnpackShadow(t_shadow[p]) : rtxpRawShadow(p);
    float3 indirect = cp.denoised.y > 0.5
        ? rtxpDiffuseAlbedo(p) * REBLUR_BackEnd_UnpackRadianceAndNormHitDist(t_diffuseDenoised[p]).rgb
            + rtxpSpecularAlbedo(p) * REBLUR_BackEnd_UnpackRadianceAndNormHitDist(t_specularDenoised[p]).rgb
        : rtxpRawIndirect(p);
#if RTXP_VIEW_INDIRECT
    if (cp.denoised.z > 0.5)
    {
        u_composite[p] = float4((min(t_diffuseDenoised[p].w, t_specularDenoised[p].w) / 30.0).xxx, 1);
        return;
    }
#endif
    rtxpComposite(p, shadow, indirect);
}
#endif
