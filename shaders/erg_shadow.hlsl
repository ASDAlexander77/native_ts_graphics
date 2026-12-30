// erg: how high the dunes' shadow stands at each place around the camera, from a walk over their heights towards the sun
// (examples/erg/erg_light.ts). A layer a spacing, wrapped: the texel of a place stays the same as the camera moves.

#include "erg_ground.hlsli"

// under x (m, as the dunes' heights) nothing of the sun is seen, from y on all of it
#ifdef SPIRV
[[vk::image_format("rg16f")]]
#endif
RWTexture2DArray<float2> g_shadowed : register(u0);

// The walk: its steps, each longer than the one before, and those that then look closer at the highest place found. It
// goes as far as something this high can throw a shadow on the place.
static const int WALK = 160;
static const int CLOSER = 6;
static const float HIGHEST = 74.0;
// (the last layer has the distant dunes)

// The dunes' height between the points of a ring's heights.
float ringAt(uint ring, float2 xz)
{
    const float4 lattice = g_rings[ring + 1];
    const float2 p = (xz - lattice.xy) / float(1u << (2 * ring)) + lattice.zw;
    const int2 q = int2(floor(p));
    const float2 f = p - floor(p);
    return lerp(lerp(heightAt(ring, q), heightAt(ring, q + int2(1, 0)), f.x),
        lerp(heightAt(ring, q + int2(0, 1)), heightAt(ring, q + 1), f.x), f.y);
}

// The ground's height, metres, with the moved sand; no further out than there are heights. A ring's become the next one's
// where they do as the ground is drawn: coarser points cut crests lower, and a shadow must not jump when its crest is cut.
float groundAt(float2 xz)
{
    xz = clamp(xz, -2590.0, 2590.0);
    const float away = max(abs(xz.x), abs(xz.y));
    const uint ring = away < BLEND_TO ? 0 : away < 4.0 * BLEND_TO ? 1 : 2;
    float height = ringAt(ring, xz);
    const float spacing = float(1u << (2 * ring));
    if (ring < 2 && away > BLEND_FROM * spacing)
        height = lerp(height, ringAt(ring + 1, xz), (away / spacing - BLEND_FROM) / (BLEND_TO - BLEND_FROM));
    return height * distantAt(xz).x + movedAt(xz).x;
}

[numthreads(8, 8, 1)]
void shadow_cs(uint3 id : SV_DispatchThreadID)
{
    const float spacing = SHADOW_SPACING[id.z];
    const int2 texel = int2(floor(g_sand.xy / spacing)) - SHADOW_SIZE / 2 + int2(id.xy);
    const float2 xz = float2(texel) * spacing - g_sand.xy;
    const float level = length(g_sun.xz);
    const float2 towards = g_sun.xz / level;
    const float up = atan(g_sun.y / level);
    const float middle = tan(up);
    const float first = 0.5 * spacing;
    const float reach = max(HIGHEST * (id.z == 2 ? DISTANT_MOST : 1.0) - groundAt(xz), 4.0) / middle;
    // for the sun's upper and lower rim: the place whose shadow is the highest here. (each its own: where two crests' are as
    // high, one near and one far, the softness of the nearer's would jump to the further's)
    const float2 rims = tan(float2(up + SUN_HALF, up - SUN_HALF));
    float2 best = -1e9;
    float2 at = first;
    float2 gap = 0.0;
    float before = first;
    for (int i = 0; i <= WALK; i++)
    {
        const float t = first + reach * pow(float(i) / float(WALK), 1.2);
        const float2 h = groundAt(xz + towards * t) - t * rims;
        const bool2 higher = h > best;
        best = select(higher, h, best);
        at = select(higher, float2(t, t), at);
        gap = select(higher, float2(t - before, t - before), gap);
        before = t;
    }
    for (int k = 0; k < CLOSER; k++)
    {
        gap *= 0.5;
        const float2 near = max(at - gap, first);
        const float2 far = at + gap;
        const float2 h = float2(groundAt(xz + towards * near.x), groundAt(xz + towards * near.y)) - near * rims;
        const float2 g = float2(groundAt(xz + towards * far.x), groundAt(xz + towards * far.y)) - far * rims;
        at = select(max(h, g) > best, select(h > g, near, far), at);
        best = max(best, max(h, g));
    }
    g_shadowed[uint3(uint2(texel & (SHADOW_SIZE - 1)), id.z)] = best;
}
