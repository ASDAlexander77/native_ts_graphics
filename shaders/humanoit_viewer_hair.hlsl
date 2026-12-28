// The solid locks of the anime look's hair (examples/humanoit_viewer/hair_locks.ts): broad planes of light and shadow,
// white glints around the crown, and a contour. After Humanoit (github.com/azakhary/humanoit,
// src/hair-studio/anime-lighting.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT
// License: humanoit_viewer_anime.hlsli has its text.

#include "humanoit_viewer_frame.hlsli"
#include "humanoit_viewer_anime.hlsli"
#include "humanoit_viewer_guides.hlsli"

// The scalp's middle in Humanoit's space, which the locks are in.
static const float3 SCALP = float3(0, 1.61, 0.01);

// A lock's stations and its vertices, SIDES around each of ROWS (hair_locks.ts); and how far the stations have swung
// (hair_motion.ts).
#define STATIONS 24
#define ROWS 47
#define SIDES 14
StructuredBuffer<float4> t_Offsets : register(t0);

float3 SwungBy(StructuredBuffer<float4> offsets, uint vertex, float along)
{
    const float at = saturate(along) * (STATIONS - 1);
    const uint station = min(uint(at), STATIONS - 2);
    const uint first = vertex / (ROWS * SIDES) * STATIONS + station;
    return lerp(offsets[first].xyz, offsets[first + 1].xyz, at - station);
}

float3 Swung(uint vertex, float along)
{
    return SwungBy(t_Offsets, vertex, along);
}

// A lock's color where it has another than the export's, darker at the root and lighter at the tip. values: the vertex's;
// growth: how many metres from the scalp it is, and how low the lock grows (hair_locks.ts).
float3 LockColor(uint vertex, float3 color, float4 values, float2 growth)
{
    const uint lock = vertex / (ROWS * SIDES);
    if (g_HairDye.w <= 0)
        return HairAccent(color, lock, values.y);
    const float span = g_HairRoot.w;
    color = HairPigment(growth.x + span * (0.08 + 0.22 * values.z + 0.35 * values.x), lock, 0.5, values.y);
    // The longer hair's color shows between grown out locks.
    if (span > 0)
        color = lerp(color, HairAccent(g_HairDye.rgb, lock, values.y), 0.16 + 0.18 * smoothstep(0, span * 1.3, growth.x) + 0.28 * growth.y);
    return color * (1 - 0.0045 * 32 * (1 - smoothstep(0, 0.16, values.y))) * (1 + 0.004 * 15 * values.y);
}

struct HairVSInput
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 middle : MIDDLE;
    float3 color : COLOR;
    float4 values : VALUES; // across and along the lock, its seed, and the light that gets to it
    float2 growth : GROWTH;
};

struct HairInkVSInput
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 values : VALUES;
    float2 growth : GROWTH;
};

struct HairPSInput
{
    float4 clip : SV_Position;
    float3 color : COLOR;
    float3 normal : NORMAL;
    float3 radial : RADIAL;
    float3 eye : EYE;
    float4 values : VALUES;
};

struct HairPSOutput
{
    float4 color : SV_Target0;
    float4 diffuse : SV_Target1;
};

float3 HairDirection(float3 v)
{
    return normalize(mul(float4(v, 0), g_HairToWorld).xyz);
}

HairPSInput hair_vs(HairVSInput input, uint vertex : SV_VertexID)
{
    HairPSInput output;
    const float3 world = mul(float4(input.position + Swung(vertex, input.values.y), 1), g_HairToWorld).xyz;
    const float3 fromScalp = input.position - SCALP;
    float3 radial = lerp(fromScalp, input.middle - SCALP, 0.24);
    radial.y = max(0, radial.y);
    output.clip = mul(float4(world, 1), g_ViewProj);
    output.color = LockColor(vertex, input.color, input.values, input.growth);
    output.normal = HairDirection(input.normal);
    output.radial = HairDirection(radial + float3(0, 1e-5, 0));
    output.eye = normalize(g_CameraPosition.xyz - world);
    output.values = input.values;
    return output;
}

// DLSS 5's guides of the locks.
GuidePSInput hair_guides_vs(float3 position : POSITION, float4 values : VALUES, uint vertex : SV_VertexID)
{
    GuidePSInput output;
    const float3 world = mul(float4(position + Swung(vertex, values.y), 1), g_HairToWorld).xyz;
    output.clip = mul(float4(world, 1), g_ViewProj);
    output.previous = PreviousScreen(mul(float4(position + SwungBy(t_Previous, vertex, values.y), 1), g_PreviousHairToWorld).xyz);
    return output;
}

GuideOutput hair_guides_ps(GuidePSInput input)
{
    return Guide(input.clip, input.clip.z, input.previous);
}

// The contour: the locks' backs, a little larger and further away, so that locks next to each other have none between. How far
// a vertex at world, along the lock, is moved for that.
float3 ContourOffset(float3 world, float3 normal, float along)
{
    const float3 eye = normalize(g_CameraPosition.xyz - world);
    const float taper = 0.32 + 0.68 * (1 - smoothstep(0.78, 1, along));
    return 0.0018 * ANIME_INK * taper * HairDirection(normal) - 0.012 * eye;
}

// DLSS 5's guides of the contour.
GuidePSInput hair_ink_guides_vs(float3 position : POSITION, float3 normal : NORMAL, float4 values : VALUES, uint vertex : SV_VertexID)
{
    GuidePSInput output;
    const float3 world = mul(float4(position + Swung(vertex, values.y), 1), g_HairToWorld).xyz;
    const float3 offset = ContourOffset(world, normal, values.y);
    output.clip = mul(float4(world + offset, 1), g_ViewProj);
    output.previous = PreviousScreen(mul(float4(position + SwungBy(t_Previous, vertex, values.y), 1), g_PreviousHairToWorld).xyz + offset);
    return output;
}

void hair_ink_vs(HairInkVSInput input, uint vertex : SV_VertexID, out float4 clip : SV_Position, out float3 color : COLOR)
{
    float3 world = mul(float4(input.position + Swung(vertex, input.values.y), 1), g_HairToWorld).xyz;
    world += ContourOffset(world, input.normal, input.values.y);
    clip = mul(float4(world, 1), g_ViewProj);
    color = 0.115 * LockColor(vertex, input.color, input.values, input.growth) + float3(0.012, 0.007, 0.013);
}

HairPSOutput Painted(float3 color)
{
    HairPSOutput output;
    output.color = float4(max(color, 0), 1);
    output.diffuse = 0;
    return output;
}

HairPSOutput hair_ink_ps(float4 clip : SV_Position, float3 color : COLOR)
{
    return Painted(color);
}

// A pointed shape: a glint, or an inner line.
float Blade(float x, float arc, float center, float width, float height)
{
    const float d = abs(x - center + 0.52 * arc) / width + pow(abs(arc / height), 1.75);
    const float pixel = max(0.07, 0.55 * fwidth(d));
    return 1 - smoothstep(1 - pixel, 1 + pixel, d);
}

HairPSOutput hair_ps(HairPSInput input)
{
    const float gloss = 0.71;
    const float depthStrength = 0.65;
    // Humanoit's color contrast, 0 to 1: how much paler light hair gets.
    const float chroma = g_HairStyle.y;
    const float3 n = normalize(input.normal);
    const float3 radial = normalize(input.radial);
    const float3 eye = normalize(input.eye);
    const float x = input.values.x;
    const float t = input.values.y;
    const float seed = input.values.z - 0.5;

    // Lit mostly as the ball the head is.
    const float3 normal = normalize(0.61 * radial + 0.39 * n);
    const float k = dot(normal, AnimeKey());
    const float r = 0.84 * dot(normal, AnimeCounter());
    float level = lerp(k, r, smoothstep(-0.13, 0.13, r - k)) + 0.125 * seed;
    const float edge = smoothstep(0.59, 0.94, abs(x));
    const float ambient = (1 - input.values.w) * depthStrength;
    level -= 0.145 * edge + 0.28 * ambient;
    const float spread = max(0.006 + 0.11 * ANIME_SOFTNESS * ANIME_SOFTNESS, min(0.14, 0.75 * fwidth(level)));
    const float dark = 1 - smoothstep(0.46 - spread, 0.46 + spread, level);
    const float deep = 1 - smoothstep(0.16 - spread, 0.16 + spread, level);
    const float shade = lerp(1 - smoothstep(-0.11, 0.93, level), 0.63 * dark + 0.37 * deep, 0.57 + 0.43 * ANIME_BANDS);
    float3 day = input.color * float3(1.023, 1.029, 1.049) + float3(0.006, 0.005, 0.01);
    const float luma = dot(day, float3(0.213, 0.715, 0.072));
    day = lerp(day, luma, 0.24 * chroma * smoothstep(0.14, 0.7, luma));
    const float3 tint = lerp(float3(0.27, 0.305, 0.46), float3(0.47, 0.315, 0.255), ANIME_WARMTH);
    float3 color = Palette(day, tint, shade);
    color *= 1 - 0.46 * ANIME_SHADOW * ambient;

    // A line along the valley of some locks.
    const float y = t - 0.42 + 0.28 * seed;
    const float ridge = Blade(x, 0.16 * y, 0.64 + 0.29 * seed, 0.049, 0.056);
    const float side = smoothstep(0.26, 0.74, dot(n, eye));
    color *= 1 - ANIME_DETAIL_INK * (0.31 * edge + 0.64 * ridge * side);

    const float rise = radial.y;
    const float arc = rise - 0.27 - 0.42 * AnimeKey().y + 0.13 * (k - 0.55) + 0.125 * seed - 0.035 * x * x;
    const float center = 0.46 * seed;
    float crest = Blade(x, arc, center, 0.23, 0.108 - 0.09 * seed);
    crest += 0.92 * Blade(x, arc + 0.022, center + 0.34, 0.074, 0.069);
    crest += 0.79 * Blade(x, arc - 0.02, center - 0.34, 0.053, 0.046);
    const float shine = gloss * ANIME_HIGHLIGHT * smoothstep(0.21, 0.73, level) * smoothstep(0.23, 0.78, dot(eye, normal))
        * (1 - 0.34 * ambient) * smoothstep(0, 0.09, t);
    const float halo = exp(-54 * arc * arc) * (1 - 0.63 * x * x);
    color += max(0, 1 - color) * shine * (1.78 * crest * side + 0.44 * halo);
    return Painted(color);
}
