// The guides of DLSS 5 in humanoit_viewer (examples/humanoit_viewer/character_dlss5.ts): how deep what a pixel shows is, and
// where it was in the frame before. What's drawn is drawn once more for them, not multisampled, every vertex where this
// frame has it and where the last one had it. Included after humanoit_viewer_frame.hlsli; its bindings are a set of their own.

// (On Vulkan a pipeline's second binding set is a space; elsewhere the registers are ones nothing else has.)
#ifdef __spirv__
#define GUIDE_REGISTER(name) register(name, space1)
#else
#define GUIDE_REGISTER(name) register(name)
#endif

cbuffer c_Guides : GUIDE_REGISTER(b3)
{
    // The last frame's (character_dlss5.ts' GUIDE_...).
    float4x4 g_PreviousViewProj;
    float4x4 g_PreviousHairToWorld;
    float4x4 g_PreviousHeadToWorld;
    float4 g_PreviousFocus; // w: 1 if there was one to go by
    float4 g_GuideSize;     // the image's, in pixels
};

// What moved the vertices in the last frame: matrices, or how far the hair had swung.
StructuredBuffer<float4> t_Previous : GUIDE_REGISTER(t12);
// The fine strands as drawn; a: how much of the pixel they cover.
Texture2D t_StrandCover : GUIDE_REGISTER(t13);

struct GuidePSInput
{
    float4 clip : SV_Position;
    float3 previous : PREVIOUS; // x, y and w on the last frame's screen
};

struct GuideOutput
{
    float depth : SV_Target0;
    float2 motion : SV_Target1; // in pixels, from here to where it was
};

float3 PreviousScreen(float3 world)
{
    return mul(float4(world, 1), g_PreviousViewProj).xyw;
}

GuideOutput Guide(float4 clip, float depth, float3 previous)
{
    GuideOutput output;
    output.depth = depth;
    const float2 place = previous.xy / max(previous.z, 1e-6);
    output.motion = g_PreviousFocus.w > 0 && previous.z > 1e-6
        ? float2(place.x * 0.5 + 0.5, 0.5 - place.y * 0.5) * g_GuideSize.xy - clip.xy : 0;
    return output;
}
