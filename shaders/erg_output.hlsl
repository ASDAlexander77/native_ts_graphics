// erg: one eye's image, from its layer of the scene: every sample tone-mapped, then their average (so that an edge
// against the bright sky stays smooth), linear into an sRGB view.

cbuffer Output : register(b0)
{
    // the layer read
    float4 g_layer;
};
// (one of the two, as the scene has several samples a pixel or one)
Texture2DArray<float4> t_scene : register(t0);
Texture2DMSArray<float4> t_samples : register(t0);

void output_vs(uint vertexId : SV_VertexID, out float4 clip : SV_Position, out float2 uv : TEXCOORD)
{
    uv = float2((vertexId << 1) & 2, vertexId & 2);
    clip = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
}

float3 toneMapped(float3 colour)
{
    return 1.0 - exp(-1.15 * colour);
}

// Up to half a step of 8 bits (sRGB) more or less, or the sky would show bands. The same for both eyes and every frame.
float3 dithered(float3 colour, uint2 at)
{
    uint h = at.x * 0x1B873593u ^ at.y * 0x19D699A5u;
    h = (h ^ (h >> 15)) * 0x2F0B4C47u;
    const float more = float((h ^ (h >> 16)) & 0xFFFF) / 65535.0 - 0.5;
    // (black stays black)
    return max(colour + more / 255.0 * 2.2 * pow(max(colour, 0.0), 0.545), 0.0);
}

float4 output_ps(float4 clip : SV_Position, float2 uv : TEXCOORD) : SV_Target0
{
    uint width;
    uint height;
    uint layers;
    uint levels;
    t_scene.GetDimensions(0, width, height, layers, levels);
    const uint2 at = min(uint2(uv * float2(width, height)), uint2(width - 1, height - 1));
    return float4(dithered(toneMapped(t_scene.Load(int4(at, int(g_layer.x), 0)).rgb), at), 1.0);
}

float4 output_samples_ps(float4 clip : SV_Position, float2 uv : TEXCOORD) : SV_Target0
{
    uint width;
    uint height;
    uint layers;
    uint samples;
    t_samples.GetDimensions(width, height, layers, samples);
    const uint2 at = min(uint2(uv * float2(width, height)), uint2(width - 1, height - 1));
    float3 sum = 0.0;
    for (uint i = 0; i < samples; i++)
        sum += toneMapped(t_samples.Load(int3(at, int(g_layer.x)), i).rgb);
    return float4(dithered(sum / float(samples), at), 1.0);
}
