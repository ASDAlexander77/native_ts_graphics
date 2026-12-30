// erg: the creature, its parts (erg_creature.ts) each a mesh (erg_shapes.ts) drawn many times.

#include "erg_ground.hlsli"

struct Vertex
{
    // w: how deep in a seam it is, 0 to 1
    float4 place;
    // w: how far along the outline across the body, metres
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
static const uint MOUTH = 8;
static const uint TEETH = 15;
// the eyes' places on the brow, metres across and along (erg_shapes.ts's EYE_ACROSS and EYE_ALONG)
static const float2 EYE_AT = float2(6.6, 0.14);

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
    // across and along the part, metres, and how deep in a seam; its height
    float4 local : LOCAL;
    // ahead along the body
    nointerpolation float3 ahead : AHEAD;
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
    // (a paddle's axes are its own)
    shown.local = float4(vertex.normal.w * size.x, vertex.place.z * size.z, vertex.place.w, vertex.place.y * size.y);
    shown.ahead = float3(part.rows[0].z, part.rows[1].z, part.rows[2].z) / size.z;
    shown.about = float4(part.about.xyz, g_draw.what);
    if (g_draw.loud > 1.5 || g_draw.loud > 0.5 && uint(g_draw.what) == HIDE)
        shown.about.w = -1.0;
    shown.clip = toClip(VIEW, shown.position);
    shown.view = VIEW;
    return shown;
}

// --- Its stone -------------------------------------------------------------------------------------------------------

float hashOf(int2 p)
{
    uint h = uint(p.x) * 0x1B873593u ^ uint(p.y) * 0x19D699A5u;
    h = (h ^ (h >> 15)) * 0x2F0B4C47u;
    return float((h ^ (h >> 16)) & 0xFFFF) / 65535.0;
}

// (Everything below is moved by `moved` cells, up to 400000: the whole ones are added as integers, or a place would be lost to
// rounding: 2 mm of it, seen as steps in the cracks' edges.)
// Smooth noise, -1 to 1 (x), and how it changes along p (yz).
float3 bumps(float2 p, float2 moved)
{
    p += frac(moved);
    const int2 i = int2(floor(p)) + int2(floor(moved));
    const float2 f = p - floor(p);
    const float2 w = f * f * (3.0 - 2.0 * f);
    const float2 d = 6.0 * f * (1.0 - f);
    const float a = hashOf(i), b = hashOf(i + int2(1, 0)), c = hashOf(i + int2(0, 1)), e = hashOf(i + 1);
    return float3(2.0 * lerp(lerp(a, b, w.x), lerp(c, e, w.x), w.y) - 1.0,
        2.0 * d.x * lerp(b - a, e - c, w.y), 2.0 * d.y * lerp(c - a, e - b, w.x));
}

// The same on a lattice turned by some 37 degrees, for the finer ones not to line up.
float3 turnedBumps(float2 p, float2 moved)
{
    const float3 b = bumps(float2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y),
        float2(0.8 * moved.x - 0.6 * moved.y, 0.6 * moved.x + 0.8 * moved.y));
    return float3(b.x, 0.8 * b.y + 0.6 * b.z, -0.6 * b.y + 0.8 * b.z);
}

struct Crack
{
    // from the nearest crack, in cells; the way to it; and a number for the piece of stone
    float away;
    float2 towards;
    float2 piece;
};

// The cracks between pieces of stone, one to a cell.
Crack crackAt(float2 p, float2 moved)
{
    p += frac(moved);
    const int2 i = int2(floor(p)) + int2(floor(moved));
    const float2 f = p - floor(p);
    float first = 9.0, second = 9.0;
    float2 a = 0.0, b = 0.0;
    Crack crack;
    crack.piece = 0.0;
    for (int k = 0; k < 9; k++)
    {
        const int2 o = int2(k % 3, k / 3) - 1;
        const float2 random = float2(hashOf(i + o), hashOf(i + o + int2(911, -357)));
        const float2 to = float2(o) + 0.1 + 0.8 * random - f;
        const float d = dot(to, to);
        if (d < first)
        {
            second = first;
            b = a;
            first = d;
            a = to;
            crack.piece = random;
        }
        else if (d < second)
        {
            second = d;
            b = to;
        }
    }
    crack.towards = normalize(b - a);
    crack.away = dot(0.5 * (a + b), crack.towards);
    return crack;
}

struct Scale
{
    // from its own free edge, and from its neighbour's in the row, metres; from the free edge of the one that lies over it
    float edge, beside, over;
    // how its free edge leans, across for a metre along; and a number of its own
    float lean;
    float2 piece;
};

// Scales SCALE metres large in rows across the body, every other one moved by half a scale, those further ahead over those behind.
static const float2 SCALE = float2(1.7, 1.25);
Scale scaleAt(float2 p, float2 moved)
{
    p += frac(moved);
    const int2 whole = int2(floor(moved));
    int row = int(floor(p.y)) + 1;
    Scale scale;
    scale.over = 9.0;
    float x, edge;
    for (int k = 0; k < 2; k++)
    {
        const float across = p.x + 0.5 * float((row + whole.y) & 1);
        x = frac(across) - 0.5;
        const float2 random = float2(hashOf(int2(floor(across), row) + whole), hashOf(int2(floor(across), row) + whole + int2(577, 131)));
        // (a blunt point to the rear, its own way worn)
        edge = p.y - (float(row) - 0.5 + 0.18 * random.x + (0.9 - 0.25 * random.x) * abs(x) * (0.35 + 1.3 * abs(x)));
        scale.piece = random;
        if (edge >= 0.0)
            break;
        scale.over = min(scale.over, -edge * SCALE.y);
        row--;
    }
    scale.edge = max(edge, 0.0) * SCALE.y;
    scale.beside = (0.5 - abs(x)) * SCALE.x;
    scale.lean = sign(x) * (0.3 + 2.3 * abs(x)) * SCALE.y / SCALE.x;
    return scale;
}

// How much of a detail `size` metres large is left where a pixel is `wide`: gone before it is two pixels.
float seenAt(float size, float wide)
{
    return saturate(2.0 - 4.0 * wide / size);
}

// A crack `width` metres wide, `away` metres off: how dark the pixel is by it, no thinner than the pixel but paler.
float darkOf(float away, float width, float wide)
{
    const float shown = max(width, wide);
    return (width / shown) * (1.0 - smoothstep(0.3 * shown, shown, away));
}

float4 body_ps(Shown shown) : SV_Target0
{
    if (shown.about.w < 0.0)
        return float4(1000.0, 0.0, 1000.0, 1.0);
    const uint shape = uint(shown.about.w + 0.5);
    const float3 smooth = normalize(shown.normal);
    const float3 look = normalize(shown.position - g_eyes[shown.view].offset.xyz);
    const float sun = sunSeen(shown.position, smooth);
    if (shape == EYE)
    {
        // a dark ball, amber around a slit, wet
        const float3 mirrored = reflect(look, smooth);
        const float shine = 0.03 + 0.97 * pow(saturate(1.0 + dot(look, smooth)), 5.0);
        const float2 at = float2(shown.local.y, shown.local.w) / 0.4;
        const float iris = 1.0 - smoothstep(0.5, 0.75, length(at));
        const float slit = smoothstep(0.08, 0.13, abs(at.x) + 0.12 * abs(at.y));
        const float3 colour = lerp(float3(0.012, 0.01, 0.008), float3(0.2, 0.085, 0.015) * (0.3 + 0.7 * length(at) / 0.6), iris * slit);
        const float glint = pow(saturate(dot(mirrored, g_sun.xyz)), 300.0) * 6.0;
        const float3 light = sunlit(colour, smooth, sun) + skyColour(mirrored) * (0.35 * shine) + SUN_LIGHT * (glint * sun);
        return float4(hazed(light, shown.position) * vignette(shown.view, shown.position), 1.0);
    }

    if (shape == TEETH)
    {
        // horn, dark at its root, clear at its tip; the light comes through it
        const float tip = shown.local.z;
        const float3 horn = lerp(float3(0.16, 0.075, 0.03), float3(0.7, 0.55, 0.34), smoothstep(0.05, 0.75, tip)) * (0.85 + 0.3 * shown.about.y);
        const float3 mirrored = reflect(look, smooth);
        const float shine = 0.04 + 0.96 * pow(saturate(1.0 + dot(look, smooth)), 5.0);
        const float glint = pow(saturate(dot(mirrored, g_sun.xyz)), 60.0) * 1.2;
        const float through = 0.25 * tip * pow(saturate(dot(look, g_sun.xyz)), 3.0);
        const float3 light = sunlit(horn, smooth, sun) * lerp(0.45, 1.0, tip) + horn * SUN_LIGHT * (through * sun) + skyColour(mirrored) * (0.3 * shine) + SUN_LIGHT * (glint * sun);
        return float4(hazed(light, shown.position) * vignette(shown.view, shown.position), 1.0);
    }

    // metres on the part, moved by its seed so that no two are the same
    // (on an edge that faces along the body: metres up it, not along)
    // (over the lip and down the throat: on along the way)
    const float edge = shape == MOUTH ? 0.0 : smoothstep(0.6, 0.85, abs(dot(shown.ahead, smooth)));
    const float2 q = float2(shown.local.x, shape == MOUTH ? shown.local.y + 4.0 * shown.local.z : lerp(shown.local.y, shown.local.w, edge));
    const float2 moved = float2(311.0, 173.0) * floor(shown.about.y * 64.0);
    // (how wide the pixel is there: not from q, which is the same all over a plate's rear edge)
    const float wide = max(max(length(ddx(shown.position)), length(ddy(shown.position))), 1e-4);
    const float3 broad = bumps(q / 3.1, moved / 3.1);
    const float3 middling = turnedBumps(q / 0.7, moved / 0.7 + 37.0);
    const float3 fine = turnedBumps(q / 0.13, moved / 0.13 + 11.0);
    const float3 grit = bumps(q / 0.045, moved / 0.045 + 5.0);
    // (the cracks wander)
    const float2 bent = q + 0.35 * float2(broad.x, middling.x);
    const Crack large = crackAt(bent / float2(4.6, 3.4), moved / float2(4.6, 3.4));
    const Crack small = crackAt(bent / 0.62, moved / 0.62 + 53.0);
    const float seesBroad = seenAt(3.1, wide), seesMiddling = seenAt(0.7, wide), seesFine = seenAt(0.13, wide);
    const float seesLarge = seenAt(3.4, wide), seesSmall = seenAt(0.62, wide);
    const float awayLarge = max(large.away * 3.4, 0.0), awaySmall = max(small.away * 0.62, 0.0);
    // (the small ones only on some of the pieces)
    const float shattered = smoothstep(0.42, 0.62, 0.6 * large.piece.x + 0.5 * shown.local.z + 0.2 * broad.x);

    // the cracks are wide here, a hair there, or closed
    const float opened = 0.3 * smoothstep(-0.55, 0.35, bumps(q / 2.3, moved / 2.3 + 71.0).x);

    // the way the surface leans, as slopes across and along: each piece its own way, and down into the cracks (whose walls are
    // much narrower than the pieces)
    float2 slope = seesBroad * 0.07 * broad.yz + seesMiddling * 0.04 * middling.yz + seesFine * 0.035 * fine.yz
        + seenAt(0.045, wide) * 0.05 * grit.yz;
    // ridges it grew in, along its rear edge
    const float ridge = 2.0 * 3.14159265 * (shown.local.y + 0.3 * broad.x + 0.06 * middling.x) / 0.42;
    slope.y += (shape < 8 ? 1.0 : 0.0) * seenAt(0.42, wide) * 0.075 * smoothstep(0.2, -2.6, shown.local.y) * cos(ridge);
    slope += seesLarge * 0.16 * (large.piece - 0.5) - opened * seenAt(0.44, wide) * 0.6 * large.towards * (1.0 - smoothstep(0.02, 0.22, awayLarge));
    slope += shattered * (seesSmall * 0.4 * (small.piece - 0.5) - seenAt(0.12, wide) * 0.5 * small.towards * (1.0 - smoothstep(0.01, 0.06, awaySmall)));

    // the scales: each rises to its free edge, which lies over the next ones
    const float throat = shape == MOUTH ? smoothstep(0.2, 0.5, shown.local.z) : 0.0;
    const bool scaled = shape <= 9;
    const Scale scale = scaleAt((q + float2(0.22, 0.12) * float2(broad.x, middling.x) + 0.035 * fine.x) / SCALE, moved / SCALE);
    const float seesScale = scaled ? seenAt(1.25, wide) * (1.0 - throat) * (1.0 - 0.8 * edge) : 0.0;
    const float seesEdge = seesScale * seenAt(0.16, wide);
    const float rounded = 1.0 - smoothstep(0.0, 0.17, scale.edge);
    slope += seesScale * (float2(0.3, 0.22) * (scale.piece - 0.5) - float2(0.0, 0.2));
    // (worn unevenly)
    const float worn = smoothstep(-0.5, 0.6, middling.x + 0.5 * fine.x);
    slope += seesEdge * (0.25 + 0.5 * worn) * rounded * float2(-scale.lean, 1.0);
    // (pits and growth lines)
    slope += seesScale * (seesFine * 0.09 * fine.yz + seesMiddling * 0.05 * middling.yz + seenAt(0.045, wide) * 0.06 * grit.yz);
    slope.y += seesScale * seenAt(0.11, wide) * 0.09 * smoothstep(-0.3, 0.7, broad.x + 0.4 * middling.x) * cos(2.0 * 3.14159265 * (scale.edge + 0.03 * middling.x) / 0.14);
    // (in the shade of the one over it, and between two of a row)
    const float tucked = seesScale * max(0.85 * exp(-scale.over / 0.13), 0.6 * darkOf(scale.beside, 0.035, wide) * (1.0 - smoothstep(0.5, 0.9, scale.edge)));
    // the throat is ribbed
    slope.y += throat * seenAt(0.5, wide) * 0.35 * cos(2.0 * 3.14159265 * (shown.local.y + 0.1 * middling.x) / 0.55);

    // sand on what looks up, in the seams and the cracks; more of it towards the tail, less on the shield
    const float deep = shown.local.z;
    const float older = saturate(shown.about.x / 300.0);
    const float cracked = max(opened * seesLarge * darkOf(awayLarge, 0.02 + 0.07 * opened, wide), shattered * seesSmall * (0.4 + 0.6 * opened) * darkOf(awaySmall, 0.012 + 0.02 * opened, wide));
    // under the rear edge of the plate ahead, which lies over this one's front 2.5 m; and in the eyes' hollows
    float under = shape < 7 ? smoothstep(-0.6, 1.3, shown.local.y) : 0.0;
    if (shape == 9)
        under = 0.95 * exp(-1.1 * dot(shown.local.xy - float2(EYE_AT.x * sign(shown.local.x), EYE_AT.y), shown.local.xy - float2(EYE_AT.x * sign(shown.local.x), EYE_AT.y)));
    const float drift = 0.55 * smooth.y + 0.28 * broad.x * seesBroad + 0.08 * middling.x * seesMiddling + 0.35 * deep * smooth.y + 0.18 * older
        - 0.9 * length(slope) - (shape == 8 || shape == 9 ? 0.15 : 0.0) + 0.25 * tucked - 0.12 * rounded * seesEdge;
    const float sand = 0.75 * smoothstep(0.5, 1.05, drift) * (1.0 - throat);
    slope *= 1.0 - 0.75 * sand;

    // (that edge faces along the body: no way to the right there, and no slopes)
    float3 right = cross(shown.ahead, smooth);
    right /= max(length(right), 0.25);
    const float3 ahead = cross(smooth, right);
    const float3 n = normalize(smooth - slope.x * right - slope.y * ahead);

    const float tint = 0.5 + 0.28 * broad.x * seesBroad + 0.22 * (large.piece.y - 0.5) * seesLarge + 0.45 * (shown.about.y - 0.5);
    float3 stone = lerp(float3(0.13, 0.06, 0.032), float3(0.40, 0.19, 0.085), saturate(tint + 0.5 * seesScale * (scale.piece.y - 0.5)));
    // (rubbed bright where it is highest)
    stone = lerp(stone, float3(0.5, 0.29, 0.16), 0.4 * seesEdge * rounded * worn * worn);
    stone = lerp(stone, float3(0.17, 0.045, 0.03) * (1.0 + 0.3 * middling.x), throat);
    stone *= 1.0 + 0.09 * middling.x * seesMiddling + 0.1 * fine.x * seesFine + 0.12 * grit.x * seenAt(0.045, wide) + shattered * seesSmall * 0.3 * (small.piece.y - 0.5);
    if (shape == HIDE || shape >= 12)
        stone *= shape == HIDE ? 0.3 : 0.6;
    stone *= (1.0 - 0.75 * cracked) * (1.0 - 0.8 * tucked);
    under = max(under, throat * (0.35 + 0.6 * deep));
    stone *= 1.0 - 0.4 * smoothstep(0.5, 1.0, deep);
    const float3 colour = lerp(stone, SAND * 0.92, sand);
    // dust in the low light: a faint sheen at grazing angles
    const float sheen = 0.12 * pow(saturate(1.0 + dot(look, n)), 4.0);
    // a dull metal's shine, none where sand lies
    const float gloss = (1.0 - sand) * (1.0 - tucked) * pow(saturate(dot(reflect(look, n), g_sun.xyz)), 14.0) * 0.16;
    const float3 light = sunlit(colour, n, sun) * (1.0 - 0.8 * under) + sheen * colour * (SKY_LIGHT + SUN_LIGHT * (0.5 * sun))
        + gloss * sun * SUN_LIGHT * lerp(1.0, stone * 2.5, 0.6);
    return float4(hazed(light, shown.position) * vignette(shown.view, shown.position), 1.0);
}
