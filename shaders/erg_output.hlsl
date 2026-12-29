// erg: one eye's image, from its layer of the scene: every sample tone-mapped, then their average (so that an edge
// against the bright sky stays smooth), linear into an sRGB view.

cbuffer Output : register(b0)
{
    // the layer read
    float4 g_layer;
};
#if ERG_MSAA
Texture2DMSArray<float4> t_scene : register(t0);
#else
Texture2DArray<float4> t_scene : register(t0);
#endif

void output_vs(uint vertexId : SV_VertexID, out float4 clip : SV_Position, out float2 uv : TEXCOORD)
{
    uv = float2((vertexId << 1) & 2, vertexId & 2);
    clip = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
}

float3 toneMapped(float3 colour)
{
    return 1.0 - exp(-1.15 * colour);
}

float4 output_ps(float4 clip : SV_Position, float2 uv : TEXCOORD) : SV_Target0
{
    uint width;
    uint height;
    uint layers;
    uint samples;
#if ERG_MSAA
    t_scene.GetDimensions(width, height, layers, samples);
#else
    uint levels;
    t_scene.GetDimensions(0, width, height, layers, levels);
#endif
    const int3 at = int3(min(uint2(uv * float2(width, height)), uint2(width - 1, height - 1)), int(g_layer.x));
#if ERG_MSAA
    float3 sum = 0.0;
    for (uint i = 0; i < samples; i++)
        sum += toneMapped(t_scene.Load(at, i).rgb);
    return float4(sum / float(samples), 1.0);
#else
    return float4(toneMapped(t_scene.Load(int4(at, 0)).rgb), 1.0);
#endif
}
