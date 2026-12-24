// What humanoit_viewer's anime shaders share (humanoit_viewer_anime.hlsl, humanoit_viewer_drawn.hlsl), after Humanoit's
// Anime fill (github.com/azakhary/humanoit, src/studio/anime-lighting.js); after humanoit_viewer_common.hlsli or
// humanoit_viewer_drawn.hlsl's own bindings.
//
//   MIT License
//
//   Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

#define ANIME_SHADOW g_Anime0.x
#define ANIME_SOFTNESS g_Anime0.y
#define ANIME_WARMTH g_Anime0.z
#define ANIME_INK g_Anime0.w
#define ANIME_HIGHLIGHT g_Anime1.x
#define ANIME_BANDS g_Anime1.y
#define ANIME_DETAIL_INK g_Anime1.z
// How strongly a light from the side shades the drawn face.
#define ANIME_FACE_LIGHT g_Anime1.w

float3 AnimeKey()
{
    return g_LightDirection[0].xyz;
}

// The weaker light opposite the key.
float3 AnimeCounter()
{
    return AnimeKey() * float3(-1, 1, -1);
}

float3 ToView(float3 v)
{
    return float3(dot(v, g_ViewRight.xyz), dot(v, g_ViewUp.xyz), -dot(v, g_CameraForward.xyz));
}

float3 Palette(float3 day, float3 tint, float shade)
{
    // At the most, two layers of shadow.
    const float3 layer = lerp(1, tint, shade);
    return day * lerp(1, layer, min(1, 2 * ANIME_SHADOW)) * lerp(1, layer, max(0, 2 * ANIME_SHADOW - 1));
}

// The ink on a silhouette: a line as wide on the screen for flat folds as for fingers, by the radius of the surface
// across the edge. In view space; position is from the surface to the camera.
float Outline(float3 n, float3 eye, float3 position)
{
    const float facing = dot(n, eye);
    // (The screen's y is down here, up in the view.)
    const float3 dx = ddx(position);
    const float3 dy = -ddy(position);
    const float2 across = n.xy / max(0.001, length(n.xy));
    const float2 gradient = float2(ddx(facing), -ddy(facing));
    const float curvature = -dot(across, gradient) / max(1e-6, length(across.x * dx + across.y * dy));
    const float pixel = sqrt(abs(dot(cross(dx, dy), eye)));
    const float stroke = clamp(0.002, 1.13 * pixel, 1.76 * pixel) * 2 * ANIME_INK;
    const float angle = sqrt(2 * stroke * max(0, curvature));
    const float width = clamp(angle, 0.06, 0.64);
    const float aa = clamp(0.63 * length(gradient), 0.035, 0.25);
    const float coverage = 1 - smoothstep(width - aa, width + aa, abs(facing));
    const float convex = -dot(across, gradient) / max(length(gradient), 0.0001);
    return coverage * smoothstep(0.06, 0.58, convex) * smoothstep(0, 0.12, angle) * smoothstep(0, 0.25, ANIME_INK);
}

// The skin of the neck, the same on the body and on what joins the drawn head to it.
float3 AnimeThroat(float3 base, float light, float contact)
{
    const float3 shade = lerp(float3(0.95, 1.045, 1.06), float3(1.01, 0.725, 0.664), ANIME_WARMTH);
    const float dark = 0.38 * (1 - smoothstep(-0.67, 0.64, light));
    return base * lerp(float3(1.175, 1.546, 1.586), shade, min(1.4, 2 * ANIME_SHADOW * (dark + contact)));
}

// The shadow of the drawn jaw on both, of a point, and towards the key light, in the head's frame.
float3 AnimeChinShade(float3 color, float3 base, float3 p, float3 key, float jawOpen)
{
    const float3 delta = float3(0, 0.068 - 0.06 * jawOpen, 0.228) - p;
    const float t = max(0, dot(delta, key));
    const float radius = length((delta - key * t) * float3(0.76, 1, 1));
    const float band = 0.168 * (0.72 + 0.56 * ANIME_SOFTNESS);
    const float hit = 1 - smoothstep(0.19 - band, 0.19 + band, radius);
    const float arch = p.y - 1.5 * p.x * p.x;
    const float throat = smoothstep(-0.14, 0.03, p.z - 0.55 * max(0, -0.038 - p.y)) * smoothstep(-0.295, -0.129, arch);
    const float power = smoothstep(0.03, 0.68, key.y) * smoothstep(0, 0.13, t);
    const float3 tone = lerp(float3(0.81, 0.89, 0.92), float3(0.86, 0.573, 0.488), ANIME_WARMTH);
    return lerp(color, min(base * tone * 0.94, color), min(1, 1.96 * ANIME_SHADOW * throat * hit * power));
}
