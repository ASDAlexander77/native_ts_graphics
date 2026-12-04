// The Golden Line's train: what the exterior (golden_line_train.hlsl) and interior
// (golden_line_interior.hlsl) shaders share. See those files for where it comes from.

#ifndef GOLDEN_LINE_TRAIN_HLSLI
#define GOLDEN_LINE_TRAIN_HLSLI

#include "golden_line_common.hlsli"

struct TrainDraw
{
    uint object;
    uint mode;
    uint pad0;
    uint pad1;
};

DECLARE_PUSH_CONSTANTS(TrainDraw, draw, 1, 0);

#define OBJ_STRIDE 6
StructuredBuffer<float4> t_objects : register(t3);   // per object: 3 rows of the local-to-world matrix, state, fire, halo
Texture2D t_decals : register(t4);                   // the lettering atlas
Texture2D t_contact : register(t5);                  // the contact shadow's profile along the train
StructuredBuffer<float4> t_rows : register(t6);      // the contact ribbon's rows: x, y, z, sx; sz
Texture2D t_wood : register(t7);     // the saloon's figured wood (textures.js's woodTexture)
Texture2D t_inlay : register(t8);    // the marquetry atlas (textures.js's inlayAtlas)
Texture2D t_carpet : register(t9);   // the saloon carpet (textures.js's carpetTexture)
Texture2D t_art : register(t10);     // prints, clock, menu, notices and lace (textures.js's artAtlas)
SamplerState s_clamp : register(s1);

struct TrainObject
{
    float3x4 world;
    float lamps;      // window and lamp light for this vehicle (dusk or tunnel)
    float skyOpen;    // 1 in the open, small inside a tunnel
    float horizon;    // baked skyline tangent toward the sun
    float nameRow;    // which coach name to letter
    float fire;       // the firebox glow on the outside paint
    float halo;       // a halo's strength
    float2 extra;
    float4 haloColour; // rgb; w: size
};

TrainObject loadObject(uint i)
{
    TrainObject o;
    uint b = i * OBJ_STRIDE;
    o.world = float3x4(t_objects[b], t_objects[b + 1], t_objects[b + 2]);
    float4 s = t_objects[b + 3];
    o.lamps = s.x;
    o.skyOpen = s.y;
    o.horizon = s.z;
    o.nameRow = s.w;
    float4 f = t_objects[b + 4];
    o.fire = f.x;
    o.halo = f.y;
    o.extra = f.zw;
    o.haloColour = t_objects[b + 5];
    return o;
}

float timeNow() { return g.cameraPos.w; }
float lampsNow() { return g.mirror.z; }

static const float3 WARM = float3(1.0, 0.64, 0.31);

// What a window pane or polished panel facing outward reflects: sky, a far tree line, then fields.
float3 skyReflect(float3 R)
{
    return skyColor(normalize(R), false, true, false, false, false, 0);
}

float3 outsideReflection(float3 R)
{
    float turn = R.x / (abs(R.z) + abs(R.x) + 1e-4) + sign(R.z) * 0.7;
    float trees = N(float2(turn * 0.9, 0.37)).g * 0.14 + N(float2(turn * 3.3, 0.71)).b * 0.06 - 0.075;
    float3 field = g.groundBounce.rgb * (N(float2(turn * 0.55, R.y * 2.6)).r * 0.9 + 0.35);
    float3 wood = field * 0.28 + g.fogAway.rgb * 0.045;
    float3 land = lerp(wood, field, sstep(0.0, 0.2, -R.y));
    return lerp(land, skyReflect(R), sstep(trees - 0.012, trees + 0.012, R.y));
}

// three's BRDF_GGX with its f90.
float3 BRDF_GGX_F90(float3 L, float3 V, float3 n, float3 f0, float f90, float roughness)
{
    float alpha = roughness * roughness;
    float3 h = normalize(L + V);
    float dotNL = saturate(dot(n, L));
    float dotNV = saturate(dot(n, V));
    float dotNH = saturate(dot(n, h));
    float dotVH = saturate(dot(V, h));
    float3 F = F_Schlick(f0, f90, dotVH);
    float a2 = alpha * alpha;
    float gv = dotNL * sqrt(a2 + (1 - a2) * dotNV * dotNV);
    float gl = dotNV * sqrt(a2 + (1 - a2) * dotNL * dotNL);
    float Vis = 0.5 / max(gv + gl, 1e-6);
    float denom = 1 - dotNH * dotNH * (1 - a2);
    float D = a2 / (denom * denom) / PI;
    return F * Vis * D;
}

// The environment's radiance at a roughness, standing in for three's PMREM of the sky: the sky itself
// when polished, its blurred irradiance when rough.
float3 envSpecular(float3 R, float roughness)
{
    float3 sharp = skyColor(normalize(R), false, true, true, true, false, 0);
    float3 blurred = envRadiance(R);
    return lerp(sharp, blurred, sstep(0.05, 0.75, roughness));
}


#endif
