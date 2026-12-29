// Open Image Denoise's images for rtxpt (examples/rtxpt/rtxpt_oidn.ts): 3 floats a pixel, in buffers the CPU reads.
#pragma pack_matrix(row_major)

#include <donut/shaders/binding_helpers.hlsli>

struct OidnConstants
{
    uint2 size;
    float weight;
    uint padding;
};

DECLARE_PUSH_CONSTANTS(OidnConstants, g_Oidn, 0, 0);

Texture2D<float4> t_Input : register(t0);
Texture2D<float4> t_SpecularAlbedo : register(t1);
Texture2D<float4> t_Normals : register(t2);
StructuredBuffer<float> t_Output : register(t3);

RWStructuredBuffer<float> u_Image : register(u0);
RWStructuredBuffer<float> u_Normals : register(u1);
RWTexture2D<float4> u_Color : register(u2);

uint FirstFloat(uint2 pixel)
{
    return (pixel.y * g_Oidn.size.x + pixel.x) * 3;
}

void Accumulate(RWStructuredBuffer<float> image, uint first, float3 value)
{
    for (uint i = 0; i < 3; i++)
        image[first + i] = g_Oidn.weight < 1 ? lerp(image[first + i], value[i], g_Oidn.weight) : value[i];
}

// The frame's albedo (diffuse and specular) and normal into their averages.
[numthreads(8, 8, 1)]
void accumulate_guides_cs(uint2 pixel : SV_DispatchThreadID)
{
    if (any(pixel >= g_Oidn.size))
        return;
    const uint first = FirstFloat(pixel);
    Accumulate(u_Image, first, saturate(t_Input[pixel].rgb + t_SpecularAlbedo[pixel].rgb));
    Accumulate(u_Normals, first, t_Normals[pixel].xyz);
}

[numthreads(8, 8, 1)]
void pack_color_cs(uint2 pixel : SV_DispatchThreadID)
{
    if (any(pixel >= g_Oidn.size))
        return;
    const float3 color = t_Input[pixel].rgb;
    const uint first = FirstFloat(pixel);
    for (uint i = 0; i < 3; i++)
        u_Image[first + i] = color[i];
}

[numthreads(8, 8, 1)]
void unpack_output_cs(uint2 pixel : SV_DispatchThreadID)
{
    if (any(pixel >= g_Oidn.size))
        return;
    const uint first = FirstFloat(pixel);
    u_Color[pixel] = float4(t_Output[first], t_Output[first + 1], t_Output[first + 2], 1);
}
