// The makeup of humanoit_viewer: colors the skin where the masks of makeup.ts are, after Humanoit
// (github.com/azakhary/humanoit, src/portrait/makeup-material.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit
// contributors, under the MIT License: humanoit_viewer.hlsl has its text.

Texture2D t_Makeup : register(t7);     // the eyes' powder and liner, blush, lipstick
Texture2D t_Foundation : register(t8); // foundation, concealer

struct Paint
{
    float2 foundation; // and the concealer, as the amounts that follow
    float cheek;
    float2 eyes;       // powder and liner
    float lip;
};

// The makeup at a place of the chart (xy; z: how much of a lid's wet edge it is, which has none). visible: how much of
// what's around the place sees it, for there's none in hollows.
Paint FindPaint(float3 chart, float visible)
{
    Paint paint = (Paint)0;
    if (g_PaintShape.z == 0)
        return paint;
    const float dry = 1 - saturate(chart.z);
    const float4 masks = t_Makeup.Sample(s_Shadow, chart.xy) * visible * float4(1, 1, dry, 1);
    paint.foundation = t_Foundation.Sample(s_Shadow, chart.xy).rg * visible * dry * float2(g_PaintOpacity.x, g_PaintExtra.x);
    paint.cheek = masks.b * g_PaintOpacity.z;
    paint.lip = masks.a * g_PaintOpacity.w;
    // The liner over the powder, then both as opaque as eye makeup is.
    paint.eyes = pow(max(masks.rg, 1e-5), exp2((g_PaintShape.x - 0.5) * 2.6)) * g_PaintOpacity.y;
    paint.eyes.y *= g_PaintShape.y;
    const float liner = paint.eyes.y / max(1e-5, g_PaintOpacity.y);
    paint.eyes.x *= (1 - liner) / max(1e-5, 1 - paint.eyes.y);
    return paint;
}

// The makeup that is one with the skin: light scatters under it.
float3 ColorSkin(Paint paint, float3 color)
{
    color = lerp(color, g_PaintColor[0].rgb, paint.foundation.x);
    color = lerp(color, g_PaintColor[1].rgb, paint.foundation.y);
    return lerp(color, g_PaintColor[2].rgb, paint.cheek);
}

// What lies over it, on the eyes and lips.
float3 ColorOver(Paint paint, float3 color)
{
    color = lerp(color, g_PaintColor[3].rgb, paint.eyes.x);
    color = lerp(color, g_PaintColor[4].rgb, paint.eyes.y);
    return lerp(color, g_PaintColor[5].rgb, paint.lip);
}

// The share of the skin what lies over it leaves bare, and what all of it does.
float BareOfCover(Paint paint)
{
    return (1 - paint.eyes.x) * (1 - paint.eyes.y) * (1 - paint.lip);
}

float BareSkin(Paint paint)
{
    return (1 - paint.foundation.x) * (1 - paint.foundation.y) * (1 - paint.cheek) * BareOfCover(paint);
}

float PaintRoughness(Paint paint, float roughness)
{
    const float4 finish = clamp(g_PaintFinish, 0.12, 0.96);
    roughness = lerp(roughness, finish.x, paint.foundation.x);
    roughness = lerp(roughness, g_PaintExtra.w, paint.foundation.y);
    roughness = lerp(roughness, finish.z, paint.cheek);
    roughness = lerp(roughness, finish.y, paint.eyes.x);
    roughness = lerp(roughness, finish.y, paint.eyes.y);
    return lerp(roughness, finish.w, paint.lip);
}

float PaintMetal(Paint paint)
{
    return lerp(lerp(paint.eyes.x, 1, paint.eyes.y) * g_PaintExtra.y, g_PaintExtra.z, paint.lip);
}
