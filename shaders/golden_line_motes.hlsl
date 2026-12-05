// The Golden Line's dust in the sunbeams: a port of golden-line's src/effects/motes.js material
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// One instanced quad per mote (examples/golden_line/golden_line_motes.ts lights them): each drifts about its home in the
// camera coach, follows the sun's ray to the wall on the sunny side and lights up only if it leaves through
// a window opening; a few millimetres across but never thinner than about a pixel (dimmed to keep its
// energy), it blazes looking toward the light, winks as it turns, and stays faint against the chair back
// facing the lens. Added onto the HDR image, depth tested, never written, unfogged.

#include "golden_line_common.hlsli"

struct MoteConstants
{
    float4 sunLocal;         // xyz: toward the sun, in the coach's own frame
    float4 colour;           // rgb: the sun's light on the dust
    float4 eyeLocal;         // xyz: the camera, in the coach's own frame
    float4 shield;           // xy: the armchair in front of the lens (x, plane of its back); z: one pixel at one metre
    float4 coach[3];         // the coach's pose by rows: rotation in xyz, position (render coordinates) in w
};

cbuffer c_Motes : register(b1)
{
    MoteConstants mc;
};

StructuredBuffer<float4> t_motes : register(t3);    // per mote: home (coach frame) xyz, seed

// consist.js's COACH
static const float INNER_HALF = 1.31;
static const float FLOOR_Y = 1.28;
static const float SILL_Y = 2.04;
static const float HEAD_Y = 2.98;
static const float WINDOW_WIDTH = 1.5;
static const float WINDOW_FIRST = -6.3;
static const float WINDOW_PITCH = 2.1;
static const float WINDOW_LAST = 6.0;   // the index of the last window

static const float2 CORNERS[4] = { float2(-1, -1), float2(1, -1), float2(1, 1), float2(-1, 1) };

struct MoteVaryings
{
    float4 position : SV_Position;
    float strength : STRENGTH;
    float2 corner : CORNER;
};

void mote_vs(uint vertex : SV_VertexID, uint instance : SV_InstanceID, out MoteVaryings o)
{
    float4 mote = t_motes[instance];
    float seed = mote.w;
    float time = g.cameraPos.w;
    // Slow, aimless convection; each speck keeps its own rhythm.
    float3 drift = float3(
        sin(time * 0.11 + seed) * 0.1 + sin(time * 0.43 + seed * 1.7) * 0.018,
        sin(time * 0.083 + seed * 2.3) * 0.085 + sin(time * 0.37 + seed * 3.1) * 0.014,
        sin(time * 0.097 + seed * 4.1) * 0.12 + sin(time * 0.51 + seed * 5.3) * 0.018);
    float3 home = mote.xyz + drift;

    // Follow the sun ray to the wall on the sunny side and test it against the window openings.
    float3 sun = mc.sunLocal.xyz;
    float wallX = sun.x > 0 ? INNER_HALF : -INNER_HALF;
    float reach = (wallX - home.x) / (abs(sun.x) < 0.05 ? 0.05 : sun.x);
    float3 exit = home + sun * reach;
    float index = clamp(round((exit.z - WINDOW_FIRST) / WINDOW_PITCH), 0, WINDOW_LAST);
    float offset = abs(exit.z - (index * WINDOW_PITCH + WINDOW_FIRST));
    float inWidth = sstep(WINDOW_WIDTH / 2 + 0.03, WINDOW_WIDTH / 2 - 0.05, offset);
    float inHeight = sstep(SILL_Y - 0.02, SILL_Y + 0.05, exit.y) * sstep(HEAD_Y + 0.02, HEAD_Y - 0.05, exit.y);
    float beam = inWidth * inHeight * sstep(0.0, 0.1, reach);

    float3 world = float3(dot(mc.coach[0].xyz, home), dot(mc.coach[1].xyz, home), dot(mc.coach[2].xyz, home))
        + float3(mc.coach[0].w, mc.coach[1].w, mc.coach[2].w);
    float3 toMote = world - g.cameraPos.xyz;
    float depth = max(dot(toMote, g.cameraForward.xyz), 0.05);
    // A few millimetres across, but never thinner than about a pixel: energy is kept by dimming.
    float trueSize = 0.0017 + pow(saturate(sin(seed * 12.9) * 0.5 + 0.5), 4) * 0.0022;
    float size = max(trueSize, depth * mc.shield.z * 0.9);
    float coverage = pow(saturate(trueSize / size), 1.7);
    float2 corner = CORNERS[vertex];
    // the quad in the view plane: the camera's right and up, unscaled
    float3 right = g.cameraRight.xyz / length(g.cameraRight.xyz);
    float3 up = g.cameraUp.xyz / length(g.cameraUp.xyz);
    float3 cornerWorld = world + (right * corner.x + up * corner.y) * size;

    // Forward scatter: dust blazes when you look toward the light, and is nearly invisible with it behind.
    float toward = max(dot(normalize(toMote), g.lightDir.xyz), 0);
    float phase = 0.22 + pow(toward, 3) * 1.5;
    // Flat flakes turning over in the beam: each one winks.
    float wink = pow(saturate(sin(time * (sin(seed * 7.7) * 0.9 + 1.6) + seed * 3.7) * 0.5 + 0.5), 3) * 0.85 + 0.15;
    float near = sstep(0.12, 0.45, depth);
    float far = sstep(7.0, 3.0, depth);
    // A single bright speck on the dark velvet of the chair facing the lens reads as a fault in the
    // picture, so anything that would be seen against that chair back stays very faint.
    float3 eye = mc.eyeLocal.xyz;
    float span = home.z - eye.z;
    float reachBack = (mc.shield.y - eye.z) / (abs(span) < 0.001 ? 0.001 : span);
    float3 onBack = eye + (home - eye) * reachBack;
    float overChair = sstep(0.5, 0.38, abs(onBack.x - mc.shield.x))
        * sstep(FLOOR_Y + 0.24, FLOOR_Y + 0.36, onBack.y)
        * sstep(FLOOR_Y + 1.3, FLOOR_Y + 1.18, onBack.y)
        * sstep(0.7, 0.95, reachBack);
    // Low in the car, over seats and carpet, every mote is kept a little quieter.
    float low = lerp(0.46, 1.0, sstep(SILL_Y - 0.45, SILL_Y + 0.05, home.y));
    o.strength = (beam * 0.72 + 0.006) * phase * wink * coverage * near * far * low * (1 - overChair * 0.93);
    o.corner = corner;
    o.position = mul(g.worldToClip, float4(cornerWorld, 1));
}

float4 mote_ps(MoteVaryings i) : SV_Target
{
    float disc = sstep(1.0, 0.15, length(i.corner));
    return float4(mc.colour.rgb * i.strength, disc);
}
