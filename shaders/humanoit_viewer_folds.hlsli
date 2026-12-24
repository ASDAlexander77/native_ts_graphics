// What an expression does to the skin of humanoit_viewer, besides moving it: the folds it lies in where a face raises its
// brows, squints or smiles, and the blood that comes and goes. After Humanoit (github.com/azakhary/humanoit,
// src/skin/motion-glsl.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// humanoit_viewer.hlsl has its text. skin_response.ts has how far each part of the face goes.
//
// The folds that are there at rest are in the exports' maps.

struct SkinMotion
{
    float2 rise;     // of the folds, in metres from a pixel to the next one right and down
    float3 tint;     // times the color
    float lit;       // the share of the scattered light that the folds let out, which mustn't blur them (composite_ps)
    float roughness; // added
    float oil;       // times the skin's
};

// A fold along an arc: xy of folds has its slopes, z how deep the skin is in it. In millimetres; pixel: a pixel's size.
void AddFold(inout float3 folds, float2 at, float2 center, float2 arc, float2 radius, float amount, float pixel, bool vertical)
{
    float2 local = at - center;
    if (vertical)
        local = local.yx;
    const float t = local.x;
    const float d = local.y - t * (arc.x + arc.y * t);
    const float width2 = radius.y * radius.y + 0.17 * pixel * pixel;
    const float along = t / (radius.x * radius.x);
    const float across = d / width2;
    const float depth = amount * exp(-t * along - d * across) * radius.y * rsqrt(width2);
    const float2 slope = float2(along - across * (arc.x + 2 * arc.y * t), across);
    folds.xy -= 2 * depth * radius.y * (vertical ? slope.yx : slope);
    folds.z += depth;
}

// What the expression does at a place of the skin at rest and of the makeup's chart (as FindPaint has it; w: its row
// without the lips' outline, which would bend the folds).
SkinMotion MoveSkin(float3 rest, float4 chart, float visible)
{
    SkinMotion motion = (SkinMotion)0;
    motion.tint = 1;
    motion.lit = 1;
    motion.oil = 1;

    // Millimetres of Humanoit's face, from between its eyes.
    const float2 onFace = float2((chart.x * 2048 - 1024) / 6.9, 5 - (chart.w * 2048 - 780) / 6.1);
    const float2 dx = ddx(onFace), dy = ddy(onFace);
    const float3 worldX = ddx(rest), worldY = ddy(rest);
    if (g_FaceDetail.z + g_FaceDetail.w <= 0 || chart.y <= 0)
        return motion;
    const float2 q = float2(abs(onFace.x), onFace.y);
    const float face = smoothstep(-110, -82, q.y) * smoothstep(82, 63, q.y) * smoothstep(86, 63, q.x)
        * (1 - LipShare(chart.xy)) * (1 - saturate(chart.z)) * visible;
    if (face <= 0)
        return motion;

    // The character's left is where x is positive.
    const float left = smoothstep(-4, 4, onFace.x);
    const float4 upper = lerp(g_FaceUpper[1], g_FaceUpper[0], left);
    const float4 lower = lerp(g_FaceLower[1], g_FaceLower[0], left);
    const float raise = upper.x, knit = upper.y, squint = upper.z, smile = upper.w;
    const float sneer = lower.x, purse = lower.y, opened = lower.z, both = lower.w;
    const float depress = lerp(g_FaceDetail.y, g_FaceDetail.x, left);

    const float brow = max(raise * Patch(q, float2(19, 39), float2(27, 15)), knit * Patch(q, float2(5, 18), float2(10, 13)));
    const float eyes = squint * max(Patch(q, float2(49, 5), float2(13, 10)), Patch(q, float2(33, -5), float2(14, 6)));
    const float cheek = smile * Patch(q, float2(34, -31), float2(18, 23));
    const float nose = sneer * Patch(q, float2(14, -22), float2(11, 14));
    const float jaw = opened * Patch(q, float2(28, -66), float2(12, 17));
    const float corners = depress * Patch(q, float2(23, -73), float2(8, 11));
    const float lips = purse * Patch(q, float2(12, -54), float2(12, 13));
    const float combined = both * Patch(q, float2(44, -12), float2(14, 5));

    // No two faces' folds are as straight as arcs.
    float3 weights = abs(cross(worldX, worldY));
    weights /= max(max(weights.x, max(weights.y, weights.z)), 1e-20);
    weights *= weights;
    weights *= weights;
    weights /= max(weights.x + weights.y + weights.z, 1e-5);
    const float metres = max(length(worldX), length(worldY));
    const float broad = SampleGrain((rest * 0.277 + float3(0.34, 0.73, 0.16)) / (384 * GRAIN_TEXEL), weights,
        ReliefLevel(0.277 * metres, GRAIN_TEXEL)).g - 0.5;
    const float fine = SampleGrain(rest / (384 * GRAIN_TEXEL), weights, ReliefLevel(metres, GRAIN_TEXEL)).g - 0.5;
    float2 at = q;
    at.y += 0.92 * broad + 0.26 * fine + 0.33 * sin(0.315 * onFace.x + q.y * 0.61) + 0.14 * sin(0.548 * onFace.x - q.y * 0.39);
    at.x += 0.38 * broad + 0.22 * sin(0.44 * q.y + q.x * 0.36);

    const float pixel = max(length(dx), length(dy));
    float3 folds = 0;
    if (raise > 0)
    {
        AddFold(folds, at, float2(19, 31.7), float2(0.021, -0.007), float2(19, 0.51), 0.206 * raise, pixel, false);
        AddFold(folds, at, float2(17, 39), float2(0.053, -0.007), float2(23, 0.68), 0.24 * raise, pixel, false);
        AddFold(folds, at, float2(14, 47.4), float2(-0.032, -0.003), float2(19, 0.47), 0.145 * raise, pixel, false);
    }
    if (knit > 0)
    {
        AddFold(folds, at, float2(5, 17), float2(0.16, 0.009), float2(9, 1.05), 0.34 * knit, pixel, true);
        AddFold(folds, at, float2(10, 17), float2(0.31, 0.004), float2(7, 0.68), 0.13 * knit, pixel, true);
    }
    if (squint > 0)
    {
        AddFold(folds, at, float2(53, 8.7), float2(0.32, 0.008), float2(6.4, 0.48), 0.145 * squint, pixel, false);
        AddFold(folds, at, float2(54, 5.5), float2(-0.065, -0.009), float2(7.8, 0.52), 0.22 * squint, pixel, false);
        AddFold(folds, at, float2(52, 2.6), float2(-0.42, -0.011), float2(6.7, 0.54), 0.19 * squint, pixel, false);
        AddFold(folds, at, float2(55, -0.8), float2(-0.31, 0.014), float2(4.7, 0.38), 0.105 * squint, pixel, false);
        AddFold(folds, at, float2(34, -3.2), float2(0.045, 0.019), float2(11, 0.52), 0.19 * squint, pixel, false);
        AddFold(folds, at, float2(39, -6.4), float2(0.22, 0.017), float2(7.6, 0.42), 0.13 * squint, pixel, false);
        AddFold(folds, at, float2(27, -6.2), float2(-0.31, 0.015), float2(4.3, 0.32), 0.093 * squint, pixel, false);
    }
    if (smile + sneer > 0)
    {
        AddFold(folds, at, float2(25, -46), float2(-0.51, -0.009), float2(15, 1.34), 0.37 * smile + 0.15 * sneer, pixel, true);
        AddFold(folds, at, float2(31, -54), float2(-0.13, -0.012), float2(9, 0.75), 0.13 * smile, pixel, true);
        AddFold(folds, at, float2(13, -18), float2(0.56, 0.018), float2(7, 0.7), 0.24 * sneer, pixel, false);
    }
    if (depress > 0)
    {
        AddFold(folds, at, float2(25, -73), float2(-0.21, -0.025), float2(8, 0.9), 0.26 * depress, pixel, true);
        AddFold(folds, at, float2(18, -81), float2(0.34, 0.014), float2(9, 0.78), 0.18 * depress, pixel, false);
    }
    if (purse + opened > 0)
    {
        AddFold(folds, at, float2(9, -50), float2(0.19, -0.006), float2(6, 0.58), 0.22 * purse, pixel, true);
        AddFold(folds, at, float2(16, -52), float2(0.54, -0.012), float2(5, 0.66), 0.15 * purse, pixel, true);
        AddFold(folds, at, float2(29, -69), float2(-0.22, -0.02), float2(8, 0.82), 0.14 * opened, pixel, true);
    }
    // The raised cheek bunches against the lower lid only when both pull.
    AddFold(folds, at, float2(43, -12), float2(0.27, 0.018), float2(12, 0.83), 0.27 * both, pixel, false);
    folds *= smoothstep(3.8, 1.35, pixel);
    folds.xy *= 1 - 0.29 * eyes;

    const float gain = g_FaceDetail.w * face;
    const float2 slope = clamp(folds.xy * float2(onFace.x < 0 ? -1 : 1, 1) * gain, -1.25, 1.25);
    // A millimetre of the chart is about one of the face.
    motion.rise = -0.001 * float2(dot(slope, dx), dot(slope, dy));
    const float blood = 0.42 * brow + 0.47 * eyes + 0.86 * cheek + 0.63 * nose + 0.56 * combined + 0.25 * lips + 0.44 * corners;
    motion.tint = exp((blood * float3(0.056, -0.098, -0.084) + jaw * float3(0.018, 0.046, 0.034) - folds.z * float3(-0.12, 0.04, 0.07))
        * g_FaceDetail.z * face);
    // With what's in the tint, exp(-folds.z * float3(0.63, 0.79, 0.82)).
    motion.lit = exp(-0.75 * folds.z * g_FaceDetail.z * face);
    motion.roughness = 0.19 * folds.z * gain - 0.024 * jaw * gain;
    motion.oil = 1 - clamp(0.37 * folds.z * gain, 0, 0.55);
    return motion;
}
