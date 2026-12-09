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

// -rtx's portable path, a blended surface with no signals of its own (the coach's clear panes, the glassware):
// <base>_rtxp_ps writes <base>_ps's colour to target 0 and (0, 0, 0, its alpha) to the signal targets 3, 5 and 6,
// which the colour's blend (SrcAlpha, InvSrcAlpha) turns into fading what is behind as the colour does.
struct FadeTargets
{
    float4 color : SV_Target0;
    float4 direct : SV_Target3;
    float4 diffuse : SV_Target5;
    float4 specular : SV_Target6;
};

#define GL_RTXP_FADE_ENTRY(base, Varyings)     FadeTargets base##_rtxp_ps(Varyings i)     {         FadeTargets o;         o.color = base##_ps(i);         o.direct = float4(0, 0, 0, o.color.a);         o.diffuse = o.direct;         o.specular = o.direct;         return o;     }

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

// -rtx's portable path: <base>_rtxp_ps runs <base>_ps four times (golden_line_shadow.hlsli's gl_sunPass), each pass
// without one more of the rays' signals, and writes the differences: the frame's colour without them to target 0 (the
// base), the guides to 1 and 2, the sun's direct light to 3, the lighting rays' light to 5 and the reflection rays'
// to 6 (RGBA16F, with the colour's alpha: blended as the colour is); and to target 4 (RGBA32F) the sun ray's hit
// distance, the depth this surface wrote, the lighting and the reflection ray's hit distances. The composite
// (golden_line_rtxp.hlsl, golden_line_nrd.hlsl) puts them back only where that surface is still the one in front:
// the four add up to the whole material, so with the denoisers bypassed it is the frame as one pass draws it.
struct SplitTargets
{
    float4 color : SV_Target0;
    float4 albedo : SV_Target1;
    float4 normal : SV_Target2;
    float4 direct : SV_Target3;
    float4 rays : SV_Target4;
    float4 diffuse : SV_Target5;
    float4 specular : SV_Target6;
};

#define GL_RTXP_BODY(call) \
    SplitTargets o; \
    gl_sunPass = 1; \
    gl_rayCall = 0; \
    gl_sunHitT = RTX_SUN_MISS; \
    gl_diffHitT = RTX_SUN_MISS; \
    gl_specHitT = RTX_SUN_MISS; \
    float4 lit = call; \
    o.albedo = gl_guideAlbedo; \
    o.normal = gl_guideNormal; \
    o.rays = float4(gl_sunHitT, i.position.z, gl_diffHitT, gl_specHitT); \
    gl_sunPass = 2; \
    gl_rayCall = 0; \
    float4 noSun = call; \
    gl_sunPass = 3; \
    gl_rayCall = 0; \
    float4 noLight = call; \
    gl_sunPass = 4; \
    gl_rayCall = 0; \
    o.color = call; \
    o.direct = float4(max(lit.rgb - noSun.rgb, 0), o.color.a); \
    o.diffuse = float4(max(noSun.rgb - noLight.rgb, 0), o.color.a); \
    o.specular = float4(max(noLight.rgb - o.color.rgb, 0), o.color.a); \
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
