// The skin's scattering and the final image of humanoit_viewer.
//
// The scattering is Separable SSS, with the weights and depth test of Humanoit's port of it
// (github.com/azakhary/humanoit, src/precision/kernel.js and scatter.js, MIT):
//
//   Copyright (C) 2012 Jorge Jimenez (jorge@iryoku.com)
//   Copyright (C) 2012 Diego Gutierrez (diegog@unizar.es)
//   All rights reserved.
//
//   Redistribution and use in source and binary forms, with or without modification, are permitted
//   provided that the following conditions are met:
//
//      1. Redistributions of source code must retain the above copyright notice, this list of conditions
//         and the following disclaimer.
//
//      2. Redistributions in binary form must reproduce the following disclaimer in the documentation
//         and/or other materials provided with the distribution:
//
//         "Uses Separable SSS. Copyright (C) 2012 by Jorge Jimenez and Diego Gutierrez."
//
//   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS ``AS IS'' AND ANY EXPRESS OR
//   IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS
//   FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT ARE DISCLAIMED. IN NO EVENT SHALL COPYRIGHT HOLDERS OR
//   CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
//   DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA,
//   OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
//   CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE
//   USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

#include <donut/shaders/binding_helpers.hlsli>

struct PostConstants
{
    float2 step;    // scatter_ps: a kernel unit in texture coordinates at distance 1, along one axis
    float exposure;
    // composite_ps: 1 to write sRGB values (the back buffer's format doesn't), plus 2 for colors that are the
    // image's already (the anime look's), not light to tone map.
    float encode;
};
DECLARE_PUSH_CONSTANTS(PostConstants, g_Post, 0, 0);

Texture2D t_Color : register(t0);
Texture2D t_Diffuse : register(t1);
SamplerState s_Linear : register(s0);

struct PSInput
{
    float4 clip : SV_Position;
    float2 uv : TEXCOORD;
};

PSInput screen_vs(uint vertex : SV_VertexID)
{
    PSInput output;
    output.uv = float2(vertex == 1 ? 2 : 0, vertex == 2 ? 2 : 0);
    output.clip = float4(output.uv.x * 2 - 1, 1 - output.uv.y * 2, 0, 1);
    return output;
}

// Red reaches farthest under the skin: rgb weights, and offsets in kernel units.
static const float4 KERNEL[17] = {
    float4(0.536343, 0.624624, 0.748867, 0),
    float4(0.00317394, 0.000134823, 3.77269e-005, -2),
    float4(0.0100386, 0.000914679, 0.000275702, -1.53125),
    float4(0.0144609, 0.00317269, 0.00106399, -1.125),
    float4(0.0216301, 0.00794618, 0.00376991, -0.78125),
    float4(0.0347317, 0.0151085, 0.00871983, -0.5),
    float4(0.0571056, 0.0287432, 0.0172844, -0.28125),
    float4(0.0582416, 0.0659959, 0.0411329, -0.125),
    float4(0.0324462, 0.0656718, 0.0532821, -0.03125),
    float4(0.0324462, 0.0656718, 0.0532821, 0.03125),
    float4(0.0582416, 0.0659959, 0.0411329, 0.125),
    float4(0.0571056, 0.0287432, 0.0172844, 0.28125),
    float4(0.0347317, 0.0151085, 0.00871983, 0.5),
    float4(0.0216301, 0.00794618, 0.00376991, 0.78125),
    float4(0.0144609, 0.00317269, 0.00106399, 1.125),
    float4(0.0100386, 0.000914679, 0.000275702, 1.53125),
    float4(0.00317394, 0.000134823, 3.77269e-005, 2)
};

float4 scatter_ps(PSInput input) : SV_Target0
{
    const float4 center = t_Diffuse.SampleLevel(s_Linear, input.uv, 0);
    if (center.a <= 0 || dot(g_Post.step, g_Post.step) == 0)
        return center;
    const float2 stepUV = g_Post.step / center.a;
    float3 sum = center.rgb * KERNEL[0].rgb;
    for (int i = 1; i < 17; i++)
    {
        const float4 tap = t_Diffuse.SampleLevel(s_Linear, input.uv + stepUV * KERNEL[i].w, 0);
        // Not across to skin (or anything else) that is nearer or farther.
        const float limit = 0.003 + 0.004 * abs(KERNEL[i].w);
        const float keep = 1 - smoothstep(limit, limit * 2, abs(center.a - tap.a));
        sum += lerp(center.rgb, tap.rgb, keep) * KERNEL[i].rgb;
    }
    return float4(sum, center.a);
}

// Khronos' PBR Neutral tone mapper, which keeps the colors of the materials.
float3 ToneMap(float3 color)
{
    const float startCompression = 0.8 - 0.04;
    const float desaturation = 0.15;
    const float x = min(color.r, min(color.g, color.b));
    color -= x < 0.08 ? x - 6.25 * x * x : 0.04;
    const float peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression)
        return color;
    const float d = 1 - startCompression;
    const float newPeak = 1 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;
    return lerp(color, newPeak, 1 - 1 / (desaturation * (peak - newPeak) + 1));
}

float4 composite_ps(PSInput input) : SV_Target0
{
    const float3 light = t_Color.SampleLevel(s_Linear, input.uv, 0).rgb + t_Diffuse.SampleLevel(s_Linear, input.uv, 0).rgb;
    const bool painted = g_Post.encode > 1.5;
    float3 color = saturate(painted ? light * g_Post.exposure : ToneMap(light * g_Post.exposure));
    if (g_Post.encode == 1 || g_Post.encode == 3)
        color = lerp(1.055 * pow(color, 1 / 2.4) - 0.055, color * 12.92, step(color, 0.0031308));
    return float4(color, 1);
}
