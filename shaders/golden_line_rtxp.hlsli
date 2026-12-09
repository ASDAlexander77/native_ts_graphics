// The Golden Line's RTX showcase, the portable path (-rtx on a GPU that isn't NVIDIA's; examples/golden_line/
// golden_line_rtxframe.ts): the composite that puts the sun's direct light back into the frame, times its shadow,
// before FSR upscales it. The lit shaders' <base>_rtxp_ps entries (golden_line_guides.hlsli) wrote the frame without
// the sun (t0), the sun's direct light (t1) and, in t2, the sun ray's hit distance (RTX_SUN_MISS where it reached the
// sun) with the depth of the surface that wrote them; t3 is the scene's depth. Where something drawn later is in front
// (no direct light of its own: the coach's interior, the glass), the light of the surface behind it isn't added.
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
Texture2D<float2> t_sun : register(t2);
Texture2D<float> t_depth : register(t3);
VK_IMAGE_FORMAT("rgba16f") RWTexture2D<float4> u_composite : register(u0);

// Whether the surface that wrote pixel p's direct light is the one in front: its depth is the depth buffer's.
bool rtxpSunSurfaceInFront(uint2 p)
{
    float written = t_sun[p].y;
    float depth = t_depth[p];
    return abs(written - depth) <= max(abs(depth) * 1e-6, 1e-12);
}

// The rays' raw visibility at p: 0 where the sun ray hit something, else 1.
float rtxpRawShadow(uint2 p)
{
    return t_sun[p].x < RTXP_SUN_MISS ? 0.0 : 1.0;
}

// The frame at p with the direct light put back, times shadow; the shadow in alpha (FSR reads the colour alone;
// -rtxView 5 shows it).
void rtxpComposite(uint2 p, float shadow)
{
    float4 base = t_base[p];
    float3 direct = rtxpSunSurfaceInFront(p) ? t_direct[p].rgb * shadow : 0;
    u_composite[p] = float4(base.rgb + direct, shadow);
}

#endif
