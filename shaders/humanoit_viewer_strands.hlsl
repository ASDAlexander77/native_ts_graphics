// The fine strands of the realistic look's hair (examples/humanoit_viewer/hair_strands.ts): curved ribbons that stay as
// wide as the strands are when those are thinner than a pixel, blended from far to near. After Humanoit
// (github.com/azakhary/humanoit, src/hair-studio/render.js, strand-detail.js and root-pigment.js), Copyright (c) 2026
// Avetis Zakharyan and Humanoit contributors, under the MIT License: humanoit_viewer_anime.hlsli has its text.

#include "humanoit_viewer_frame.hlsli"
#include "humanoit_viewer_guides.hlsli"

#define STATIONS 24
// Pieces a span between two stations is drawn in.
#define PIECES 3

StructuredBuffer<float4> t_Paths : register(t0);   // a station's place, and how far along the strand it is
StructuredBuffer<float4> t_Colors : register(t1);  // a station's linear color
StructuredBuffer<float4> t_Strands : register(t2); // shade, length, the card's and the strand's random numbers
StructuredBuffer<uint> t_Order : register(t3);     // strand * STATIONS + station, from far to near
Texture3D t_Volume : register(t4);
StructuredBuffer<uint> t_Cards : register(t5);     // a strand's card
StructuredBuffer<float4> t_Offsets : register(t6); // how far a card's station has swung (hair_motion.ts)
SamplerState s_Volume : register(s0);

struct StrandPSInput
{
    float4 clip : SV_Position;
    float4 color : COLOR;  // linear light, and how much of it there is
    float2 across : ACROSS; // pixels from the middle, and half the strand's width in pixels
};

float3 HairDirection(float3 v)
{
    return normalize(mul(float4(v, 0), g_HairToWorld).xyz + 1e-8);
}

float Density(float3 q)
{
    return t_Volume.SampleLevel(s_Volume, q, 0).r * 2;
}

float Transmittance(float3 q, float3 d)
{
    const float depth = 0.56 * Density(q + 0.32 * d) + Density(q + 1.12 * d) + 1.38 * Density(q + 2.35 * d)
        + 1.84 * Density(q + 3.9 * d) + 2.25 * Density(q + 6 * d);
    return exp(-1.9 * depth * g_HairFinish.w);
}

// The fill and rim lights.
float3 Secondary(float3 light, float3 strand, float3 n, float3 v, float3 color, float gloss, float access)
{
    const float ll = dot(strand, light);
    const float lv = dot(strand, v);
    const float cl = sqrt(max(0, 1 - ll * ll));
    const float cv = sqrt(max(0, 1 - lv * lv));
    const float phi = clamp((dot(light, v) - ll * lv) / max(0.06, cl * cv), -1, 1);
    const float h = (ll + lv) * rsqrt(max(0.08, 2 * (1 + ll * lv + cl * cv)));
    const float change = 0.5 - 0.5 * phi;
    const float2 f = h + float2(0.075, -0.06);
    const float2 peak = exp2(-float2(18, 34) * f * f);
    const float wrap = saturate(0.46 + 0.56 * dot(n, light));
    return access * cl * (color * (0.12 + 0.88 * wrap) + gloss * 0.18 * peak.x * (1 - 0.44 * change)
        + sqrt(color) * peak.y * change * change * 0.75);
}

// A strand's color there: its own shade of the hair's, darker at the root, lighter at the tip.
float3 StrandPigment(float3 dye, float shade, float along, float arc)
{
    const float root = 1 - g_HairFinish.y * 0.48 * (1 - smoothstep(0, 0.034, arc));
    return dye * root * shade * (1 + 0.16 * g_HairFinish.z * smoothstep(0.42, 1, along));
}

// A lamp's light; the strands take it without the skin's 1 / pi.
float3 Lamp(int i)
{
    return g_LightColor[i].rgb * g_LightDirection[i].w * 3.14159265;
}

float3 ShadeStrand(float3 rest, float3 strand, float3 v, float3 dye, float shade, float along, float arc)
{
    const float gloss = g_HairFinish.x;
    float3 size;
    t_Volume.GetDimensions(size.x, size.y, size.z);
    const float3 cell = 1 / size;
    const float3 q = ((rest - g_HairGrid.xyz) * g_HairGrid.w + 0.5) * cell;
    const float3 l = g_LightDirection[0].xyz;
    const float reach = Transmittance(q, cell * normalize(mul((float3x3)g_HairToWorld, l)));
    const float4 around = t_Volume.SampleLevel(s_Volume, q, 0);
    const float sky = exp(-1.9 * g_HairFinish.w * around.g / max(0.002, 1 - around.g));

    float3 n = HairDirection(float3(rest.x, max(0, rest.y - 1.61), rest.z - 0.01));
    const float3 thinner = mul(float4(around.b - 128.0 / 255, 0, around.a - 128.0 / 255, 0), g_HairToWorld).xyz;
    n = normalize(lerp(n, normalize(n + thinner * 2.2 + 1e-7), 0.56));

    // Light and eye around the strand: reflected at its surface, through it, and reflected inside.
    const float seed = saturate((shade - 0.72) / 0.56);
    const float tl = clamp(dot(strand, l), -1, 1);
    const float tv = clamp(dot(strand, v), -1, 1);
    const float cl = sqrt(max(0, 1 - tl * tl));
    const float cv = sqrt(max(0, 1 - tv * tv));
    const float phi = clamp((dot(l, v) - tl * tv) / max(0.065, cl * cv), -1, 1);
    const float front = 0.5 + 0.5 * phi;
    const float transmit = (1 - front) * (1 - front);
    const float h = (tl + tv) * rsqrt(max(0.08, 2 * (1 + tl * tv + cl * cv)));
    const float spread = 0.102 + 0.060 * (1 - gloss) + 0.027 * seed;
    const float3 theta = (h + float3(0.078, -0.039, -0.117) + 0.035 * (seed - 0.5)) / (spread * float3(1, 0.73, 1.85));
    const float3 lobes = exp2(-0.72135 * theta * theta);
    const float wrap = clamp(0.49 + 0.61 * dot(n, l), 0.02, 1);
    const float outer = saturate(dot(n, v));
    const float3 pigment = StrandPigment(dye, shade, along, arc);
    const float3 pale = sqrt(pigment);

    const float rim = 0.034 + 0.118 * pow(1 - outer, 1.4);
    float3 light = 0.116 * Lamp(1) * Secondary(g_LightDirection[1].xyz, strand, n, v, pigment, gloss, sky * sky);
    light += rim * 0.292 * Lamp(2) * Secondary(g_LightDirection[2].xyz, strand, n, v, pigment, gloss, sky * sky);
    light += rim * 0.318 * Lamp(3) * Secondary(g_LightDirection[3].xyz, strand, n, v, pigment, gloss, sky * sky);

    // What the strands around scatter on: pale hair more.
    const float broad = sqrt(reach) - reach;
    const float soft = saturate(0.49 + 0.52 * dot(n, l));
    const float3 body = pigment * (0.98 * wrap * cl * reach);
    const float3 bounce = pigment * pale * broad * (0.26 + 0.61 * soft);
    const float3 shine = cl * reach * (pale * transmit * lobes.y * 1.16 + gloss * (pigment * (0.26 + 0.74 * front) * lobes.z * 0.51
        + 0.235 * lobes.x * (0.28 + 0.72 * front)));
    const float3 eye = normalize(v + 0.3 * g_ViewRight.xyz + 0.53 * g_ViewUp.xyz - 0.31 * g_CameraForward.xyz);
    const float source = dot(strand, eye);
    const float3 glow = float3(0.13, 0.134, 0.143) * gloss * sky * exp2(-15 * source * source) * (0.21 + 0.79 * outer);
    light += Lamp(0) / 2.38 * (body + bounce + shine)
        + g_SkyColor.rgb * (3.14159265 / 1.31) * (pigment * (0.036 + 0.176 * sky * sky) + glow);

    // Humanoit's color contrast: dark hair gets more colorful, light hair paler.
    const float y = dot(light, float3(0.2126, 0.7152, 0.0722));
    float gain = 1 + g_HairStyle.y * (1.1 * (1 - smoothstep(0.015, 0.215, y)) - 0.68 * smoothstep(0.245, 0.65, y));
    gain = min(gain, y / max(1e-6, y - min(light.r, min(light.g, light.b))));
    return max(0, y + (light - y) * gain);
}

// humanoit_viewer_rtxcr.hlsl has another formula.
#ifndef SHADE_STRAND
#define SHADE_STRAND ShadeStrand
#else
float3 SHADE_STRAND(float3 rest, float3 strand, float3 v, float3 dye, float shade, float along, float arc);
#endif

// A strand between two of its stations, first and the next, t from 0 to 1.
struct StrandPoint
{
    float3 place;
    float3 rest; // where the hairstyle has it, which its light is for
    float3 axis;
    float arc;
};

StrandPoint StrandAt(uint first, float t, StructuredBuffer<float4> offsets)
{
    // A cubic whose tangents don't depend on the neighbors' lengths.
    const uint station = first % STATIONS;
    const float4 a = t_Paths[first];
    const float4 b = t_Paths[first + 1];
    const uint swung = t_Cards[first / STATIONS] * STATIONS + station;
    const float3 swungA = offsets[swung].xyz;
    const float3 swungB = offsets[swung + 1].xyz;
    const uint previous = min(station, 1u);
    const uint next = min(2u, STATIONS - 1 - station);
    const float3 p = a.xyz + swungA;
    const float3 q = b.xyz + swungB;
    const float3 before = t_Paths[first - previous].xyz + offsets[swung - previous].xyz;
    const float3 after = t_Paths[first + next].xyz + offsets[swung + next].xyz;
    const float span = b.w - a.w;
    const float3 d = q - p;
    const float3 m = normalize(q - before + 1e-9) * span - d;
    const float3 n = d - normalize(after - p + 1e-9) * span;
    const float3 offset = lerp(m, n, t);
    StrandPoint output;
    output.place = lerp(p, q, t) + t * (1 - t) * offset;
    output.rest = output.place - lerp(swungA, swungB, t);
    output.axis = d + (1 - 2 * t) * offset + t * (1 - t) * (n - m);
    output.arc = lerp(a.w, b.w, t);
    return output;
}

// A corner of the ribbon that's drawn there.
struct RibbonCorner
{
    StrandPoint on;
    float3 world;
    float3 aside;   // from the strand to the corner
    float3 tangent;
    float3 v;       // towards the camera
    float2 across;
    float along;
    float fade;
};

RibbonCorner RibbonAt(uint vertex, uint first)
{
    RibbonCorner output;
    output.on = StrandAt(first, float(vertex / 2) / PIECES, t_Offsets);
    const float arc = output.on.arc;

    // Every card's tips get thin somewhere else, and every strand's.
    const float4 strand = t_Strands[first / STATIONS];
    const float total = max(1e-5, strand.y);
    const float remaining = total - arc;
    const float taper = total * (0.12 + 0.325 * sqrt(strand.z) + 0.07 * (strand.w - 0.5));
    const float radius = g_HairStyle.x * lerp(0.74, 1.26, frac(17.59 * strand.w)) * (0.05 + 0.95 * smoothstep(0, taper, remaining));
    output.fade = smoothstep(0, min(0.021, 0.082 * total), remaining);
    output.along = arc / total;

    const float3 world = mul(float4(output.on.place, 1), g_HairToWorld).xyz;
    const float3 toEye = g_CameraPosition.xyz - world;
    output.v = normalize(toEye);
    output.tangent = HairDirection(output.on.axis);
    const float pixels = g_HairStyle.z / max(0.001, dot(-toEye, g_CameraForward.xyz)); // a metre's, there
    const float side = vertex % 2 == 0 ? -1 : 1;
    const float edge = radius * pixels + 1.12;
    output.aside = normalize(cross(output.tangent, output.v) + 1e-8) * (side * edge / pixels);
    output.world = world + output.aside;
    output.across = float2(side * edge, radius * pixels);
    return output;
}

StrandPSInput strand_vs(uint vertex : SV_VertexID, uint instance : SV_InstanceID)
{
    const uint first = t_Order[instance];
    const float t = float(vertex / 2) / PIECES;
    const RibbonCorner corner = RibbonAt(vertex, first);
    const float4 strand = t_Strands[first / STATIONS];
    const float arc = corner.on.arc;
    float3 dye = lerp(t_Colors[first].rgb, t_Colors[first + 1].rgb, t);
    const uint card = t_Cards[first / STATIONS];
    dye = g_HairDye.w > 0 ? HairPigment(arc, card, strand.w, corner.along) : HairAccent(dye, card, corner.along);
    if (g_ViewMode == 1)
        dye = 0.4;
    StrandPSInput output;
    output.clip = mul(float4(corner.world, 1), g_ViewProj);
    output.color = float4(SHADE_STRAND(corner.on.rest, corner.tangent, corner.v, dye, strand.x, corner.along, arc) * g_HairStyle.w, corner.fade);
    output.across = corner.across;
    return output;
}

// DLSS 5's guides: the nearest strand's, where strands are most of what a pixel shows.
GuidePSInput strand_guides_vs(uint vertex : SV_VertexID, uint instance : SV_InstanceID)
{
    const uint first = t_Order[instance];
    const RibbonCorner corner = RibbonAt(vertex, first);
    const float3 previous = StrandAt(first, float(vertex / 2) / PIECES, t_Previous).place;
    GuidePSInput output;
    output.clip = mul(float4(corner.world, 1), g_ViewProj);
    output.previous = PreviousScreen(mul(float4(previous, 1), g_PreviousHairToWorld).xyz + corner.aside);
    return output;
}

GuideOutput strand_guides_ps(GuidePSInput input)
{
    clip(t_StrandCover.Load(int3(input.clip.xy, 0)).a - 0.5);
    return Guide(input.clip, input.clip.z, input.previous);
}

// The image's colors, as Humanoit blends them, times the strand's share of the pixel.
float4 strand_ps(StrandPSInput input) : SV_Target0
{
    const float r = input.across.y;
    const float2 u = saturate(0.5 + float2(input.across.x + r, input.across.x - r) / 2.24);
    const float2 integral = u * u * (3 - 2 * u);
    const float alpha = (integral.x - integral.y) * input.color.a;
    const float3 light = saturate(input.color.rgb);
    const float3 color = lerp(1.055 * pow(max(light, 1e-6), 1 / 2.4) - 0.055, light * 12.92, step(light, 0.0031308));
    return float4(color * alpha, alpha);
}
