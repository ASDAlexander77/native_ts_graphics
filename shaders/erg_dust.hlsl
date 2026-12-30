// erg's dust: large soft puffs behind the creature (erg_dust.ts), squares that face the camera, the furthest first.

#include "erg_ground.hlsli"

struct Puff
{
    // its middle from the camera, its radius
    float4 middle;
    // how much of it is seen, its seed, how old it is (0 to 1)
    float4 about;
};
// (after the spray's in the same buffer: g_draw.what is the first)
StructuredBuffer<Puff> g_puffs : register(t3);

// it fades this far over the ground, metres
static const float SOFT = 3.0;
// a puff's square is this many cells wide: the dunes' height is taken at their corners
static const uint CELLS = 4;
static const float3 DUST = float3(0.62, 0.44, 0.27);

// The dunes' height under a place (from the camera): ring r of the ground is drawn from the heights r - 1.
float duneAt(float2 xz)
{
    const float away = max(abs(xz.x), abs(xz.y));
    const uint ring = away < 150.0 ? 1 : away < 600.0 ? 2 : 3;
    const float2 p = (xz - g_rings[ring].xy) / (0.25 * float(1u << (2 * ring)));
    const int2 i = int2(floor(p));
    const float2 f = p - floor(p);
    const int2 q = int2(g_rings[ring].zw) + i;
    return lerp(lerp(heightAt(ring - 1, q), heightAt(ring - 1, q + int2(1, 0)), f.x), lerp(heightAt(ring - 1, q + int2(0, 1)), heightAt(ring - 1, q + 1), f.x), f.y)
        - g_camera.x;
}

void dust_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID VIEW_INPUT, out float4 clip : SV_Position,
    out float3 position : POSITION, out float3 at : AT, out nointerpolation float3 about : ABOUT, out nointerpolation uint view : EYE)
{
    static const float2 corners[6] = { float2(0.0, 0.0), float2(1.0, 0.0), float2(1.0, 1.0), float2(0.0, 0.0), float2(1.0, 1.0),
        float2(0.0, 1.0) };
    const Puff puff = g_puffs[uint(g_draw.what) + instanceId];
    const uint cell = vertexId / 6;
    at.xy = (float2(cell % CELLS, cell / CELLS) + corners[vertexId % 6]) * (2.0 / float(CELLS)) - 1.0;
    // (towards the point between the eyes, so that both see the same puff)
    const float3 back = -normalize(puff.middle.xyz);
    const float3 right = normalize(cross(abs(back.y) > 0.99 ? float3(0.0, 0.0, 1.0) : float3(0.0, 1.0, 0.0), back));
    const float3 up = cross(back, right);
    position = puff.middle.xyz + puff.middle.w * (right * at.x + up * at.y);
    at.z = position.y - duneAt(position.xz);
    // how much of it is seen, its seed, its radius
    about = float3(puff.about.xy, puff.middle.w);
    clip = toClip(VIEW, position);
    view = VIEW;
}

float hash(int2 p)
{
    uint h = uint(p.x) * 0x1B873593u ^ uint(p.y) * 0x19D699A5u;
    h = (h ^ (h >> 15)) * 0x2F0B4C47u;
    return float((h ^ (h >> 16)) & 0xFFFF) / 65535.0;
}

float noise(float2 p)
{
    const int2 i = int2(floor(p));
    const float2 f = smoothstep(0.0, 1.0, p - floor(p));
    return lerp(lerp(hash(i), hash(i + int2(1, 0)), f.x), lerp(hash(i + int2(0, 1)), hash(i + 1), f.x), f.y);
}

float4 dust_ps(float4 clip : SV_Position, float3 position : POSITION, float3 at : AT, nointerpolation float3 about : ABOUT,
    nointerpolation uint view : EYE) : SV_Target0
{
    const float round = saturate(1.0 - dot(at.xy, at.xy));
    if (round <= 0.0)
        return 0.0;
    // (a test: what takes itself to be under the sand in a loud colour; the ground hides it if it is)
    if (g_draw.loud > 0.0)
        return at.z - movedAt(position.xz).x < -1.0 ? float4(1.0, 0.0, 1.0, 1.0) : 0.0;
    const float2 q = at.xy * 1.7 + 97.0 * about.y;
    const float wisps = 0.65 * noise(q) + 0.35 * noise(q * 2.3 + 31.0);
    // (further where it is thin, or its rim there would be a line)
    const float thin = 2.5 * (1.0 - wisps);
    const float over = smoothstep(0.0, SOFT, at.z - movedAt(position.xz).x - thin);
    const float alpha = about.x * round * smoothstep(0.1, 0.8, wisps * (0.4 + round)) * over;
    // it lets the sun through, most of all straight on
    const float towards = saturate(dot(normalize(position), g_sun.xyz) * 0.5 + 0.5);
    // (a puff is as deep as it is wide: a shadow's edge in it isn't sharp)
    const float3 deeper = 0.4 * about.z * normalize(position);
    float seen = 0.0;
    for (int i = -2; i <= 2; i++)
        seen += 0.2 * sunSeen(position + float(i) * deeper, float3(0.0, 0.0, 0.0));
    const float3 light = DUST * (SUN_LIGHT * seen * (0.16 + 0.5 * pow(towards, 6.0)) + 0.5 * (SKY_LIGHT + GROUND_LIGHT));
    return float4(hazed(light, position) * vignette(view, position) * alpha, alpha);
}
