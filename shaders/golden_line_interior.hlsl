// The Golden Line's train inside: a port of golden-line's src/train/materials.js (cabMaterial, the saloon
// materials, clearGlass) (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)), lit by three's MeshStandardNodeMaterial / MeshPhysicalNodeMaterial lighting model
// (PhysicalLightingModel with its sheen, MIT License, Copyright (c) 2010-2025 three.js authors).
//
// The footplate (the cab, its fire and its crew) and the furnished saloon of the camera coach. Every draw
// names its object (the engine, the fireman, the coach) by push constant; the saloon's draws also name
// their finish in draw.mode.
//
// There are no shadow maps here. In the saloon the original's window-light ray test (windowSun) already
// draws the sun's patches, and stands in for the coach body's shadow; in the cab the roof and side sheets
// are tested along the ray to the sun instead (cabSunOpen).

#include "golden_line_train.hlsli"

// ---------------------------------------------------------------------------------------------
// Object space

float3 objectOrigin(TrainObject o) { return float3(o.world[0].w, o.world[1].w, o.world[2].w); }
// (every train object's matrix is a rotation and a translation)
float3 dirToLocal(TrainObject o, float3 d) { return mul(d, (float3x3)o.world); }
float3 toLocal(TrainObject o, float3 w) { return dirToLocal(o, w - objectOrigin(o)); }

struct InteriorVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 local : LOCAL;
    float3 localNormal : LOCALNORMAL;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 surf : SURF;      // cab: roughness, metalness, flame, openness; saloon: the baked light
    float2 sr : SR;          // saloon: roughness, reflectance (or glow strength and pleat for shades)
    float2 uv : TEXCOORD;
};

InteriorVaryings placeInterior(float3 p, float3 n)
{
    TrainObject o = loadObject(draw.object);
    InteriorVaryings v = (InteriorVaryings)0;
    float3 wp = mul(o.world, float4(p, 1));
    v.position = mul(g.worldToClip, float4(wp, 1));
    v.world = wp;
    v.local = p;
    v.localNormal = n;
    v.normal = mul((float3x3)o.world, n);
    return v;
}

float geometryRoughnessOf(float3 n)
{
    float3 dxy = max(abs(ddx(n)), abs(ddy(n)));
    return max(max(dxy.x, dxy.y), dxy.z);
}

// ---------------------------------------------------------------------------------------------
// three's PhysicalLightingModel without clearcoat (MeshStandardNodeMaterial), with its sheen
// (MeshPhysicalNodeMaterial with sheen): the sun, the hemisphere light and the environment.

struct Lit
{
    float3 albedo;
    float rough;
    float metal;
    float3 n;            // world normal for the lighting (three's normalNode)
    float3 V;            // world, toward the eye
    float ao;
    float3 sun;          // the key light's colour, its shadow and horizonNode applied
    float3 sheen;        // 0: none
    float sheenRough;
    float geometryRoughness;
};

// three's IBLSheenBRDF (a fit to the Charlie sheen's directional albedo)
float iblSheen(float dotNV, float roughness)
{
    float r2 = roughness * roughness;
    float rInv = 1.0 / (roughness + 0.1);
    float a = -1.9362 + roughness * 1.0678 + r2 * 0.4573 - rInv * 0.8469;
    float b = -0.6014 + roughness * 0.5538 - r2 * 0.4670 - rInv * 0.1255;
    return saturate(exp(a * dotNV + b));
}

float D_Charlie(float roughness, float dotNH)
{
    float alpha = roughness * roughness;
    float invAlpha = 1.0 / alpha;
    float sin2h = max(1.0 - dotNH * dotNH, 0.0078125);
    return (2.0 + invAlpha) * pow(sin2h, invAlpha * 0.5) / (2.0 * PI);
}

float V_Neubelt(float dotNV, float dotNL)
{
    return saturate(1.0 / (4.0 * (dotNL + dotNV - dotNL * dotNV)));
}

float3 threeLighting(Lit s)
{
    float r = min(max(s.rough, 0.0525) + s.geometryRoughness, 1.0);
    float3 n = s.n;
    float3 V = s.V;
    float dotNV = saturate(dot(n, V));
    float3 specularColor = 0.04;
    float3 specularBlended = lerp(specularColor, s.albedo, s.metal);
    float specularF90 = 1.0;
    float3 diffuseContribution = s.albedo * (1 - s.metal);
    float2 dfg = DFG(r, dotNV);
    float Ess = dfg.x + dfg.y;
    float3 msComp = specularBlended * (1 / Ess - 1) + 1;
    float Ems = 1 - Ess;
    float3 FssEssD = specularColor * dfg.x + specularF90 * dfg.y;
    float3 FavgD = specularColor + (1 - specularColor) * 0.047619;
    float3 multiD = FssEssD * FavgD / (1 - Ems * FavgD) * Ems;
    float3 FssEssM = s.albedo * dfg.x + specularF90 * dfg.y;
    float3 FavgM = s.albedo + (1 - s.albedo) * 0.047619;
    float3 multiM = FssEssM * FavgM / (1 - Ems * FavgM) * Ems;
    float3 single_ = lerp(FssEssD, FssEssM, s.metal);
    float3 multi = lerp(multiD, multiM, s.metal);
    float sheenMax = max(s.sheen.r, max(s.sheen.g, s.sheen.b));
    bool sheenOn = sheenMax > 0;
    float sheenAlbedoV = iblSheen(dotNV, s.sheenRough);

    // the sun
    float3 L = g.lightDir.xyz;
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * s.sun;
    float3 sheenDirect = 0;
    if (sheenOn)
    {
        float3 h = normalize(L + V);
        sheenDirect = irradiance * s.sheen * D_Charlie(s.sheenRough, saturate(dot(n, h))) * V_Neubelt(dotNV, dotNL);
        irradiance *= 1 - sheenMax * max(sheenAlbedoV, iblSheen(dotNL, s.sheenRough));
    }
    float3 F = F_Schlick(specularColor, specularF90, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * diffuseContribution / PI * (1 - F);
    float3 directSpecular = irradiance * BRDF_GGX_F90(L, V, n, specularBlended, specularF90, r) * msComp;

    // the hemisphere light
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * diffuseContribution / PI * (1 - (FssEssD + multiD));
    float3 sheenIndirect = 0;
    if (sheenOn)
    {
        sheenIndirect += hemi * s.sheen * sheenAlbedoV / PI;
        indirectDiffuse *= 1 - sheenMax * sheenAlbedoV;
    }
    // the environment
    float3 cosineIrradiance = envRadiance(n) * g.bounce.w;
    float3 R = reflect(-V, n);
    float3 indirectSpecular = envSpecular(R, r) * g.bounce.w * single_ + multi * cosineIrradiance;
    float3 envDiffuse = diffuseContribution * (1 - (FssEssD + multiD)) * cosineIrradiance;
    if (sheenOn)
    {
        sheenIndirect += cosineIrradiance * s.sheen * sheenAlbedoV;
        float comp = 1 - sheenMax * sheenAlbedoV;
        indirectSpecular *= comp;
        envDiffuse *= comp;
    }
    indirectDiffuse += envDiffuse;

    // ambient occlusion
    float aoExp = exp2(-(1.0 + 16.0 * r));
    float aoSpecular = saturate(s.ao - (1 - pow(dotNV + s.ao, aoExp)));
    indirectDiffuse *= s.ao;
    indirectSpecular *= aoSpecular;
    sheenIndirect *= s.ao;
    return directDiffuse + indirectDiffuse + directSpecular + indirectSpecular + sheenDirect + sheenIndirect;
}

// The key light as three's sun gives it (before its shadow), and sunPower: what the materials' own terms use.
float3 keyLight() { return g.sunColor.rgb * g.sunColor.w; }
float3 sunPowerOf(TrainObject o) { return keyLight() * g.lightDir.w * horizonVisibility(o.horizon) * o.skyOpen; }

float3 sunSky() { return g.horizonSun.rgb * 0.5 + g.mid.rgb * 0.4 + g.glow.rgb * g.glow.w * 0.2; }
float3 awaySky() { return g.horizonAway.rgb * 0.45 + g.mid.rgb * 0.42 + g.zenith.rgb * 0.13; }

float safeDiv(float v) { return abs(v) < 1e-4 ? 1e-4 : v; }

// ---------------------------------------------------------------------------------------------
// The footplate (materials.js's cabMaterial). Built so the light in it is what a dark iron box with a
// fire in it would have: the sun where it gets in, a little sky at the open back and the two doorways,
// and the fire, worked out per pixel.

static const float3 FIREHOLE_AT = float3(0.0, 2.02, -4.584448520710059);   // cab.js: backheadZ(0, 2.02) - 0.055
static const float2 FIREHOLE_R = float2(0.172, 0.118);

struct CabVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 cm : SURF;        // roughness, metalness, flame (1 = fire in the hole, 2 = lumps on the bed), openness
    float2 uv : TEXCOORD;    // gauge faces in the lettering atlas; x < 0 means none
};

void cab_vs(CabVertex i, out InteriorVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeInterior(i.position, i.normal);
    o.color = i.color;
    o.surf = i.cm;
    o.uv = i.uv;
}

// The cab's roof, side sheets and spectacle plate, for the sun: how open the way to the sun is from a
// point (engine frame). The original has the shadow map for this; the shapes are loco.js's: the roof
// over x +-1.39, z -6.08 .. -4.24, the side sheets at x +-1.326 from z -6.45 to -4.34 up to the cut-out
// (CAB_CUT), the spectacle plate across z -4.3 up to cabRoofY.
static const float2 CAB_CUT[8] = { float2(-4.34, 3.46), float2(-5.08, 3.46), float2(-5.115, 3.2), float2(-5.17, 2.84),
    float2(-5.3, 2.6), float2(-5.52, 2.49), float2(-5.86, 2.455), float2(-6.45, 2.455) };

float cabCutY(float z)
{
    float y = 3.46;
    [unroll] for (int k = 0; k < 7; k++)
    {
        float2 a = CAB_CUT[k], b = CAB_CUT[k + 1];
        if (z <= a.x && z >= b.x) y = lerp(a.y, b.y, (a.x - z) / (a.x - b.x));
    }
    return y;
}

float roofY(float x) { return 3.452 + 0.29 * max(0, 1 - (x / 1.39) * (x / 1.39)); }

float cabSunOpen(float3 P, float3 L)
{
    float open = 1;
    float soft = 0.02;
    if (L.y > 1e-3)
    {
        // the curved roof: two steps toward where the ray meets it
        float t = (roofY(P.x) - P.y) / L.y;
        t = (roofY(P.x + L.x * t) - P.y) / L.y;
        float3 h = P + L * t;
        open *= 1 - step(0, t) * sstep(1.39 + soft, 1.39 - soft, abs(h.x)) * sstep(-4.24 + soft, -4.24 - soft, h.z)
            * sstep(-6.08 - soft, -6.08 + soft, h.z);
    }
    if (abs(L.x) > 1e-3)
    {
        float t = ((L.x > 0 ? 1.326 : -1.326) - P.x) / L.x;
        float3 h = P + L * t;
        float top = cabCutY(h.z);
        open *= 1 - step(0, t) * sstep(top + soft, top - soft, h.y) * step(1.6, h.y)
            * sstep(-4.34 + soft, -4.34 - soft, h.z) * sstep(-6.45 - soft, -6.45 + soft, h.z);
    }
    if (L.z > 1e-3)
    {
        float t = (-4.3 - P.z) / L.z;
        float3 h = P + L * t;
        float top = 3.46 + 0.285 * (1 - (h.x / 1.33) * (h.x / 1.33));
        open *= 1 - step(0, t) * step(abs(h.x), 1.33) * sstep(top + soft, top - soft, h.y) * step(1.6, h.y);
    }
    return open;
}

float4 cab_ps(InteriorVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float3 P = i.local;
    float4 cm = i.surf;
    float2 tuv = i.uv;
    float3 tint = i.color;
    float3 Ng = normalize(i.localNormal);
    float hearth = o.extra.x;

    float4 broad = N(float2(P.x * 0.83 + P.z * 0.51, P.y * 0.9 + P.z * 0.27));
    float4 fine = N(float2(P.x * 2.3 - P.z * 1.3, P.y * 2.1 + P.z * 0.9));
    float4 run = N(float2(P.x * 1.9 + P.z * 1.7, P.y * 0.23));
    float mark = step(0, tuv.x);
    float3 hot = FIREHOLE_AT;

    float soot = sstep(0.34, 0.76, broad.g + (run.g - 0.5) * 0.55 + (P.y - 2.45) * 0.16);
    float3 albedo = tint * (fine.b * 0.95 + 0.52) * (broad.r * 0.5 + 0.75);
    // brown heat scale on the iron round the firehole
    float scale = sstep(0.58, 0.2, length(P - hot)) * sstep(0.3, 0.7, fine.r);
    albedo = lerp(albedo, float3(0.032, 0.0125, 0.0058), scale * 0.75);
    albedo = lerp(albedo, float3(0.0038, 0.0033, 0.0028), soot * 0.6 * (1 - cm.y * 0.35));
    // (three uploads the canvas flipped: v runs up)
    float4 dial = t_decals.Sample(s_clamp, float2(tuv.x, 1 - tuv.y));
    albedo = lerp(albedo, dial.rgb * 0.2, mark * dial.a);
    float rough = clamp(cm.x + (fine.g - 0.5) * 0.34 + (broad.b - 0.5) * 0.2 + soot * 0.2, 0.24, 1);
    float metal = cm.y * (1 - soot * 0.55);

    // how much sky a point can see: only the open back and the two doorways let any in
    float back = sstep(-5.15, -6.5, P.z);
    float door = sstep(0.75, 1.3, abs(P.x)) * sstep(-5.0, -5.8, P.z) * sstep(1.7, 2.6, P.y);
    float down = sstep(-0.1, -0.7, Ng.y);
    float ao = saturate(back * 0.56 + door * 0.36 + 0.075) * lerp(1.0, 0.1, down) * cm.w * o.skyOpen;

    float3 emissive;
    {
        float3 n = Ng;
        float3 toEye = normalize(toLocal(o, g.cameraPos.xyz) - P);
        float3 w = hot - P;
        float d = max(length(w), 0.03);
        float3 l = w / d;
        float lit = saturate(dot(n, l) * 0.8 + 0.2);
        // the hole throws its light straight back into the cab and a little down on to the boards
        float cone = sstep(-0.28, 0.82, dot(-l, normalize(float3(0, -0.2, -1))));
        float reach = 1 / (pow(d, 2.6) + 0.075);
        float3 thrown = albedo * lit * cone * reach * 5.2;
        // what has bounced about once: dim, from every side, dying as fast
        float3 bounced = albedo * (0.72 / (d * d + 0.34));
        // seen against the fire, the edges of anything in front of it catch the light
        float nv = saturate(dot(n, toEye));
        float3 edged = (albedo * 1.4 + 0.0045) * pow(1 - nv, 3) * sstep(-0.15, 0.75, dot(-toEye, l)) * min(reach, 2.4) * 1.5;
        // warm glints on the sides of pipes, wheels and rivets that face the fire
        float3 halfV = normalize(l + toEye);
        float gloss = 1 - rough;
        float3 f0 = lerp(0.03, albedo * 1.5, metal);
        float3 glint = f0 * pow(max(dot(n, halfV), 0), gloss * gloss * 70 + 5) * (cone * 0.78 + 0.22) * min(reach, 5.0) * lit * (gloss * 1.1 + 0.25);
        // light spilling past the doors on to the ring and the plate just round it
        float ring = length((P.xy - hot.xy) / (FIREHOLE_R + 0.03));
        float3 spill = exp(max(ring - 1, 0) * -3.4) * step(0.9, ring) * sstep(0.16, 0.02, abs(P.z - hot.z)) * (albedo * 1.6 + 0.0022);
        // the updraught of light the deflector throws up the plate above the hole, and on to whoever
        // stands close: from outside this is the warm patch that shows in the doorway
        float rise = P.y - (FIREHOLE_AT.y + 0.1);
        float column = exp(P.x * P.x * -2.6) * sstep(-5.5, -4.75, P.z) * sstep(-0.05, 0.16, rise) * (1 / (rise * rise * 8 + 0.4));
        // mostly an even warm wash (soot and oil take it alike), so no one fitting is picked out in outline
        float3 up = lerp(albedo, float3(0.026, 0.019, 0.0135), 0.84) * (lampsNow() * 1.6 + 5.8) * column * saturate(dot(n, float3(0, -0.45, -0.89)) + 0.25);
        float3 warmth = float3(1.0, 0.36, 0.075);
        float3 light = (thrown + bounced + glint + spill + edged + up) * warmth * hearth;

        // the fire itself: tongues rising through a white-orange bed, darker toward the edges of the hole
        float t = timeNow();
        float tongue = N(float2(P.x * 1.7 + t * 0.045, P.y * 1.25 - t * 0.52)).r;
        float flick = N(float2(P.x * 1.05 - t * 0.07, P.y * 0.8 - t * 0.34)).g;
        float2 uvHole = (P.xy - FIREHOLE_AT.xy) / FIREHOLE_R;
        float heat = tongue * 0.78 + flick * 0.5 - 0.2 + sstep(0.5, -0.85, uvHole.y) * 0.3 - dot(uvHole, uvHole) * 0.22;
        float3 blaze = lerp(lerp(float3(0.11, 0.012, 0.001), float3(1.5, 0.33, 0.022), sstep(0.2, 0.55, heat)),
            float3(3.6, 1.45, 0.2), sstep(0.6, 0.94, heat)) * (hearth * 0.55 + 0.5);
        // lumps lying in it: black crusts with the glow in their cracks
        float crack = N(float2(P.x * 5.9 + P.z * 4.1, P.y * 6.7 + t * 0.035)).a;
        float3 ember = lerp(float3(2.4, 0.62, 0.05), float3(0.07, 0.009, 0.001), sstep(0.2, 0.62, crack))
            * (sstep(0.7, -0.6, n.y) * 0.65 + 0.35) * hearth;
        float3 own = cm.z > 1.5 ? ember : blaze;
        // an eye that has opened in a tunnel must not turn the fire white
        float eye = pow(clamp(g.tone.x, 0.9, 6.0), -0.6);
        emissive = (cm.z > 0.5 ? own : light) * eye;
    }

    // No sun on anything that faces down in here, nor above the roof's two thin skins (the original's
    // shadow map would let a grazing sun sprinkle the soot with crawling dots there).
    float3 Llocal = dirToLocal(o, g.lightDir.xyz);
    float horizonNode = horizonVisibility(o.horizon) * sstep(-0.55, -0.2, Ng.y) * sstep(3.3, 3.12, P.y);
    float shadow = cabSunOpen(P, Llocal) * o.skyOpen;

    Lit s;
    s.albedo = albedo;
    s.rough = lerp(rough, 0.2, mark);
    s.metal = metal;
    s.n = normalize(i.normal);
    s.V = normalize(g.cameraPos.xyz - i.world);
    s.ao = ao;
    s.sun = keyLight() * horizonNode * shadow;
    s.sheen = 0;
    s.sheenRough = 1;
    s.geometryRoughness = geometryRoughnessOf(s.n);
    float3 color = threeLighting(s) + emissive;
    return float4(applyFog(max(color, 0), i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Sunlight through the saloon windows (materials.js's windowSun). The patches on the seats are worked
// out, not read from a shadow map: for each point, does the ray toward the sun leave through a window
// opening, past the transom, the toplight bars, the curtains and the pelmet, and the chair backs and
// tables on the way? A film key, not a survey: for the windows the sun never lies flatter than 24 degrees
// and is swung 12 degrees further to the side, so its slanting window shapes fall across the chair backs,
// the cloth and the carpet.

static const float KEY_TAN = 0.4452286853085361;    // tan(24 degrees)
static const float KEY_COS = 0.9781476007338057;    // cos(12 degrees)
static const float KEY_SIN = 0.20791169081775934;   // sin(12 degrees)

float roundBox(float2 q, float2 halfSize, float r)
{
    float2 d = abs(q) - halfSize + r;
    return length(max(d, 0)) + min(max(d.x, d.y), 0) - r;
}

float bayOf(float z) { return floor(z / 2.1 + 0.5) * 2.1; }

float behindBack(float3 p, float3 dir, float cell, float ahead, float dz, float t, float k)
{
    float zp = (cell + ahead * k) * 2.1 + 1.05;
    float tp = (zp - p.z) / dz;
    float3 h = p + dir * tp;
    float ax = abs(h.x) - 0.86;
    float top = 2.4 - ax * ax * 0.85;
    float edge = roundBox(float2(ax, h.y - (top + 1.28) * 0.5), float2(0.315, (top - 1.28) * 0.5), 0.085);
    float blur = tp * 0.006 + 0.006;
    return sstep(blur, -blur, edge) * step(0.16, tp) * step(tp, t) * step(abs(zp), 7.4);
}

float windowSun(float3 p, TrainObject o)
{
    float3 raw = dirToLocal(o, g.lightDir.xyz);
    // swung toward whichever side of the coach the sun is already on
    float swing = (raw.x >= 0 ? 1.0 : -1.0) * (raw.z >= 0 ? 1.0 : -1.0);
    float sn = swing * KEY_SIN;
    float2 turned = float2(raw.x * KEY_COS + raw.z * sn, raw.z * KEY_COS - raw.x * sn);
    float3 dir = normalize(float3(turned.x, max(raw.y, length(turned) * KEY_TAN), turned.y));
    float side = dir.x >= 0 ? 1.0 : -1.0;
    float sx = max(abs(dir.x), 0.04);
    float out_ = p.x * side;              // how far toward the sunward wall the point already is
    // where the ray meets the glass
    float t = max((1.356 - out_) / sx, 0);
    float3 q = p + dir * t;
    float zr = q.z - bayOf(q.z);
    float soft = t * 0.0055 + 0.004;      // the penumbra widens with the distance from the frame
    float pane = roundBox(float2(zr, q.y - 2.378), float2(0.748, 0.336), 0.1);
    float toplights = roundBox(float2(abs(zr) - 0.375, q.y - 2.872), float2(0.316, 0.072), 0.052);
    float open = sstep(soft, -soft, min(pane, toplights)) * step(abs(q.z), 7.1);
    // the glazing bar down the middle of each window
    float bar = sstep(-soft, soft, abs(zr) - 0.03);
    open *= max(bar, step(2.75, q.y));
    [branch] if (open > 0.001)
    {
        // curtains and pelmet hang just inside the glass
        float tc = (1.25 - out_) / sx;
        float3 c = p + dir * tc;
        float cz = c.z - bayOf(c.z);
        float upper = clamp((c.y - 2.36) / 0.62, 1e-4, 1);
        float lower = clamp((2.36 - c.y) / 0.3, 1e-4, 1);
        float drape = (c.y > 2.36 ? pow(upper, 1.6) * 0.17 : pow(lower, 0.8) * 0.082) + 0.062;
        float between = sstep(-soft, soft, 0.79 - drape - abs(cz));
        float hem = 2.985 - abs(sin((cz + 0.81) / 1.62 * PI * 3)) * 0.062;
        float underPelmet = sstep(soft, -soft, c.y - hem);
        open *= tc > 0.04 ? between * underPelmet : 1.0;

        // The furniture, from the same ray. Chair backs stand in pairs half way between the windows, and
        // the ray can cross two such pairs before it reaches the glass; the table tops shade the floor.
        float ahead = dir.z >= 0 ? 1.0 : -1.0;
        float dz = ahead * max(abs(dir.z), 0.05);
        float cell = floor((p.z - 1.05) / 2.1) + max(ahead, 0);
        open *= (1 - behindBack(p, dir, cell, ahead, dz, t, 0)) * (1 - behindBack(p, dir, cell, ahead, dz, t, 1));
        float tt = (1.975 - p.y) / max(dir.y, 0.05);
        float3 under = p + dir * tt;
        float slabEdge = roundBox(float2(abs(under.x) - 0.89, under.z - bayOf(under.z)), float2(0.42, 0.29), 0.09);
        float shaded = sstep(0.012, -0.012, slabEdge) * step(0.02, tt) * step(tt, t);
        open *= 1 - shaded;
    }
    return open;
}

// Radiance seen along a reflected ray inside the saloon (vehicle space).
float lampDisc(float3 at, float radius, float3 p, float3 r, float rough)
{
    float3 w = at - p;
    float d2 = max(dot(w, w), 0.01);
    float dist = sqrt(d2);
    float theta2 = max((1 - dot(w / dist, r)) * 2, 0);
    float own = radius / dist;
    float spread = own + rough * 0.55;
    return exp(-theta2 / (spread * spread)) * (own * own / (spread * spread));
}

float3 saloonReflection(float3 p, float3 r, float rough, float level, float open, float tableDiscs)
{
    float rx = safeDiv(r.x), ry = safeDiv(r.y), rz = safeDiv(r.z);
    float tx = max(((rx > 0 ? 1.31 : -1.31) - p.x) / rx, 0);
    float ty = max(((ry > 0 ? 3.66 : 1.28) - p.y) / ry, 0);
    float tz = max(((rz > 0 ? 7.55 : -7.55) - p.z) / rz, 0);
    float t = min(tx, min(ty, tz));
    float3 h = p + r * t;
    float blur = rough * (t + 0.15) * 0.9 + 0.012;
    float zr = h.z - floor(h.z / 2.1 + 0.5) * 2.1;
    float pane = sstep(-blur, blur, 0.74 - abs(zr)) * sstep(-blur, blur, h.y - 2.06) * sstep(-blur, blur, 2.96 - h.y)
        * step(abs(h.z), 7.1);
    float3 glassSky = lerp(awaySky(), sunSky(), step(0, h.x)) * open * (sstep(2.18, 2.62, h.y) * 0.72 + 0.28);
    float3 ambient = (sunSky() + awaySky()) * 0.11 * open + WARM * level * 0.2;
    float onSide = step(tx, t + 1e-3);
    float onCeil = step(ty, t + 1e-3) * step(0, ry);
    float onFloor = step(ty, t + 1e-3) * step(ry, 0);
    float3 wall = float3(0.17, 0.05, 0.024) * ambient;
    float3 o = lerp(wall, glassSky, pane * onSide);
    o = lerp(o, float3(0.8, 0.66, 0.48) * ambient * 1.5, onCeil);
    o = lerp(o, float3(0.06, 0.018, 0.012) * ambient, onFloor);
    // the lamps themselves, as soft discs
    float bay = clamp(floor(h.z / 2.1 + 0.5), -3, 3) * 2.1;
    float tableLamp = lampDisc(float3(sign(rx) * 1.14, 2.34, bay), 0.085, p, r, rough);
    float domeZ = clamp(floor((h.z - 1.05) / 2.1 + 0.5), -4, 3) * 2.1 + 1.05;
    float dome = lampDisc(float3(0, 3.66, domeZ), 0.12, p, r, rough);
    o += WARM * (tableLamp * tableDiscs + dome * 0.8) * (level * 4.2 + 0.35);
    return o;
}

// ---------------------------------------------------------------------------------------------
// The saloon's finishes (materials.js's saloonMaterial and the shades). The room is lit mostly by its
// emissive: daylight and lamplight baked per vertex (bake.js: occlusion, sunward sky, lamps, leeward sky),
// the lamps' pools, and reflections of the room; the built-in sun only lights the window patches.

#define FIN_WOOD 0
#define FIN_INLAY 1
#define FIN_CARPET 2
#define FIN_VELVET 3
#define FIN_METAL 4
#define FIN_MATTE 5
#define FIN_ART 6
#define FIN_SHADE 7

struct SaloonVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 bake : SURF;      // occlusion, sunward skylight, lamplight, leeward skylight
    float2 uv : TEXCOORD;
    float2 sr : SR;          // roughness, reflectance at normal incidence
};

void saloon_vs(SaloonVertex i, out InteriorVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeInterior(i.position, i.normal);
    o.color = i.color;
    o.surf = i.bake;
    o.uv = i.uv;
    o.sr = i.sr;
}

// The warm pool under a table lamp: short range, thrown mostly downward by the shade.
float lampOne(float x, float bayZ, float3 P, float3 n)
{
    float3 w = float3(x, 2.305, bayZ) - P;
    float d2 = dot(w, w);
    float3 l = w / sqrt(d2 + 1e-4);
    float turned = saturate(dot(n, l) * 0.65 + 0.35);
    // the open foot of the shade cuts the light off about sixty degrees from straight down
    float cone = sstep(0.38, 0.62, l.y) * 0.93 + 0.07;
    // the thrown pool under the shade, and the softer glow that comes through the silk to the chairs
    return turned * cone * 2.6 / (d2 * 10 + 0.16) + turned * turned * 0.085 / (d2 * 3.4 + 0.35);
}

float lampPool(float3 P, float3 n)
{
    float bayZ = clamp(floor(P.z / 2.1 + 0.5), -3, 3) * 2.1;
    // the candle lamps on the pillars, between the windows
    float pillarZ = clamp(floor((P.z - 1.05) / 2.1 + 0.5), -3, 2) * 2.1 + 1.05;
    float3 s = float3(P.x >= 0 ? 1.2 : -1.2, 2.99, pillarZ) - P;
    float sd2 = dot(s, s);
    float sconce = saturate(dot(n, s / sqrt(sd2 + 1e-4)) * 0.5 + 0.5) / (sd2 * 16 + 0.35) * 0.5;
    return lampOne(1.16, bayZ, P, n) + lampOne(-1.16, bayZ, P, n) + sconce;
}

float4 saloon_ps(InteriorVaryings i, bool front : SV_IsFrontFace GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    uint fin = draw.mode;
    float3 P = i.local;
    float3 tint = i.color;
    float4 bake = i.surf;
    float2 sr = i.sr;
    float2 tuv = float2(i.uv.x, 1 - i.uv.y);    // (three uploads the canvases flipped)
    bool twoSided = fin == FIN_MATTE || fin == FIN_ART || fin == FIN_SHADE;
    float flip = twoSided && !front ? -1.0 : 1.0;
    float3 Ng = normalize(i.localNormal) * flip;

    float lamps = o.lamps;
    float level = max(lamps, 0.16);          // table lamps are never quite off
    float lampSpread = max(lamps, 0.07);     // but by day they hardly light the room
    float afterDark = sstep(0.35, 0.9, lamps);
    float3 sunPower = sunPowerOf(o);
    float patch_ = windowSun(P, o);
    float sunUp = patch_ * g.lightDir.w * o.skyOpen;
    float3 V = normalize(toLocal(o, g.cameraPos.xyz) - P);
    float3 sunLocal = normalize(dirToLocal(o, g.sunDir.xyz));

    float figure = N(P.zy * 1.7 + P.x * 0.9).g;
    float weave = N(float2((P.x + P.z) * 5.3, (P.y + P.z * 0.5) * 5.3)).b;
    float nap = N(float2((P.z + P.x * 0.7) * 1.9, P.y * 1.9 + P.x)).g;

    if (fin == FIN_SHADE)
    {
        // lamp shades, frosted domes and bulbs: sr.x is how strongly each part glows
        float pleat = sin(i.uv.x * PI * 2 * 30) * 0.14 * sr.y + 1;
        Lit s;
        s.albedo = tint * pleat * 0.55;
        s.rough = 0.62;
        s.metal = 0;
        s.n = normalize(i.normal) * flip;
        s.V = normalize(g.cameraPos.xyz - i.world);
        s.ao = 0.12;
        // (the coach body's shadow: only the window light reaches in)
        s.sun = keyLight() * horizonVisibility(o.horizon) * patch_ * o.skyOpen;
        s.sheen = 0;
        s.sheenRough = 1;
        s.geometryRoughness = geometryRoughnessOf(s.n);
        float3 emissive = tint * pleat * sr.x * (max(lamps, 0.15) * 0.62 + 0.09);
        return float4(applyFog(max(threeLighting(s) + emissive, 0), i.world), 1);
    }

    // ---- the finish
    float3 albedo;
    float roughness;
    float f0 = sr.y;
    bool metal = fin == FIN_METAL;
    bool reflections = true;
    float shininess = 1;
    float gain = 1;
    float3 add = 0;
    float ref = 0;
    float levelLean = 0.42;
    float fill = 1;
    float lampGain = 1;
    float3 sheen = 0;
    if (fin == FIN_WOOD)
    {
        albedo = t_wood.Sample(s_wrap, tuv).rgb * tint;
        // Faces that look along the car meet the low sun edge on: left glossy, one of them mirrors it into
        // a hard white bar that blooms, so those are satin.
        roughness = max(figure * 0.13 + 0.17, sstep(0.7, 0.93, abs(Ng.z)) * 0.62);
        f0 = 0.05; shininess = 1.15; gain = 1.8; add = float3(0.022, 0.008, 0.003);
    }
    else if (fin == FIN_INLAY)
    {
        albedo = t_inlay.Sample(s_clamp, tuv).rgb * tint;
        roughness = figure * 0.1 + 0.15;
        f0 = 0.05; shininess = 1.15; gain = 1.4; add = float3(0.01, 0.004, 0.002);
    }
    else if (fin == FIN_CARPET)
    {
        float2 carpetUV = float2(P.x / 0.64 + 0.5, P.z / 0.64);
        albedo = t_carpet.Sample(s_wrap, float2(carpetUV.x, 1 - carpetUV.y)).rgb * (weave * 0.4 + 0.8);
        roughness = 1;
        reflections = false; gain = 3.4; add = float3(0.07, 0.042, 0.019); fill = 1.35;
    }
    else if (fin == FIN_VELVET)
    {
        albedo = tint * (weave * 0.5 + 0.75) * (nap * 0.66 + 0.68);
        roughness = 0.86;
        sheen = albedo * 1.55 + float3(0.022, 0.006, 0.009) * saturate(tint.r * 9 - 0.5);
        reflections = false; gain = 1.75; add = float3(0.066, 0.041, 0.024); ref = 0.168; fill = 3.4; lampGain = 2.8;
    }
    else if (fin == FIN_METAL)
    {
        albedo = tint;
        roughness = sr.x;
    }
    else if (fin == FIN_MATTE)
    {
        albedo = tint * (nap * 0.12 + 0.94);
        roughness = sr.x;
        gain = 1.5; add = float3(0.058, 0.033, 0.013); ref = 0.6; levelLean = 0.7; fill = 0.74;
    }
    else // FIN_ART
    {
        float4 art = t_art.Sample(s_clamp, tuv);
        // lace needs cut-outs
        clip(art.a - 0.5);
        albedo = art.rgb * tint;
        roughness = sr.x;
        reflections = false; gain = 1.2;
    }

    // How a surface answers inside a window-shaped patch: its own colour multiplied, plus a little of the
    // sun's colour caught on the pile or weave, which is what turns crimson to salmon.
    float3 direct = albedo * (sunUp * (gain - 1) + 1);
    if (any(add > 0))
    {
        float threads = N(float2((P.x + P.z) * 11, (P.y + P.z * 0.45) * 11)).b;
        float pile = N(float2((P.z + P.x * 0.8) * 2.4, P.y * 3.1)).g;
        float grain = clamp(threads * 0.9 + pile * 1.1 - 0.02, 0.35, 1.6);
        float3 caught = add * sunUp * grain;
        if (ref > 0)
        {
            float lie = pow(max(dot(Ng, sunLocal), 0), 3) * 0.8 + 0.5;
            caught *= clamp(tint.r / ref, 0.08, 1.35) * lie;
        }
        direct += caught;
    }

    // ---- the emissive: light other than straight from the sun
    float3 emissive;
    {
        float3 n = Ng;
        float nv = saturate(dot(n, V));
        // light that reaches a surface other than straight from the sun
        float3 sunSide = sunSky() * bake.y * 2.1;
        float3 lee = awaySky() * bake.w * 2.1;
        float3 lamp = WARM * bake.z * lampSpread * 0.5 * (1 - afterDark * 0.79);
        float3 bounce = sunPower * float3(1.0, 0.62, 0.46) * 0.021;
        float3 fillLight = (sunSky() + awaySky()) * 0.045 * o.skyOpen + float3(0.012, 0.008, 0.006) * (1 - afterDark * 0.55);
        // after dark the evening sky adds little to a lamp-lit room, or it would drown the pools under the lamps
        float3 light = ((sunSide + lee) * o.skyOpen * (1 - afterDark * 0.52) + bounce + fillLight) * (bake.x * 0.75 + 0.25)
            + lamp * (bake.x * 0.5 + 0.5);
        float3 e = metal ? albedo * light * 0.17 : albedo * light;
        // by day the big windows fill the pile with soft light; after dark only the lamps do
        if (fill != 1) e *= lerp(fill, 1.0, afterDark);
        if (fin == FIN_VELVET)
        {
            // velvet: the pile catches light at grazing angles
            e += sheen * light * (pow(1 - nv, 2.2) * 1.5 + 0.04);
            // and in the sun the pile and the gold piping light up along every turned edge
            e += sunPower * patch_ * pow(1 - nv, 3) * float3(1.0, 0.7, 0.5) * 0.03;
        }
        if (reflections)
        {
            float3 F0 = metal ? albedo : f0;
            float3 F = F0 + (1 - F0) * pow(1 - nv, 5) * (metal ? 1.0 : 0.8);
            float3 R = reflect(-V, n);
            float3 seen = saloonReflection(P, R, roughness, level, o.skyOpen, 1);
            e += seen * F * (bake.x * 0.65 + 0.35) * shininess;
        }
        // sunlit velvet and carpet throw a rosy light back up on to the ceiling and every underside
        float under = max(-n.y, 0) * (sstep(-1.31, 1.31, P.x) * 0.55 + 0.45);
        e += albedo * sunPower * float3(1.0, 0.5, 0.38) * under * 0.034;
        // the lamp pools cost nothing by day
        [branch] if (afterDark > 0.001)
        {
            float pool = lampPool(P, n) * afterDark;
            e += albedo * WARM * pool * (metal ? 0.22 : 1.05 * lampGain) * (bake.x * 0.7 + 0.3);
            if (fin == FIN_VELVET) e += sheen * WARM * pool * pow(1 - nv, 2) * 0.5;
        }
        emissive = e;
    }

    // A very low sun barely marks a level table. For the direct light, level surfaces lean a little toward
    // it, so the window-shaped patches read on cloth and cushions while their shapes stay exact.
    float lean = sstep(0.55, 0.95, Ng.y) * (metal ? 0.16 : levelLean);
    float3 nLit = normalize(mul((float3x3)o.world, normalize(Ng + sunLocal * lean)));

    Lit s;
    s.albedo = direct;
    s.rough = roughness;
    s.metal = metal ? 1 : 0;
    s.n = nLit;
    s.V = normalize(g.cameraPos.xyz - i.world);
    s.ao = bake.x * 0.07 * o.skyOpen;
    s.sun = keyLight() * horizonVisibility(o.horizon) * patch_ * o.skyOpen;
    s.sheen = sheen;
    s.sheenRough = 0.34;
    s.geometryRoughness = geometryRoughnessOf(nLit);
    float3 color = threeLighting(s) + emissive;
    return float4(applyFog(max(color, 0), i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Wine glasses, tumblers and decanters (blended, no depth write)

float4 crystal_ps(InteriorVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float3 p = i.local;
    float lamps = o.lamps;
    float level = max(lamps, 0.16);
    float3 V = normalize(toLocal(o, g.cameraPos.xyz) - p);
    float3 n = normalize(i.localNormal);
    float nv = saturate(abs(dot(n, V)));
    float rim = pow(1 - nv, 2.2);
    float3 R = reflect(-V, n);
    float3 seen = saloonReflection(p, R, 0.03, level, o.skyOpen, 1);
    // the two tall bright lines a window and a lamp lay down a round glass
    float2 flat = normalize(float2(n.x, n.z) + float2(1e-5, 0));
    float2 side = normalize(float2(-V.z, V.x) + float2(1e-5, 0));
    float across = dot(flat, side);
    float lines = (sstep(0.07, 0.015, abs(across - 0.62)) + sstep(0.035, 0.008, abs(across + 0.78)) * 0.65)
        * sstep(0.75, 0.25, abs(n.y));
    float edge = sstep(0.42, 0.08, nv);
    float3 shine = sunSky() * 1.5 + WARM * level * 0.9;
    float3 amber = sunPowerOf(o) * windowSun(p, o) * 0.06 * (rim + 0.15);
    float alpha = clamp(rim * 0.66 + 0.075 + lines * 0.7 + edge * 0.26, 0, 0.94);
    float3 colour = seen * (rim * 0.8 + 0.3) + shine * lines * 0.95 + sunSky() * edge * 0.3 + amber;
    return float4(applyFog(colour, i.world), alpha);
}

// ---------------------------------------------------------------------------------------------
// The camera coach's real panes (materials.js's clearGlass): from inside a faint image of the room, a soft
// band of glare and the grime in the corners; from outside, the country's reflection.

struct ClearVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;     // (the panes' window data, GL, is not needed in here)
};

void clear_vs(ClearVertex i, out InteriorVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeInterior(i.position, i.normal);
}

float twinBar(float dy, float dz, float soft, float cy, float halfH, float halfW)
{
    return sstep(soft, -soft, abs(dy - cy) - halfH) * sstep(soft, -soft, abs(dz) - halfW);
}

// The table lamps stand just inside the glass, so each shows again in it as a faint, shaped twin.
float lampTwin(float x, float3 P, float3 R)
{
    float tl = (x - P.x) / safeDiv(R.x);
    float3 h = P + R * tl;
    float dz = h.z - clamp(floor(h.z / 2.1 + 0.5), -3, 3) * 2.1;
    float dy = h.y - 2.321;
    float soft = abs(tl) * 0.0022 + 0.0028;
    float halfWidth = lerp(0.112, 0.054, saturate((dy + 0.07) / 0.14));
    float body = sstep(soft, -soft, abs(dz) - halfWidth) * sstep(soft, -soft, abs(dy) - 0.07);
    float bulb = exp(length(float2(dz, (dy + 0.02) * 1.25)) * -30);
    float silkLight = body * (sin(dz / halfWidth * 17) * 0.2 + 0.8) * (0.62 - dy * 2.4) * 0.72 + body * bulb * 1.1;
    float wires = (twinBar(dy, dz, soft, 0.068, 0.0045, 0.058) * 0.75 + twinBar(dy, dz, soft, -0.072, 0.005, 0.117)) * 1.25;
    float fringe = twinBar(dy, dz, soft, -0.09, 0.014, 0.112) * step(0.5, frac(dz * 58)) * 0.75;
    float stem = (twinBar(dy, dz, soft, -0.19, 0.12, 0.008) + twinBar(dy, dz, soft, -0.215, 0.022, 0.024)
        + twinBar(dy, dz, soft, -0.292, 0.008, 0.07)) * 0.95;
    float glow = exp(length(float2(dz, dy + 0.03)) * -12) * 0.14;
    return (silkLight + wires + fringe + stem + glow) * step(0, tl) * step(abs(h.z), 7.1);
}

float4 clear_ps(InteriorVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float lamps = o.lamps;
    float3 P = i.local;
    float3 D = normalize(P - toLocal(o, g.cameraPos.xyz));
    float side = sign(P.x);
    bool fromOutside = D.x * side < 0;
    float facing = saturate(abs(D.x));
    float rim = pow(1 - facing, 5);
    float2 wob = N(float2(P.z * 0.31, P.y * 0.47)).rg - 0.5;
    float3 Nw = normalize(mul((float3x3)o.world, float3(side, wob.y * 0.03, wob.x * 0.045)));
    float3 Vw = normalize(i.world - g.cameraPos.xyz);
    float3 outer = outsideReflection(reflect(Vw, Nw)) * o.skyOpen;
    float3 R = float3(-D.x, D.y + wob.y * 0.004, D.z);
    float3 inner = saloonReflection(P, R, 0.015, max(lamps, 0.1), o.skyOpen, 0);

    // seen from inside: a faint image of the room, a soft band of glare, and the dust and smoke grime that
    // gathers in the corners of every carriage window
    float frame = roundBox(float2(P.z - bayOf(P.z), P.y - 2.51), float2(0.75, 0.47), 0.11);
    float blot = N(float2(P.z * 1.9, P.y * 2.7)).g * 1.5 * (N(float2(P.z * 7.1, P.y * 6.3)).b + 0.45);
    float low = sstep(2.46, 2.04, P.y);
    float runs = max(N(float2(P.z * 0.37 + P.y * 0.11, P.y * 5.4)).b - 0.55, 0) * low * 0.5;
    float grime = saturate(sstep(-0.19, 0.005, frame) * blot * (low * 0.9 + 0.55) + runs);
    float sweep = N(float2(P.z * 0.52 + P.y * 0.83, 0.41)).r;
    float glare = sstep(0.5, 0.64, sweep) * sstep(0.8, 0.64, sweep);
    float3 sunLocal = normalize(dirToLocal(o, g.sunDir.xyz));
    float veil = pow(max(dot(D, sunLocal), 0), 5) * g.lightDir.w * o.skyOpen;
    float3 dustColour = sunSky() * 0.3 * o.skyOpen + g.sunColor.rgb * veil * 0.5 + WARM * lamps * 0.035;
    float dustAlpha = grime * 0.2 + veil * 0.035;
    float3 sheenColour = (sunSky() + awaySky()) * 0.55 * o.skyOpen + WARM * lamps * 0.06;
    float sheenAlpha = glare * 0.028;
    float mirrorAlpha = rim * 0.55 + 0.042 + N(float2(P.z * 0.9, P.y * 1.7)).g * 0.012;

    float twins = lampTwin(1.16, P, R) + lampTwin(-1.16, P, R) * 0.26;
    float evening = sstep(0.4, 0.95, lamps) * o.skyOpen;
    float3 silk = float3(1.0, 0.58, 0.21) * (max(lamps, 0.15) * 1.5 + 0.2);
    float twinAlpha = clamp(twins * (lamps * 0.007 + 0.006), 0, 0.2);    // all but gone by day
    // after dark the whole lit saloon stands faintly in the pane, not just the brightest things in it
    float roomAlpha = evening * 0.062;
    float blueAlpha = evening * 0.2;
    float3 blue = (g.mid.rgb * 0.5 + g.zenith.rgb * 0.5) * 0.62;

    float total = clamp(mirrorAlpha + dustAlpha + sheenAlpha + twinAlpha + roomAlpha + blueAlpha, 0, 0.9);
    float3 mixed = (inner * (mirrorAlpha + roomAlpha) + dustColour * dustAlpha + sheenColour * sheenAlpha + silk * twinAlpha
        + blue * blueAlpha) / max(total, 1e-3);
    float3 colour = fromOutside ? outer : mixed;
    float alpha = fromOutside ? rim * 0.86 + 0.13 : total;
    return float4(applyFog(colour, i.world), alpha);
}

// -rtx's portable path: the glassware and the clear panes fade the signals behind them (golden_line_guides.hlsli)
GL_RTXP_FADE_ENTRY(crystal, InteriorVaryings)
GL_RTXP_FADE_ENTRY(clear, InteriorVaryings)
