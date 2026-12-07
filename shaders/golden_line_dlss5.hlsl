// The Golden Line's guides for DLSS 5 (DLSS 3D-Guided Neural Rendering, examples/golden_line/golden_line_dlss5.ts):
// the scene's depth single sampled (its first sample when multisampled, as the steam reads it) and the camera's
// motion vectors, from that depth and the previous frame's worldToClip. In pixels, previous minus current, as
// DLSS takes them. Only the camera moves here: the train's own motion isn't in them.

#include "golden_line_common.hlsli"

struct GuidesPush
{
    float4 previous[4];      // the previous frame's worldToClip, by rows (its render space)
    float4 params;           // the reversed depth's a and b (depth = b / distance - a); this frame's width, height
    float4 shift;            // z: this frame's origin less the previous frame's (render space z to the previous one's)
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

void guides_ps(float4 position : SV_Position, out float depth : SV_Target0, out float2 motion : SV_Target1)
{
    int2 pixel = int2(position.xy);
#if MSAA
    float d = t_depth.Load(pixel, 0);
#else
    float d = t_depth.Load(int3(pixel, 0));
#endif
    depth = d;

    float2 size = pc.params.zw;
    float2 ndc = float2(position.x / size.x * 2 - 1, 1 - position.y / size.y * 2);
    float3 ray = g.cameraForward.xyz + ndc.x * g.cameraRight.xyz + ndc.y * g.cameraUp.xyz;
    // The point seen, in the previous frame's render space; the sky's, a direction (w 0: the camera's turn alone).
    float4 seen;
    if (d > 0)
    {
        float distance = pc.params.y / (d + pc.params.x);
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
        motion = float2(0, 0);
        return;
    }
    float2 previousNdc = clip.xy / clip.w;
    float2 previousPixel = float2((previousNdc.x * 0.5 + 0.5) * size.x, (0.5 - previousNdc.y * 0.5) * size.y);
    motion = previousPixel - position.xy;
}
