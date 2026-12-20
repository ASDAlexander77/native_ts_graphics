// The Golden Line's birds: a port of golden-line's src/effects/birds.js material
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// One instanced draw of every bird (examples/golden_line/golden_line_birds.ts flies them): each wing bends at the shoulder
// and again at the elbow, the outer half swept back; each wing edge is pushed half a pixel up or down the
// screen so that seen edge-on it still shows as a stroke; the plumage is dark with a breath of sky, veiled
// by the air with distance and then fogged as everything else is; and birds too small to show a shape, or
// sitting on the train, fade out.

#include "golden_line_common.hlsli"

struct BirdConstants
{
    float4 tone;             // the plumage
    float4 skyTone;          // the sky on whatever faces up toward the camera
    float4 camUp;            // xyz
    float4 pixel;            // x: the size of one pixel at one metre
};

cbuffer c_Birds : register(b1)
{
    BirdConstants bc;
};

StructuredBuffer<float4> t_shape : register(t3);    // per corner: xyz (unit wingspan, +z the beak), rim
StructuredBuffer<float4> t_birds : register(t4);    // per bird: pos (xyz, wingspan), dir (yaw, pitch, bank, tint), wing

static const float SHOULDER = 0.045;
static const float ELBOW = 0.21;

struct BirdVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float above : ABOVE;
    float tint : TINT;
    float4 veil : VEIL;
    float shows : SHOWS;
};

void bird_vs(uint vertex : SV_VertexID, uint instance : SV_InstanceID, out BirdVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    float4 local = t_shape[vertex];
    float4 iPos = t_birds[instance * 3];
    float4 iDir = t_birds[instance * 3 + 1];
    float4 iWing = t_birds[instance * 3 + 2];

    float ax = abs(local.x), side = sign(local.x);
    float t1 = iWing.x, t2 = iWing.x + iWing.y;
    float inner = min(ax - SHOULDER, ELBOW - SHOULDER);
    float outer = max(ax - ELBOW, 0);
    bool isWing = ax > SHOULDER + 0.001;
    float wx = isWing ? side * (SHOULDER + inner * cos(t1) + outer * cos(t2)) : local.x;
    float wy = isWing ? local.y + inner * sin(t1) + outer * sin(t2) : local.y;
    float wz = local.z - outer * iWing.z;
    float3 flapped = float3(wx, wy, wz) * iPos.w;
    // bank (about the body axis), pitch, then heading
    float cb = cos(iDir.z), sb = sin(iDir.z);
    float3 b = float3(flapped.x * cb - flapped.y * sb, flapped.x * sb + flapped.y * cb, flapped.z);
    float cp = cos(iDir.y), sp = sin(iDir.y);
    float3 q = float3(b.x, b.y * cp + b.z * sp, b.z * cp - b.y * sp);
    float cy = cos(iDir.x), sy = sin(iDir.x);
    float3 turned = float3(q.x * cy + q.z * sy, q.y, q.z * cy - q.x * sy);

    float3 toBird = iPos.xyz - g.cameraPos.xyz;
    float away = max(length(toBird), 1);
    float onePixel = away * bc.pixel.x;                  // metres under a pixel, at this bird
    float across = iPos.w / onePixel;                    // wingspan in pixels
    // Seen edge-on a flat wing has no height at all: spread its edges about a pixel apart on screen.
    float3 stroke = bc.camUp.xyz * (local.w * (onePixel * 0.55));
    float3 world = turned + iPos.xyz + stroke;

    o.above = smoothstep(-0.05, 0.4, normalize(-toBird).y);
    o.tint = iDir.w;
    o.veil = float4(hazeColor(toBird / away), smoothstep(80, 450, away) * 0.2 + 0.025);
    o.shows = smoothstep(2.1, 4.2, across) * lerp(0.84, 0.97, smoothstep(4, 12, across)) * iWing.w;
    o.world = world;
    o.position = mul(g.worldToClip, float4(world, 1));
}

float4 bird_ps(BirdVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    // Dark plumage with a breath of sky on whatever faces up toward the camera, a little of the air's haze
    // over it (a bird is so thin that at a distance the light scattered round it fills it in), and then
    // the scene's fog as over everything.
    float3 color = lerp(bc.tone.rgb * i.tint + bc.skyTone.rgb * i.above, i.veil.rgb, i.veil.a);
    return float4(applyFog(color, i.world), i.shows);
}
