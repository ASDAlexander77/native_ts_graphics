// The Golden Line's train: a port of golden-line's src/train/materials.js (paint, lens, halo), ground.js
// (the contact shadow) and spill.js (window light on the ballast) (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), lit by three's MeshPhysicalNodeMaterial
// lighting model (PhysicalLightingModel, MIT License, Copyright (c) 2010-2025 three.js authors).
//
// Every draw names its object (a vehicle body, a wheelset, a rod...) by push constant: its placement
// and state are in t_objects.

#include "golden_line_train.hlsli"

// ---------------------------------------------------------------------------------------------
// Exterior paint, metal and coal (materials.js's paintMaterial)

struct PaintVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 surf : SURF;       // roughness, metalness, firebox glow (+) or lamp spill (-), clearcoat
    float4 panel : PANEL;     // lining: u, v, half width, half height (negative height = coach style)
    float2 uv : TEXCOORD;     // lettering atlas; x < 0 means none, and y is then the baked occlusion
};

struct PaintVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 local : LOCAL;
    float3 localNormal : LOCALNORMAL;
    float3 normal : NORMAL;
    float3 color : COLOR;
    float4 surf : SURF;
    float4 panel : PANEL;
    float2 uv : TEXCOORD;
    float clip : SV_ClipDistance0;
};

PaintVaryings placeVertex(float3 p, float3 n)
{
    TrainObject o = loadObject(draw.object);
    PaintVaryings v = (PaintVaryings)0;
    float3 wp = mul(o.world, float4(p, 1));
    v.position = mul(g.worldToClip, float4(wp, 1));
    v.world = wp;
    v.local = p;
    v.localNormal = n;
    v.normal = mul((float3x3)o.world, n);
    v.clip = mirrorClip(wp);
    return v;
}

void paint_vs(PaintVertex i, out PaintVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeVertex(i.position, i.normal);
    o.color = i.color;
    o.surf = i.surf;
    o.panel = i.panel;
    o.uv = i.uv;
}

// Thin lining drawn as the outline of a rounded rectangle, box-filtered so it never crawls: gold, edge.
float liningBand(float at, float w, float aa)
{
    return saturate((min(at + aa * 0.5, w * 0.5) - max(at - aa * 0.5, -w * 0.5)) / aa);
}

float2 lining(float4 panel)
{
    float hw = abs(panel.z), hh = abs(panel.w);
    float on = step(0.001, hw);
    float rad = min(0.055, min(hw, hh) * 0.45);
    float2 q = abs(panel.xy) - float2(hw, hh) + rad;
    float d = length(max(q, 0)) + min(max(q.x, q.y), 0) - rad;
    float aa = max(fwidth(d), 1e-5);
    bool coach = panel.w < 0;
    float gold = coach ? max(liningBand(d, 0.0115, aa), liningBand(d + 0.028, 0.0048, aa)) : liningBand(d, 0.0125, aa);
    float edge = coach ? 0.0 : saturate((d - 0.013) / aa + 0.5);
    return float2(gold * on, edge * on);
}

float luminance(float3 c) { return dot(c, float3(0.2126, 0.7152, 0.0722)); }

float4 paint_ps(PaintVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float3 P = i.local;
    float4 surf = i.surf;
    float4 panel = i.panel;
    float2 tuv = i.uv;
    float3 Nw = normalize(i.normal);
    float3 Ng = normalize(i.localNormal);

    float flatFace = step(surf.w, -0.5);              // livery: big flat face that must not mirror the sun
    float coachLining = step(panel.w, -0.0001);       // coach style lining is flagged by a negative half height
    float roofPaint = step(surf.w, -0.1) * step(-0.5, surf.w);
    // bands of worn and glossier paint that run the length of a roof, as rain and soot leave it
    float bands = N(float2(P.x * 1.15 + 0.21, P.z * 0.019)).r;
    float2 line_ = lining(panel);

    float lettered = step(1.5, tuv.x);
    // (three uploads the canvas flipped: v runs up)
    float4 decal = t_decals.Sample(s_clamp, float2(tuv.x - lettered * 2, 1 - (tuv.y - lettered * o.nameRow)));
    float mark = decal.a * step(0, tuv.x);

    float4 grime = N(float2(P.z * 0.23 + P.x * 0.13, P.y * 0.43 + P.x * 0.31));
    float4 streak = N(float2(P.z * 1.25 + P.x * 0.83, P.y * 0.085));

    // Service dirt: brown ballast dust and oil thrown up low down, soot settling on top of engine and tender.
    float speck = N(float2(P.z * 2.9 + P.x * 1.7, P.y * 3.3 + P.x * 0.9)).b;
    float roadDust = saturate(sstep(1.75, 0.35, P.y) * (grime.r * 0.9 + speck * 0.6) * (1 - surf.y * 0.6));
    float soot = sstep(2.9, 3.58, P.y) * sstep(0.22, 0.72, grime.g + speck * 0.4) * (1 - surf.y * 0.6);
    // oil and wet ash run down from every joint and filler and are never quite wiped off
    float where_ = sstep(0.42, 0.72, grime.r);
    float oil = sstep(0.54, 0.78, streak.g * 0.42 + grime.b * 0.66) * where_ * (1 - surf.y * 0.8) * (1 - coachLining * 0.65);

    // Whatever carries no lettering has its baked occlusion in uv.y: the underframes and running gear.
    float occluded = lerp(saturate(tuv.y), 1.0, step(0, tuv.x));
    // Rivets, spokes, springs and beads turn through every angle inside one pixel: there the gloss gives way.
    float busy = length(fwidth(Nw));

    float3 albedo = i.color * (((grime.g - 0.5) * 0.42 + (streak.b - 0.5) * (where_ * 0.15 + 0.06)) * (1 - surf.y * 0.85) + 1);
    albedo = lerp(albedo, 0.006, line_.y);
    // The engine's lining is quiet ochre paint; the coaches carry gold leaf.
    albedo = lerp(albedo, lerp(float3(0.24, 0.12, 0.027), float3(0.72, 0.36, 0.055), coachLining), line_.x);
    albedo = lerp(albedo, decal.rgb, mark);
    albedo = lerp(albedo, float3(0.0055, 0.0042, 0.0028), oil * 0.36);
    albedo = lerp(albedo, float3(0.05, 0.033, 0.019), roadDust * 0.58);
    albedo = lerp(albedo, float3(0.0052, 0.005, 0.0048), soot * 0.66 * (1 - coachLining));
    albedo *= occluded;

    // blotches of dull and polished paint, finer on the black work
    float patchy = (speck - 0.5) * 0.13 * (1 - surf.y * 0.8);
    float rough = clamp(surf.x + ((grime.r - 0.5) * 0.24 + (streak.g - 0.5) * 0.08) * (1 - surf.y * 0.8)
        + patchy + roadDust * 0.3 + soot * 0.24 - oil * 0.07 + (bands - 0.5) * 0.55 * roofPaint
        + sstep(0.16, 1.05, busy) * 0.4, 0.05, 1);
    float roughness = lerp(rough, lerp(lerp(0.42, 0.34, coachLining), rough, flatFace), max(line_.x, mark));
    float liningMetal = lerp(lerp(0.22, 0.55, coachLining), 0.04, flatFace);
    float metal = lerp(lerp(surf.y, liningMetal, line_.x), lerp(0.4, 0.03, flatFace), mark);

    float3 V = normalize(g.cameraPos.xyz - i.world);
    float3 eyeRay = reflect(-V, Nw);
    float skyward = sstep(-0.08, 0.34, eyeRay.y);
    // Faces square to the line (cab front, tank back, coach ends) get a softer lacquer.
    float endFace = sstep(0.93, 0.985, abs(Ng.z));
    float coat = max(surf.w, 0) * (1 - line_.x) * (grime.b * 0.35 + 0.72) * (skyward * 0.76 + 0.24)
        * (1 - endFace * 0.65) * (1 - roadDust) * (1 - soot * 0.7) * (1 - sstep(0.14, 0.72, busy)) * occluded;
    float coatRough = 0.085 + streak.r * 0.09 + endFace * 0.22;
    float specIntensity = lerp(lerp(skyward * 0.3 + 0.1, 1, saturate(metal * 2 + line_.x)), 0.3, flatFace);
    // -rtx with the reflections on: one ray a pixel where the paint is glossy enough (its roughness at most
    // rsh.budget.x: -rtxReflectRoughness, 0.6 by default), in place of the environment's reflections and of the fakes of the reflected scene
    // (the horizon band in the gloss, a polished face's tree line)
#if GL_RTX_SHADOWS
    bool rayReflect = rsh.rtx.w > 0.5 && roughness <= rsh.budget.x;
#else
    bool rayReflect = false;
#endif

    // ---- outdoorLight: what the built-in lights cannot give dark paint
    float3 emissive;
    {
        float3 n = Nw;
        float nv = saturate(dot(n, V));
        float3 R = reflect(-V, n);
        float3 L = normalize(g.sunDir.xyz);
        float3 sun = g.sunColor.rgb * g.sunColor.w * g.lightDir.w * horizonVisibility(o.horizon) * o.skyOpen;
        // a vehicle still partly in a bore sees much less sky than it will outside
        float exposed = o.skyOpen * o.skyOpen * o.skyOpen;

        // Rim: only where the eye looks toward the sun, on edges that turn toward it. Never on undersides.
        float into = sstep(-0.05, 0.85, dot(-V, L));
        float turned = sstep(-0.32, 0.4, dot(n, L));
        float edge = pow(1 - nv, 2.2) * sstep(0.62, 0.12, nv);
        float upward = sstep(-0.45, 0.35, n.y);
        float wear = streak.r * 0.42 + 0.8;
        float turn1 = length(fwidth(n));
        float curl = turn1 / max(length(fwidth(i.world)), 1e-5);
        float broad = sstep(22, 8, curl) * sstep(0.03, 0.16, curl) * sstep(0.76, 0.99, occluded);
        float3 rimSun = sun * (max(g.sunColor.w, 4.6) / max(g.sunColor.w, 0.05));
        float3 rim = rimSun * into * turned * edge * upward * wear * (sstep(0.95, 0.3, turn1) * 0.92 + 0.08) * broad
            * (metal * 0.5 + 0.62) * lerp(1.0, 0.06, flatFace) * exposed
            * lerp(1.0, sstep(0.34, 0.66, bands) * 0.62 + 0.12, roofPaint);

        float night = sstep(0.4, 0.95, lampsNow()) * o.skyOpen;

        // Horizon band and ground, seen in the gloss. A broken far skyline keeps the band from looking ruled.
        float gloss = saturate(max(surf.w * 0.9, metal * 0.55) + 0.22) * (1 - rough * 0.75) * (1 - flatFace * 0.9)
            * (sstep(0.99, 0.86, n.y) * 0.8 + 0.2);
        float fres = pow(1 - nv, 5) * 0.92 + 0.08;
        float turn = R.x / (abs(R.z) + abs(R.x) + 1e-4) + sign(R.z) * 0.7;
        float skyline = (N(float2(turn * 0.9, 0.37)).g - 0.5) * 0.05;
        float ry = R.y - skyline;
        float d1 = (ry - 0.19) / 0.095, d2 = (ry - 0.55) / 0.3;
        float band = exp(-d1 * d1) * 1.7 + exp(-d2 * d2) * 0.3;
        float toward = saturate(dot(normalize(R.xz + float2(1e-4, 0)), normalize(L.xz + float2(1e-4, 0))) * 0.5 + 0.5);
        float3 bandColour = lerp(g.horizonAway.rgb, g.horizonSun.rgb, pow(toward, 3)) * 0.7 + g.mid.rgb * 0.3;
        float3 reflected = bandColour * band * exposed;
        float3 field = float3(0.6, 0.42, 0.16) * sun * 0.075 * exposed + g.groundBounce.rgb * 0.35 * exposed;
        reflected += field * sstep(0.1, -0.36, ry) * 2.3;
        float3 tintMetal = lerp(1.0, albedo * 1.4, metal);
        float calm = 1 - sstep(0.18, 0.85, length(fwidth(n))) * 0.85;
        float3 sheen = reflected * gloss * (fres * 0.55 + 0.035) * tintMetal * (1 - metal * night * 0.75) * calm;
        if (rayReflect)
        {
            sheen = 0;
        }
        // diffuse bounce onto whatever faces the ground
        float3 bounce = albedo * field * max(-n.y + 0.25, 0) * 1.3;

        // Blue hour: a cool fill from above and a cold edge along the boiler and roofs.
        float3 blue = g.mid.rgb * 0.65 + g.zenith.rgb * 0.35;
        float up01 = n.y * 0.5 + 0.5;
        float3 fill = (albedo * blue * (up01 * 2.4 + 0.5)
            + blue * (up01 * up01 * 0.03 + pow(1 - nv, 3) * (max(n.y, 0) * 0.34 + 0.05)))
            * night * (1 - flatFace * 0.5) * (1 - metal * 0.82);
        // Bare steel keeps a bright turned edge from the open sky even on the shadow side.
        float bright = sstep(0.55, 0.9, metal) * pow(1 - nv, 2) * (upward * 0.8 + 0.2) * (1 - night * 0.88) * calm;
        float3 outdoor = (rim * 1.7 + sheen + bounce + fill + bandColour * albedo * bright * o.skyOpen * 0.42) * (occluded * occluded);

        float glow = surf.z;
        float t = timeNow();
        float flame = N(float2(P.x * 1.9 + t * 0.31, P.y * 2.6 - t * 0.9)).g;
        float3 fireColour = float3(1.0, 0.34, 0.055);
        float3 coals = fireColour * (glow * 0.5) * (sstep(0.2, 0.8, flame) * 1.5 + 0.25);
        float3 washed = (albedo * 3.2 + 0.012) * fireColour * max(glow, 0);
        float3 fire = (glow > 3 ? coals : washed) * o.fire * step(0, glow);
        // Negative glow marks surfaces that catch spill from a lamp after dark.
        float3 spill = (albedo * 1.7 + 0.03) * WARM * max(-glow, 0) * o.lamps;
        emissive = fire + spill + outdoor;
    }

    // ---- the ambient occlusion node: open sky, lamps, and a polished face's dark tree line
    float ao;
    {
        float3 R = reflect(-V, Nw);
        float turn = R.x / (abs(R.z) + abs(R.x) + 1e-4) + sign(R.z) * 0.7;
        float trees = N(float2(turn * 0.9, 0.37)).g * 0.16 + N(float2(turn * 3.3, 0.71)).b * 0.07 - 0.08;
        float horizonLine = sstep(trees - 0.045, trees + 0.045, R.y);
        float mirror = saturate(surf.y * 1.1);
        if (rayReflect)
        {
            mirror = 0;
        }
        ao = o.skyOpen * (o.lamps * 0.75 + 1) * lerp(1.0, lerp(0.36, 1.15, horizonLine), mirror) * occluded;
    }

    // ---- three's PhysicalLightingModel (clearcoat, no sheen), lit by the sun, the hemisphere and the sky
    float3 dxy = max(abs(ddx(Nw)), abs(ddy(Nw)));
    float geometryRoughness = max(max(dxy.x, dxy.y), dxy.z);
    float r = min(max(roughness, 0.0525) + geometryRoughness, 1.0);
    float ccR = min(max(coatRough, 0.0525) + geometryRoughness, 1.0);
    float3 n = Nw;
    GL_SET_GUIDES(albedo, metal, n, r);
    float dotNV = saturate(dot(n, V));
    float3 specularColor = min(0.04, 1.0) * specIntensity;
    float3 specularBlended = lerp(specularColor, albedo, metal);
    float specularF90 = lerp(specIntensity, 1.0, metal);
    float3 diffuseContribution = albedo * (1 - metal);
    float2 dfg = DFG(r, dotNV);
    float Ess = dfg.x + dfg.y;
    float3 msComp = specularBlended * (1 / Ess - 1) + 1;
    float Ems = 1 - Ess;
    // dielectric and metallic scattering (computeMultiscattering)
    float3 FssEssD = specularColor * dfg.x + specularF90 * dfg.y;
    float3 FavgD = specularColor + (1 - specularColor) * 0.047619;
    float3 singleD = FssEssD;
    float3 multiD = FssEssD * FavgD / (1 - Ems * FavgD) * Ems;
    float3 FssEssM = albedo * dfg.x + specularF90 * dfg.y;
    float3 FavgM = albedo + (1 - albedo) * 0.047619;
    float3 singleM = FssEssM;
    float3 multiM = FssEssM * FavgM / (1 - Ems * FavgM) * Ems;
    float3 single_ = lerp(singleD, singleM, metal);
    float3 multi = lerp(multiD, multiM, metal);

    // the sun, through its shadow cascades (and a tunnel's own darkness)
    float3 L = g.lightDir.xyz;
    float3 lightColor = g.sunColor.rgb * g.sunColor.w * horizonVisibility(o.horizon) * o.skyOpen * sunShadow(i.world, i.position.xy);
    float dotNL = saturate(dot(n, L));
    float3 irradiance = dotNL * lightColor;
    float3 F = F_Schlick(specularColor, specularF90, saturate(dot(V, normalize(L + V))));
    float3 directDiffuse = irradiance * diffuseContribution / PI * (1 - F);
    float3 directSpecular = irradiance * BRDF_GGX_F90(L, V, n, specularBlended, specularF90, r) * msComp;
    float3 ccDirect = saturate(dot(n, L)) * lightColor * BRDF_GGX_F90(L, V, n, 0.04, 1.0, ccR);
    // the engine's own headlight after dusk (no shadow, nor the tunnel's darkness: it is a lamp)
    if (g.headPos.w > 0)
    {
        float3 Lh;
        float3 headColor = headlightAt(i.world, Lh);
        float3 headIrradiance = saturate(dot(n, Lh)) * headColor;
        float3 Fh = F_Schlick(specularColor, specularF90, saturate(dot(V, normalize(Lh + V))));
        directDiffuse += headIrradiance * diffuseContribution / PI * (1 - Fh);
        directSpecular += headIrradiance * BRDF_GGX_F90(Lh, V, n, specularBlended, specularF90, r) * msComp;
        ccDirect += headIrradiance * BRDF_GGX_F90(Lh, V, n, 0.04, 1.0, ccR);
    }

    // the hemisphere light and the environment
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 indirectDiffuse = hemi * diffuseContribution / PI * (1 - (singleD + multiD));
    float3 cosineIrradiance = envRadiance(n) * g.bounce.w;
    float3 R = reflect(-V, n);
    float3 radiance = envSpecular(R, r) * g.bounce.w;
    // (-rtx: the ray from the clearcoat's lobe where there's a coat, else from the paint's)
    float3 traced = 0;
    bool coatRay = coat > 0.5;
#if GL_RTX_SHADOWS
    if (rayReflect)
    {
        traced = rtxReflect(i.world + n * 0.02, V, n, coatRay ? ccR : r, i.position.xy, 0.02);
        // (the portable path: ReBLUR keys its specular on the roughness guide, so it's the lobe the ray sampled)
        if (coatRay && gl_sunPass == 1)
        {
            gl_guideNormal.w = saturate(ccR);
        }
        if (!coatRay)
        {
            radiance = traced;
        }
    }
#endif
    float3 indirectSpecular = radiance * single_ + multi * cosineIrradiance;
    indirectDiffuse += diffuseContribution * (1 - (singleD + multiD)) * cosineIrradiance;
    float2 dfgC = DFG(ccR, dotNV);
    float3 ccIndirect = envSpecular(R, ccR) * g.bounce.w * (0.04 * dfgC.x + dfgC.y);
    if (rayReflect && coatRay)
    {
        ccIndirect = traced * (0.04 * dfgC.x + dfgC.y);
    }

#if GL_RTX_SHADOWS
    // -rtx with the lighting on: the sky's share by a ray, and the light it brings back
    indirectDiffuse = rtxAmbient(indirectDiffuse, diffuseContribution * (1 - (singleD + multiD)), i.world, n, i.position.xy, 0.0);
#endif

    // ambient occlusion
    float aoExp = exp2(-(1.0 + 16.0 * r));
    float aoSpecular = saturate(ao - (1 - pow(dotNV + ao, aoExp)));
    indirectDiffuse *= ao;
    indirectSpecular *= aoSpecular;
    ccIndirect *= ao;

    float3 outgoing = directDiffuse + indirectDiffuse + directSpecular + indirectSpecular;
    float Fcc = F_Schlick(0.04, 1.0, dotNV).x;
    // (three adds the emissive after the clearcoat's finish)
    outgoing = outgoing * (1 - coat * Fcc) + (ccDirect + ccIndirect) * coat + emissive;

    float3 color = applyFog(max(outgoing, 0), i.world);
    // Nothing smaller than a pixel may flare: held under the level at which it would bloom.
    float cap = lerp(lerp(40.0, 1.15, sstep(0.07, 0.19, busy)), 0.6, sstep(0.19, 0.7, busy));
    float level = max(luminance(color), 1e-4);
    return float4(color * min(1.0, cap / level), 1);
}

// ---------------------------------------------------------------------------------------------
// Coach windows seen from outside (materials.js's mappedGlass): each pane ray-traces an imaginary
// saloon behind it, its armchairs, tables, lamps and travellers, under the reflection of the country.


struct GlassVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float4 gl : GL;           // window centre z, kind (0 saloon, 1 vestibule, 2 oval light), window id
};

void glass_vs(GlassVertex i, out PaintVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeVertex(i.position, i.normal);
    o.surf = i.gl;
}

float safeDir(float v) { return abs(v) < 1e-4 ? 1e-4 : v; }
float bayOffset(float z) { return z - floor(z / 2.1 + 0.5) * 2.1; }

// The armchairs seen side on: their silhouettes repeat bay by bay in two upright planes.
float chairProfile(float3 P, float3 D, float Dx, float side, float plane, out float3 colour)
{
    float tp = (plane * side - P.x) / Dx;
    float3 h = P + D * tp;
    float a = abs(bayOffset(h.z));
    float arm = sstep(0.475, 0.56, a) * 0.1 + 1.84;
    float back = pow(sstep(0.75, 0.99, a), 0.6) * 0.46 + 1.93;
    float top = max(arm, back * step(0.752, a));
    bool inside = a > 0.475 && a < 1.052 && h.y < top && h.y > 1.3 && tp > 0 && abs(h.z) < 7.45;
    float under = top - h.y;
    bool piping = under < 0.017 || (abs(h.y - 1.9) < 0.007 && a < 0.8);
    bool lace = a > 0.955 && under < 0.15;
    float stuffed = (sstep(0.0, 0.09, under) * 0.4 + 0.68) * (sstep(1.4, 2.35, h.y) * 0.55 + 0.55);
    float3 body = h.y < 1.42 ? float3(0.05, 0.016, 0.008) : float3(0.25, 0.012, 0.028) * stuffed;
    colour = lace ? float3(0.74, 0.68, 0.54) : (piping ? float3(0.4, 0.22, 0.045) : body);
    return inside ? tp : 40.0;
}

float chairAt(float3 P, float3 D, float Dz, float zp)
{
    float t = (zp - P.z) / Dz;
    float3 h = P + D * t;
    float ax = abs(h.x);
    float top = cos((ax - 0.86) * 4.6) * 0.1 + 2.31;
    bool inside = ax > 0.5 && ax < 1.23 && h.y < top && t > 0 && abs(zp) < 7.4;
    return inside ? t : 40.0;
}

// A table lamp: pleated shade, brass stem and the pool of light round it.
void tableLamp(inout float3 o, float3 P, float3 D, float Dx, float side, float t, float x, float zAt, float lampLight, float3 light)
{
    float tl = (x * side - P.x) / Dx;
    float3 h = P + D * tl;
    float dz = h.z - zAt, dy = h.y - 2.32;
    float seen = step(0, tl) * step(tl, t + 0.02);
    float half_ = lerp(0.112, 0.054, saturate((dy + 0.07) / 0.14));
    float shadeMask = sstep(0.006, -0.006, abs(dz) - half_) * sstep(0.006, -0.006, abs(dy) - 0.07) * seen;
    float stem = max(step(abs(dz), 0.011) * step(dy, -0.07) * step(-0.31, dy),
        step(abs(dz), 0.07) * step(dy, -0.29) * step(-0.318, dy)) * seen;
    float pleat = sin(dz / half_ * 17) * 0.09 + 1;
    float3 silk = float3(1.0, 0.62, 0.27) * (lampLight * 1.45 + 0.13) * pleat * (1.18 - dy * 3.2);
    float halo = exp(length(float2(dz, dy + 0.05)) * -9) * seen * lampLight * 0.24;
    o = lerp(o, float3(0.5, 0.3, 0.09) * (light * 1.4 + 0.05), stem);
    o += WARM * halo;
    o = lerp(o, silk, shadeMask);
}

float4 glass_ps(PaintVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject ob = loadObject(draw.object);
    float lamps = ob.lamps, skyOpen = ob.skyOpen, coachSeed = ob.extra.x;
    float4 info = i.surf;
    float3x3 R3 = (float3x3)ob.world;
    float3 T = float3(ob.world._m03, ob.world._m13, ob.world._m23);
    float3 localCam = mul(transpose(R3), g.cameraPos.xyz - T);
    float3 P = i.local;
    float3 D = normalize(P - localCam);
    float side = sign(P.x);
    float Dx = safeDir(D.x), Dy = safeDir(D.y), Dz = safeDir(D.z);
    float winZ = info.x, kind = info.y;

    float tf = (side * -1.31 - P.x) / Dx;
    float tFar = tf > 0 ? tf : 40.0;
    float tFloor = Dy < 0 ? (1.28 - P.y) / Dy : 40.0;
    float tCeil = Dy > 0 ? (3.6 - P.y) / Dy : 40.0;
    // Pairs of high-backed armchairs stand between the bays.
    float first = floor((P.z - 1.05) / 2.1) * 2.1 + 1.05;
    float zNext = Dz > 0 ? first + 2.1 : first;
    float tChair = min(chairAt(P, D, Dz, zNext), chairAt(P, D, Dz, zNext + sign(Dz) * 2.1));
    float te = (sign(Dz) * 7.55 - P.z) / Dz;
    float tEnd = te > 0 ? te : 40.0;
    float3 nearColour, farColourSide;
    float nearT = chairProfile(P, D, Dx, side, 1.19, nearColour);
    float farT = chairProfile(P, D, Dx, side, -0.52, farColourSide);
    float tSolid = min(nearT, farT);

    float t = min(min(min(tFar, tFloor), min(min(tCeil, tEnd), tChair)), tSolid);
    float3 H = P + D * t;

    // The window id is rounded first: the hash would magnify interpolation noise into speckles.
    float rnd = frac(sin(floor(info.z + 0.5) * 12.9898 + coachSeed * 78.233) * 43758.5453);
    float rnd2 = frac(rnd * 61.7);
    float dim = rnd < 0.15 ? 0.42 : rnd2 * 0.4 + 0.88;
    float lampLight = lamps * dim;
    // By day a saloon is far darker than the country outside, so the panes read mostly as glass.
    float3 day = (g.mid.rgb * 0.5 + g.horizonSun.rgb * 0.28 + g.horizonAway.rgb * 0.28) * 0.27 * skyOpen;
    float heightFall = sstep(1.4, 3.4, H.y) * 0.7 + 0.45;
    float3 lampAway = float3(abs(H.x) - 1.14, H.y - 2.36, bayOffset(H.z));
    float pool = 1 / (dot(lampAway, lampAway) * 2.4 + 0.62);
    float3 light = day * (sstep(1.35, 2.7, H.y) * 0.55 + 0.55)
        + float3(1.0, 0.78, 0.45) * lampLight * heightFall * (pool * 0.78 + 0.74);

    // far wall with its own windows onto the other side of the line
    float zr = bayOffset(H.z);
    bool farPane = H.y > 2.06 && H.y < 2.96 && abs(zr) < 0.73 && abs(H.z) < 7.1;
    float across = abs(zr) - 1.05;
    bool inlaid = H.y > 2.04 && H.y < 2.8 && abs(across) < 0.125;
    // the inlay atlas's pillar panel (rect inset by a pixel, as textures.js's rects are)
    float3 marquetry = t_inlay.SampleLevel(s_clamp, float2(lerp(1.0 / 1024, 255.0 / 1024, saturate(across * sign(zr) / 0.25 + 0.5)),
        lerp(767.0 / 1024, 1.0 / 1024, saturate((H.y - 2.04) / 0.76))), 1.5).rgb;
    float3 grainHere = t_wood.SampleLevel(s_wrap, float2(H.z / 1.25, -H.y / 1.25), 1.5).rgb;
    bool picture = (H.y > 2.82 && H.y < 2.835) || H.y > 3.3;
    float3 farWall = (picture ? float3(0.42, 0.24, 0.06) : (inlaid ? marquetry : grainHere * 1.25)) * light;
    float ridge = N(float2(H.z * 0.011 + D.z * 0.4, 0.43)).r * 0.07 - 0.012;
    float3 skyBeyond = lerp(lerp(g.horizonAway.rgb, g.horizonSun.rgb, step(0, -side)), g.mid.rgb, sstep(0.0, 0.32, D.y));
    float3 landBeyond = lerp(g.fogAway.rgb * 0.34, g.groundBounce.rgb * 0.75, sstep(-0.02, -0.2, D.y));
    float3 beyond = lerp(landBeyond, skyBeyond, sstep(ridge - 0.006, ridge + 0.006, D.y)) * skyOpen * 0.52;
    bool drapeFar = abs(zr) > sstep(2.1, 2.9, H.y) * -0.1 + 0.66;
    bool pelmetFar = H.y > 2.88;
    float3 farDressed = pelmetFar ? float3(0.2, 0.008, 0.022) * light : (drapeFar ? float3(0.34, 0.17, 0.03) * light : beyond);
    float ghost = sstep(0.13, 0.02, length(float2((abs(zr) - 0.34) * 1.1, H.y - 2.34)))
        + sstep(0.016, 0.0, abs(H.y - 2.83)) * 0.5;
    float3 farColour = farPane ? farDressed + WARM * ghost * lampLight * 0.08 : farWall;
    bool antimacassar = H.y > 2.14 && abs(abs(H.x) - 0.86) < 0.17;
    float chairEdge = cos((abs(H.x) - 0.86) * 4.6) * 0.1 + 2.31 - H.y;
    bool piping = chairEdge < 0.022 || abs(abs(abs(H.x) - 0.86) - 0.29) < 0.009;
    float tuft = sin(H.x * 52 + H.y * 40) * sin(H.x * 52 - H.y * 40) * 0.16 + 0.94;
    float3 velvet = piping ? float3(0.38, 0.2, 0.04) : float3(0.23, 0.011, 0.026) * tuft * (sstep(1.4, 2.3, H.y) * 0.6 + 0.5);
    float3 chairColour = (antimacassar ? float3(0.74, 0.68, 0.54) : velvet) * light;

    float3 o = farColour;
    o = tEnd <= t ? float3(0.17, 0.05, 0.02) * light : o;
    o = tChair <= t ? chairColour : o;
    o = farT <= t ? farColourSide * light : o;
    o = nearT <= t ? nearColour * light * 1.12 : o;
    o = tFloor <= t ? float3(0.06, 0.014, 0.012) * light : o;
    float domeZ = floor((H.z - 1.05) / 2.1 + 0.5) * 2.1 + 1.05;
    float dome = sstep(0.24, 0.08, length(float2(H.x, H.z - domeZ)));
    float3 ceiling = float3(0.78, 0.64, 0.45) * light * 1.55 + WARM * dome * (lampLight * 2.6 + 0.1);
    o = tCeil <= t ? ceiling : o;

    float3 sunLocal = normalize(mul(transpose(R3), g.sunDir.xyz));
    float toWall = (side * 1.37 - H.x) / safeDir(sunLocal.x);
    float3 entry = H + sunLocal * toWall;
    float entryZ = bayOffset(entry.z);
    float sunIn = sstep(0.02, 0.1, sunLocal.x * side) * step(0, toWall)
        * sstep(2.05, 2.08, entry.y) * sstep(2.97, 2.94, entry.y)
        * sstep(0.74, 0.71, abs(entryZ)) * step(abs(entry.z), 7.1);
    bool outlook = tFar <= t && farPane;
    float hv = horizonVisibility(ob.horizon);
    float3 sunPower = g.sunColor.rgb * g.sunColor.w * g.lightDir.w * hv * skyOpen;
    o *= sunPower * sunIn * (outlook ? 0.0 : 0.12) + 1;

    // tables laid with white cloths
    float tTable = (2.0 - P.y) / Dy;
    float3 onTable = P + D * tTable;
    float tableMask = step(0, tTable) * step(tTable, t) * step(abs(onTable.z - winZ), 0.29)
        * step(0.5, abs(onTable.x)) * step(abs(onTable.x), 1.31) * step(Dy, 0);
    o = lerp(o, float3(0.82, 0.76, 0.62) * (light * 1.55 + sunPower * max(sunLocal.y, 0) * 0.1), tableMask);
    // the cloth hanging over the aisle end
    float tApron = (side * 0.5 - P.x) / Dx;
    float3 apron = P + D * tApron;
    float apronMask = step(0, tApron) * step(tApron, t) * step(abs(apron.z - winZ), 0.29) * step(1.82, apron.y) * step(apron.y, 2.0);
    o = lerp(o, float3(0.8, 0.74, 0.6) * light, apronMask);
    float tFarCloth = (side * -0.5 - P.x) / Dx;
    float3 farCloth = P + D * tFarCloth;
    float farClothMask = step(0, tFarCloth) * step(tFarCloth, t + 0.01) * step(abs(bayOffset(farCloth.z)), 0.29)
        * step(1.8, farCloth.y) * step(farCloth.y, 2.01) * step(abs(farCloth.z), 6.6);
    o = lerp(o, float3(0.78, 0.72, 0.58) * light, farClothMask);

    tableLamp(o, P, D, Dx, side, t, -1.14, winZ, lampLight, light);
    tableLamp(o, P, D, Dx, side, t, 1.14, winZ + sign(Dz) * 2.1, lampLight, light);
    tableLamp(o, P, D, Dx, side, t, 1.14, winZ, lampLight, light);

    // a few travellers, seated with their backs to the partitions
    float seatZ = winZ + (rnd2 > 0.5 ? 0.62 : -0.62);
    float ts = (seatZ - P.z) / Dz;
    float3 hs = P + D * ts;
    float sx = abs(hs.x) - 0.84;
    float head = length(float2(sx / 0.085, (hs.y - 2.33) / 0.108));
    float bodyR = length(float2(sx / 0.21, (hs.y - 1.98) / 0.25));
    float person = max(sstep(1.06, 0.94, head), sstep(1.06, 0.94, bodyR))
        * step(0, ts) * step(ts, t) * step(0.62, rnd) * step(0, hs.x * side);
    float face = sstep(1.06, 0.94, head);
    float hair = step(2.375, hs.y) * face;
    float3 skin = float3(0.34, 0.17, 0.095) * (sstep(-0.06, 0.07, sx) * 0.5 + 0.6);
    float3 coat = lerp(float3(0.028, 0.03, 0.045), float3(0.075, 0.045, 0.022), step(0.8, rnd));
    float collar = step(abs(sx), lerp(0.0, 0.045, saturate((hs.y - 2.08) / 0.14))) * step(hs.y, 2.22);
    float3 figure = lerp(lerp(lerp(coat, float3(0.5, 0.46, 0.36), collar), skin, face), float3(0.045, 0.022, 0.01), hair);
    o = lerp(o, figure * (light * 0.95 + 0.02), person);

    // the brass luggage rack along each side
    float tRack = (3.1 - P.y) / Dy;
    float3 rack = P + D * tRack;
    float bars = sstep(0.55, 0.9, abs(frac(rack.z / 0.115) - 0.5) * 2);
    float rails = step(abs(abs(rack.x) - 1.045), 0.016) + step(abs(abs(rack.x) - 1.17), 0.012);
    float rackMask = saturate(rails + bars * 0.75) * step(0, tRack) * step(tRack, t)
        * step(1.03, abs(rack.x)) * step(abs(rack.x), 1.31) * step(abs(rack.z), 7.45);
    o = lerp(o, float3(0.5, 0.3, 0.07) * (light * 0.9 + 0.02), rackMask);

    // curtains tied back just inside the pane
    float tc = (side * 1.285 - P.x) / Dx;
    float3 hc = P + D * tc;
    float cz = hc.z - winZ;
    float drop = hc.y > 2.34 ? lerp(0.065, 0.27, sstep(2.34, 2.96, hc.y)) : lerp(0.065, 0.16, sstep(2.34, 2.04, hc.y));
    float pelmet = step(abs(sin((cz + 0.81) * 5.82)) * -0.06 + 2.975, hc.y);
    float inCar = step(0, tc) * step(2.0, hc.y) * step(abs(cz), 0.83);
    float cloth = step(0.755 - drop, abs(cz)) * inCar;
    float swag = pelmet * inCar;
    float folds = sin(cz * 88 + hc.y * 4) * 0.28 + 0.76;
    float3 curtain = float3(0.45, 0.29, 0.095) * folds * (day * 1.5 + WARM * lampLight * 0.8);
    o = lerp(o, curtain, cloth);
    o = lerp(o, float3(0.24, 0.009, 0.024) * (day * 1.2 + WARM * lampLight * 0.8) * folds, swag);

    // After dark every saloon pane glows a pale warm yellow: some behind part-drawn blinds, some dimmer.
    float lit = sstep(0.3, 0.95, lamps);
    float wz = P.z - winZ;
    float blindEdge = lerp(3.05, 2.62, step(0.64, rnd2) * ((rnd2 - 0.64) * 2.2 + 0.2));
    float blind = sstep(-0.006, 0.006, P.y - blindEdge);
    float high = sstep(2.02, 2.95, P.y);
    float3 paneGlow = float3(1.0, 0.76, 0.4) * (dim * dim) * (high * 0.24 + 0.3) * lerp(1.0, float3(1.2, 1.02, 0.76), blind);
    // sash rail, centre bar and blind lath stay dark against the light
    float sashBars = max(max(sstep(0.019, 0.012, abs(wz)), sstep(0.017, 0.01, abs(P.y - 2.735))),
        sstep(0.014, 0.008, abs(P.y - blindEdge)));
    o = lerp(o, o * 0.8 + paneGlow, lit);
    o *= 1 - sashBars * (lit * 0.45 + 0.4);

    // vestibule droplights
    float3 vestibule = lerp(float3(0.2, 0.062, 0.026), float3(0.34, 0.15, 0.05), step(abs(wz), 0.1)) * light
        + WARM * lampLight * sstep(2.5, 2.96, P.y) * 0.3;
    // The oval lights: etched glass in leaded cames, an inner oval and a cross, brighter toward the top.
    float2 ov = float2(wz / 0.215, (P.y - 2.56) / 0.31);
    float radius = length(ov);
    float inner = sstep(0.66, 0.62, radius);
    float frost = N(P.zy * 2.7).b * 0.5 + 0.75;
    float petals = abs(sin(atan2(ov.x, ov.y) * 4)) * 0.62;
    float etch = sstep(0.05, 0.0, abs(radius - petals)) * inner * 0.55;
    float came = max(max(sstep(0.052, 0.026, abs(radius - 0.64)), sstep(0.012, 0.006, abs(wz)) * (1 - inner)),
        sstep(0.012, 0.006, abs(P.y - 2.56)) * (1 - inner));
    float3 pane = (day * (sstep(-1.0, 1.0, ov.y) * 0.34 + 0.07) + WARM * lampLight * (0.34 - radius * 0.1))
        * (frost * lerp(0.8, 1.12, inner)) + (day + WARM * lampLight * 0.4) * etch * 0.3;
    float3 frosted = lerp(pane, float3(0.36, 0.25, 0.1) * (day * 0.75 + 0.012), came);
    o = kind > 1.5 ? frosted : (kind > 0.5 ? vestibule + paneGlow * lit * high * 0.6 : o);

    // reflection on top, with the slight ripple of old glass
    float2 wob = N(float2(P.z * 0.31 + coachSeed, P.y * 0.47)).rg - 0.5;
    float3 Nw = normalize(mul(R3, float3(side, wob.y * 0.035, wob.x * 0.05)));
    float3 V = normalize(i.world - g.cameraPos.xyz);
    float3 R = reflect(V, Nw);
    float facing = saturate(abs(dot(V, Nw)));
    // Seen almost edge on, a lit window still has to read as lit, so the mirroring gives way at dusk.
    float F = min(pow(1 - facing, 3.4) * 0.86 + (1 - lamps * 0.65) * 0.17, lerp(1.0, 0.28, lit))
        + step(1.5, kind) * (1 - lit) * 0.07;
    float3 refl = outsideReflection(R) * skyOpen;
#if GL_RTX_SHADOWS
    // -rtx with the reflections on: the scene by a ray (old glass: nearly a mirror), off the face toward the eye
    if (rsh.rtx.w > 0.5)
    {
        float3 Nf = dot(Nw, V) > 0 ? -Nw : Nw;
        refl = rtxReflect(i.world + Nf * 0.01, -V, Nf, 0.03, i.position.xy, 0.01) * skyOpen;  // (the bore isn't in the TLAS: dark under cover, as the raster)
    }
#endif
    float3 glint = pow(max(dot(R, g.sunDir.xyz), 0), 700) * g.sunColor.rgb * g.lightDir.w * 9 * hv * skyOpen;
    float3 colour = o * (1 - F) + refl * F + glint;
    return float4(applyFog(colour, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Lamp lenses (materials.js's lens: MeshBasicNodeMaterial)

struct LensVertex
{
    float3 position : POSITION;
    float3 normal : NORMAL;
    float3 color : COLOR;
};

void lens_vs(LensVertex i, out PaintVaryings o GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    o = placeVertex(i.position, i.normal);
    o.color = i.color;
}

float4 lens_ps(PaintVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float3 n = normalize(i.normal);
    float3 V = normalize(i.world - g.cameraPos.xyz);
    float nv = saturate(abs(dot(V, n)));
    float3 glass = outsideReflection(reflect(V, n)) * (pow(1 - nv, 3) * 0.75 + 0.1) * o.skyOpen;
#if GL_RTX_SHADOWS
    // -rtx with the reflections on: the scene by a ray
    if (rsh.rtx.w > 0.5)
    {
        float3 nf = dot(n, V) > 0 ? -n : n;
        glass = rtxReflect(i.world + nf * 0.01, -V, nf, 0.05, i.position.xy, 0.01) * (pow(1 - nv, 3) * 0.75 + 0.1) * o.skyOpen;
    }
#endif
    float3 color = i.color * (o.lamps * 0.999 + 0.001) + glass * (1 - o.lamps * 0.85);
    return float4(applyFog(color, i.world), 1);
}

// ---------------------------------------------------------------------------------------------
// Lamp halos: additive sprites facing the camera (materials.js's haloMaterial)

struct HaloVaryings
{
    float4 position : SV_Position;
    float2 uv : TEXCOORD;
    float clip : SV_ClipDistance0;
};

void halo_vs(uint id : SV_VertexID, out HaloVaryings v GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float2 corner = float2((id == 1 || id == 2 || id == 4) ? 1.0 : 0.0, (id == 2 || id == 4 || id == 5) ? 1.0 : 0.0);
    // the sprite's centre is the object's translation; its size is in haloColour.w
    float3 centre = float3(o.world._m03, o.world._m13, o.world._m23);
    float3 right = normalize(g.cameraRight.xyz);
    float3 up = normalize(g.cameraUp.xyz);
    float3 wp = centre + (right * (corner.x - 0.5) + up * (corner.y - 0.5)) * o.haloColour.w;
    v.position = mul(g.worldToClip, float4(wp, 1));
    v.uv = corner;
    v.clip = mirrorClip(wp);
}

float4 halo_ps(HaloVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float r = length(i.uv - 0.5) * 2;
    float f = max(exp(r * r * -26) + exp(r * r * -5.5) * 0.16 - 0.0007, 0);
    return float4(o.haloColour.rgb * f * o.halo, 1);
}

// ---------------------------------------------------------------------------------------------
// The contact shadow under the train (ground.js): a ribbon along the line that multiplies what is there.

// The ribbon's cross-section, [metres off the centre line, height from the rail head].
static const float2 CONTACT_SECTION[22] = {
    float2(-2.9, -0.69), float2(-2.74, -0.625), float2(-2.45, -0.5), float2(-2.24, -0.385), float2(-2.02, -0.262), float2(-1.82, -0.176),
    float2(-1.55, -0.15), float2(-1.36, -0.128), float2(-1.24, -0.136), float2(-0.76, -0.136), float2(-0.3, -0.146), float2(0.3, -0.146),
    float2(0.76, -0.136), float2(1.24, -0.136), float2(1.36, -0.128), float2(1.55, -0.15), float2(1.82, -0.176), float2(2.02, -0.262),
    float2(2.24, -0.385), float2(2.45, -0.5), float2(2.74, -0.625), float2(2.9, -0.69),
};
#define CONTACT_COLS 22
#define CONTACT_STEP 0.8
#define CONTACT_LEAD 3.5
#define RAIL_CENTRE_X 0.7525

struct ContactVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float2 along : ALONG;
    float clip : SV_ClipDistance0;
};

// draw.mode: the first row's slot; the object's extra: (front arc length from the first row, span)
void contact_vs(uint id : SV_VertexID, out ContactVaryings v GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    uint quad = id / 6, corner = id % 6;
    uint j = quad / (CONTACT_COLS - 1), i = quad % (CONTACT_COLS - 1);
    // (a, c, b), (b, c, d) with a = (j, i), b = (j, i + 1), c = (j + 1, i), d = (j + 1, i + 1)
    uint dj = (corner == 1 || corner == 4 || corner == 5) ? 1 : 0;
    uint di = (corner == 2 || corner == 3 || corner == 5) ? 1 : 0;
    uint row = j + dj, col = i + di;
    float4 a = t_rows[row * 2];
    float4 b = t_rows[row * 2 + 1];
    float2 s = CONTACT_SECTION[col];
    float3 wp = float3(a.x + a.w * s.x, a.y + s.y, a.z + b.x * s.x);
    v.position = mul(g.worldToClip, float4(wp, 1));
    v.world = wp;
    v.along = float2(row * CONTACT_STEP, s.x);
    v.clip = mirrorClip(wp);
}

float4 contact_ps(ContactVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float frontAt = o.extra.x, span = o.extra.y;
    float u = frontAt - i.along.x;    // metres behind the front buffer
    float4 baked = t_contact.SampleLevel(s_clamp, float2((u + CONTACT_LEAD) / span, 0.5), 0);
    float side = abs(i.along.y);
    float distance = length(i.world - g.cameraPos.xyz);
    float away = sstep(11, 38, distance);
    float spread = sstep(2.88, lerp(1.12, 1.58, away), side);
    float body = baked.r * (spread * spread * 0.4 + spread * 0.6);
    float off = (side - (RAIL_CENTRE_X + 0.05)) / 0.34;
    float wheel = baked.g * exp(-off * off);
    float grain = N(i.world.xz * 0.25).b * 0.34 + 0.83;
    float reach = sstep(520, 200, distance);
    float dark = clamp((body * lerp(0.69, 0.86, away) + wheel * lerp(0.46, 0.56, away)) * grain, 0, 0.89) * reach;
    return float4(lerp(1.0, float3(0.09, 0.098, 0.122), dark), 1);
}

// -rtx's portable path: the same multiplier on the signals (golden_line_guides.hlsli's SplitTargets' targets 3, 5 and
// 6: the sun's direct light, the lighting and the reflection rays' light), which the composite adds back, so the
// contact shadow darkens them as it does the rest.
struct ContactSplit
{
    float4 color : SV_Target0;
    float4 direct : SV_Target3;
    float4 diffuse : SV_Target5;
    float4 specular : SV_Target6;
};

ContactSplit contact_rtxp_ps(ContactVaryings i)
{
    ContactSplit o;
    o.color = contact_ps(i);
    o.direct = o.color;
    o.diffuse = o.color;
    o.specular = o.color;
    return o;
}

// ---------------------------------------------------------------------------------------------
// Window light on the ballast after dark (spill.js): one additive sheet per coach.

static const float2 SPILL_SHOULDER[9] = {
    float2(1.38, -0.195), float2(1.6, -0.228), float2(1.82, -0.262), float2(2.03, -0.381), float2(2.24, -0.5),
    float2(2.49, -0.621), float2(2.74, -0.742), float2(3.0, -0.807), float2(3.25, -0.87),
};
#define SPILL_SEGMENTS 48
#define SPILL_HALF 9.6

struct SpillVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 local : LOCAL;
    float clip : SV_ClipDistance0;
};

void spill_vs(uint id : SV_VertexID, out SpillVaryings v GL_VIEW_PARAM)
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    uint perSide = SPILL_SEGMENTS * 8 * 6;
    float s = id < perSide ? 1.0 : -1.0;
    uint k = id % perSide;
    uint quad = k / 6, corner = k % 6;
    uint j = quad / 8, i = quad % 8;
    uint dj = (corner == 1 || corner == 4 || corner == 5) ? 1 : 0;
    uint di = (corner == 2 || corner == 3 || corner == 5) ? 1 : 0;
    float2 sh = SPILL_SHOULDER[i + di];
    float lift = 0.05 + 0.068 * saturate((sh.x - 1.65) / 0.4);
    float z = -SPILL_HALF + (2 * SPILL_HALF * (j + dj)) / SPILL_SEGMENTS;
    float3 p = float3(s * sh.x, sh.y + lift, z);
    float3 wp = mul(o.world, float4(p, 1));
    v.position = mul(g.worldToClip, float4(wp, 1));
    v.world = wp;
    v.local = p;
    v.clip = mirrorClip(wp);
}

float4 spill_ps(SpillVaryings i GL_VIEW_PARAM) : SV_Target
{
    GL_VIEW_BEGIN
    TrainObject o = loadObject(draw.object);
    float3 P = i.local;
    float d = abs(P.x);
    float zr = abs(P.z - floor(P.z / 2.1 + 0.5) * 2.1);
    float spread = (d - 1.38) * 0.24 + 0.42;
    float band = sstep(spread + 0.42, spread - 0.32, zr);
    float saloon = sstep(8.4, 6.9, abs(P.z));
    float reach = sstep(1.38, 1.78, d) * exp((d - 1.78) * -2.1) * sstep(2.9, 2.2, d);
    float grain = N(i.world.xz * 0.25).b * 0.7 + 0.65;
    float amount = saloon * (band * 0.62 + 0.26) * reach * grain * o.halo;
    return float4(float3(1.0, 0.6, 0.27) * amount * 0.046, 1);
}

// -rtx: the entries that write DLSS Ray Reconstruction's guides too (golden_line_guides.hlsli)
#if GL_RTX
GL_RTX_ENTRIES(paint, PaintVaryings)
GL_RTXP_ENTRIES(paint, PaintVaryings)
// (the panes and the lenses write no guides: their colour alone, with the rays)
GL_RTX_COLOR_ENTRY(glass, PaintVaryings)
GL_RTX_COLOR_ENTRY(lens, PaintVaryings)
#endif
