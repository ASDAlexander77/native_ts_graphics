// erg: the ground in four rings of a height map, with the sand that was moved, the sky, boxes, and the image made of them. (No code or art of any
// other work: written for this example.)

#include "erg_ground.hlsli"

// --- The ground ------------------------------------------------------------------------------------------------------
// Rings of a 320 x 320 grid, its points 0.25, 1, 4 and 16 m apart, each drawn where the one inside it isn't. The heights
// of each but the first, which lies between the second's, are HEIGHTS x HEIGHTS, wrapped, in tiles of 64 x 64
// (erg_ground.ts fills them as the camera moves). The sand the creature moved is added to them (erg_sand.ts).

struct RingConstants
{
    float ring;
};
#ifdef SPIRV
[[vk::push_constant]] ConstantBuffer<RingConstants> g_ring;
#else
ConstantBuffer<RingConstants> g_ring : register(b0, space1);
#endif

static const uint GRID = 320;
// the ripples' pattern repeats after this, in metres
static const float RIPPLES = 512.0;

// The dunes' height at a point of a lattice of heights, and its slopes along x and z.
float3 duneAt(uint ring, int2 p, float spacing)
{
    return float3(heightAt(ring, p),
        (heightAt(ring, p + int2(1, 0)) - heightAt(ring, p - int2(1, 0))) / (2.0 * spacing),
        (heightAt(ring, p + int2(0, 1)) - heightAt(ring, p - int2(0, 1))) / (2.0 * spacing));
}

// The ground at a point of a ring's lattice, at xz: its height, and the dunes' slopes (the moved sand's are the pixels').
float3 surfaceAt(uint ring, int2 p, float spacing, float2 xz)
{
    float3 s;
    if (ring > 0)
        s = duneAt(ring - 1, p, spacing);
    else
    {
        const int2 q = p >> 2;
        const float2 f = float2(p & 3) * 0.25;
        s = lerp(lerp(duneAt(0, q, 1.0), duneAt(0, q + int2(1, 0), 1.0), f.x),
            lerp(duneAt(0, q + int2(0, 1), 1.0), duneAt(0, q + int2(1, 1), 1.0), f.x), f.y);
    }
    const float3 distant = distantAt(xz);
    s = float3(s.x * distant.x, s.yz * distant.x + s.x * distant.yz);
    const float away = max(abs(xz.x), abs(xz.y));
    if (away < SAND_MESH_ENDS.y)
        s.x += movedAt(xz).x * (1.0 - smoothstep(SAND_MESH_ENDS.x, SAND_MESH_ENDS.y, away));
    return s;
}

void ground_vs(uint vertexId : SV_VertexID VIEW_INPUT, out float4 clip : SV_Position, out float3 position : POSITION,
    out float3 normal : NORMAL, out nointerpolation uint view : EYE)
{
    const uint ring = uint(g_ring.ring);
    const float spacing = 0.25 * float(1u << (2 * ring));
    const int2 grid = int2(vertexId % (GRID + 1), vertexId / (GRID + 1));
    const int2 p = int2(g_rings[ring].zw) + grid;
    position.xz = g_rings[ring].xy + spacing * float2(grid);
    float3 s = surfaceAt(ring, p, spacing, position.xz);
    const float away = max(abs(position.x), abs(position.z)) / spacing;
    if (ring < 3 && away > BLEND_FROM)
    {
        // (the next ring's surface here, between its points)
        const int2 q = p >> 2;
        const float2 f = float2(p & 3) * 0.25;
        const float wide = 4.0 * spacing;
        const float2 a = position.xz - f * wide;
        const float2 b = a + wide;
        const float3 coarse = lerp(lerp(surfaceAt(ring + 1, q, wide, a), surfaceAt(ring + 1, q + int2(1, 0), wide, float2(b.x, a.y)), f.x),
            lerp(surfaceAt(ring + 1, q + int2(0, 1), wide, float2(a.x, b.y)), surfaceAt(ring + 1, q + int2(1, 1), wide, b), f.x), f.y);
        s = lerp(s, coarse, saturate((away - BLEND_FROM) / (BLEND_TO - BLEND_FROM)));
    }
    position.y = s.x - g_camera.x;
    normal = float3(-s.y, 1.0, -s.z);
    clip = toClip(VIEW, position);
    view = VIEW;
    // (a triangle with a corner that isn't a number isn't drawn)
    const float2 at = float2(grid);
    if (all(at > g_holes[ring].xy) && all(at < g_holes[ring].zw))
        clip = asfloat(0x7FC00000u);
}

float hash(int2 p)
{
    uint h = uint(p.x) * 0x1B873593u ^ uint(p.y) * 0x19D699A5u;
    h = (h ^ (h >> 15)) * 0x2F0B4C47u;
    return float((h ^ (h >> 16)) & 0xFFFF) / 65535.0;
}

// Smooth noise in 0..1, its cells `cell` metres, repeating every RIPPLES.
float noise(float2 p, float cell)
{
    const int cells = int(RIPPLES / cell);
    const float2 q = p / cell;
    const int2 i = int2(floor(q));
    const float2 f = q - floor(q);
    const float2 w = f * f * (3.0 - 2.0 * f);
    const int2 a = i & (cells - 1);
    const int2 b = (i + 1) & (cells - 1);
    return lerp(lerp(hash(a), hash(int2(b.x, a.y)), w.x), lerp(hash(int2(a.x, b.y)), hash(b), w.x), w.y);
}

// The wind's ripples: how much the ground slopes along x more for them: `waves` in RIPPLES metres, `slope` steep at most, bent
// over `cell` metres (a power of two) and four times that; their lines end where they are bent most.
float ripple(float2 p, float waves, float slope, float cell)
{
    const float k = 2.0 * 3.14159265 * waves / RIPPLES;
    const float bent = noise(p, cell);
    const float phase = k * p.x + 7.0 * bent + 16.0 * noise(p + 131.0, 4.0 * cell);
    // (gone where the pixels can't show them)
    const float seen = saturate(1.6 - fwidth(phase));
    return seen * slope * smoothstep(0.05, 0.4, bent) * (cos(phase) + 0.25 * sin(2.0 * phase));
}

float4 ground_ps(float4 clip : SV_Position, float3 position : POSITION, float3 normal : NORMAL, nointerpolation uint view : EYE) : SV_Target0
{
    const float2 p = position.xz + g_camera.yz;
    const float4 moved = movedAt(position.xz);
    // (the slopes gone where a pixel is wider than the trench)
    const float2 wide = fwidth(position.xz);
    const float seen = saturate(2.0 - max(wide.x, wide.y) / 7.0);
    float3 n = normal;
    n.xz -= seen * moved.yz;
    // ripples a finger, a foot and a few steps wide: most on the slopes to the wind, none on slip faces or sand just moved
    const float windy = (1.0 - moved.w) * (1.0 - smoothstep(0.15, 0.4, normal.x)) * (0.75 + 0.25 * smoothstep(0.03, -0.08, normal.x));
    n.x += windy * (ripple(p, 4267.0, 0.1, 1.0) + ripple(p, 1283.0, 0.16, 2.0) + ripple(p, 171.0, 0.09, 8.0));
    n = normalize(n);
    const float grain = noise(p, 4.0) * 0.5 + noise(p, 32.0) * 0.5;
    const float3 sand = SAND * (0.9 + 0.2 * grain) * lerp(1.0, 0.86, moved.w);
    const float sun = sunSeen(position, n);
    // the grains' sheen: low over the sand towards the sun, so that crests shine
    const float3 ray = normalize(position);
    const float sheen = pow(1.0 - saturate(-dot(ray, n)), 5.0) * pow(saturate(dot(ray, g_sun.xyz)), 3.0) * saturate(8.0 * dot(n, g_sun.xyz));
    const float3 colour = sunlit(sand, n, sun) + SUN_LIGHT * sand * (0.7 * sheen * sun);
    return float4(hazed(colour, position) * vignette(view, position), 1.0);
}

// --- The sky ---------------------------------------------------------------------------------------------------------

void sky_vs(uint vertexId : SV_VertexID VIEW_INPUT, out float4 clip : SV_Position, out float3 ray : RAY, out nointerpolation uint view : EYE)
{
    const float2 at = float2((vertexId << 1) & 2, vertexId & 2) * 2.0 - 1.0;
    // (at the far plane)
    clip = float4(at, 0.0, 1.0);
    ray = g_eyes[VIEW].rayBase.xyz + g_eyes[VIEW].rayAcross.xyz * at.x + g_eyes[VIEW].rayUp.xyz * at.y;
    view = VIEW;
}

float4 sky_ps(float4 clip : SV_Position, float3 ray : RAY, nointerpolation uint view : EYE) : SV_Target0
{
    if (ray.y < g_camera.w * length(ray.xz))
        return float4(1000.0, 0.0, 1000.0, 1.0);
    const float3 direction = normalize(ray);
    // (as wide as its shadows' edges say)
    const float3 colour = skyColour(direction) + SUN_LIGHT * smoothstep(0.99989, 0.99994, dot(direction, g_sun.xyz)) * 4.0;
    return float4(colour * vignette(view, g_eyes[view].offset.xyz + direction), 1.0);
}

// --- Boxes -----------------------------------------------------------------------------------------------------------

struct Box
{
    // from the unit cube around the origin to the box, relative to the camera
    float4 rows[3];
    // w: 1 for the deck's, which the vignette leaves alone
    float4 colour;
};
StructuredBuffer<Box> g_boxes : register(t1);

// A corner of a box, its normal in the box's own axes.
float3 boxCorner(uint vertexId, Box box, out uint axis, out float side)
{
    static const float2 corners[6] = { float2(-0.5, -0.5), float2(0.5, -0.5), float2(0.5, 0.5), float2(-0.5, -0.5), float2(0.5, 0.5),
        float2(-0.5, 0.5) };
    const uint face = vertexId / 6;
    axis = face >> 1;
    side = (face & 1) ? 0.5 : -0.5;
    const float2 corner = corners[vertexId % 6];
    const float4 local = float4(axis == 0 ? float3(side, corner) : axis == 1 ? float3(corner.x, side, corner.y) : float3(corner, side), 1.0);
    return float3(dot(box.rows[0], local), dot(box.rows[1], local), dot(box.rows[2], local));
}

// The boxes as the sun sees them.
float4 creature_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    uint axis;
    float side;
    const float4 p = float4(boxCorner(vertexId, g_boxes[instanceId], axis, side), 1.0);
    return float4(dot(g_light[0], p), dot(g_light[1], p), dot(g_light[2], p), 1.0);
}

// Those around the front of the body, finer.
float4 near_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    const float4 at = creature_vs(vertexId, instanceId);
    return float4((at.xy - g_near.xy) * g_near.z, at.zw);
}

// Those around the deck, finer still.
float4 deck_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    const float4 at = creature_vs(vertexId, instanceId);
    return float4((at.xy - g_deck.xy) * g_deck.z, at.zw);
}

void box_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID VIEW_INPUT, out float4 clip : SV_Position,
    out float3 position : POSITION, out nointerpolation float3 normal : NORMAL, out nointerpolation float4 colour : COLOR,
    out nointerpolation uint view : EYE)
{
    const Box box = g_boxes[instanceId];
    uint axis;
    float side;
    position = boxCorner(vertexId, box, axis, side);
    normal = normalize(float3(box.rows[0][axis], box.rows[1][axis], box.rows[2][axis])) * sign(side);
    colour = box.colour;
    clip = toClip(VIEW, position);
    view = VIEW;
}

float4 box_ps(float4 clip : SV_Position, float3 position : POSITION, nointerpolation float3 normal : NORMAL,
    nointerpolation float4 colour : COLOR, nointerpolation uint view : EYE) : SV_Target0
{
    const float seen = colour.w > 0.5 ? 1.0 : vignette(view, position);
    return float4(hazed(sunlit(colour.rgb, normal, sunSeen(position, normal)), position) * seen, 1.0);
}
