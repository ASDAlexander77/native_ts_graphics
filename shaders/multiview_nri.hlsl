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
