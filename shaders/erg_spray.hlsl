// erg's spray: puffs of sand thrown up along the creature's sides (erg_spray.ts), quads that face the camera.

#include "erg_ground.hlsli"

struct Puff
{
    // where it was born, from the camera; its age, seconds
    float4 born;
    // its velocity then; how long it lives
    float4 thrown;
};
StructuredBuffer<Puff> g_puffs : register(t3);

// as erg_spray.ts
static const float3 PULL = float3(0.5, -4.9, 0.0);
static const float BORN = 0.3;
static const float GROWN = 1.2;
static const float DENSEST = 0.3;

void spray_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID VIEW_INPUT, out float4 clip : SV_Position,
    out float3 position : POSITION, out float2 at : AT, out nointerpolation float density : DENSITY, out nointerpolation uint view : EYE)
{
    static const float2 corners[6] = { float2(-1.0, -1.0), float2(1.0, -1.0), float2(1.0, 1.0), float2(-1.0, -1.0), float2(1.0, 1.0),
        float2(-1.0, 1.0) };
    const Puff puff = g_puffs[instanceId];
    const float age = puff.born.w;
    const float grown = age / puff.thrown.w;
    const float3 middle = puff.born.xyz + puff.thrown.xyz * age + PULL * age * age;
    at = corners[vertexId];
    // (towards the point between the eyes, so that both see the same puff)
    const float away = length(middle);
    const float3 back = -middle / max(away, 0.01);
    const float3 right = normalize(cross(abs(back.y) > 0.99 ? float3(0.0, 0.0, 1.0) : float3(0.0, 1.0, 0.0), back));
    const float3 up = cross(back, right);
    position = middle + lerp(BORN, GROWN, grown) * (right * at.x + up * at.y);
    // (gone before it is in the player's face)
    density = DENSEST * smoothstep(0.0, 0.15, grown) * (1.0 - smoothstep(0.4, 1.0, grown)) * smoothstep(1.5, 3.0, away);
    clip = toClip(VIEW, position);
    view = VIEW;
}

float4 spray_ps(float4 clip : SV_Position, float3 position : POSITION, float2 at : AT, nointerpolation float density : DENSITY,
    nointerpolation uint view : EYE) : SV_Target0
{
    const float round = saturate(1.0 - dot(at, at));
    const float alpha = density * round * round;
    const float3 sand = float3(0.56, 0.37, 0.2);
    return float4(hazed(sunlit(sand, float3(0.0, 1.0, 0.0), sunSeen(position, float3(0.0, 1.0, 0.0))), position) * vignette(view, position) * alpha, alpha);
}
