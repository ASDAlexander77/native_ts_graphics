// Humanoit's drawn head in humanoit_viewer (drawn_head.ts): a face whose shadows and blush are painted where the light
// and the face's shape ask for them, its ink outline, eyes, lines and mouth. After Humanoit (github.com/azakhary/humanoit,
// src/portrait/anime.js, anime-outline.js, anime-eyes.js and anime-mouth.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: humanoit_viewer_anime.hlsli has its text.

#include "humanoit_viewer_frame.hlsli"
#include "humanoit_viewer_anime.hlsli"
#include "humanoit_viewer_guides.hlsli"

struct DrawConstants
{
    uint shell; // whose outline it is
    uint3 padding;
};
DECLARE_PUSH_CONSTANTS(DrawConstants, g_Draw, 2, 0);

#define OUTLINE_SAMPLES 1024

// Each shell's extent on the screen: left and right by rows, bottom and top by columns.
StructuredBuffer<float4> t_Outlines : register(t0);

struct DrawnVSInput
{
    float3 position : POSITION; // in the head's frame
    float3 normal : NORMAL;
    float4 values : VALUES;
};

struct DrawnPSInput
{
    float4 clip : SV_Position;
    float4 onScreen : CLIP;
    float3 local : LOCAL;
    float3 world : WORLD;
    float3 normal : NORMAL;
    float4 values : VALUES;
};

struct DrawnPSOutput
{
    float4 color : SV_Target0;
    float4 diffuse : SV_Target1;
};

DrawnPSInput drawn_vs(DrawnVSInput input)
{
    DrawnPSInput output;
    output.local = input.position;
    output.world = mul(float4(input.position, 1), g_HeadToWorld).xyz;
    output.clip = mul(float4(output.world, 1), g_ViewProj);
    output.onScreen = output.clip;
    output.normal = mul(input.normal, (float3x3)g_HeadToWorld);
    output.values = input.values;
    return output;
}

// DLSS 5's guides of the head: its vertices are in its own frame, and its expressions move them there.
GuidePSInput drawn_guides_vs(float3 position : POSITION, float3 previousPosition : PREVIOUSPOSITION)
{
    GuidePSInput output;
    output.clip = mul(mul(float4(position, 1), g_HeadToWorld), g_ViewProj);
    output.previous = PreviousScreen(mul(float4(previousPosition, 1), g_PreviousHeadToWorld).xyz);
    return output;
}

GuideOutput drawn_guides_ps(GuidePSInput input)
{
    return Guide(input.clip, input.clip.z, input.previous);
}

float4 OutlineSpan(float t)
{
    const float q = clamp(t, 0, OUTLINE_SAMPLES - 1);
    const int i = min(OUTLINE_SAMPLES - 2, int(q));
    const int at = g_Draw.shell * OUTLINE_SAMPLES + i;
    return lerp(t_Outlines[at], t_Outlines[at + 1], q - i);
}

// The ink on the shell's outline, by a pixel's distance from it.
float ShellOutline(float4 onScreen, float stroke, float weight)
{
    const float4 rect = g_OutlineRects[g_Draw.shell];
    const float2 p = (onScreen.xy / onScreen.w - rect.xy) * rect.zw;
    const float2 lr = OutlineSpan(p.y).xy;
    const float2 bt = OutlineSpan(p.x).zw;
    const float2 px = max(fwidth(p), 1e-6);
    const float2 span = min(p - float2(lr.x, bt.x), float2(lr.y, bt.y) - p);
    const float2 dx = ddx(span);
    const float2 dy = ddy(span);
    const float2 tilt = sqrt(dx * dx + dy * dy);
    const float2 along = span / clamp(tilt, px, 1.414214 * px);
    const float width = clamp(weight * (OUTLINE_SAMPLES - 1) / px.y, 0.84, 3.25) * stroke;
    return rect.z > 0 ? 1 - smoothstep(width - 0.6, width + 0.6, min(along.x, along.y)) : 0;
}

float Square(float x)
{
    return x * x;
}

DrawnPSOutput Painted(float3 color, float alpha)
{
    DrawnPSOutput output;
    output.color = float4(max(color, 0), alpha);
    output.diffuse = 0;
    return output;
}

// The skull, ears and neck. Values: where on an ear's shell, 0 elsewhere; -1, or how far up the neck.
DrawnPSOutput drawn_skin_ps(DrawnPSInput input)
{
    const float3 local = input.local;
    const float3 fold = input.values.xyz;
    const float neckAmount = input.values.w;
    const float3 skin = g_SkinTone.rgb;
    const float3 headLight = g_HeadLight.xyz;
    const float3 headFill = g_HeadFill.xyz;
    const float jawOpen = g_HeadLight.w;
    const float3 n = normalize(input.normal);

    // The skull's broad planes take the light: the eye sockets and lips have no say in the face's shadow.
    const float front = smoothstep(-0.22, 0.31, local.z);
    const float base = local.y + 0.445 * front - 0.01;
    const float feather = 0.016 + 0.109 * ANIME_SOFTNESS;
    const float z = local.z;
    float floorY = 0.21 - z * (1.8 - z * (7.2 - 12 * z));
    floorY -= 0.09 * jawOpen * (1 - smoothstep(0.09, 0.24, floorY)) * smoothstep(0.102, 0.294, z);
    floorY += 0.043 * (headLight.y - 0.7) - 0.12 * local.x * headLight.x;
    const float cheekZone = smoothstep(0.065, 0.145, abs(local.x)) * smoothstep(-0.045, 0.015, z)
        * (1 - smoothstep(0.211, 0.282, z)) * (1 - smoothstep(0.195, 0.292, local.y));
    const float band = max(0.006 + 0.025 * ANIME_SOFTNESS, 0.5 * fwidth(local.y - floorY));
    const float chin = smoothstep(-band, band, local.y - floorY);
    const float soft = lerp(smoothstep(0.374 - feather, 0.374 + feather, base), chin, cheekZone);
    const float3 plane = normalize((local - float3(0, 0.48, 0)) * float3(1.29, 1, 1));
    const float key = 0.86 + 0.14 * smoothstep(-0.34, 0.8, dot(plane, headLight));
    // The shadow of a light from the side: over the forehead, cheek and bridge by its azimuth.
    const float lateral = -clamp(18 * headLight.x, -1, 1) * local.x;
    const float horizontal = length(headLight.xz);
    const float yaw = acos(clamp(headLight.z / max(0.00001, horizontal), -1, 1));
    const float bridge = 0.046 * exp(-Square((local.y - 0.305) * 15));
    const float temple = 0.064 * exp(-Square((local.y - 0.47) * 9));
    const float distanceToShadow = lateral + 0.295 * yaw - 0.49 + temple - bridge;
    const float side = smoothstep(-feather, feather, distanceToShadow);
    const float cap = 1 - smoothstep(-0.18, 0.14, dot(plane, headLight));
    const float portrait = smoothstep(-0.06, 0.26, local.z) * (1 - smoothstep(0.54, 0.79, local.y));
    const float power = smoothstep(0.004, 0.22, horizontal) * smoothstep(0.27, 0.79, yaw);
    const float face = lerp(cap, side, portrait) * power * smoothstep(-0.28, -0.06, local.z);
    const float jaw = (1 - smoothstep(0, 0.086, local.y)) * smoothstep(-0.38, 0.18, local.z);
    const float accent = 0.19 * jaw * smoothstep(-0.16, 0.89, headLight.y);
    float k = soft * key * (1 - min(0.83, ANIME_FACE_LIGHT * (1.14 * face + 2 * accent)));
    // The back of the head, as a smooth ball.
    const float3 dome = normalize((local - float3(0, 0.607, -0.012)) * float3(1.48, 1, 1.18));
    const float sky = dot(dome, headLight);
    const float bounce = dot(dome, headFill);
    const float diff = sky - bounce;
    const float lift = 0.5 * (sky + bounce + sqrt(diff * diff + 0.182)) + dome.x * (0.08 * dome.x + 0.67 * headLight.x);
    const float blur = 0.048 + 0.158 * ANIME_SOFTNESS;
    const float curved = lerp(smoothstep(-0.17, 0.96, lift), smoothstep(0.21 - blur, 0.21 + blur, lift), 0.54 + 0.32 * ANIME_BANDS);
    const float nape = (1 - smoothstep(0.17, 0.29, local.y)) * (1 - smoothstep(0.05, 0.32, abs(local.x)));
    const float rearKey = curved * (0.92 + 0.08 * smoothstep(0.3, 0.92, lift)) * (1 - 0.17 * nape);
    k = lerp(rearKey, k, smoothstep(-0.262, -0.066, local.z));
    const float3 shadowTone = lerp(float3(0.95, 1.045, 1.06), float3(1.01, 0.725, 0.664), ANIME_WARMTH);
    float3 color = skin * lerp(float3(1.175, 1.546, 1.586), shadowTone, min(1.4, 2 * ANIME_SHADOW * (1 - k)));
    const float2 cheek = (float2(abs(local.x), local.y) - float2(0.219, 0.296)) * float2(9, 16);
    color = lerp(color, float3(1, 0.32, 0.26), 0.20 * exp(-dot(cheek, cheek)) * front);

    const bool isEar = dot(fold, fold) > 0.5;
    float ink = ShellOutline(input.onScreen, 2 * ANIME_INK, isEar ? 0.022 : 0.0075);
    if (isEar)
    {
        const float2 p = fold.xy;
        const float d = length((p - float2(-0.111, 0.13)) * float2(1.18, 1));
        const float hollow = 1 - smoothstep(0.282, 0.897, d);
        const float lip = (1 - smoothstep(0.014, 0.1, abs(d - 0.67))) * smoothstep(-0.46, 0.08, p.y);
        const float inner = (1 - smoothstep(0.017, 0.088, abs(d - 0.51))) * smoothstep(0.22, 0.48, p.y);
        const float ridge = p.x - 0.306 + 0.112 * cos(12 * (p.y - 0.081));
        const float stroke = (1 - smoothstep(0.025, 0.115, abs(ridge))) * (1 - smoothstep(0.29, 0.47, abs(p.y - 0.01)));
        const float rim = p.x + 0.57 - 4.3 * p.y * p.y;
        const float curve = abs(rim) * rsqrt(1 + 74 * p.y * p.y);
        const float foldInk = (1 - smoothstep(0.012, 0.065, curve)) * (1 - smoothstep(0.19, 0.36, p.x));
        const float bowl = smoothstep(-0.2, 0.27, ridge) * (1 - smoothstep(0.28, 0.63, d));
        const float outer = smoothstep(-0.08, 0.36, fold.z);
        const float3 baseTone = lerp(float3(1.03, 1, 1.07), float3(1.17, 1.35, 1.40), smoothstep(-0.85, -0.14, fold.z));
        const float3 earTone = skin * lerp(baseTone, float3(0.868, 0.711, 0.68), outer * hollow);
        const float rimLight = smoothstep(0.54, 0.93, d) * (1 - smoothstep(0.43, 0.88, p.x));
        color = lerp(color, earTone, 0.37 + 0.46 * outer);
        color += skin * float3(0.13, 0.019, 0.006) * ANIME_WARMTH * rimLight;
        const float pigment = max(lip * 0.638 + inner * 0.4, max(stroke * 0.55, foldInk * 0.33) + bowl * 0.13);
        color *= 1 - outer * min(0.92, 2 * ANIME_DETAIL_INK * pigment);
        ink *= 1 - smoothstep(0.69, 0.94, p.x);
    }
    if (neckAmount > -0.5)
    {
        // Ink only near the neck's two sides: it flares into the shoulders, which would draw another edge.
        const float3 axis = g_NeckAxis.xyz;
        const float3 p = local - g_NeckCenter.xyz;
        const float3 radius = p - axis * dot(p, axis);
        const float3 turn = g_HeadView.xyz - axis * dot(g_HeadView.xyz, axis);
        const float inward = abs(dot(radius, turn)) / max(0.0001, length(radius) * length(turn));
        const float flank = 1 - smoothstep(0.21, 0.51, inward);
        const float rearJoin = smoothstep(0.56, 0.93, neckAmount) * smoothstep(0.19, 0.82, -g_HeadView.z);
        const float3 toCamera = g_CameraPosition.xyz - input.world;
        ink = Outline(ToView(n), ToView(normalize(toCamera)), ToView(toCamera)) * flank * (1 - rearJoin);
        const float3 lower = AnimeThroat(skin, dot(n, AnimeKey()), 0.115);
        // The jaw's shadow goes around the throat and leaves the nape.
        const float3 outward = radius / max(0.0001, length(radius));
        const float keySide = dot(outward, headLight);
        const float fillSide = dot(outward, headFill);
        const float level = dot(axis, headLight);
        const float anterior = smoothstep(-0.2, 0.99, outward.z);
        const float arch = smoothstep(0.58, 1, -outward.z);
        float reach = 0.586 + 0.12 * arch - 0.506 * anterior + 0.087 * (0.7 - level) + 0.033 * fillSide;
        const float tilt = outward.x * headLight.x;
        reach += 0.08 * arch * tilt;
        const float edge = 0.072 + 0.156 * ANIME_SOFTNESS + 0.13 * arch;
        const float under = smoothstep(reach - edge, reach + edge, lerp(neckAmount, 0.25 + 2.18 * dot(p, axis), 0.75 * anterior));
        const float indirect = lerp(keySide, 0.2 + 0.8 * fillSide, (1 - anterior) * (1 - under));
        float contact = 0.11 + under * (0.58 + 0.61 * anterior) * smoothstep(-0.45, 0.85, level);
        contact += 0.17 * arch * smoothstep(0.08, 0.6, neckAmount) * (1 - under) * smoothstep(0.03, 0.98, level);
        contact *= 1 - 0.56 * anterior;
        contact += 0.035 * smoothstep(-0.3, 0.35, tilt) * arch;
        const float3 throat = AnimeThroat(skin, indirect, contact);
        const float collar = neckAmount < 0.25 ? smoothstep(0, 1, dot(g_NeckFade, float4(local, 1))) : 1;
        const float3 shaded = AnimeChinShade(lerp(lower, throat, collar), skin, local, headLight, jawOpen);
        color = lerp(shaded, color, smoothstep(0.66, 1, neckAmount));
    }
    return Painted(lerp(color, float3(0.13, 0.047, 0.039), ink * smoothstep(0, 0.18, ANIME_INK)), 1);
}

float Oval(float2 uv, float2 size)
{
    const float r = length(uv / size);
    const float aa = max(0.015, 0.55 * fwidth(r));
    return 1 - smoothstep(1 - aa, 1 + aa, r);
}

// An eye. Values: where in it, how far to the upper lid, and 1 on the character's left, -1 on the right.
DrawnPSOutput drawn_eye_ps(DrawnPSInput input)
{
    const float lid = input.values.z;
    const float side = input.values.w;
    const float profile = smoothstep(0.4, 0.98, abs(g_HeadView.x));
    const float2 p = (input.values.xy - float2(-0.096, 0.011) - (side > 0 ? g_Gaze.xy : g_Gaze.zw)) / float2(0.6, 0.798);
    const float r = length(p);
    const float light = smoothstep(-0.21, 1.04, -p.y);
    float3 iris = lerp(float3(0.073, 0.034, 0.085), float3(0.82, 0.475, 0.80), light);
    iris += float3(0.016, 0.008, 0.09) * smoothstep(0.15, 0.65, abs(p.x));
    iris = lerp(iris, float3(0.024, 0.008, 0.04), Oval(p + float2(0.089, 0.143), float2(0.28, 0.292)) * 0.795);
    // A crescent of light below, and a dark ring around.
    iris += float3(0.108, 0.083, 0.071) * exp(-85 * Square(r - 0.69)) * smoothstep(0.36, 0.78, -p.y);
    const float3 ring = lerp(float3(0.040, 0.015, 0.029), float3(0.19, 0.079, 0.09), light);
    iris = lerp(ring, iris, Oval(p, float2(0.852, 0.872)));
    const float3 white = lerp(float3(0.99, 0.91, 0.92), float3(0.59, 0.48, 0.54), smoothstep(0.40, 1, lid));
    float3 color = lerp(white, iris, Oval(p, 1));
    color *= 1 - 0.42 * smoothstep(0.79, 1, lid);
    // The reflections, on the same side in both eyes.
    const float2 glint = float2(p.x * side, p.y);
    const float key = Oval(glint - float2(-0.581 + profile * 0.235, 0.254), float2(0.208, 0.154));
    const float fill = Oval(glint - float2(0.462, -0.476), float2(0.075, 0.055));
    color = lerp(color, float3(1, 0.966, 1), max(key, 0.56 * fill) * (1 - profile * 0.57));
    return Painted(color, 1);
}

struct InkPSInput
{
    float4 clip : SV_Position;
    float4 color : COLOR;
};

// Lashes, brows and the mouth. Values: color. How opaque a vertex is:
float InkOpacity(DrawnVSInput input)
{
    float opacity = input.values.a;
    if (input.normal.x > 0)
    {
        // The mouth: from the side, a closed one is a stroke at the near corner, and the far corner goes behind the cheek.
        const float neutral = g_HeadFill.w;
        const float halfWidth = g_HeadView.w;
        const float3 axis = g_HeadView.xyz;
        const float turn = smoothstep(0.58, 0.99, abs(axis.x) / max(0.0001, length(axis.xz)));
        const float x = abs(input.position.x);
        const float start = lerp(-halfWidth - 0.092, 0.118, neutral * turn);
        const float end = halfWidth + lerp(0.008, 0.096 * turn - 0.006, neutral);
        opacity *= smoothstep(start - 0.007, start + 0.007, input.position.x * sign(axis.x))
            * (1 - smoothstep(end - 0.008, end + 0.008, x));
    }
    return opacity;
}

InkPSInput drawn_ink_vs(DrawnVSInput input)
{
    InkPSInput output;
    output.clip = mul(mul(float4(input.position, 1), g_HeadToWorld), g_ViewProj);
    output.color = float4(input.values.rgb, InkOpacity(input));
    return output;
}

// DLSS 5's guides of the lines, where they are most of what's seen.
struct InkGuidePSInput
{
    GuidePSInput guide;
    float opacity : OPACITY;
};

InkGuidePSInput drawn_ink_guides_vs(DrawnVSInput input, float3 previousPosition : PREVIOUSPOSITION)
{
    InkGuidePSInput output;
    output.guide = drawn_guides_vs(input.position, previousPosition);
    output.opacity = InkOpacity(input);
    return output;
}

GuideOutput drawn_ink_guides_ps(InkGuidePSInput input)
{
    clip(input.opacity - 0.5);
    return Guide(input.guide.clip, input.guide.clip.z, input.guide.previous);
}

DrawnPSOutput drawn_ink_ps(InkPSInput input)
{
    return Painted(input.color.rgb, input.color.a);
}
