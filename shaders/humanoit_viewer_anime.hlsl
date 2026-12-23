// The anime look of humanoit_viewer: shadows in bands, flat colors and ink lines, after Humanoit's Anime fill
// (github.com/azakhary/humanoit, src/studio/anime-lighting.js, anime-materials.js and combed-lighting.js). What
// those take from the editor's own surfaces is made here from what the exports have: the face and hair are lit as
// the ball the head is, and the skin's tone is its texture, blurred.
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

#include "humanoit_viewer_common.hlsli"

#define ANIME_SHADOW g_Anime0.x
#define ANIME_SOFTNESS g_Anime0.y
#define ANIME_WARMTH g_Anime0.z
#define ANIME_INK g_Anime0.w
#define ANIME_HIGHLIGHT g_Anime1.x
#define ANIME_BANDS g_Anime1.y
#define ANIME_DETAIL_INK g_Anime1.z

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

float3 SkinColor(float3 guide, float3 eye, float3 base, float contact)
{
    const float mainLight = dot(guide, AnimeKey());
    const float backLight = 0.83 * dot(guide, AnimeCounter());
    const float delta = backLight - mainLight;
    const float key = 0.5 * (mainLight + backLight + sqrt(delta * delta + 0.115));
    float spread = max(0.004 + ANIME_SOFTNESS * ANIME_SOFTNESS * 0.22, min(0.3, 0.63 * fwidth(key)));
    spread = max(spread, 0.008 + 0.304 * ANIME_SOFTNESS);
    const float boundary = 0.28 - key;
    const float shadow = smoothstep(-spread, spread, boundary);
    const float deep = smoothstep(0.28 - spread, 0.28 + spread, boundary);
    float shade = lerp(1 - smoothstep(-0.12, 0.83, key), 0.68 * shadow + 0.32 * deep, 0.36 + 0.64 * ANIME_BANDS);
    shade = max(shade, 0.62 * contact);

    const float3 tint = lerp(float3(0.62, 0.62, 0.65), float3(0.764, 0.352, 0.306), ANIME_WARMTH);
    float3 color = Palette(base * float3(1.162, 1.493, 1.544), tint, shade);
    const float edge = 1 - smoothstep(0.02, 0.05 + spread, abs(boundary));
    color *= 1 - float3(0, 0.05, 0.06) * ANIME_WARMTH * edge * ANIME_SHADOW * 2;

    const float h = dot(guide, normalize(eye + AnimeKey()));
    const float aa = max(0.004 + 0.035 * ANIME_SOFTNESS, min(0.08, 0.63 * fwidth(h)));
    const float highlight = smoothstep(0.966 - aa, 0.966 + aa, h) * (1 - shadow) * (1 - contact) * smoothstep(0.04, 0.52, mainLight);
    return lerp(color, float3(1, 0.975, 0.94), highlight * ANIME_HIGHLIGHT * 0.32);
}

float3 MaterialColor(float3 base, float3 n, float3 eye, float contact, float metal, float roughness)
{
    const float k = dot(n, AnimeKey());
    const float r = 0.83 * dot(n, AnimeCounter());
    const float level = lerp(k, r, smoothstep(-0.12, 0.12, r - k)) - 0.3 * contact;
    float edge = max(0.004 + 0.26 * ANIME_SOFTNESS * ANIME_SOFTNESS, min(0.21, 0.62 * fwidth(level)));
    const float middle = 1 - smoothstep(0.41 - edge, 0.41 + edge, level);
    const float deep = 1 - smoothstep(0.04 - edge, 0.04 + edge, level);
    const float wash = 1 - smoothstep(-0.28, 0.84, level);
    const float shade = lerp(wash, 0.69 * middle + 0.31 * deep, 1 - pow(1 - ANIME_BANDS, 3));
    // Dark dyes are lifted, for the folds to show.
    const float dark = 1 - smoothstep(0.01, 0.155, dot(base, float3(0.213, 0.715, 0.072)));
    const float3 tint = lerp(float3(0.36, 0.40, 0.66), float3(0.63, 0.32, 0.40), ANIME_WARMTH) * (1 - 0.30 * dark);
    float3 light = base * float3(1.08, 1.096, 1.16) + float3(0.02, 0.018, 0.028) * dark;
    light *= 1 + 0.14 * dark * smoothstep(0.6, 0.88, level);
    float3 day = Palette(light, tint, shade);

    // Enamel and hardware reflect in a step; fabric hardly.
    const float spec = dot(n, normalize(eye + AnimeKey()));
    const float satin = dark * smoothstep(0.22, 0.43, roughness) * (1 - metal);
    edge = max(0.006 + 0.022 * ANIME_SOFTNESS + 0.016 * satin, min(0.09, 0.63 * fwidth(spec)));
    const float boundary = 0.991 - 0.087 * roughness;
    const float shine = smoothstep(boundary - edge, boundary + edge, spec) * smoothstep(-0.05, 0.3, k);
    const float polished = max(metal, 1 - smoothstep(0.10, 0.53, roughness));
    const float3 dielectric = lerp(0.38, 0.08 + 1.2 * light, satin);
    day += ANIME_HIGHLIGHT * shine * lerp(0.29 * light, lerp(dielectric, 0.45 + base, metal), polished);
    const float panel = dot(reflect(-eye, n), normalize(float3(0.45, 1, 0.25)));
    const float strip = 1 - smoothstep(0.09, 0.20, abs(panel + 0.33));
    const float3 silver = base * lerp(float3(0.12, 0.10, 0.16), 1.14, max(strip, smoothstep(0.09, 0.19, panel)));
    return lerp(day, silver + ANIME_HIGHLIGHT * 0.78 * shine, metal * (1 - smoothstep(0.13, 0.75, roughness)) * 0.93);
}

// Hair as one mass: lit as the head's ball, its strands left as flat locks, with a ring of light around the crown.
float3 HairColor(float3 dye, float3 detail, float3 n, float3 radial, float3 eye, float contact)
{
    const float3 guide = normalize(lerp(radial, n, 0.19));
    const float direct = dot(guide, AnimeKey());
    const float back = 0.74 * dot(guide, AnimeCounter());
    const float level = lerp(direct, back, smoothstep(-0.1, 0.1, back - direct));
    const float soft = 0.024 + 0.13 * ANIME_SOFTNESS;
    const float mid = smoothstep(0.28 - soft, 0.28 + soft, level);
    const float lit = smoothstep(0.56 - soft, 0.56 + soft, level);
    const float band = lerp(smoothstep(-0.35, 0.85, level), 0.54 * mid + 0.46 * lit, ANIME_BANDS);
    const float3 tint = lerp(float3(0.27, 0.305, 0.46), float3(0.47, 0.315, 0.255), ANIME_WARMTH);
    float3 paint = Palette(dye * float3(1.02, 1.03, 1.05) + float3(0.006, 0.005, 0.01), tint, max(1 - band, 0.45 * contact));

    // Dark strands as inner lines, light ones where the ring is.
    const float3 luma = float3(0.213, 0.715, 0.072);
    const float strand = dot(detail, luma) / max(dot(dye, luma), 1e-3) - 1;
    paint *= 1 - ANIME_DETAIL_INK * 0.6 * smoothstep(0.18, 0.42, -strand);
    const float crest = dot(guide, g_ViewUp.xyz) - 0.30 - 0.36 * AnimeKey().y + 0.11 * (direct - 0.6) + 0.10 * strand;
    const float shine = 1 - smoothstep(0.035, 0.055, abs(crest));
    const float gleam = 0.13 * (1 - smoothstep(0.09, 0.23, abs(crest)));
    const float facing = smoothstep(0.08, 0.53, dot(eye, guide)) * smoothstep(0.1, 0.52, level);
    const float3 reflection = lerp(sqrt(min(dye, 1)), float3(1, 0.955, 0.97), 0.61);
    return lerp(paint, reflection, facing * ANIME_HIGHLIGHT * (0.95 * shine * smoothstep(-0.1, 0.1, strand) + gleam));
}

// The base color as if its map were size texels wide. No smaller: the islands of an atlas would run into each other,
// which shows as stains with hard edges.
float3 BlurredColor(float2 uv, float size)
{
    float width, height;
    t_BaseColor.GetDimensions(width, height);
    const float level = max(log2(max(width, height) / size), t_BaseColor.CalculateLevelOfDetail(s_Surface, uv));
    return t_BaseColor.SampleLevel(s_Surface, uv, max(level, 0)).rgb;
}

PSOutput anime_ps(PSInput input, bool front : SV_IsFrontFace)
{
    const float2 uv = MapUV(MAP_BASE_COLOR, input.texCoord);
    const float4 texel = t_BaseColor.Sample(s_Surface, uv);
    float alpha = texel.a * g_BaseColor.a * input.color.a;
    if (g_AlphaMode == 0)
        alpha = 1;
    if (g_AlphaMode == 1)
        clip(alpha - g_AlphaCutoff);
    // Hair ends in cut locks, not in wisps.
    if (g_Class == CLASS_HAIR)
        alpha = smoothstep(0.38, 0.62, alpha);
    if (g_Class == CLASS_FIBER)
        alpha = saturate(alpha * 1.6);
    if (g_AlphaMode == 2)
        clip(g_Draw.solidPass ? alpha - 0.75 : alpha - 0.004);

    const float3 toCamera = g_CameraPosition.xyz - input.world;
    const float3 eye = normalize(toCamera);
    float3 n = normalize(input.normal);
    if (!front)
        n = -n;
    const float3 base = texel.rgb * g_BaseColor.rgb * input.color.rgb;
    const float4 mr = t_MetallicRoughness.Sample(s_Surface, MapUV(MAP_METALLIC_ROUGHNESS, input.texCoord));

    const float3 fromHead = input.world - g_HeadCenter.xyz;
    const float3 radial = normalize(fromHead + float3(0, 1e-5, 0));
    float stroke = Outline(ToView(n), ToView(eye), ToView(toCamera));
    float3 ink = float3(0.082, 0.055, 0.093);
    float3 color;
    if (g_Class == CLASS_SKIN)
    {
        // The face is lit as a ball, for the shadow of the nose and lids not to break into stains.
        const float face = 1 - smoothstep(0.95, 1.25, length(fromHead * float3(1, 0.8, 1)) / g_HeadCenter.w);
        const float3 guide = normalize(lerp(n, radial, 0.86 * face));
        // The skin's tone; what is painted on it stays where the face is.
        const float3 tone = BlurredColor(uv, 1024) * g_BaseColor.rgb * input.color.rgb;
        const float contact = (1 - KeyLight(input.world, n, 1.5, input.clip.xy)) * (1 - 0.9 * face) * step(0, dot(n, AnimeKey()));
        color = SkinColor(guide, eye, lerp(tone, base, lerp(0.045, 0.55, face)), contact);
        ink = float3(0.13, 0.047, 0.039);
    }
    else if (g_Class == CLASS_EYE)
    {
        // Bright and flat, in the shadow of the upper lid, with a catchlight.
        const float luma = dot(base, float3(0.213, 0.715, 0.072));
        color = max(0, lerp(luma, base, 1.5)) * 1.5 * lerp(1, 0.55, smoothstep(0.05, 0.45, n.y));
        color = lerp(color, 1, smoothstep(0.980, 0.986, dot(n, normalize(eye + normalize(AnimeKey() + 0.8 * g_ViewUp.xyz)))));
        stroke = 0;
    }
    else if (g_Class == CLASS_FIBER)
    {
        color = 0.35 * base + float3(0.012, 0.007, 0.013);
        stroke = 0;
    }
    else if (g_Class == CLASS_TEETH)
    {
        const float3 enamel = lerp(dot(base, 1.0 / 3), base, 0.8) * 1.25;
        color = Palette(enamel, float3(0.70, 0.55, 0.62), 1 - KeyLight(input.world, n, 2, input.clip.xy));
        stroke = 0;
    }
    else if (g_Class == CLASS_HAIR)
    {
        const float3 dye = BlurredColor(uv, 128) * g_BaseColor.rgb * input.color.rgb;
        const float contact = 1 - KeyLight(input.world, n, 3, input.clip.xy);
        color = HairColor(dye, base, n, radial, eye, contact);
        // The cards' own edges aren't the hair's.
        stroke = 0;
    }
    else
    {
        const float contact = (1 - KeyLight(input.world, n, 1.5, input.clip.xy)) * step(0, dot(n, AnimeKey()));
        color = MaterialColor(base, n, eye, contact, g_Metallic * mr.b, clamp(g_Roughness * mr.g, 0.05, 1));
        ink = min(0.24 * color, float3(0.081, 0.041, 0.072));
        stroke *= 0.88;
    }

    PSOutput output;
    output.color = float4(lerp(max(color, 0), ink, stroke), alpha);
    output.diffuse = 0;
    return output;
}
