// humanoit_viewer's scattering of light under the skin by the diffusion profile (Christensen and Burley's) of NVIDIA's RTX
// Character Rendering, in place of humanoit_viewer_post.hlsl's two blurs: built with a checkout of RTXCR
// (HUMANOIT_RTXCR_DIR in CMakeLists.txt), whose headers this includes: nothing of them is in this repository.
//
// This software contains source code provided by NVIDIA Corporation, under the NVIDIA RTX SDKs License.
//
// RTXCR's sample finds where the light comes in by tracing rays, one or a few a pixel, and has them denoised. Here the image
// has it: a disk of samples around each pixel, always the same, for there to be no noise.

// The profile is by the diffuse mean free path.
#define USE_DIFFUSE_MEAN_FREE_PATH 1
#include <rtxcr/SubsurfaceScattering.hlsli>
#include <donut/shaders/binding_helpers.hlsli>

struct PostConstants
{
    float2 step; // a metre along the skin, times the scattering's scale, in texture coordinates at distance 1
    float scale;
    float padding;
};
DECLARE_PUSH_CONSTANTS(PostConstants, g_Post, 0, 0);

Texture2D t_Diffuse : register(t1); // a: the distance from the camera, 0 where there's no skin
SamplerState s_Linear : register(s0);

static const int SAMPLES = 64;
static const float GOLDEN_ANGLE = 2.39996323;

// How the light falls off with the distance, per channel, but for a factor.
float3 Falloff(float3 d, float r)
{
    return (exp(-r * d) + exp(-r * d / 3)) / r;
}

float4 scatter_ps(float4 clip : SV_Position, float2 uv : TEXCOORD) : SV_Target0
{
    const float4 center = t_Diffuse.SampleLevel(s_Linear, uv, 0);
    if (center.a <= 0 || g_Post.scale <= 0)
        return center;

    // Light skin, as Jensen et al. measured it ("A Practical Model for Subsurface Light Transport", 2001): its color, and how
    // far light gets in millimetres.
    RTXCR_SubsurfaceMaterialData skin = RTXCR_CreateDefaultSubsurfaceMaterialData();
    skin.transmissionColor = float3(0.75, 0.57, 0.47);
    skin.scatteringColor = float3(4.82, 1.69, 1.09);
    skin.scale = 0.1; // of centimetres
    const RTXCR_SubsurfaceMaterialCoefficients medium = RTXCR_ComputeSubsurfaceMaterialCoefficients(skin);
    const float3 d = medium.sigma_t * RTXCR_S(medium.albedo);

    const float2 stepUV = g_Post.step / center.a;
    // The pixel's own light counts a little, for the edges of the eyelids: pixels that are partly skin are at no distance the
    // samples are at, and what little these give would be red alone.
    float3 sum = center.rgb;
    float3 weights = 1;
    for (int i = 0; i < SAMPLES; i++)
    {
        const float4 found = RTXCR_SampleBurleyProfileMIS((i + 0.5) / SAMPLES, medium.sigma_t, medium.albedo, medium.ssAlbedo, false);
        const float r = max(found.w, 1e-6);
        float2 way;
        sincos(i * GOLDEN_ANGLE, way.y, way.x);
        const float4 tap = t_Diffuse.SampleLevel(s_Linear, uv + stepUV * way * r, 0);
        // Skin that's nearer or farther than the pixel's is as far away as it is, not as it looks.
        const float depth = (tap.a - center.a) / g_Post.scale;
        const float3 weight = tap.a <= 0 ? 0 : found.xyz * Falloff(d, sqrt(r * r + depth * depth)) / Falloff(d, r);
        sum += tap.rgb * weight;
        weights += weight;
    }
    // The light is the skin's color already: none of it is lost here.
    return float4(sum / weights, center.a);
}
