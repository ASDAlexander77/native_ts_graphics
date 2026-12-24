// The skin of humanoit_viewer other than its maps have it, by skin_looks.ts: tone, freckles and spots, mottling and flush, fine
// lines, dryness, oil and sweat. After Humanoit (github.com/azakhary/humanoit, src/skin/material.js and
// identity-material.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// humanoit_viewer.hlsl has its text.

struct SkinLook
{
    float3 tint;     // times the color
    float2 rise;     // as SkinRelief's
    float roughness; // added
    float oil;       // added
    float film;      // times how wide the oil's highlight is
    float specular;  // times the reflections
    float down;      // times what catches on the down
};

float3 SpeckHash(float2 cell)
{
    float3 v = frac(cell.xyx * float3(0.3117, 0.2731, 0.1393));
    v += dot(v, v.yzx + 17.21);
    return frac((v.xxy + v.yzz) * v.zyx);
}

// A freckle in each cell, which shows from its own density on.
float SpeckLayer(float2 at, float density, float scale, float pixel)
{
    const float2 cell = floor(at);
    const float3 a = SpeckHash(cell), b = SpeckHash(cell.yx + 21.33);
    float2 d = frac(at) - 0.5;
    const float r = (0.066 + 0.109 * b.x) * scale;
    d -= (a.xy - 0.5) * (0.93 - 4.8 * (0.066 + 0.109 * b.x));
    d.x += d.y * (b.y - 0.5) * 0.46;
    d.y *= 1 + 0.5 * b.y;
    const float edge = max(0.25 * r, pixel * 0.57);
    const float mean = 3.14159 * r * r / (1 + 0.5 * b.y);
    const float spot = lerp(1 - smoothstep(r - edge, r + edge, length(d)), mean, smoothstep(0.13, 0.58, pixel));
    return saturate((density - a.z) * 48) * spot * (0.3 + 0.7 * b.z);
}

float Specks(float2 at, float density, float scale, float pixel)
{
    return SpeckLayer(at, density, scale, pixel * 280)
        + 0.71 * SpeckLayer(float2(1.31 * at.x + 0.96 * at.y, -0.96 * at.x + 1.31 * at.y) + 0.713, density, scale, pixel * 455);
}

// The body's freckles, of the grain's stamps.
float Freckles(float4 spots, float density)
{
    return density * spots.b * smoothstep(0.55 - 0.56 * density, 0.95 - 0.47 * density, spots.b + spots.g * 0.32);
}

// The small creases of the forehead (x), at the eyes' corners (y) and under them (z), at millimetres of the face.
float FineLines(float2 q, float broad, float fine, float3 where)
{
    const float2 corner = q - float2(46, 7);
    return where.x * pow(0.5 + 0.5 * cos(0.94 * q.y + 0.0019 * q.x * q.x + 3 * broad), 9)
        + where.y * pow(0.5 + 0.5 * cos(14 * atan2(corner.y, corner.x + 0.001) + 2 * fine), 6)
        + where.z * pow(0.5 + 0.5 * cos(q.y * 1.97 - 0.004 * corner.x * corner.x + 4 * broad), 6);
}

// neutral: the place on the skin at rest; chart and visible: as MoveSkin has them.
SkinLook LookAtSkin(float3 neutral, float4 chart, float visible)
{
    SkinLook look;
    // Metres of Humanoit's figure, which has its eyes 1.6 up.
    const bool hasFace = g_LookShine.w > 0 && chart.y > 0;
    const float3 p = g_LookShine.w > 0 ? float3(neutral.x, neutral.y - g_LookShine.z, neutral.z) * g_LookShine.w + float3(0, 1.605, 0) : neutral;
    const float3 dx = ddx(p), dy = ddy(p);
    const float pixel = max(length(dx), length(dy));
    float3 weights = abs(cross(dx, dy));
    weights /= max(max(weights.x, max(weights.y, weights.z)), 1e-20);
    weights *= weights;
    weights *= weights;
    weights /= max(weights.x + weights.y + weights.z, 1e-5);

    // Millimetres of the face, from between the eyes, and what of it is where.
    const float2 onFace = float2((chart.x * 2048 - 1024) / 6.9, 5 - (chart.w * 2048 - 780) / 6.1);
    const float2 q = float2(abs(onFace.x), onFace.y);
    const float2 qx = ddx(onFace), qy = ddy(onFace);
    const float lip = hasFace ? LipShare(chart.xy) : 0;
    const float zone = (1 - lip) * (1 - saturate(chart.z)) * visible;
    const float face = hasFace ? smoothstep(1.455, 1.52, p.y) : 0;
    const float front = face * smoothstep(95, 60, q.x);
    const float eyes = front * Patch(q, float2(32, -2), float2(19, 7));
    const float middle = front * min(1, Patch(q, float2(0, -18), float2(16, 29)) + Patch(q, float2(0, 30), float2(45, 24)));
    const float cheek = front * Patch(q, float2(39, -16), float2(25, 18));
    const float nose = front * Patch(q, float2(0, -16), float2(15, 25));
    // Where blood shows: the cheeks, the nose and the ears.
    const float2 side = float2(abs(p.x), p.y - 1.6) * 1000;
    const float blood = saturate(front * (0.84 * Patch(q, float2(47, -18), float2(24, 19)) + 0.61 * Patch(q, float2(5, -29), float2(16, 14)))
        + face * smoothstep(65, 84, side.x) * exp(-pow((side.y + 17) / 34, 2)));
    const float sun = saturate(Patch(float2(abs(p.x), p.y), float2(0.178, 1.36), float2(0.106, 0.08))
        + front * (0.25 + 0.7 * middle + 0.8 * blood));

    const float tile = 384 * GRAIN_TEXEL;
    const float4 fine = SampleGrain(p / tile, weights, ReliefLevel(pixel, GRAIN_TEXEL));
    const float4 broad = SampleGrain((p * 0.277 + float3(0.34, 0.73, 0.16)) / tile, weights, ReliefLevel(0.277 * pixel, GRAIN_TEXEL));
    const float scale = g_LookFreckles.y;
    const float4 spots = SampleGrain((p / scale + float3(0.021, 0.051, 0.011)) / tile, weights, ReliefLevel(pixel / scale, GRAIN_TEXEL));

    // What the maps have of the natural look's freckles stays: only what's more is added.
    const float bare = 1 - face;
    const float4 own = SampleGrain((p + float3(0.021, 0.051, 0.011)) / tile, weights, ReliefLevel(pixel, GRAIN_TEXEL));
    float pigment = bare * 0.57 * 2 * max(0, Freckles(spots, g_LookFreckles.w) * g_LookFreckles.z - Freckles(own, 0.03) * 0.52);
    pigment += g_LookColor.x * broad.b * (0.23 + 0.77 * sun);
    float marks = 0;
    if (front > 0)
    {
        const float2 along = p.xy + float2(0.12, -0.18) * p.z;
        const float2 at = float2(0.96 * along.x - 0.28 * along.y, 0.28 * along.x + 0.96 * along.y) * 280;
        marks = front * lerp(lerp(0.08, 0.85, cheek), 1, nose)
            * max(0, Specks(at, g_LookFreckles.x, scale, pixel) * g_LookFreckles.z - Specks(at, 0.08, 1, pixel) * 0.52);
    }

    const float dry = g_LookWear.z * smoothstep(0.25, 0.83, broad.g + 0.24 * (fine.a - 0.5));
    const float sweat = g_LookOil.z * smoothstep(0.13, 0.89, 1 - broad.g + 0.42 * (spots.g - 0.5) + 0.25 * middle);
    float lines = 0;
    look.rise = 0;
    if (g_LookWear.y != 0 && front > 0)
    {
        // None finer than a pixel.
        const float3 where = float3(Patch(q, float2(0, 41), float2(44, 14)), Patch(q, float2(55, 6), float2(10, 9)), eyes)
            * (front * zone * g_LookWear.y * (1 - smoothstep(0.7, 2.6, abs(qx.y) + abs(qy.y))));
        const float2 mirrored = float2(onFace.x < 0 ? -1 : 1, 1);
        lines = FineLines(q, broad.g, fine.g, where);
        look.rise = -0.82 * 0.000105 * (float2(FineLines(q + qx * mirrored, broad.g, fine.g, where), FineLines(q + qy * mirrored, broad.g, fine.g, where)) - lines);
        if (g_LookShine.w > 0)
            look.rise /= g_LookShine.w;
    }

    const float mottle = 0.72 * (broad.g - 0.5) + 0.28 * (fine.g - 0.5);
    const float flush = blood * g_LookColor.w + g_LookColor.z * mottle;
    const float3 change = float3(0.12, -0.34, -0.23) * flush - float3(0.87, 1.37, 1.63) * pigment - float3(0.39, 0.53, 0.27) * eyes * g_LookWear.x
        - float3(0.29, 0.47, 0.68) * sun * g_LookColor.y - marks * float3(0.7476, 1.2545, 1.5924);
    look.tint = g_LookGain.rgb * exp(zone * change) * max(0.1, 1 + zone * (0.136 * dry - 0.081 * sweat) - 0.19 * lines);
    look.roughness = zone * (g_LookWear.w + 0.145 * dry - 0.088 * sweat - 0.046 * middle * g_LookOil.y);
    look.oil = zone * (g_LookOil.x * (0.39 + 0.44 * fine.g) + g_LookOil.y * middle * 0.42 + 0.59 * sweat - 0.18 * dry);
    look.film = lerp(1, g_LookOil.w - 0.1 * sweat, zone);
    look.specular = lerp(1, g_LookShine.x, zone);
    look.down = g_LookShine.y;
    return look;
}
