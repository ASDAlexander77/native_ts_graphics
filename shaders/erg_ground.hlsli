// erg: the ground's height map, the moved sand and the dunes' shadows, as the scene's shaders and the shadows' pass read them.

#include "erg_common.hlsli"

// A draw's: the ground's ring; the first puff of dust; or the creature's shape, its first vertex and its first part, and 1 to show the hide, 2 all of it.
struct DrawConstants
{
    float what;
    float firstVertex;
    float firstPart;
    float loud;
};
#ifdef SPIRV
[[vk::push_constant]] ConstantBuffer<DrawConstants> g_draw;
#else
ConstantBuffer<DrawConstants> g_draw : register(b0, space1);
#endif

StructuredBuffer<float> g_heights : register(t0);
// a fine and a coarse window around the creature, wrapped: height, its slopes along x and z, freshness
Texture2DArray<float4> g_moved : register(t2);
SamplerState g_repeat : register(s0);

static const uint HEIGHTS = 512;
// a ring's heights become the next one's between these distances from the camera, in its own points
static const float BLEND_FROM = 140.0;
static const float BLEND_TO = 156.0;

static const float SAND_WINDOW = 1024.0;
static const float SAND_FINE = 0.25;
static const float SAND_COARSE = 2.0;
// where the fine window gives way to the coarse one, and where that ends, from their middle
static const float2 SAND_FINE_ENDS = float2(96.0, 120.0);
static const float2 SAND_COARSE_ENDS = float2(880.0, 1000.0);
// the mesh is too coarse for the moved sand from here on: only its slopes are seen, from the camera
static const float2 SAND_MESH_ENDS = float2(480.0, 560.0);

// The moved sand at a place.
float4 movedAt(float2 xz)
{
    const float2 off = abs(xz - g_sand.zw);
    const float away = max(off.x, off.y);
    if (away >= SAND_COARSE_ENDS.y)
        return 0.0;
    const float2 at = xz + g_sand.xy;
    float4 moved = 0.0;
    if (away > SAND_FINE_ENDS.x)
        moved = g_moved.SampleLevel(g_repeat, float3((at / SAND_COARSE + 0.5) / SAND_WINDOW, 1.0), 0.0)
            * (1.0 - smoothstep(SAND_COARSE_ENDS.x, SAND_COARSE_ENDS.y, away));
    if (away < SAND_FINE_ENDS.y)
        moved = lerp(g_moved.SampleLevel(g_repeat, float3((at / SAND_FINE + 0.5) / SAND_WINDOW, 0.0), 0.0), moved,
            smoothstep(SAND_FINE_ENDS.x, SAND_FINE_ENDS.y, away));
    return moved;
}

float heightAt(uint ring, int2 p)
{
    const uint2 q = uint2(p) & (HEIGHTS - 1);
    const uint tile = (q.y >> 6) * 8 + (q.x >> 6);
    return g_heights[((ring * 64 + tile) * 64 + (q.y & 63)) * 64 + (q.x & 63)];
}

// Dunes far from the camera are drawn higher than they are, some groups of them more than others, or the horizon would be a
// line. (erg_light_check.ts has the same)
static const float DISTANT_FROM = 700.0;
static const float DISTANT_TO = 2000.0;
static const float DISTANT_LEAST = 1.0;
static const float DISTANT_MOST = 1.4;
// a group's size, metres: SAND_REPEATS is a whole number of them
static const float GROUP = 1024.0;

float groupValue(int2 p)
{
    p &= int(SAND_REPEATS / GROUP) - 1;
    uint h = uint(p.x) * 0x1B873593u ^ uint(p.y) * 0x19D699A5u ^ 0x27220A95u;
    h = (h ^ (h >> 15)) * 0x2F0B4C47u;
    return float((h ^ (h >> 16)) & 0xFFFF) / 65535.0;
}

// How many times higher at a place (from the camera), and how that changes along x and z (but for the groups).
float3 distantAt(float2 xz)
{
    const float d = length(xz);
    if (d <= DISTANT_FROM)
        return float3(1.0, 0.0, 0.0);
    const float2 q = (xz + g_sand.xy) / GROUP;
    const int2 i = int2(floor(q));
    float2 f = q - floor(q);
    f = f * f * (3.0 - 2.0 * f);
    const float group = lerp(lerp(groupValue(i), groupValue(i + int2(1, 0)), f.x), lerp(groupValue(i + int2(0, 1)), groupValue(i + 1), f.x), f.y);
    const float more = lerp(DISTANT_LEAST, DISTANT_MOST, group) - 1.0;
    const float t = saturate((d - DISTANT_FROM) / (DISTANT_TO - DISTANT_FROM));
    return float3(1.0 + more * t * t * (3.0 - 2.0 * t), more * 6.0 * t * (1.0 - t) / (DISTANT_TO - DISTANT_FROM) * xz / d);
}

// --- The shadows -----------------------------------------------------------------------------------------------------

// their layers (erg_light.ts): SHADOW_SIZE x SHADOW_SIZE texels, this many metres each, around the camera
static const int SHADOW_SIZE = 512;
static const float SHADOW_SPACING[3] = { 0.5, 2.0, 8.0 };
// half of the sun's width, radians: three times the real one's, for softer edges
static const float SUN_HALF = 0.0131;

// the height under which nothing of the sun is seen, and from which all of it is
Texture2DArray<float2> g_shadows : register(t4);

float2 shadowIn(float2 xz, int layer)
{
    return g_shadows.SampleLevel(g_repeat, float3(((xz + g_sand.xy) / SHADOW_SPACING[layer] + 0.5) / float(SHADOW_SIZE), layer), 0.0);
}

// How much of the sun the creature leaves of a place (from the camera): its nearest boxes to the sun are in the map.
Texture2D<float> g_creature : register(t5);
// (the same boxes around the deck: its rails are little more than a texel of the other wide, and would flicker as it turns)
Texture2D<float> g_deckMap : register(t6);
// (and around the front of the body, 400 m long)
Texture2D<float> g_nearMap : register(t7);
SamplerComparisonState g_nearer : register(s1);
static const float CREATURE_TEXELS = 2048.0;
static const float DECK_TEXELS = 1024.0;

float litIn(Texture2D<float> map, float texels, float2 at, float near)
{
    const float2 uv = at * float2(0.5, -0.5) + 0.5;
    float seen = 0.0;
    for (int j = -1; j <= 1; j++)
        for (int i = -1; i <= 1; i++)
            seen += map.SampleCmpLevelZero(g_nearer, uv + float2(i, j) / texels, near);
    return seen / 9.0;
}

float pastCreature(float3 position, float3 normal)
{
    // (off the surface by two texels, or it would shadow itself)
    const float4 fine = float4(position + 0.016 * normal, 1.0);
    const float2 deck = (float2(dot(g_light[0], fine), dot(g_light[1], fine)) - g_deck.xy) * g_deck.z;
    if (max(abs(deck.x), abs(deck.y)) < 1.0 - 4.0 / DECK_TEXELS)
        return litIn(g_deckMap, DECK_TEXELS, deck, max(dot(g_light[2], fine), 0.0));
    // (what is further from the sun than the map reaches is no more in the dark than its edge)
    const float4 middle = float4(position + 0.1 * normal, 1.0);
    const float2 front = (float2(dot(g_light[0], middle), dot(g_light[1], middle)) - g_near.xy) * g_near.z;
    const float edge = max(abs(front.x), abs(front.y));
    const float inside = edge < 0.99 ? litIn(g_nearMap, CREATURE_TEXELS, front, max(dot(g_light[2], middle), 0.0)) : 1.0;
    if (edge < 0.9)
        return inside;
    const float4 p = float4(position + 0.4 * normal, 1.0);
    const float2 at = float2(dot(g_light[0], p), dot(g_light[1], p));
    if (max(abs(at.x), abs(at.y)) > 1.0 - 4.0 / CREATURE_TEXELS)
        return 1.0;
    const float outside = litIn(g_creature, CREATURE_TEXELS, at, max(dot(g_light[2], p), 0.0));
    return lerp(inside, outside, saturate((edge - 0.9) / 0.09));
}

// How much of the sun is seen past the dunes from a place (from the camera): 0 to 1.
float pastDunes(float3 position)
{
    const float away = max(abs(position.x), abs(position.z));
    if (away >= 2000.0)
        return 1.0;
    // (each layer gives way to the next before its edge)
    const int layer = away < 120.0 ? 0 : away < 490.0 ? 1 : 2;
    float2 shadow = shadowIn(position.xz, layer);
    if (layer == 0 && away > 100.0)
        shadow = lerp(shadow, shadowIn(position.xz, 1), (away - 100.0) / 20.0);
    if (layer == 1 && away > 420.0)
        shadow = lerp(shadow, shadowIn(position.xz, 2), (away - 420.0) / 70.0);
    const float seen = smoothstep(shadow.x, max(shadow.y, shadow.x + 0.05), position.y + g_camera.x);
    return lerp(seen, 1.0, saturate((away - 1700.0) / 300.0));
}

// How much of the sun is seen from a place of a surface.
float sunSeen(float3 position, float3 normal)
{
    return min(pastDunes(position), pastCreature(position, normal));
}
