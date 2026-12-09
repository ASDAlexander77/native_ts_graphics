// The Golden Line's RTX showcase, the portable path (-rtx on a GPU that isn't NVIDIA's; examples/golden_line/
// golden_line_rtxframe.ts): the composite that puts the rays' signals back into the frame before FSR upscales it: the
// sun's direct light times its shadow, the lighting and the reflection rays' light. The lit shaders' <base>_rtxp_ps
// entries (golden_line_guides.hlsli) wrote the frame without them (t0), the sun's direct light (t1), in t2 the sun
// ray's hit distance (RTX_SUN_MISS where it reached the sun) with the depth of the surface that wrote them and the
// lighting and reflection rays' hit distances, the lighting rays' light (t5) and the reflection rays' (t6); t3 is the
// scene's depth. Where something drawn later is in front (no signals of its own: the coach's interior, the glass),
// the light of the surface behind it isn't added.
// Included by golden_line_rtxp.hlsl (the rays' raw visibility, -rtxSigma 0) and golden_line_nrd.hlsl (SIGMA's).
// Not part of the original page.

#ifndef GOLDEN_LINE_RTXP_HLSLI
#define GOLDEN_LINE_RTXP_HLSLI

#ifdef SPIRV
#define VK_IMAGE_FORMAT(format) [[vk::image_format(format)]]
#else
#define VK_IMAGE_FORMAT(format)
#endif

// (golden_line_shadow.hlsli's)
#define RTXP_SUN_MISS 65504.0

Texture2D<float4> t_base : register(t0);
Texture2D<float4> t_direct : register(t1);
Texture2D<float4> t_rays : register(t2);
Texture2D<float> t_depth : register(t3);
Texture2D<float4> t_diffuse : register(t5);
Texture2D<float4> t_specular : register(t6);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_composite : register(u0);

// Whether the surface that wrote pixel p's direct light is the one in front: its depth is the depth buffer's.
bool rtxpSunSurfaceInFront(uint2 p)
{
    float written = t_rays[p].y;
    float depth = t_depth[p];
    return abs(written - depth) <= max(abs(depth) * 1e-6, 1e-12);
}

// The rays' raw visibility at p: 0 where the sun ray hit something, else 1.
float rtxpRawShadow(uint2 p)
{
    return t_rays[p].x < RTXP_SUN_MISS ? 0.0 : 1.0;
}

// The lighting and reflection rays' light at p as the material added it (undenoised).
float3 rtxpRawIndirect(uint2 p)
{
    return t_diffuse[p].rgb + t_specular[p].rgb;
}

// The frame at p with the direct light put back, times shadow, and the lighting and reflection rays' light (indirect);
// the shadow in alpha (FSR reads the colour alone; -rtxView 5 shows it). RTXP_VIEW_INDIRECT (-rtxView 6): the
// indirect light alone in the colour.
void rtxpComposite(uint2 p, float shadow, float3 indirect)
{
    bool front = rtxpSunSurfaceInFront(p);
    float3 direct = front ? t_direct[p].rgb * shadow : 0;
    float3 rays = front ? indirect : 0;
#if RTXP_VIEW_INDIRECT
    u_composite[p] = float4(rays, shadow);
#else
    u_composite[p] = float4(t_base[p].rgb + direct + rays, shadow);
#endif
}

#endif
