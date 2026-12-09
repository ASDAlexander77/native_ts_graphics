// The Golden Line's RTX showcase (-rtx; not the original's): the guides DLSS Ray Reconstruction reads, written by the
// lit pixel shaders' GL_RTX entries (examples/golden_line/golden_line_rtxframe.ts). The lighting code sets them where it
// knows the material (GL_SET_GUIDES: nothing without GL_RTX), and each <base>_rtx_ps wraps its <base>_ps, writing the
// frame's colour to target 0 and the guides to targets 1 and 2:
//   target 1 (RGBA8):   the material's albedo, its metalness in .a
//   target 2 (RGBA16F): the shading normal (world), its roughness in .w
// cleared to (1, 1, 1, 0) and (0, 1, 0, 1), which whatever draws no guides leaves. <base>_rtx_mirror_ps is the same
// colour alone, for the water's mirror image (one target: no guides there).

#ifndef GOLDEN_LINE_GUIDES_HLSLI
#define GOLDEN_LINE_GUIDES_HLSLI

#if GL_RTX
static float4 gl_guideAlbedo = float4(1, 1, 1, 0);
static float4 gl_guideNormal = float4(0, 1, 0, 1);

void glSetGuides(float3 albedo, float metal, float3 normal, float roughness)
{
    gl_guideAlbedo = float4(saturate(albedo), saturate(metal));
    gl_guideNormal = float4(normalize(normal), saturate(roughness));
}

#define GL_SET_GUIDES(albedo, metal, normal, roughness) glSetGuides(albedo, metal, normal, roughness)

struct GuidedTargets
{
    float4 color : SV_Target0;
    float4 albedo : SV_Target1;
    float4 normal : SV_Target2;
};

// <base>_rtx_ps(Varyings) runs <base>_ps and writes its colour and the guides it set; <base>_rtx_mirror_ps its colour.
#define GL_RTX_ENTRIES(base, Varyings) \
    GuidedTargets base##_rtx_ps(Varyings i) \
    { \
        GuidedTargets o; \
        o.color = base##_ps(i); \
        o.albedo = gl_guideAlbedo; \
        o.normal = gl_guideNormal; \
        return o; \
    } \
    float4 base##_rtx_mirror_ps(Varyings i) : SV_Target0 \
    { \
        return base##_ps(i); \
    }

// -rtx's portable path: <base>_rtxp_ps runs <base>_ps twice (golden_line_shadow.hlsli's gl_sunPass), with the sun
// unshadowed by the rays and with no sun, and writes the frame's colour without the sun to target 0, the guides to 1
// and 2, the sun's direct light (with the colour's alpha: blended as the colour is) to target 3 (RGBA16F), and to
// target 4 (RG32F) the sun ray's hit distance and the depth this surface wrote: the composite
// (golden_line_rtxp.hlsl) adds the direct light times the shadow only where that surface is still the one in front.
struct SplitTargets
{
    float4 color : SV_Target0;
    float4 albedo : SV_Target1;
    float4 normal : SV_Target2;
    float4 direct : SV_Target3;
    float2 sun : SV_Target4;
};

#define GL_RTXP_BODY(call) \
    SplitTargets o; \
    gl_sunPass = 1; \
    gl_rayCall = 0; \
    gl_sunHitT = RTX_SUN_MISS; \
    float4 lit = call; \
    o.albedo = gl_guideAlbedo; \
    o.normal = gl_guideNormal; \
    o.sun = float2(gl_sunHitT, i.position.z); \
    gl_sunPass = 2; \
    gl_rayCall = 0; \
    o.color = call; \
    o.direct = float4(max(lit.rgb - o.color.rgb, 0), o.color.a); \
    return o;

#define GL_RTXP_ENTRIES(base, Varyings) \
    SplitTargets base##_rtxp_ps(Varyings i) \
    { \
        GL_RTXP_BODY(base##_ps(i)) \
    }

#define GL_RTXP_ENTRIES_FACE(base, Varyings) \
    SplitTargets base##_rtxp_ps(Varyings i, bool front : SV_IsFrontFace) \
    { \
        GL_RTXP_BODY(base##_ps(i, front)) \
    }

// The same for an entry that takes the face's side.
#define GL_RTX_ENTRIES_FACE(base, Varyings) \
    GuidedTargets base##_rtx_ps(Varyings i, bool front : SV_IsFrontFace) \
    { \
        GuidedTargets o; \
        o.color = base##_ps(i, front); \
        o.albedo = gl_guideAlbedo; \
        o.normal = gl_guideNormal; \
        return o; \
    } \
    float4 base##_rtx_mirror_ps(Varyings i, bool front : SV_IsFrontFace) : SV_Target0 \
    { \
        return base##_ps(i, front); \
    }
// <base>_rtx_color_ps: <base>_ps's colour alone under GL_RTX (its rays), for a pipeline that writes no guides.
#define GL_RTX_COLOR_ENTRY(base, Varyings) \
    float4 base##_rtx_color_ps(Varyings i) : SV_Target0 \
    { \
        return base##_ps(i); \
    }
#else
#define GL_SET_GUIDES(albedo, metal, normal, roughness)
#endif

#endif
