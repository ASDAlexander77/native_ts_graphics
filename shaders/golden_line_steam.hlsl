// The Golden Line's steam: a port of golden-line's src/effects/smoke-material.js and ground-shadow.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// steam_vs/steam_ps: one instanced draw for every puff of steam, sorted back to front on the CPU. The
// cards are shaded as one body: the broad light comes from where each puff sits across the tube of the
// plume, and the six-way lightmaps (golden_line_puffs.hlsl's atlas) add only their fine creases. What only
// the whole plume can know (how much steam lies along a sight line) comes from the low-resolution field,
// so the bright forward scatter hugs the outer silhouette and the thick heart goes dark against the sun.
// World-space 3D noise tears the cards apart as they age; they are softened against the scene depth,
// faded near the camera and hazed with the same aerial perspective as the land behind them.
//
// shadow_vs/shadow_ps: the plume's soft shadow on the land. A box around the ground it can fall on is
// drawn just before the steam (its far faces only); each of its pixels rebuilds the surface behind it
// from the scene depth, looks it up in the plume's map toward the sun and multiplies the finished colour
// down toward the cool light of open shade.

#include "golden_line_common.hlsli"

struct SteamConstants
{
    float4 camRight;         // xyz (unit)
    float4 camUp;            // xyz (unit)
    float4 sun;              // direct radiance on a fully lit face
    float4 rim;              // forward scatter through the thin silhouette
    float4 core;             // multiplier for the thick heart seen against the sun
    float4 belly;            // multiplier for the underside
    float4 portal;           // daylight from a tunnel mouth ahead, through thin edges
    float4 ahead;            // which way that mouth lies
    float4 sky;              // fill from above
    float4 side;             // fill from the horizon
    float4 ground;           // bounce from the land below
    float4 glow;             // the firebox's glow
    float4 sunScreen;        // where the sun is on screen (uv), the aspect; w: heft (the big chase-view plume)
    float4 drift;            // noise offsets in tiles, the 16 m volume; w: the depth's a (dist = b / (depth + a))
    float4 driftBroad;       // and the 32 m one that tears the trail; w: the depth's b
    float4 viewport;         // 1 / width, 1 / height
    // the ground shadow
    float4 ref;              // origin of the map (render coordinates)
    float4 e1;
    float4 e2;
    float4 win;              // umin, vmin, 1 / cell, strength
    float4 tint;             // what is left of the light in the plume's shade; w: near (nothing within reach is touched)
    float4 boxCentre;
    float4 boxSize;
};

cbuffer c_Steam : register(b1)
{
    SteamConstants sc;
};

StructuredBuffer<float4> t_puffs : register(t3);     // per puff: pos, sprite, light, shape, macro
Texture3D<float4> t_air : register(t4);              // noise3d.js's volume
Texture2D<float4> t_atlasA : register(t5);
Texture2D<float4> t_atlasB : register(t6);
Texture2D<float4> t_field : register(t7);
#if MSAA
// a multisampled scene: what each sample of a pixel holds (three's viewport depth copy of its 4x pass)
Texture2DMS<float> t_depth : register(t8);
#else
Texture2D<float> t_depth : register(t8);
#endif
Texture2D<float4> t_cover : register(t9);
SamplerState s_air : register(s1);                   // linear, repeat
SamplerState s_clampLinear : register(s2);           // trilinear, clamp

static const float ATLAS_COLS = 4.0;
static const float TILE_CROP = 0.84;
static const float FIELD_RANGE = 6.0;
static const float HEIGHT_SPAN = 64.0;
static const float HEIGHT_FLOOR = 24.0;
static const float SHADOW_MAP = 72.0;          // golden_line_plume.ts's PLUME_GRID

// Distance along the view axis to what the depth buffer holds at a pixel (reversed depth).
// (multisampled: its first sample, as three's textureLoad of a multisampled depth reads)
float sceneDistance(float2 pixel)
{
#if MSAA
    float d = t_depth.Load(int2(pixel), 0);
#else
    float d = t_depth.Load(int3(int2(pixel), 0));
#endif
    return sc.driftBroad.w / (d + sc.drift.w);
}

#if MSAA
// The samples of the pixel whose depth the card at depth z passes (reversed depth, three's LessEqual): the
// depth test three's 4x pass makes for every sample, made here as the pass reads the depth instead.
uint depthCoverage(float2 pixel, float z)
{
    uint width, height, samples;
    t_depth.GetDimensions(width, height, samples);
    uint mask = 0;
    for (uint k = 0; k < samples; k++)
    {
        if (z >= t_depth.Load(int2(pixel), k))
        {
            mask |= 1u << k;
        }
    }
    return mask;
}
#endif

float viewDistance(float3 world)
{
    return dot(world - g.cameraPos.xyz, g.cameraForward.xyz);
}

// ---------------------------------------------------------------------------------------------
// The steam

struct SteamVaryings
{
    float4 position : SV_Position;
    float3 world : WORLD;
    float3 sunDir : SUN_DIR;
    float3 upDir : UP_DIR;
    float2 phase : PHASE;
    float4 card : CARD;
    float4 param : PARAM;
    float4 light : LIGHT;
    float4 macro : MACRO;
    float2 disc : DISC;
    float4 fog : FOG;
};

// An eight-sided card hugging the unit disc (17% less overdraw than a quad): the centre, then the ring.
float2 octagonCorner(uint vertex)
{
    if (vertex == 0)
    {
        return 0;
    }
    float k = 1.0 / cos(PI / 8.0);
    float a = PI / 8.0 + float(vertex - 1) * PI / 4.0;
    return float2(cos(a), sin(a)) * k;
}

void steam_vs(uint vertex : SV_VertexID, uint instance : SV_InstanceID, out SteamVaryings o)
{
    uint base = instance * 5;
    float4 iPos = t_puffs[base];
    float4 iSprite = t_puffs[base + 1];
    float4 iLight = t_puffs[base + 2];
    float4 iShape = t_puffs[base + 3];
    float4 iMacro = t_puffs[base + 4];

    float2 corner = octagonCorner(vertex);
    float radius = iPos.w;
    float3 centre = iPos.xyz;
    float cs = cos(iSprite.x), sn = sin(iSprite.x);
    float2 turned = float2(corner.x * cs - corner.y * sn, corner.x * sn + corner.y * cs);
    float2 stretched = turned + iShape.xy * dot(turned, iShape.xy) * iShape.z;
    float3 world = centre + sc.camRight.xyz * (stretched.x * radius) + sc.camUp.xyz * (stretched.y * radius);

    bool mirrored = iSprite.y < 0;
    float variant = mirrored ? -iSprite.y - 1 : iSprite.y;
    float flip = mirrored ? -1.0 : 1.0;
    float3 toCam = normalize(g.cameraPos.xyz - centre);

    // A world direction expressed in the (rotated, maybe mirrored) frame of this card.
    float3 sunCard;
    float3 upCard;
    {
        float sx = dot(g.lightDir.xyz, sc.camRight.xyz), sy = dot(g.lightDir.xyz, sc.camUp.xyz);
        sunCard = float3((sx * cs + sy * sn) * flip, sy * cs - sx * sn, dot(g.lightDir.xyz, toCam));
        float ux = sc.camRight.y, uy = sc.camUp.y;
        upCard = float3((ux * cs + uy * sn) * flip, uy * cs - ux * sn, toCam.y);
    }
    o.sunDir = normalize(sunCard);
    o.upDir = normalize(upCard);

    // Forward scattering: how directly we look into the sun through this puff.
    float cosView = dot(-toCam, g.lightDir.xyz);
    const float gg = 0.55;
    float hg = (1 - gg * gg) / pow(max(1 + gg * gg - cosView * (2 * gg), 0.05), 1.5);
    o.phase = float2(hg, smoothstep(0.1, 0.95, cosView));

    float crop = TILE_CROP * 0.5;       // the lobes fill the middle of each tile
    o.card = float4(corner.x * flip * crop + 0.5, corner.y * crop + 0.5, variant, iSprite.w);
    // alpha, softness, soot, and how much of the low sun the land lets through (the last two share a float)
    o.param = float4(iSprite.z, clamp(radius * 0.5, 0.1, 2.4), frac(iShape.w) / 0.96, floor(iShape.w) / 31);
    o.light = iLight;
    o.macro = iMacro;
    o.disc = turned;                    // where on the card, in screen axes
    o.fog = aerialAt(centre);
    o.world = world;
    o.position = mul(g.worldToClip, float4(world, 1));
}

float4 air(float3 p)
{
    return t_air.Sample(s_air, p);
}

/** Six-way lookup: light arriving from direction d (card space). */
float sixWay(float4 a, float4 b, float3 d, float scale)
{
    float x = d.x > 0 ? a.r : a.b;
    float y = d.y > 0 ? a.g : a.a;
    float z = d.z > 0 ? b.r : b.g;
    float3 d2 = d * d;
    return saturate((x * d2.x + y * d2.y + z * d2.z) * scale);
}

float4 steam_ps(SteamVaryings i
#if MSAA
    , out uint sampleMask : SV_Coverage
#endif
    ) : SV_Target
{
#if MSAA
    sampleMask = depthCoverage(i.position.xy, i.position.z);
#endif
    float3 world = i.world;
    float2 uv = i.position.xy * sc.viewport.xy;
    float heft = sc.sunScreen.w;

    // ------------------------------------------------------------ shape
    float4 nz = air(world / 16 + sc.drift.xyz);
    // A finer octave of the same volume keeps near steam crisp and wispy; a broad one tears the trail.
    float4 fine = air(world / 4 + sc.drift.xyz * 3);
    float4 broad = air(world / 32 + sc.driftBroad.xyz);
    // The same volume drawn out a little along the line: the grain lies the way the slipstream pulls the steam.
    float4 drawn = air(world * float3(1.0 / 4, 1.0 / 4, 1.0 / 8) + sc.drift.xyz * 2);
    float erosion = i.card.w;
    float breakUp = i.macro.w;
    float2 warp = float2(nz.r - 0.5, nz.b - 0.5) * (erosion * 0.07 + 0.062)
        + float2(fine.r - 0.5, fine.g - 0.5) * (erosion * 0.06 + 0.02);
    float2 local = clamp(i.card.xy + warp, 0.006, 0.994);
    float v = floor(i.card.z + 0.5);
    float2 tile = float2(fmod(v, ATLAS_COLS), floor(v / ATLAS_COLS));
    float2 atlasUV = (local + tile) / ATLAS_COLS;
    // Old steam is soft and diffuse: lean on smaller mips as it erodes.
    float soften = erosion * erosion * 1.25 - 0.32;
    float4 lmA = t_atlasA.SampleBias(s_clampLinear, atlasUV, soften);
    float4 lmB = t_atlasB.SampleBias(s_clampLinear, atlasUV, soften);
    float coverage = lmB.b;
    float inv = 1 / max(coverage, 0.004);
    // The same card blurred right down: its own round shading, which is subtracted away below.
    float4 lowA = t_atlasA.SampleLevel(s_clampLinear, atlasUV, 4.2);
    float4 lowB = t_atlasB.SampleLevel(s_clampLinear, atlasUV, 4.2);
    float invLow = 1 / max(lowB.b, 0.02);

    // Tearing: cellular lumps and fine grain eat into the thin parts as the puff ages, and the broad
    // noise, which all the cards in one patch of air share, rips clean holes through the whole trail.
    float lumps = nz.g * 0.42 + nz.b * 0.2 + fine.g * 0.38;
    float bite = saturate((0.52 - lumps) * 1.9 + 0.5);
    float gap = saturate((0.6 - (broad.r * 0.72 + nz.r * 0.28)) * 3.8) * breakUp;
    // Even young steam has a feathery edge: the finest octaves nibble wherever the card is thin.
    float fray = saturate(0.58 - (fine.g * 0.55 + fine.b * 0.45)) * (1 - coverage) * (erosion * 1.1 + 0.8);
    float cut = min(erosion * bite * 1.22 + gap * (0.95 - fine.g * 0.55) + fray, 0.985);
    float torn = saturate((coverage - cut) / max(1 - cut * 0.86, 0.12));
    // Young steam keeps a firm lumpy outline; aged, the low end is cut harder into separate wisps.
    float plate = sstep(erosion * 0.13 + 0.025, lerp(0.74, 1.0, erosion), torn);
    // Where the trail is breaking up, what is left of a card is combed into filaments.
    float grain = drawn.r * 0.46 + fine.g * 0.3 + nz.r * 0.24;
    float strands = sstep(0.33, 0.7, grain);
    // It also loses its outline: a thinning puff dies away softly toward its rim.
    float feather = 1 - sstep(0.3, 1.0, length(i.disc));
    float crisp = plate * lerp(1, min(strands * 1.4, 1.12), breakUp * 0.92)
        * lerp(1, min(feather * 1.45, 1), breakUp * 0.9);

    // ------------------------------------------------------------ light
    float3 sunDir = i.sunDir;
    // With the sun behind the camera the view-side map is flat, so lean the key toward the flank and top.
    float3 keyDir = normalize(float3(sunDir.x, sunDir.y + max(sunDir.z, 0) * 0.3, sunDir.z - max(sunDir.z, 0) * 0.55));
    float sunCard = sixWay(lmA, lmB, keyDir, inv);
    float detail = clamp(sunCard - sixWay(lowA, lowB, keyDir, invLow), -0.4, 0.4);
    float upCard = sixWay(lmA, lmB, i.upDir, inv);
    float downCard = sixWay(lmA, lmB, -i.upDir, inv);
    float back = saturate(lmB.g * inv);
    float thickness = lmB.a;
    // The view-side map minus its own average: creases between billows, without a ball-shaped falloff.
    float front = saturate(lmB.r * inv);
    float creases = clamp((front - saturate(lowB.r * invLow)) * 1.5 + 1, 0.62, 1.24);

    // The normal of the whole plume at this point, roughened by the card's own roundness.
    float2 disc = i.disc * 0.9;
    float dome = sqrt(max(1 - dot(disc, disc), 0.1));
    float3 cardNormal = normalize(sc.camRight.xyz * disc.x + sc.camUp.xyz * disc.y + normalize(g.cameraPos.xyz - world) * dome);
    // The two can cancel to nothing at some pixel, so no bare normalize() here.
    float3 lean = i.macro.xyz * 1.3 + cardNormal * 0.62 + float3(0, 0.05, 0);
    float3 body = lean / max(length(lean), 0.001);

    // The whole plume along this sight line.
    float4 seen = t_field.Sample(s_clampLinear, uv);
    // Mottled with the air's own noise, so the dark heart has billows and rifts of its own.
    float along = seen.r * FIELD_RANGE * (nz.r * 0.9 + fine.g * 0.45 + 0.34);
    // The rim follows the plume's true thickness, only lightly broken.
    float bulk = seen.r * FIELD_RANGE * (nz.r * 0.3 + fine.g * 0.15 + 0.78);

    float daylight = i.light.z, open = i.light.y;
    float soot = i.param.z;
    // Self-shadow: mostly the value the eye sees across the plume here, a little of the card's own; where
    // the plume is thin, light gets right through it.
    float shadow = max(lerp(i.light.x, seen.g, 0.6), (1 - sstep(0.15, 1.5, bulk)) * 0.58);

    // Billows that belong to the air rather than to any card, lit on the side that faces the sun.
    float3 toSun = g.lightDir.xyz;
    float farther = air((world + toSun * 0.75) / 16 + sc.drift.xyz).g;
    float nearer = air((world + toSun * 0.2) / 4 + sc.drift.xyz * 3).g;
    float relief = clamp((nz.g - farther) * 1.5 + (fine.g - nearer) * 0.9, -0.42, 0.42) * (heft * 0.35 + 1);
    // Round heads stand out bright and the clefts between them sink into shade.
    float cleft = saturate((0.5 - (nz.g * 0.62 + fine.g * 0.38)) * 1.6) * (heft * 0.6 + 1);

    // The broad key stands a little higher than the true sun: a lit top and a shaded underside.
    float3 keyBody = normalize(g.lightDir.xyz + float3(0, 0.55, 0));
    float wrapped = saturate(dot(body, keyBody) * 0.56 + 0.44);
    float key = (pow(wrapped, 1.7) * 0.96 + sunCard * 0.22) * clamp(detail * 1.5 + relief * 1.25 + 1, 0.42, 1.6);
    float3 direct = sc.sun.rgb * (key * shadow);

    float crown = saturate(body.y * 0.5 + 0.5);
    float3 fill = (sc.sky.rgb * (crown * crown * 0.72 + upCard * 0.24 + 0.12)
        + sc.side.rgb * (front * 0.2 + 0.4)
        + sc.ground.rgb * (saturate(-body.y) * 0.7 + 0.2))
        * (open * lerp(0.74, 1.0, shadow));

    // Against the sun the deep part of the plume is darker than the sky, and warm.
    float against = i.phase.y;
    // A short march across the screen toward the sun: how much plume stands between this point and the light.
    float2 aspect = float2(sc.sunScreen.z, 1);
    float2 away = (sc.sunScreen.xy - uv) * aspect;
    float2 step = away / max(length(away), 0.08) / aspect;
    float between = (t_field.Sample(s_clampLinear, uv + step * 0.022).r * 0.55
        + t_field.Sample(s_clampLinear, uv + step * 0.058).r * 0.45) * FIELD_RANGE;
    float lining = exp(between * -0.85);
    // And one upward: steam with more steam above it is the underside.
    float above = (t_field.Sample(s_clampLinear, uv - float2(0, 0.03)).r * 0.5
        + t_field.Sample(s_clampLinear, uv - float2(0, 0.075)).r * 0.5) * FIELD_RANGE;
    float under = 1 - exp(above * -0.62);
    float deep = sstep(0.3, 3.4, along) * (1 - lining * 0.7) * (sstep(0.1, 1.9, between) * 0.55 + 0.45);
    float3 heart = lerp(1, sc.core.rgb, deep * against * (1 - breakUp * 0.3));

    // Warm grey underside: the belly sees the land and the shaded roofs, not the sky.
    float belly = saturate(-body.y * (heft * 0.55 + 0.8) + (0.86 - seen.b) * 0.7 + under * 0.72 + heft * 0.1 - 0.04);
    float3 albedo = lerp(float3(0.93, 0.93, 0.935), float3(0.4, 0.36, 0.34), soot) * lerp(1, sc.belly.rgb, belly);

    // Forward scatter: only where the plume as a whole is thin, its outer edge and its wisps.
    float edge = 1 - sstep(0.08, 1.35, bulk);
    float sunReach = i.param.w * 0.8 + 0.2;
    float thinPart = 1 - coverage * 0.68;
    float3 rim = sc.rim.rgb * against
        * (edge * (back * 0.85 + 0.3) * (i.phase.x * 0.1 + 0.82) * (lining * 0.85 + 0.28)
            + exp(bulk * -1.1) * 0.07
            + lining * lining * back * (edge * 0.8 + 0.2) * 0.22)
        * (thinPart * 0.4 + 0.62)
        * saturate(relief * 0.9 + 0.92)
        * (drawn.r * 0.9 + 0.55)
        * sunReach;

    // In a tunnel the light that matters comes in at the mouth ahead and shines through the thin edges.
    float intoMouth = sstep(0.45, 0.97, dot(normalize(world - g.cameraPos.xyz), sc.ahead.xyz));
    float3 mouth = sc.portal.rgb * (intoMouth * 0.85 + 0.15) * (edge * 0.7 + 0.15)
        * (1 - coverage * 0.82) * (back * 0.7 + 0.3) * max(1 - soot * 1.1, 0);

    float sunlit = daylight * daylight;
    // Deep in the heart seen against the sun the cards' own creases are mostly quietened.
    float quiet = deep * against * 0.5;
    // In a bore the only fill is what drifts in from the mouth: dim and blue-grey, never warm.
    float3 boreFill = lerp(float3(0.55, 0.74, 1.06), 1, daylight);
    float3 lit = albedo * (direct * sunlit * (lining * 0.3 + 0.8)
            + fill * boreFill * (daylight * 0.86 + 0.14) * ((relief * 0.55 - cleft * 0.26) * (1 - shadow) + 1))
        * heart * lerp(creases, 1, quiet) * (relief * 0.26 - cleft * 0.15 + 1.03)
        + rim * sunlit * (1 - soot * 0.5)
        + mouth
        + sc.glow.rgb * i.light.w * (downCard * 0.75 + 0.25)
        // A touch of light bounced about inside thick steam, so lit cores never look chalky-flat.
        + sc.sun.rgb * (thickness * 0.03) * shadow * sunlit;
    // As it disperses the steam turns mottled, thicker threads and thinner ones.
    float mottle = ((drawn.r - 0.5) * 0.3 + (fine.b - 0.5) * 0.2) * breakUp + 1;
    float3 hazed = lerp(i.fog.rgb, lit * mottle, i.fog.a);

    // Softened against the scene behind (the original's depth test, too) and faded near the camera.
    float viewZ = viewDistance(world);
    float soft = saturate((sceneDistance(i.position.xy) - viewZ) / i.param.y);
    float nearCut = sstep(0.5, 3.2, viewZ);
    float weave = saturate((fine.b - 0.5) * breakUp * 1.5 + 1);
    // Out of the daylight, in a bore, the card also dies away softly toward its rim, into haze.
    float haze = lerp(1, min(feather * 1.35, 1), (1 - i.light.z) * 0.85);
    // As it breaks up, half-transparent areas are pushed one way or the other: into steam or into sky.
    float density = saturate(crisp * weave) * i.param.x * haze;
    float resolved = lerp(density, sstep(0.07, 0.78, density), breakUp * 0.85);
    // Where the plume as a whole lies thick, no card may open a pale window through it.
    float inner = sstep(0.5, 1.9, bulk) * (1 - breakUp * 0.55);
    float alpha = (resolved + resolved * (1 - resolved) * (inner * 1.15)) * soft * nearCut;
    if (alpha < 0.004)
    {
        discard;
    }
    return float4(hazed, alpha);
}

// ---------------------------------------------------------------------------------------------
// The ground shadow

static const float3 BOX_NORMALS[6] = {
    float3(1, 0, 0), float3(-1, 0, 0), float3(0, 1, 0), float3(0, -1, 0), float3(0, 0, 1), float3(0, 0, -1)
};

void shadow_vs(uint vertex : SV_VertexID, out float4 position : SV_Position, out float3 world : WORLD)
{
    // Six faces of two triangles; only those facing away from the eye are kept (three's BackSide),
    // whichever way they wind, so every pixel of the box is drawn once from outside it or in.
    uint face = vertex / 6;
    uint corner = vertex % 6;
    static const float2 QUAD[6] = { float2(-1, -1), float2(1, -1), float2(1, 1), float2(-1, -1), float2(1, 1), float2(-1, 1) };
    float3 n = BOX_NORMALS[face];
    float3 t = abs(n.y) > 0.5 ? float3(1, 0, 0) : float3(0, 1, 0);
    float3 b = cross(n, t);
    float2 q = QUAD[corner];
    float3 unit = (n + t * q.x + b * q.y) * 0.5;
    world = sc.boxCentre.xyz + unit * sc.boxSize.xyz;
    float3 faceCentre = sc.boxCentre.xyz + n * 0.5 * sc.boxSize.xyz;
    bool away = dot(n, faceCentre - g.cameraPos.xyz) > 0;
    position = away ? mul(g.worldToClip, float4(world, 1)) : float4(0, 0, 0, 0);
}

float4 shadow_ps(float4 position : SV_Position, float3 world : WORLD) : SV_Target
{
    float3 eye = g.cameraPos.xyz;
    float viewZ = max(viewDistance(world), 0.01);
    float3 surface = eye + (world - eye) * (sceneDistance(position.xy) / viewZ);
    float3 d = surface - sc.ref.xyz;
    float2 at = ((float2(dot(d, sc.e1.xyz), dot(d, sc.e2.xyz)) - sc.win.xy) * sc.win.z + 1.5) / SHADOW_MAP;
    float4 cover = t_cover.SampleLevel(s_clampLinear, at, 0);
    float inside = sstep(0.0, 0.04, at.x) * sstep(1.0, 0.96, at.x) * sstep(0.0, 0.04, at.y) * sstep(1.0, 0.96, at.y);
    // Only what lies well below the steam can be in its shadow.
    float occluder = cover.g * HEIGHT_SPAN - HEIGHT_FLOOR;
    float below = sstep(1.2, 4.0, occluder - d.y);
    float reach = length(surface - eye);
    // This multiplies the finished, already fogged colour, so it has to be gone before the haze builds up.
    float nearby = sstep(240, 120, reach) * sstep(sc.tint.w, sc.tint.w + 5, reach);
    float opacity = cover.r * 3;
    float amount = saturate((1 - exp(opacity * -2.4)) * inside * below * nearby * sc.win.w);
    return float4(lerp(1, sc.tint.rgb, amount), 1);
}
