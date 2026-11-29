/*
 * Copyright (C) 2016 Google, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Port of LunarG VulkanSamples' Hologram shaders (Hologram.vert, Hologram.frag) to Donut's bindings:
// an object lit by a point light that moves with it, the brightness the absolute cosine between
// the normal and the light, drawn with a constant alpha (or a fading one). Each object's block is
// its own slice of one constant buffer (the sample's dynamic uniform buffer offset). The TypeScript
// side gives the sample's view_projection with clip y negated for Donut's y-up clip space.

// The matrices come in glm's layout (columns): read as row-major, they're for mul(vector, matrix).
#pragma pack_matrix(row_major)

// The sample's std140 param_block: float3s at 0 and 16, the matrices at 32 and 96, alpha at 160
// (HLSL packs them the same way).
cbuffer ParamBlock : register(b0)
{
    float3 g_LightPos;
    float3 g_LightColor;
    float4x4 g_Model;
    float4x4 g_ViewProjection;
    float g_Alpha;
};

struct VSInput
{
    float3 pos : POSITION;
    float3 normal : NORMAL;
};

struct VSOutput
{
    float4 position : SV_Position;
    float3 color : COLOR;
    float alpha : ALPHA;
};

// Hologram.vert
VSOutput main_vs(VSInput input)
{
    float3 worldLight = mul(float4(g_LightPos, 1.0), g_Model).xyz;
    float3 worldPos = mul(float4(input.pos, 1.0), g_Model).xyz;
    float3 worldNormal = mul(input.normal, (float3x3)g_Model);

    float3 lightDir = worldLight - worldPos;
    float brightness = dot(lightDir, worldNormal) / length(lightDir) / length(worldNormal);
    brightness = abs(brightness);

    VSOutput output;
    output.position = mul(float4(worldPos, 1.0), g_ViewProjection);
    output.color = g_LightColor * brightness;
    output.alpha = g_Alpha;
    return output;
}

// Hologram.frag
float4 main_ps(VSOutput input) : SV_Target
{
    return float4(input.color, input.alpha);
}
