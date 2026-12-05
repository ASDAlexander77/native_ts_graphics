// The Golden Line's bloom: three.js r187's BloomNode (examples/jsm/tsl/display/BloomNode.js; three.js MIT
// License, Copyright 2010-2026 three.js authors) with golden-line's capped high pass (render/pipeline.js;
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)). Driven by examples/golden_line/golden_line_bloom.ts: the
// bright areas at half size, five levels blurred by a separable gaussian, summed into the glow.

#include <donut/shaders/binding_helpers.hlsli>

struct BloomPush
{
    float4 target;           // xy: the texel of the level drawn into (uv per pixel); zw: its size
    float4 params;           // high pass: threshold, smooth width, cap; blur: direction xy, taps, centre
                             // weight; composite: strength, radius
    float4 offsets[3];       // blur: the bilinear taps' offsets (BL_TAPS = 11 of 12)
    float4 weights[3];       // and weights
};

DECLARE_PUSH_CONSTANTS(BloomPush, pc, 0, 0);

Texture2D t_source : register(t0);
Texture2D t_blur1 : register(t1);
Texture2D t_blur2 : register(t2);
Texture2D t_blur3 : register(t3);
Texture2D t_blur4 : register(t4);
SamplerState s_linear : register(s0);

void bloom_vs(uint id : SV_VertexID, out float4 position : SV_Position)
{
    float2 uv = float2((id << 1) & 2, id & 2);
    position = float4(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1);
}

float tap(float4 v[3], int i)
{
    return v[i >> 2][i & 3];
}

// The bright areas of the HDR image: above the threshold (luminance, linear), each pixel's share capped.
float4 high_pass_ps(float4 position : SV_Position) : SV_Target
{
    float2 uv = position.xy * pc.target.xy;
    float4 input = t_source.SampleLevel(s_linear, uv, 0);
    float threshold = pc.params.x, smoothWidth = pc.params.y, cap = pc.params.z;
    float v = dot(input.rgb, float3(0.2126, 0.7152, 0.0722));
    float keep = min(1.0, cap / max(v, 1e-4));
    return lerp(float4(0, 0, 0, 0), float4(input.rgb * keep, input.a), smoothstep(threshold, threshold + smoothWidth, v));
}

// One direction of one level's gaussian, as bilinear taps either side of the centre.
float4 blur_ps(float4 position : SV_Position) : SV_Target
{
    float2 uv = position.xy * pc.target.xy;
    float3 sum = t_source.SampleLevel(s_linear, uv, 0).rgb * pc.params.w;
    int taps = (int)pc.params.z;
    for (int i = 0; i < taps; i++)
    {
        float w = tap(pc.weights, i);
        float2 offset = pc.params.xy * pc.target.xy * tap(pc.offsets, i);
        float3 a = t_source.SampleLevel(s_linear, uv + offset, 0).rgb;
        float3 b = t_source.SampleLevel(s_linear, uv - offset, 0).rgb;
        sum += (a + b) * w;
    }
    return float4(sum, 1);
}

// BloomNode's lerpBloomFactor: the radius weighs the wider levels up.
float bloomFactor(float factor, float radius)
{
    return lerp(factor, 1.2 - factor, radius);
}

// The levels summed into the glow.
float4 composite_ps(float4 position : SV_Position) : SV_Target
{
    float2 uv = position.xy * pc.target.xy;
    float radius = pc.params.y;
    float4 sum = bloomFactor(1.0, radius) * t_source.SampleLevel(s_linear, uv, 0)
        + bloomFactor(0.8, radius) * t_blur1.SampleLevel(s_linear, uv, 0)
        + bloomFactor(0.6, radius) * t_blur2.SampleLevel(s_linear, uv, 0)
        + bloomFactor(0.4, radius) * t_blur3.SampleLevel(s_linear, uv, 0)
        + bloomFactor(0.2, radius) * t_blur4.SampleLevel(s_linear, uv, 0);
    return sum * pc.params.x;
}
