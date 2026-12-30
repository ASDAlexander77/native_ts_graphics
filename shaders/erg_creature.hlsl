// erg: the creature, its parts (erg_creature.ts) each a mesh (erg_shapes.ts) drawn many times.

#include "erg_ground.hlsli"

struct Vertex
{
    // w: how deep in a seam it is, 0 to 1
    float4 place;
    float4 normal;
};
StructuredBuffer<Vertex> g_vertices : register(t8);

struct Part
{
    // from the mesh's place to one relative to the camera
    float4 rows[3];
    // how far behind the front, a seed, 1 on the right side and -1 on the left
    float4 about;
};
StructuredBuffer<Part> g_parts : register(t9);

// erg_shapes.ts's Shape
static const uint HIDE = 10;
static const uint EYE = 14;

float3 placed(uint vertexId, uint instanceId, out Vertex vertex, out Part part)
{
    vertex = g_vertices[uint(g_draw.firstVertex) + vertexId];
    part = g_parts[uint(g_draw.firstPart) + instanceId];
    const float4 p = float4(vertex.place.xyz, 1.0);
    return float3(dot(part.rows[0], p), dot(part.rows[1], p), dot(part.rows[2], p));
}

// --- In the shadow maps ----------------------------------------------------------------------------------------------

float4 body_shadow_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    Vertex vertex;
    Part part;
    const float4 p = float4(placed(vertexId, instanceId, vertex, part), 1.0);
    return float4(dot(g_light[0], p), dot(g_light[1], p), dot(g_light[2], p), 1.0);
}

float4 body_near_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    const float4 at = body_shadow_vs(vertexId, instanceId);
    return float4((at.xy - g_near.xy) * g_near.z, at.zw);
}

float4 body_deck_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID) : SV_Position
{
    const float4 at = body_shadow_vs(vertexId, instanceId);
    return float4((at.xy - g_deck.xy) * g_deck.z, at.zw);
}

// --- In the scene ----------------------------------------------------------------------------------------------------

struct Shown
{
    float4 clip : SV_Position;
    float3 position : POSITION;
    float3 normal : NORMAL;
    // its place on the part, metres, and how deep in a seam
    float4 local : LOCAL;
    // behind the front, seed, side; w: the shape
    nointerpolation float4 about : ABOUT;
    nointerpolation uint view : EYE;
};

Shown body_vs(uint vertexId : SV_VertexID, uint instanceId : SV_InstanceID VIEW_INPUT)
{
    Vertex vertex;
    Part part;
    Shown shown;
    shown.position = placed(vertexId, instanceId, vertex, part);
    // (its axes may be scaled each by its own)
    const float3 size = sqrt(part.rows[0].xyz * part.rows[0].xyz + part.rows[1].xyz * part.rows[1].xyz + part.rows[2].xyz * part.rows[2].xyz);
    const float3 n = vertex.normal.xyz / (size * size);
    shown.normal = normalize(float3(dot(part.rows[0].xyz, n), dot(part.rows[1].xyz, n), dot(part.rows[2].xyz, n)));
    shown.local = float4(vertex.place.xyz * size, vertex.place.w);
    shown.about = float4(part.about.xyz, g_draw.what);
    // (the loud hide's)
    if (g_draw.loud > 0.5 && uint(g_draw.what) == HIDE)
        shown.about.w = -1.0;
    shown.clip = toClip(VIEW, shown.position);
    shown.view = VIEW;
    return shown;
}

float4 body_ps(Shown shown) : SV_Target0
{
    if (shown.about.w < 0.0)
        return float4(1000.0, 0.0, 1000.0, 1.0);
    const uint shape = uint(shown.about.w + 0.5);
    const float3 n = normalize(shown.normal);
    const float3 colour = shape == HIDE ? float3(0.05, 0.035, 0.03) : shape == EYE ? float3(0.02, 0.015, 0.01) : float3(0.24, 0.17, 0.12);
    return float4(hazed(sunlit(colour, n, sunSeen(shown.position, n)), shown.position) * vignette(shown.view, shown.position), 1.0);
}
