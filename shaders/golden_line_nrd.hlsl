// The Golden Line's RTX showcase, the portable path (-rtx on a GPU that isn't NVIDIA's; examples/golden_line/
// golden_line_rtxframe.ts): NRD's inputs for SIGMA, packed by NRD's own NRD.hlsli (fetched with WITH_NRD_SDK: this file
// is compiled only then, golden_line_nrd.cfg), and the composite with SIGMA's denoised shadow. Not part of the
// original page.

#include <donut/shaders/binding_helpers.hlsli>
#include "NRD.hlsli"
#include "golden_line_rtxp.hlsli"

#if NRD_PREP
// the scene's guides at the render size: the normal (world) and roughness (golden_line_guides.hlsli), the depth
// (reversed) and the rays' distances (golden_line_rtxp.hlsli's t_rays, t2, and t_depth, t3, shared with the composite)
Texture2D<float4> t_normalRoughnessGuide : register(t4);
VK_IMAGE_FORMAT("rgb10a2") RWTexture2D<float4> u_nrdNormalRoughness : register(u1);
VK_IMAGE_FORMAT("r32f") RWTexture2D<float> u_viewZ : register(u2);
VK_IMAGE_FORMAT("r16f") RWTexture2D<float> u_penumbra : register(u3);

struct PrepPush
{
    float4 projection;  // the unjittered viewToClip's (row vectors) [2][2], [2][3], [3][2], [3][3]
    float4 sun;         // x: the tangent of the sun's angular radius (the disc the shadow rays sample)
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
    // the view's z from the reversed depth (the sky's, 0, as far as a float goes)
    float depth = max(t_depth[p], 1e-7);
    u_viewZ[p] = (pp.projection.z - depth * pp.projection.w) / (depth * pp.projection.y - pp.projection.x);
    u_penumbra[p] = SIGMA_FrontEnd_PackPenumbra(t_rays[p].x, pp.sun.x);
}
#endif

// (RTXP_VIEW_INDIRECT: the composite's -rtxView 6 entry)
#if NRD_COMPOSITE || RTXP_VIEW_INDIRECT
// SIGMA's output (OUT_SHADOW_TRANSLUCENCY)
Texture2D<float> t_shadow : register(t4);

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
    rtxpComposite(p, SIGMA_BackEnd_UnpackShadow(t_shadow[p]), rtxpRawIndirect(p));
}
#endif
