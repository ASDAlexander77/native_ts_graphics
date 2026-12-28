// DLSS 5's guides of humanoit_viewer's character, sofa and backdrop (humanoit_viewer_guides.hlsli says what they are). The hair's and
// the drawn head's are with their shaders: humanoit_viewer_strands.hlsl, humanoit_viewer_hair.hlsl, humanoit_viewer_drawn.hlsl.

#include "humanoit_viewer_common.hlsli"
#include "humanoit_viewer_guides.hlsli"

struct CharacterGuideVSInput
{
    float3 position : POSITION;
    float2 texCoord : TEXCOORD;
    float4 color : COLOR;
    uint4 joints : JOINTS;
    float4 weights : WEIGHTS;
    float3 morphPosition : MORPHPOSITION;
    float3 previousMorph : PREVIOUSMORPH;
};

struct CharacterGuidePSInput
{
    GuidePSInput guide;
    float2 texCoord : TEXCOORD;
    float alpha : ALPHA;
};

float4x4 PreviousJoint(uint joint)
{
    const uint at = (g_Draw.firstJoint + joint) * 4;
    return float4x4(t_Previous[at], t_Previous[at + 1], t_Previous[at + 2], t_Previous[at + 3]);
}

CharacterGuidePSInput character_guides_vs(CharacterGuideVSInput input)
{
    const float morphed = g_Draw.withoutMorphs ? 0 : 1;
    const float4x4 previousSkin = PreviousJoint(input.joints.x) * input.weights.x + PreviousJoint(input.joints.y) * input.weights.y
        + PreviousJoint(input.joints.z) * input.weights.z + PreviousJoint(input.joints.w) * input.weights.w;
    CharacterGuidePSInput output;
    const float3 world = mul(float4(input.position + morphed * input.morphPosition, 1), Skin(input.joints, input.weights)).xyz;
    output.guide.clip = mul(float4(world, 1), g_ViewProj);
    output.guide.previous = PreviousScreen(mul(float4(input.position + morphed * input.previousMorph, 1), previousSkin).xyz);
    output.texCoord = input.texCoord;
    output.alpha = input.color.a;
    return output;
}

GuideOutput character_guides_ps(CharacterGuidePSInput input)
{
    // As in the shadow pass: of what's blended, the opaque part.
    if (g_AlphaMode != 0)
        clip(t_BaseColor.Sample(s_Surface, MapUV(MAP_BASE_COLOR, input.texCoord)).a * g_BaseColor.a * input.alpha - (g_AlphaMode == 1 ? g_AlphaCutoff : 0.5));
    return Guide(input.guide.clip, input.guide.clip.z, input.guide.previous);
}

// The backdrop stays where it is in the image; the floor's light goes with the character.
GuideOutput backdrop_guides_ps(float4 clip : SV_Position, float2 ndc : NDC)
{
    const float4 nearPoint = mul(float4(ndc, 1, 1), g_ClipToWorld);
    const float3 direction = normalize(nearPoint.xyz / nearPoint.w - g_CameraPosition.xyz);
    const float t = (g_BackdropCenter.w - g_CameraPosition.y) / min(direction.y, -1e-4);
    const float3 ground = g_CameraPosition.xyz + direction * t;
    if (direction.y < 0 && t > 0 && length(ground.xz - g_Focus.xz) < 1.8)
    {
        const float4 place = mul(float4(ground, 1), g_ViewProj);
        const float2 gone = g_PreviousFocus.xz - g_Focus.xz;
        return Guide(clip, place.z / place.w, PreviousScreen(ground + float3(gone.x, 0, gone.y)));
    }
    GuideOutput output;
    output.depth = 0;
    output.motion = 0;
    return output;
}
