// erg: the sand the creature moves, as differences from the dunes' height (examples/erg/erg_sand.ts). Two windows of
// WINDOW x WINDOW texels around its head, wrapped: texel (i, k) of the world, at (i, k) * spacing, is kept at
// (i, k) & (WINDOW - 1). A step presses the body in and fades what was there (sand_press_cs), then lets steep sand
// slide (sand_slide_cs). Each frame, sand_show_cs writes what is seen of it to a texture.

static const int WINDOW = 1024;
static const uint BODIES = 24;

struct Footprint
{
    // its middle from the head, and the way it heads (x, z)
    float4 place;
    // half its width and length; how high its back is over the ground at its left edge and in its middle
    float4 size;
    // ... at its right edge; 1: with ridges at its sides
    float4 more;
};

cbuffer Constants : register(b0)
{
    // the window's first texel; its spacing, metres; 1: the sand fades (sand_show_cs: how far from the one state to
    // the other it is shown)
    float4 g_window;
    // the first texel of the window the state read is of; 1: there is one; how many footprints
    float4 g_old;
    // the coarse window's, for the fine one's new texels: its first texel; 1: there is one; its spacing
    float4 g_coarse;
    // which states of the buffer: the one read, the work between the two passes, the one written, the coarse one read
    float4 g_states;
    // the head from the window's first texel, metres
    float4 g_head;
    // the body from the head, with all it reaches: x and z at least, x and z at most
    float4 g_bounds;
};

StructuredBuffer<Footprint> g_feet : register(t0);
// height, and freshness: 1 where the body is, down to 0 a minute later
RWStructuredBuffer<float2> g_sand : register(u0);

// What the body does to the sand, metres.
static const float TRENCH = 2.5;
static const float BODY_HEIGHT = 8.0;
static const float RIDGE = 1.0;
static const float RIDGE_TOP = 1.5;
static const float RIDGE_REACH = 4.0;
static const float BULGE = 1.2;
static const float BULGE_REACH = 6.0;
static const float BULGE_WIDTH = 1.2;
// the sand stays this far under the back
static const float UNDER_BACK = 0.5;
// segments overlap by this much at each end
static const float OVERLAP = 0.25;

// Wind, a step (1/30 s): the height falls by a third in 8 s, and by a little more, so that it ends; freshness in 60 s.
static const float FADE = 0.99833472;
static const float FADE_LEAST = 0.005 / 30.0;
static const float AGE = 1.0 / 1800.0;

// The slope loose sand stands at, and how much of what is over it a step moves to each neighbour.
static const float STEEPEST = 0.5;
static const float SLIDE = 0.14;

uint address(float state, int2 texel)
{
    const uint2 at = uint2(texel & (WINDOW - 1));
    return (uint(state) * WINDOW + at.y) * WINDOW + at.x;
}

bool inside(int2 texel, float4 window)
{
    const int2 at = texel - int2(window.xy);
    return all(at >= 0) && all(at < WINDOW);
}

float ridge(float e)
{
    const float out_ = (RIDGE_REACH - e) / (RIDGE_REACH - RIDGE_TOP);
    return e < RIDGE_TOP ? smoothstep(0.0, RIDGE_TOP, e) : out_ * out_;
}

// The sand `v` with the body in it, at p from the head.
float2 pressed(float2 v, float2 p)
{
    if (any(p < g_bounds.xy) || any(p > g_bounds.zw))
        return v;
    // the segment beside which it is
    float nearest = OVERLAP;
    int found = -1;
    float along = 0.0;
    float side = 0.0;
    const uint count = uint(g_old.w);
    for (uint i = 0; i < count; i++)
    {
        const Footprint f = g_feet[i];
        const float2 d = p - f.place.xy;
        const float a = dot(d, f.place.zw);
        const float s = dot(d, float2(-f.place.w, f.place.z));
        const float beyond = abs(a) - f.size.y;
        if (abs(s) < f.size.x + RIDGE_REACH && (beyond < nearest || (i == 0 && a > 0.0 && beyond < BULGE_REACH && found < 0)))
        {
            nearest = i == 0 ? min(beyond, OVERLAP) : beyond;
            found = int(i);
            along = a;
            side = s;
        }
    }
    if (found < 0)
        return v;
    const Footprint f = g_feet[found];
    // the back over the ground, a parabola through its three heights
    const float u = side / f.size.x;
    const float at = clamp(u, -1.0, 1.0);
    const float clear = f.size.w + 0.5 * at * (f.more.x - f.size.z) + at * at * (0.5 * (f.size.z + f.more.x) - f.size.w);
    const float most = max(clear - UNDER_BACK, 0.0);
    const float ahead = along - f.size.y;
    if (ahead < OVERLAP)
    {
        const float e = abs(side) - f.size.x;
        if (e < 0.0)
            v = float2(min(v.x, -clamp(BODY_HEIGHT - clear, 0.0, TRENCH) * (1.0 - u * u)), 1.0);
        else if (f.more.y > 0.0)
            v = float2(max(v.x, min(RIDGE, most) * ridge(e)), 1.0);
    }
    else if (abs(u) < BULGE_WIDTH)
    {
        const float near = 1.0 - ahead / BULGE_REACH;
        const float middle = u / BULGE_WIDTH;
        v = float2(max(v.x, min(BULGE, most) * near * near * (1.0 - middle * middle)), 1.0);
    }
    return v;
}

float2 coarseAt(float2 p)
{
    const float2 q = p / g_coarse.w;
    const int2 a = int2(floor(q));
    const float2 f = q - floor(q);
    if (g_coarse.z == 0.0 || !inside(a, g_coarse) || !inside(a + 1, g_coarse))
        return 0.0;
    return lerp(lerp(g_sand[address(g_states.w, a)], g_sand[address(g_states.w, a + int2(1, 0))], f.x),
        lerp(g_sand[address(g_states.w, a + int2(0, 1))], g_sand[address(g_states.w, a + 1)], f.x), f.y);
}

[numthreads(8, 8, 1)]
void sand_press_cs(uint3 id : SV_DispatchThreadID)
{
    const int2 texel = int2(g_window.xy) + int2(id.xy);
    float2 v = 0.0;
    if (g_old.z > 0.0 && inside(texel, g_old))
        v = g_sand[address(g_states.x, texel)];
    else if (g_coarse.w > 0.0)
        v = coarseAt(float2(texel) * g_window.z);
    if (g_window.w > 0.0)
    {
        v.x = sign(v.x) * max(abs(v.x) * FADE - FADE_LEAST, 0.0);
        v.y = max(v.y - AGE, 0.0);
    }
    g_sand[address(g_states.y, texel)] = pressed(v, float2(id.xy) * g_window.z - g_head.xy);
}

[numthreads(8, 8, 1)]
void sand_slide_cs(uint3 id : SV_DispatchThreadID)
{
    const int2 texel = int2(g_window.xy) + int2(id.xy);
    const float2 v = g_sand[address(g_states.y, texel)];
    float gain = 0.0;
    for (int k = -1; k <= 1; k++)
    {
        for (int i = -1; i <= 1; i++)
        {
            const int2 other = texel + int2(i, k);
            if ((i == 0 && k == 0) || !inside(other, g_window))
                continue;
            const float d = g_sand[address(g_states.y, other)].x - v.x;
            const float apart = g_window.z * (i != 0 && k != 0 ? 1.41421356 : 1.0);
            gain += sign(d) * max(abs(d) - STEEPEST * apart, 0.0);
        }
    }
    g_sand[address(g_states.z, texel)] = float2(v.x + SLIDE * gain, v.y);
}

// --- What is shown ---------------------------------------------------------------------------------------------------
// Between the last two states, with the body where it is drawn. The state read is the later one, `work` the earlier, and
// g_old the earlier one's window.

// height, its slopes along x and z, freshness: a layer a window, wrapped as the buffer
#ifdef SPIRV
[[vk::image_format("rgba16f")]]
#endif
RWTexture2DArray<float4> g_shown : register(u1);

static const int GROUP = 8;
groupshared float g_heights[(GROUP + 2) * (GROUP + 2)];
groupshared float g_fresh[(GROUP + 2) * (GROUP + 2)];

[numthreads(8, 8, 1)]
void sand_show_cs(uint3 id : SV_DispatchThreadID, uint3 group : SV_GroupID, uint3 local : SV_GroupThreadID, uint index : SV_GroupIndex)
{
    // the group's texels and those around it, shared out among its threads
    const uint side = GROUP + 2;
    for (uint n = index; n < side * side; n += GROUP * GROUP)
    {
        const int2 at = clamp(int2(group.xy) * GROUP + int2(n % side, n / side) - 1, 0, WINDOW - 1);
        const int2 texel = int2(g_window.xy) + at;
        float2 v = g_sand[address(g_states.x, texel)];
        if (g_old.z > 0.0 && inside(texel, g_old))
            v = lerp(g_sand[address(g_states.y, texel)], v, g_window.w);
        v = pressed(v, float2(at) * g_window.z - g_head.xy);
        g_heights[n] = v.x;
        g_fresh[n] = v.y;
    }
    GroupMemoryBarrierWithGroupSync();
    const uint c = (local.y + 1) * side + local.x + 1;
    // (at the window's edge, where the neighbour is the texel itself)
    const float2 slope = float2(g_heights[c + 1] - g_heights[c - 1], g_heights[c + side] - g_heights[c - side]) / (2.0 * g_window.z);
    const int2 texel = (int2(g_window.xy) + int2(id.xy)) & (WINDOW - 1);
    g_shown[uint3(texel, uint(g_head.w))] = float4(g_heights[c], slope, g_fresh[c]);
}
