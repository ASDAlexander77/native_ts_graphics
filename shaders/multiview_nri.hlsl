// multiview_nri: one full-screen triangle drawn once into both layers of a 2-layer target (layer-based
// multiview, view mask 0b11); each view colours it by its view index: red for view 0, green for view 1.

void main_vs(uint vertexId : SV_VertexID, out float4 position : SV_Position)
{
    const float2 uv = float2((vertexId << 1) & 2, vertexId & 2);
    position = float4(uv * float2(2.0, -2.0) + float2(-1.0, 1.0), 0.0, 1.0);
}

float4 main_ps(float4 position : SV_Position, uint viewId : SV_ViewID) : SV_Target0
{
    return viewId == 0 ? float4(1.0, 0.0, 0.0, 1.0) : float4(0.0, 1.0, 0.0, 1.0);
}

// -msaa: a triangle under a slanted edge (drawn into both layers of a multisampled target), so that the pixels along
// the edge are partly covered.
void edge_vs(uint vertexId : SV_VertexID, out float4 position : SV_Position)
{
    const float2 corners[3] = { float2(-1.0, -1.0), float2(-1.0, 0.93), float2(1.0, -1.0) };
    position = float4(corners[vertexId], 0.5, 1.0);
}

struct ResolveConstants
{
    float layer;
};

#ifdef SPIRV
[[vk::push_constant]] ConstantBuffer<ResolveConstants> g_Resolve;
#else
ConstantBuffer<ResolveConstants> g_Resolve : register(b0, space1);
#endif
Texture2DMSArray<float4> t_Scene : register(t0);

// The average of the pixel's samples in one layer.
float4 resolve_ps(float4 position : SV_Position) : SV_Target0
{
    uint width;
    uint height;
    uint layers;
    uint samples;
    t_Scene.GetDimensions(width, height, layers, samples);
    float4 sum = 0.0;
    for (uint i = 0; i < samples; i++)
        sum += t_Scene.Load(int3(int2(position.xy), int(g_Resolve.layer)), i);
    return sum / float(samples);
}
