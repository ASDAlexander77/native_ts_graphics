// The Golden Line's water: a port of golden-line's src/water/material.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Per pixel: three layers of wind ripples (two of them carried along by the current), drifting wind patches
// that break the mirror into streaks, a reflection (the planar mirror for the one water body that matters,
// the analytic sky for the rest), Fresnel, a depth-tinted body that lets the bed show through the shallows,
// and the sun's glitter path. Output is premultiplied: reflection + body + glitter, over the lit lake bed.
// The reflection already carries the haze along its mirrored path, so only the light coming out of the
// water itself is fogged here.

#include "golden_line_common.hlsli"

struct WaterGlobals
{
    float4 drift01;          // the ripple layers' drift: layer 0 xy, layer 1 zw
    float4 drift2Flow;       // layer 2 xy; the two flow phases zw
    float4 windAB;           // the wind patches' drift: A xy, B zw
    float4 windC;            // C xy; z: the glints' clock
    float4 screen;           // the projection's [0][0] and [1][1]; the frame's width and height
};

cbuffer c_Water : register(b2)
{
    WaterGlobals wg;
};

struct WaterDraw
{
    float zOffset;           // the body's reference z in render space
    float planar;            // how much of the planar mirror this body shows (0..1)
    float pad0;
    float pad1;
};

DECLARE_PUSH_CONSTANTS(WaterDraw, draw, 1, 0);

Texture2D t_ripples : register(t3);
Texture2D t_mirror : register(t4);
SamplerState s_clamp : register(s1);

static const float FLOW_SPEED = 0.55;
static const float FLOW_PERIOD = 7;
// The sun's heading (SUN_AZIMUTH, 38 degrees).
static const float2 SUN_DIR_XZ = float2(0.6156614753256583, 0.788010753606722);

// Ripple layers: uv = (a x + b z, a z - b x) / size; RMS slopes for glassy water, wind-ruffled water and
// running water.
static const float LAYER_A[3] = { 1, 3, -1 };
static const float LAYER_B[3] = { 2, 2, 3 };
static const float LAYER_SIZE[3] = { 8, 32, 64 };
static const float LAYER_CALM[3] = { 0.0040, 0.0054, 0.0038 };
static const float LAYER_WINDY[3] = { 0.066, 0.036, 0.011 };
static const float LAYER_STREAM[3] = { 0.010, 0.008, 0.002 };

static const float3 LOOK_SHALLOW = float3(0.092, 0.066, 0.027);
static const float3 LOOK_DEEP = float3(0.0095, 0.022, 0.027);
static const float LOOK_EXTINCTION = 1.75;
static const float LOOK_BED = 0.74;
static const float LOOK_GLITTER = 1.0;
static const float LOOK_F0 = 0.068;

struct WaterVertex
{
    float3 position : POSITION;
    float4 water : WATER;     // depth, flow x, flow z, skyline tangent toward the sun
    float fade : FADE;
};

struct WaterVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float4 water : WATER;
    float fade : FADE;
};

void water_vs(WaterVertex v, out WaterVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float3 world = v.position + float3(0, 0, draw.zOffset);
    o.position = mul(g.worldToClip, float4(world, 1));
    o.world = world;
    o.water = v.water;
    o.fade = v.fade;
}

// three's TSL hash (PCG).
float hash(uint seed)
{
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return float((word >> 22u) ^ word) * (1.0 / 4294967296.0);
}

// Glints: a world grid of facets, each flashing on its own clock. Mean value 1, so it only redistributes
// the glitter's energy.
float facets(float2 xz, float size)
{
    float2 cell = floor(xz / size);
    uint id = (uint(cell.x + 32768) * 73856093u) ^ (uint(cell.y + 32768) * 19349663u);
    float own = hash(id);
    uint tick = uint(floor(wg.windC.z * (own * 0.7 + 0.65) + own * 9));
    return pow(hash(id + tick * 2654435761u), 7) * 8;
}

// The cell size follows the pixel footprint (two octaves, cross-faded).
float glints(float2 xz, float dist)
{
    float lod = log2(max(dist * 0.0021, 0.085));
    float low = floor(lod);
    float size = pow(2.0, low);
    return lerp(facets(xz, size), facets(xz + 17.3, size * 2), frac(lod));
}

float2 layerUV(float2 xz, int k)
{
    return float2(xz.x * LAYER_A[k] + xz.y * LAYER_B[k], xz.y * LAYER_A[k] - xz.x * LAYER_B[k]) / LAYER_SIZE[k];
}

float2 layerDrift(int k)
{
    return k == 0 ? wg.drift01.xy : k == 1 ? wg.drift01.zw : wg.drift2Flow.xy;
}

float4 water_ps(WaterVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    float3 world = i.world;
    float2 xz = world.xz;
    float3 toCamera = g.cameraPos.xyz - world;
    float dist = max(length(toCamera), 0.001);
    float3 V = toCamera / dist;
    float depth = i.water.x;
    float2 flow = i.water.yz;
    float stream = sstep(0.45, 0.9, length(flow));

    // Wind patches: long thin streaks lying along the wind, broken up by two finer fields.
    float2 streakUV = float2((xz.x + xz.y * 3) / 1024, (xz.x * 3 - xz.y) / 256);
    float s1 = t_noise.Sample(s_wrap, streakUV - wg.windAB.xy).r;
    float s2 = t_noise.Sample(s_wrap, float2((xz.x + xz.y * 2) / 1024, (xz.x * 2 - xz.y) / 128) - wg.windAB.zw).g;
    float s3 = t_noise.Sample(s_wrap, float2(xz.x + xz.y * 2, xz.y - xz.x * 2) / 256 - wg.windC.xy).g;
    float gust = s1 * 0.5 + s2 * 0.34 + s3 * 0.16;
    float wind = sstep(0.52, 0.69, gust) * sstep(0.2, 2.6, depth) * (1 - stream * 0.6);

    // Ripples.
    float2 phase = wg.drift2Flow.zw;
    float wA = 1 - abs(phase.x * 2 - 1);
    float wB = 1 - wA;
    float norm = sqrt(wA * wA + wB * wB);
    float2 offA = flow * ((phase.x - 0.5) * (FLOW_SPEED * FLOW_PERIOD));
    float2 offB = flow * ((phase.y - 0.5) * (FLOW_SPEED * FLOW_PERIOD));
    float2 slope = 0;
    float lost = 0;
    // How many metres of water one pixel covers along the view: each layer hands its slopes over to
    // roughness as the footprint passes its wavelength.
    float footprint = dist * 2 / (wg.screen.y * wg.screen.w) / max(V.y, 0.006);
    [unroll]
    for (int k = 0; k < 3; k++)
    {
        float m = sqrt(LAYER_A[k] * LAYER_A[k] + LAYER_B[k] * LAYER_B[k]);
        float2 eu = float2(LAYER_A[k], LAYER_B[k]) / m;
        float2 ev = float2(-LAYER_B[k], LAYER_A[k]) / m;
        float2 drift = layerDrift(k);
        float amp = lerp(LAYER_CALM[k], LAYER_WINDY[k], wind) + stream * LAYER_STREAM[k];
        float2 local;
        float variance;
        if (k < 2)
        {
            float4 a = t_ripples.Sample(s_wrap, layerUV(xz - offA, k) - drift);
            float4 b = t_ripples.Sample(s_wrap, layerUV(xz - offB, k) - drift + float2(0.37, 0.61));
            local = (a.xy * wA + b.xy * wB) / norm;
            variance = max(a.z + a.w - dot(a.xy, a.xy), 0) * wA + max(b.z + b.w - dot(b.xy, b.xy), 0) * wB;
        }
        else
        {
            float4 a = t_ripples.Sample(s_wrap, layerUV(xz, k) - drift);
            local = a.xy;
            variance = max(a.z + a.w - dot(a.xy, a.xy), 0);
        }
        float wavelength = LAYER_SIZE[k] / m / 5;
        float keep = lerp(1.0, 0.28, sstep(wavelength * 1.4, wavelength * 9, footprint));
        slope += (eu * local.x + ev * local.y) * amp * keep;
        lost += (variance + dot(local, local) * (1 - keep * keep)) * amp * amp * 0.5;
    }

    // Capillary roughness too fine to ever resolve.
    float micro = lerp(0.0045, 0.036, wind);
    float sigma2 = lost + micro * micro;
    float sigma = sqrt(sigma2);

    float3 N = normalize(float3(-slope.x, 1, -slope.y));
    float NdotV = max(dot(N, V), 0);
    float2 ahead = normalize(-V.xz + float2(0.00001, 0));
    float slopeAhead = dot(slope, ahead);
    float slopeRight = dot(slope, float2(-ahead.y, ahead.x));
    float sinGraze = max(V.y, 0.002);

    float4 air = aerialAt(world);
    float2 screenUV = i.position.xy / wg.screen.zw;

    // Reflection. (-rtx with the reflections on: by rays, importance-sampled by the ripples' roughness, for every body;
    // else the planar mirror and the sky)
    float3 mirrored = 0;
    // (GGX's alpha is about the ripples' RMS slope times sqrt 2; the roughness its square root)
    float roughness = sqrt(sigma * 1.41);
#if GL_RTX_SHADOWS
    bool rays = rsh.rtx.w > 0.5;
#else
    bool rays = false;
#endif
    if (rays)
    {
#if GL_RTX_SHADOWS
        mirrored = rtxReflect(world, V, N, roughness, i.position.xy, 0.02);
#endif
    }
    else if (draw.planar > 0.001)
    {
        // Tilting the surface by t turns the reflected ray by 2t up/down, but only 2t sin(graze) sideways.
        float p00 = wg.screen.x * 0.5;
        float p11 = wg.screen.y * 0.5;
        float lift = slopeAhead * 1.7 + max(sigma - 0.008, 0) * 0.75;
        float floorAngle = sinGraze * -0.7;
        float spread = sigma * 1.6;
        float sx = clamp(screenUV.x + slopeRight * -1.7 * sinGraze * p00, 0.0015, 0.9985);
        const float offsets[4] = { -1.35, -0.45, 0.45, 1.35 };
        const float weights[4] = { 0.17, 0.33, 0.33, 0.17 };
        float3 sum = 0;
        [unroll]
        for (int t = 0; t < 4; t++)
        {
            float angle = max(lift + spread * offsets[t], floorAngle);
            // (three's mirror image is flipped across; this one isn't)
            float2 uv = float2(sx, clamp(screenUV.y + angle * p11, 0.0015, 0.9985));
            float3 sampled = t_mirror.SampleLevel(s_clamp, uv, 0).rgb;
            sum += (sampled.x + sampled.y >= 0 ? min(sampled, 5.5) : air.rgb) * weights[t];
        }
        mirrored += sum * draw.planar;
    }
    if (!rays && draw.planar < 0.999)
    {
        float3 bounced = reflect(-V, N);
        float3 rd = normalize(float3(bounced.x, abs(bounced.y) + max(sigma - 0.008, 0) * 1.2 + 0.004, bounced.z));
        float against = dot(normalize(rd.xz), SUN_DIR_XZ);
        rd = against < -0.9999 ? normalize(rd + float3(SUN_DIR_XZ.y * 0.03, 0, -SUN_DIR_XZ.x * 0.03)) : rd;
        float3 sky = skyColor(rd, false, true, false, false, false, 0);
        // Without the mirror, stand in for the far bank: grazing rays end in dark woods and hills.
        float skyline = t_noise.Sample(s_wrap, rd.xz * 1.9 + float2(0.21, 0.63)).g * 0.07;
        float bank = sstep(skyline + 0.006, skyline - 0.012, rd.y);
        sky = lerp(sky, hazeColor(rd) * float3(0.34, 0.33, 0.30), bank * 0.8);
        mirrored += sky * (1 - draw.planar);
    }

    // Fresnel: rough water never presents a truly grazing face.
    float cosine = min(max(NdotV, sigma * 1.15), 1);
    float fresnel = lerp(LOOK_F0, 1.0, pow(1 - cosine, 5));

    // The water body.
    float deep = max(depth, 0);
    float clouding = t_noise.Sample(s_wrap, xz / 64).g - 0.5;
    float3 tint = lerp(LOOK_SHALLOW, LOOK_DEEP, 1 - exp(deep * -1.15)) * (clouding * 0.3 + 1);
    float sunSeen = horizonVisibility(i.water.w);
    float3 sunLight = g.sunColor.rgb * g.sunColor.w;
    float3 irradiance = g.mid.rgb * 0.72 + g.zenith.rgb * 0.38 + g.horizonAway.rgb * 0.18
        + sunLight * (max(g.sunDir.y, 0) * 0.6 + 0.025) * sunSeen * g.lightDir.w;
    float3 body = tint * irradiance;
    float cosRefracted = sqrt(1 - (1 - NdotV * NdotV) / 1.769);
    float through = exp(-(deep / cosRefracted * LOOK_EXTINCTION));
    float3 bodySeen = lerp(air.rgb, body, air.a);

    // Sun glitter.
    float3 H = normalize(V + g.sunDir.xyz);
    float hy = max(H.y, 0.05);
    float2 needed = float2(-H.x, -H.z) / hy;
    float2 miss = needed - slope;
    float spreadVar = sigma2 + 0.0034 * 0.0034;
    float density = exp(dot(miss, miss) / (spreadVar * -2)) / (spreadVar * (PI * 2));
    float fh = 0.022 + pow(1 - max(dot(V, H), 0), 5) * 0.978;
    // A second, much wider lobe for the steep little facets of passing cat's-paws.
    float wideVar = sigma2 + wind * 0.0016 + 0.0021;
    float wide = exp(dot(miss, miss) / (wideVar * -2)) / (wideVar * (PI * 2))
        * lerp(0.19, 0.07, stream) * (sstep(0.38, 0.62, gust) * 1.2 + 0.4);
    float lobe = (density + wide) * fh / (max(NdotV, 0.09) * 4 * pow(hy, 4));
    float facet = glints(xz, dist);
    float sunUp = sstep(-0.008, 0.028, g.sunDir.y);
    float3 sheen = sunLight * (lobe * sunSeen * sunUp * g.lightDir.w * LOOK_GLITTER * 0.5);
    float peak = max(sheen.x, max(sheen.y, sheen.z));
    float sparkle = lerp(1.0, facet * 0.92 + 0.08, sstep(0.12, 1.1, peak));
    float3 raw = sheen * min(1.0, 2.1 / max(peak, 0.0001)) * sparkle;
    // Broken dashes of light laid in a column under the sun.
    float heading = max(dot(ahead, SUN_DIR_XZ), 0);
    float column = pow(heading, 260) * 0.75 + pow(heading, 38) * 0.25;
    float tilt = max(g.sunDir.y - sinGraze, 0) * 0.5;
    float reachable = exp(tilt * tilt / (-2 * 0.062 * 0.062));
    float torn = t_noise.Sample(s_wrap, float2(xz.x / 8, xz.y / 4) + wg.windC.xy * 3).b
        * t_noise.Sample(s_wrap, float2((xz.x + xz.y) / 32, (xz.y - xz.x) / 16) - wg.windAB.zw * 2).g;
    float dashes = sstep(0.28, 0.46, torn) * (facet * 0.5 + 0.5);
    float3 path = sunLight * (column * reachable * dashes * sunSeen * sunUp * g.lightDir.w * LOOK_GLITTER * 0.85);
    float3 glitter = min(raw + path, 22);

    // Shore: zero exactly where the visible ground meets the surface, with a slightly ragged edge.
    float ragged = t_noise.Sample(s_wrap, xz / 8).g - 0.5;
    float shore = sstep(0.012, 0.2, depth + ragged * 0.1 * sstep(0.0, 0.12, depth)) * i.fade;

    float alpha = 1 - (1 - fresnel) * through * LOOK_BED;
    float3 light = mirrored * fresnel + bodySeen * (1 - fresnel) * (1 - through) + glitter * air.a;
    // -rtx: DLSS-RR's guides are the water's own (its body's tint, its ripples' normal and roughness), written over
    // the bed's, out to the shore
    GL_SET_GUIDES(LOOK_SHALLOW * 4, 0, N, roughness);
    return float4(light * shore, alpha * shore);
}

#if GL_RTX
GL_RTX_ENTRIES(water, WaterVaryings)
GL_RTXP_ENTRIES(water, WaterVaryings)
#endif
