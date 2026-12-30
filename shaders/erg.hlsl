// erg: the ground in four rings of a height map, with the sand that was moved, the sky, boxes, and the image made of them. (No code or art of any
// other work: written for this example.)

#include "erg_common.hlsli"

// --- The ground ------------------------------------------------------------------------------------------------------
// Rings of a 320 x 320 grid, its points 0.25, 1, 4 and 16 m apart, each drawn where the one inside it isn't. The heights
// of each but the first, which lies between the second's, are HEIGHTS x HEIGHTS, wrapped, in tiles of 64 x 64
// (erg_ground.ts fills them as the camera moves). The sand the creature moved is added to them (erg_sand.ts).

StructuredBuffer<float> g_heights : register(t0);
// a fine and a coarse window around the creature, wrapped: height, its slopes along x and z, freshness
Texture2DArray<float4> g_moved : register(t2);
SamplerState g_repeat : register(s0);

struct RingConstants
{
    float ring;
};
#ifdef SPIRV
[[vk::push_constant]] ConstantBuffer<RingConstants> g_ring;
#else
ConstantBuffer<RingConstants> g_ring : register(b0, space1);
#endif

static const uint HEIGHTS = 512;
static const uint GRID = 320;
// a ring's heights become the next one's between these distances from the camera, in its own points
static const float BLEND_FROM = 140.0;
static const float BLEND_TO = 156.0;
// the ripples' pattern repeats after this, in metres
static const float RIPPLES = 512.0;

static const float SAND_WINDOW = 1024.0;
static const float SAND_REPEATS = 2048.0;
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

// The wind's ripples: how much the ground slopes along x more for them, for waves about `wavelength` long.
float ripple(float2 p, float waves, float height, float cell)
{
    const float k = 2.0 * 3.14159265 * waves / RIPPLES;
    const float phase = k * p.x + 5.0 * noise(p, cell);
    // (gone where the pixels can't show them)
    const float seen = saturate(1.5 - 0.6 * fwidth(phase));
    return seen * height * k * cos(phase);
}

float4 ground_ps(float4 clip : SV_Position, float3 position : POSITION, float3 normal : NORMAL, nointerpolation uint view : EYE) : SV_Target0
{
    const float2 p = position.xz + g_camera.yz;
    const float near = saturate((60.0 - length(position)) / 45.0);
    const float4 moved = movedAt(position.xz);
    // (the slopes gone where a pixel is wider than the trench)
    const float2 wide = fwidth(position.xz);
    const float seen = saturate(2.0 - max(wide.x, wide.y) / 7.0);
    float3 n = normal;
    n.xz -= seen * moved.yz;
    // hand-wide ripples, and longer swells of a few metres: not on sand just moved
    n.x += (1.0 - moved.w) * near * (ripple(p, 1300.0, 0.012, 2.0) + ripple(p, 180.0, 0.05, 8.0));
    n = normalize(n);
    const float grain = noise(p, 4.0) * 0.5 + noise(p, 32.0) * 0.5;
    const float3 sand = float3(0.52, 0.33, 0.165) * (0.9 + 0.2 * grain) * lerp(1.0, 0.86, moved.w);
    return float4(hazed(sunlit(sand, n), position) * vignette(view, position), 1.0);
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
    float3 colour = lerp(HAZE, ZENITH, 1.0 - exp(-4.5 * max(direction.y, 0.0)));
    colour += SUN_LIGHT * smoothstep(0.9994, 0.9998, dot(direction, g_sun.xyz)) * 4.0;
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

void box_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID VIEW_INPUT, out float4 clip : SV_Position,
    out float3 position : POSITION, out nointerpolation float3 normal : NORMAL, out nointerpolation float4 colour : COLOR,
    out nointerpolation uint view : EYE)
{
    static const float2 corners[6] = { float2(-0.5, -0.5), float2(0.5, -0.5), float2(0.5, 0.5), float2(-0.5, -0.5), float2(0.5, 0.5),
        float2(-0.5, 0.5) };
    const uint face = vertexId / 6;
    const uint axis = face >> 1;
    const float side = (face & 1) ? 0.5 : -0.5;
    const float2 corner = corners[vertexId % 6];
    float3 local = axis == 0 ? float3(side, corner) : axis == 1 ? float3(corner.x, side, corner.y) : float3(corner, side);
    const Box box = g_boxes[instanceId];
    position = float3(dot(box.rows[0], float4(local, 1.0)), dot(box.rows[1], float4(local, 1.0)), dot(box.rows[2], float4(local, 1.0)));
    normal = normalize(float3(box.rows[0][axis], box.rows[1][axis], box.rows[2][axis])) * sign(side);
    colour = box.colour;
    clip = toClip(VIEW, position);
    view = VIEW;
}

float4 box_ps(float4 clip : SV_Position, float3 position : POSITION, nointerpolation float3 normal : NORMAL,
    nointerpolation float4 colour : COLOR, nointerpolation uint view : EYE) : SV_Target0
{
    const float seen = colour.w > 0.5 ? 1.0 : vignette(view, position);
    return float4(hazed(sunlit(colour.rgb, normal), position) * seen, 1.0);
}
