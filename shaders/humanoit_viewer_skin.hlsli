// The skin of humanoit_viewer closer than the exports' maps are fine: its pores and the furrows between them, its grain, and
// the lips' folds and wet film (skin_relief.ts paints them). After Humanoit (github.com/azakhary/humanoit,
// src/skin/micro.js and material.js, src/portrait/complexion.js and vermilion.js), Copyright (c) 2026 Avetis Zakharyan
// and Humanoit contributors, under the MIT License: humanoit_viewer.hlsl has its text.
//
// Humanoit bakes the same into the maps, as far as their texels go. So this adds the difference between what a pixel shows
// of it and what a texel does: nothing, from where the maps are fine enough.

Texture2D t_Pores : register(t9);
Texture2D t_Grain : register(t10);
Texture2D t_Lips : register(t11);
SamplerState s_Relief : register(s2);

#define PORE_TEXEL 0.00005
#define GRAIN_TEXEL 0.000125
#define LIP_TEXEL 0.0001

struct SkinRelief
{
    float3 slope;   // of the pores, in the space of the skin at rest
    float2 rise;    // of the rest, in metres from a pixel to the next one right and down
    float3 tint;    // times the color
    float roughness; // added
    float wet;      // the film on the lips
};

struct PoreSample
{
    float3 slope;
    float cavity;
    float variance; // of the slopes that the mean leaves out
};

PoreSample SamplePores(float3 at, float3 weights, float level)
{
    const float4 a = t_Pores.SampleLevel(s_Relief, at.zy + 0.321, level);
    const float4 b = t_Pores.SampleLevel(s_Relief, at.xz - 0.084, level);
    const float4 c = t_Pores.SampleLevel(s_Relief, at.xy, level);
    const float none = 128.0 / 255;
    PoreSample pores;
    pores.slope = float3(0, a.g - none, a.r - none) * weights.x + float3(b.r - none, 0, b.g - none) * weights.y
        + float3(c.rg - none, 0) * weights.z;
    const float2 moments = a.ba * weights.x + b.ba * weights.y + c.ba * weights.z;
    pores.cavity = moments.x;
    pores.variance = max(0, 0.25 * moments.y - dot(pores.slope, pores.slope));
    return pores;
}

float4 SampleGrain(float3 at, float3 weights, float level)
{
    return t_Grain.SampleLevel(s_Relief, at.zy + 0.13, level) * weights.x + t_Grain.SampleLevel(s_Relief, at.xz - 0.61, level) * weights.y
        + t_Grain.SampleLevel(s_Relief, at.xy, level) * weights.z;
}

// How much higher the grain is at a place than what the maps have of it.
float GrainHeight(float3 at, float3 weights, float fine, float coarse)
{
    return SampleGrain(at, weights, fine).r - SampleGrain(at, weights, coarse).r;
}

float LipHeight(float2 at, float fine, float coarse)
{
    return t_Lips.SampleLevel(s_Shadow, at, fine).r - t_Lips.SampleLevel(s_Shadow, at, coarse).r;
}

// The mip level at which texels of a size are as large as a pixel.
float ReliefLevel(float pixel, float texel)
{
    return max(0, log2(pixel / texel));
}

float Patch(float2 p, float2 center, float2 size)
{
    const float2 q = (p - center) / size;
    return exp(-dot(q, q));
}

// How far the lips reach over or under the line between them on the chart, at a place across them (-1 to 1).
float LipRim(float side, float over)
{
    const float u = min(1, abs(side));
    return over > 0 ? 85 * pow(max(0, 1 - u * u), 0.66) + 2 * exp(-pow((u - 0.6) / 0.28, 2)) - 10 * exp(-pow(u / 0.155, 2))
        : 77 * pow(max(0, 1 - pow(max(u, 1e-4), 2.55)), 0.59);
}

float LipShare(float side, float over, float rim)
{
    return abs(side) < 1 ? smoothstep(-0.8, 1.2, min((rim - abs(over)) / 8, 25.5 * (1 - abs(side)))) : 0;
}

// How much a place of the chart is one of the lips.
float LipShare(float2 chart)
{
    const float side = (chart.x * 2048 - 1024) / 174;
    const float over = 1200 - chart.y * 2048;
    return LipShare(side, over, LipRim(side, over));
}

// The relief at a place of the skin at rest and of the makeup's chart (0, 0 without a face), where the skin's maps have uv.
// visible: how much of what's around the place sees it.
SkinRelief FindRelief(float3 rest, float2 chart, float2 uv, float visible)
{
    SkinRelief relief = (SkinRelief)0;
    relief.tint = 1;

    const float2 onChart = chart * 2048;
    // The lips, as strips of the chart: how far out from the line between them (1: their rim), and millimetres from the rim.
    const float side = (onChart.x - 1024) / 174;
    const float over = 1200 - onChart.y;
    const float rim = LipRim(side, over);
    const float reach = abs(over) / max(rim, 1);
    // (gltf_character.cpp's PlaceMakeup has the rows closer together towards the line.)
    const float across = pow(max(reach, 1e-5), 1 / 0.75) * (over > 0 ? 1 : -1);
    const float2 lipAt = float2(0.5 + 0.502 * side, 0.5 - 0.5 * clamp(across, -1, 1));
    const float2 lipX = ddx(lipAt), lipY = ddy(lipAt);

    const float3 dx = ddx(rest), dy = ddy(rest);
    const float3 facing = cross(dx, dy);
    const float area = length(facing);
    const float2 lengths = float2(length(dx), length(dy));
    const float pixel = max(min(lengths.x, lengths.y), 0.5 * max(lengths.x, lengths.y));
    float2 size;
    t_Normal.GetDimensions(size.x, size.y);
    const float2 tx = ddx(uv) * size, ty = ddy(uv) * size;
    // Without a normal map, there's nothing of it in the maps.
    const float texel = g_HasNormalMap ? sqrt(area / max(abs(tx.x * ty.y - tx.y * ty.x), 1e-9)) : 1;
    if (g_SkinDetail <= 0 || pixel >= texel || area <= 0)
        return relief;

    // Millimetres of Humanoit's face, from between its eyes.
    const bool hasFace = chart.y > 0;
    const float2 face = float2(abs(onChart.x - 1024) / 6.9, 5 - (onChart.y - 780) / 6.1);
    const float isFace = hasFace ? smoothstep(-145, -80, face.y) : 0;
    const float front = hasFace ? isFace * smoothstep(95, 60, face.x) : 0;

    const float inside = min((rim - abs(over)) / 8, 25.5 * (1 - abs(side)));
    const float lip = hasFace ? LipShare(side, over, rim) * visible : 0;
    const float zone = (1 - lip) * visible;

    // By the axis the skin faces.
    float3 weights = abs(facing) / max(max(abs(facing.x), max(abs(facing.y), abs(facing.z))), 1e-20);
    weights *= weights;
    weights *= weights;
    weights /= weights.x + weights.y + weights.z;

    const float eyes = front * Patch(face, float2(32, -2), float2(19, 7));
    const float middle = front * min(1, Patch(face, float2(0, -18), float2(16, 29)) + Patch(face, float2(0, 30), float2(45, 24)));
    const float amount = 0.871 * zone * (0.68 + 0.32 * isFace) * (1 - 0.6 * eyes) * (0.79 + 0.18 * middle);
    if (zone > 0)
    {
        const float3 poreAt = rest / (1024 * PORE_TEXEL);
        const PoreSample fine = SamplePores(poreAt, weights, ReliefLevel(pixel, PORE_TEXEL));
        const PoreSample coarse = SamplePores(poreAt, weights, ReliefLevel(texel, PORE_TEXEL));
        relief.slope = (fine.slope - coarse.slope) * amount;
        const float cavity = (fine.cavity - coarse.cavity) * amount;
        relief.tint = exp(-0.56 * cavity * float3(0.30, 0.39, 0.45));
        // What the slopes now show themselves isn't roughness any more.
        relief.roughness = 0.119 * cavity + 0.85 * (fine.variance - coarse.variance) * amount * amount;
    }

    const float3 grainAt = rest / (384 * GRAIN_TEXEL);
    const float2 grainLevels = float2(ReliefLevel(pixel, GRAIN_TEXEL), ReliefLevel(texel, GRAIN_TEXEL));
    const float4 grain = SampleGrain(grainAt, weights, grainLevels.x) - SampleGrain(grainAt, weights, grainLevels.y);
    // (Screen derivatives of the height are the same for two pixels, which shows as blocks.)
    relief.rise = 0.000105 * 0.3185 * (0.68 + 0.32 * isFace) * zone
        * (float2(GrainHeight(grainAt + dx / (384 * GRAIN_TEXEL), weights, grainLevels.x, grainLevels.y),
            GrainHeight(grainAt + dy / (384 * GRAIN_TEXEL), weights, grainLevels.x, grainLevels.y)) - grain.r);
    relief.tint *= 1 + zone * 0.65 * (0.088 * grain.r + 0.04 * grain.a);
    relief.roughness += zone * 0.65 * (0.087 * grain.g - 0.13 * grain.r);

    if (lip > 0)
    {
        const float2 levels = float2(ReliefLevel(pixel, LIP_TEXEL), ReliefLevel(texel, LIP_TEXEL));
        const float4 fine = t_Lips.SampleLevel(s_Shadow, lipAt, levels.x);
        const float4 coarse = t_Lips.SampleLevel(s_Shadow, lipAt, levels.y);
        const float corners = visible * smoothstep(0.98, 0.63, abs(side));
        const float core = corners * smoothstep(0.025, 0.19, abs(across)) * smoothstep(0, 2.7, inside);
        const float3 fold = (fine.rgb - coarse.rgb) * float3(core * 0.544, corners * 0.88 * smoothstep(0, 1.25, inside), core);
        relief.rise += 0.000105 * 2.14 * core * 0.544 * (float2(LipHeight(lipAt + lipX, levels.x, levels.y),
            LipHeight(lipAt + lipY, levels.x, levels.y)) - (fine.r - coarse.r));
        relief.tint *= exp(-float3(1.12, 1.61, 1.32) * fold.g * lip);
        relief.wet = fine.a * core * 0.4 * min(1, g_SkinDetail);
        relief.roughness += 0.44 * fold.b - 0.28 * fold.r - 0.13 * (fine.a - coarse.a) * core * 0.4;
    }

    relief.slope *= g_SkinDetail;
    relief.rise *= g_SkinDetail;
    relief.roughness *= g_SkinDetail;
    relief.tint = pow(max(relief.tint, 1e-3), g_SkinDetail);
    return relief;
}

// A normal on the relief, from how the place at rest and in the world change from pixel to pixel.
float3 ReliefNormal(SkinRelief relief, float3 n, float3 rest, float3 world)
{
    const float3 dx = ddx(world), dy = ddy(world);
    const float3 bx = cross(dy, n), by = cross(n, dx);
    const float det = dot(dx, bx);
    const float2 rise = relief.rise + float2(dot(relief.slope, ddx(rest)), dot(relief.slope, ddy(rest)));
    const float3 bent = abs(det) * n - sign(det) * (rise.x * bx + rise.y * by);
    return dot(bent, bent) > 0 ? normalize(bent) : n;
}
