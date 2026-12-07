// The Golden Line on NRI (examples/golden_line_nri): the multisampled scene (-msaa) resolved into the HDR image
// the bloom and the tone mapping read, and the water's multisampled mirror into the image the water reads. NRI's
// render passes don't resolve; the average of a pixel's samples is the resolve the Donut example gets
// (ResolveSubresource on D3D12, vkCmdResolveImage on Vulkan, both averaging a float format).

Texture2DMS<float4> t_scene : register(t0);

// A full screen triangle.
float4 resolve_vs(uint vertexIndex : SV_VertexID) : SV_Position
{
    const float2 uv = float2((vertexIndex << 1) & 2, vertexIndex & 2);
    return float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
}

// The average of the pixel's samples.
float4 resolve_ps(float4 position : SV_Position) : SV_Target
{
    uint width;
    uint height;
    uint samples;
    t_scene.GetDimensions(width, height, samples);
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    for (uint k = 0; k < samples; k++)
    {
        sum += t_scene.Load(int2(position.xy), k);
    }
    return sum / float(samples);
}
