// The Golden Line's guides for DLSS 5 (DLSS 3D-Guided Neural Rendering, examples/golden_line/golden_line_dlss5.ts):
// the scene's depth single sampled (its first sample when multisampled, as the steam reads it) and the camera's
// motion vectors, from that depth and the previous frame's worldToClip. In pixels, previous minus current, as
// DLSS takes them: unjittered (the pixel's centre less the jitter the projection was drawn with, -rtx). Then (TRAIN_MOTION) the train drawn over them where it is what the depth holds, each vertex
// from its object's previous transform as well as its current one: the train's own motion. The motion's third
// component is the view depth's change (previous minus current, the depth positive in front: NRD's 2.5D motion in its
// left-handed view space, -rtx's portable path), which a two channel target (DLSS's) drops.

#include "golden_line_common.hlsli"

#if !TRAIN_MOTION
struct GuidesPush
{
    float4 previous[4];      // the previous frame's worldToClip, by rows (its render space)
    float4 params;           // the reversed depth's a and b (depth = b / distance - a); this frame's width, height
    float4 shift;            // xy: the projection's jitter (pixels); z: this frame's origin less the previous frame's
                             // (render space z to the previous one's)
};

DECLARE_PUSH_CONSTANTS(GuidesPush, pc, 1, 0);

#if MSAA
Texture2DMS<float> t_depth : register(t3);
#else
Texture2D<float> t_depth : register(t3);
#endif

void guides_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

void guides_ps(float4 position : SV_Position, out float depth : SV_Target0, out float4 motion : SV_Target1)
{
    int2 pixel = int2(position.xy);
#if MSAA
    float d = t_depth.Load(pixel, 0);
#else
    float d = t_depth.Load(int3(pixel, 0));
#endif
    depth = d;

    float2 size = pc.params.zw;
    // (the pixel's centre as the unjittered projection has it)
    float2 current = position.xy - pc.shift.xy;
    float2 ndc = float2(current.x / size.x * 2 - 1, 1 - current.y / size.y * 2);
    float3 ray = g.cameraForward.xyz + ndc.x * g.cameraRight.xyz + ndc.y * g.cameraUp.xyz;
    // The point seen, in the previous frame's render space; the sky's, a direction (w 0: the camera's turn alone).
    float4 seen;
    // (the ray's forward component is 1: the distance along it is the view Z)
    float distance = 0;
    if (d > 0)
    {
        distance = pc.params.y / (d + pc.params.x);
        seen = float4(g.cameraPos.xyz + ray * distance + float3(0, 0, pc.shift.z), 1);
    }
    else
    {
        seen = float4(ray, 0);
    }
    float4 clip = float4(dot(pc.previous[0], seen), dot(pc.previous[1], seen), dot(pc.previous[2], seen),
        dot(pc.previous[3], seen));
    if (clip.w <= 0)
    {
        // behind the previous camera: no history to point at
        motion = float4(0, 0, 0, 0);
        return;
    }
    float2 previousNdc = clip.xy / clip.w;
    float2 previousPixel = float2((previousNdc.x * 0.5 + 0.5) * size.x, (0.5 - previousNdc.y * 0.5) * size.y);
    // (a clip's w is its depth; the sky's change none)
    motion = float4(previousPixel - current, d > 0 ? clip.w - distance : 0, 0);
}
#else

struct MotionPush
{
    float4 previous[4];      // the previous frame's worldToClip, by rows (its render space)
    float4 object;           // x: the train object drawn (golden_line_train.hlsli's t_objects), as a float; yz: the
                             // projection's jitter (pixels)
};

DECLARE_PUSH_CONSTANTS(MotionPush, pc, 1, 0);

Texture2D<float> t_depth : register(t3);                  // the guides' single-sampled depth
StructuredBuffer<float4> t_objects : register(t4);        // this frame's objects (golden_line_train.hlsli's OBJ_STRIDE rows)
StructuredBuffer<float4> t_previousObjects : register(t5); // the previous frame's, in its render space

static const uint OBJ_STRIDE = 6;

float3 objectPoint(StructuredBuffer<float4> objects, float3 p)
{
    uint b = uint(pc.object.x) * OBJ_STRIDE;
    float4 q = float4(p, 1);
    return float3(dot(objects[b], q), dot(objects[b + 1], q), dot(objects[b + 2], q));
}

void motion_vs(float3 p : POSITION, out float4 position : SV_Position, out float4 previousClip : PREVIOUS,
    out float currentW : CURRENT_W)
{
    position = mul(g.worldToClip, float4(objectPoint(t_objects, p), 1));
    // (SV_Position's w isn't the clip's w on Vulkan, where it is its reciprocal)
    currentW = position.w;
    float4 q = float4(objectPoint(t_previousObjects, p), 1);
    previousClip = float4(dot(pc.previous[0], q), dot(pc.previous[1], q), dot(pc.previous[2], q), dot(pc.previous[3], q));
}

float4 motion_ps(float4 position : SV_Position, float4 previousClip : PREVIOUS, float currentW : CURRENT_W) : SV_Target
{
    // only where the train is what the depth holds (its first sample under MSAA: a little off the pixel's centre)
    float d = t_depth.Load(int3(int2(position.xy), 0));
    if (abs(position.z - d) > d * 0.02 || previousClip.w <= 0)
    {
        discard;
    }
    float2 size = g.tone.yz;
    float2 previousNdc = previousClip.xy / previousClip.w;
    float2 previousPixel = float2((previousNdc.x * 0.5 + 0.5) * size.x, (0.5 - previousNdc.y * 0.5) * size.y);
    // (a clip's w is its depth)
    return float4(previousPixel - (position.xy - pc.object.yz), previousClip.w - currentW, 0);
}
#endif
