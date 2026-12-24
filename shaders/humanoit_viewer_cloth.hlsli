// What humanoit_viewer's garments are made of: woven cloth, a boot's leather, rubber, topstitching and laces, and metal;
// and the light the folds and the layers over them keep from them, baked into the export's vertices (_OCCLUSION and
// _LAYERCONTACT).
//
// After Humanoit (github.com/azakhary/humanoit: src/clothing/shader-glsl.js, metal.js, night/plaidDress.js and
// night/boots.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// humanoit_viewer.hlsl has its text. Texture coordinates are in metres of the cloth at rest.

// humanoit_viewer.ts' ClothKind.
#define CLOTH_PLAIN 0
#define CLOTH_WOVEN 1
#define CLOTH_UPPER 2
#define CLOTH_FACING 3
#define CLOTH_RUBBER 4
#define CLOTH_THREAD 5
#define CLOTH_CORDS 6
#define CLOTH_METAL 7

#define IS_HIDE(kind) (kind == CLOTH_UPPER || kind == CLOTH_FACING)

float ClothRandom(float2 q)
{
    float3 p = frac(q.xyx * float3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return frac((p.x + p.y) * p.z);
}

// Smooth noise of a cell a unit, and its slope.
float3 ClothNoise(float2 at)
{
    const float2 f = frac(at);
    const float2 w = f * f * (3 - 2 * f);
    const float2 cell = floor(at);
    const float a = ClothRandom(cell);
    const float b = ClothRandom(cell + float2(1, 0));
    const float c = ClothRandom(cell + float2(0, 1));
    const float d = ClothRandom(cell + 1);
    return float3(lerp(lerp(a, b, w.x), lerp(c, d, w.x), w.y),
        6 * f * (1 - f) * float2(lerp(b - a, d - c, w.y), lerp(c - a, d - b, w.x)));
}

// 1 while a pattern's repeats are wider than pixels, 0 once they aren't.
float ClothResolved(float2 at)
{
    const float2 d = fwidth(at);
    return 1 - smoothstep(0.23, 0.81, max(d.x, d.y));
}

// The yarns bow slightly around one another, and a printed or woven-in pattern with them.
float2 BowedYarns(float2 uv)
{
    const float2 slub = sin(uv.yx * 145 + 2 * cos(uv * 110)) + 0.24 * cos(uv.yx * 604);
    const float2 waviness = 0.0013 * sin(uv.yx * 57 + 0.5 * cos(uv * 79));
    return uv + 0.67 * waviness + 0.00026 * slub;
}

// The base color's texel of a garment.
float4 ClothTexel(float2 uv)
{
    if (g_Cloth == CLOTH_WOVEN && g_ClothDetail > 0)
        return t_BaseColor.SampleBias(s_Surface, MapUV(MAP_BASE_COLOR, BowedYarns(uv)), 0.3);
    return t_BaseColor.Sample(s_Surface, MapUV(MAP_BASE_COLOR, uv));
}

// How much a see-through cloth covers: more where its yarns are light, and in its folds.
float ClothCoverage(float alpha, float4 texel, float2 shade)
{
    if (g_AlphaMode != 2 || g_ClothDetail == 0)
        return alpha;
    if (g_Cloth == CLOTH_WOVEN)
        alpha += alpha * (1 - alpha) * 1.38 * (sqrt(texel.g) - 0.27);
    return saturate(alpha + 0.62 * shade.x * (1 - alpha) * min(1, alpha * 3));
}

// The share of the light a garment's folds (x) and the layers over it (y) let through, for the anime look.
float ClothAccess(float2 shade)
{
    return lerp(1, (1 - saturate(shade.x)) * (1 - saturate(shade.y)), g_ClothDetail);
}

struct ClothSurface
{
    int kind;
    float3 color;
    float3 normal;
    float roughness;
    float reflection; // what's left of the reflections face on
    float rim;        // and at grazing angles
};

ClothSurface MakeCloth(int kind, float2 uv, float2 shade, float3 color, float3 mapped, float3 normal, float3 tangent,
    float3 bitangent, float roughness, float nDotV)
{
    ClothSurface cloth;
    cloth.kind = kind;
    cloth.color = color;
    cloth.normal = mapped;
    cloth.roughness = roughness;
    cloth.reflection = 1;
    cloth.rim = 1;
    // The exporter repeats a piece of eight yarns; they are what the patterns are counted in.
    const float2 yarn = MapUV(MAP_NORMAL, uv) * 8;
    if (kind == CLOTH_WOVEN)
    {
        // Yarns of uneven dye. The weave's relief is in the normal map.
        const float2 a = yarn * 6.2831853;
        const float2 q = yarn * float2(0.74, 0.61);
        const float weave = ClothResolved(yarn) * (0.58 * cos(a.x) * cos(a.y) + 0.24 * sin(a.y))
            + 1.45 * (ClothNoise(q).x - 0.5) * ClothResolved(q);
        cloth.color *= max(0.04, 1 + 0.38 * weave);
        // Spun yarn has little luster, and its fibers soften the edges of the folds.
        cloth.reflection = 0.045 + 0.37 * sqrt(cloth.color.g);
        cloth.color += 0.08 * sqrt(cloth.color) * pow(1 - nDotV, 2.5);
    }
    else if (IS_HIDE(kind))
    {
        // Fine grain, pores, and the short irregular creases that are left of them from afar.
        const float2 cell = mul(float2x2(0.91, -0.41, 0.41, 0.91), uv) * 554;
        const float2 pore = uv * 1260;
        const float2 dimple = float2(ClothRandom(floor(pore)), ClothRandom(floor(pore) + 2.73)) - 0.5;
        float2 crease = mul(float2x2(0.96, 0.28, -0.28, 0.96), uv) * float2(286, 327);
        crease += 0.28 * sin(0.91 * crease.yx + 0.37 * sin(crease.xy));
        const float2 marks = ClothNoise(crease).yz * ClothResolved(crease);
        const float fine = ClothResolved(cell);
        const float2 relief = 0.069 * ClothNoise(cell).yz * fine + 0.117 * dimple * ClothResolved(pore) + lerp(0.088, 0.027, fine) * marks;
        cloth.color *= 1 + lerp(0.18, 0.085, fine) * marks.y;
        cloth.normal = normalize(normal + tangent * relief.x + bitangent * relief.y);
        cloth.roughness = clamp(roughness + 0.74 * relief.y + 0.135 * shade.x, 0.08, 1);
        cloth.reflection = kind == CLOTH_UPPER ? 0.5 : 0.31;
        cloth.rim = 0.35 * cloth.reflection;
    }
    else if (kind == CLOTH_RUBBER)
    {
        // The mould's tool marks.
        const float2 tool = uv * float2(446, 220);
        const float ridge = sin(6.2831853 * tool.x + 0.33 * sin(tool.y)) * ClothResolved(tool);
        cloth.color *= 1 + 0.093 * ridge;
        cloth.normal = normalize(normal + tangent * (0.055 * ridge));
        cloth.reflection = 0.29;
        cloth.rim = 0.35 * cloth.reflection;
    }
    else if (kind == CLOTH_THREAD)
    {
        cloth.normal = normal;
        cloth.reflection = 0.3;
        cloth.rim = 0.35 * cloth.reflection;
    }
    else if (kind == CLOTH_CORDS)
    {
        cloth.reflection = 0.77;
        cloth.rim = 0.35 * cloth.reflection;
    }
    return cloth;
}

// The wax on a boot's leather: the lights' wide reflections, sharper on the burnished cap and below the eyelets.
float Polish(ClothSurface cloth, float2 uv, float2 shade, float3 v, float3 l)
{
    const float3 delta = reflect(-v, cloth.normal) - l;
    const float d = dot(delta, delta);
    const float h = delta.y * delta.y;
    const float gloss = 1 - smoothstep(0.25, 0.79, cloth.roughness);
    const float lacquer = exp(-12.5 * d - 36 * h);
    float response;
    if (cloth.kind == CLOTH_UPPER)
    {
        const float cap = 1 - smoothstep(0.035, 0.082, abs(uv.x));
        const float buff = smoothstep(0.013, 0.021, uv.y) * (1 - smoothstep(0.026, 0.038, uv.y));
        // The finish is thin in the welt's recesses and along the seams.
        const float sealed = cap * buff * (1 - smoothstep(0.002, 0.04, shade.x));
        response = (0.066 + 0.117 * cap) * gloss * exp(-3.8 * d - 15 * h) + 1.64 * sealed * gloss * gloss * lacquer;
    }
    else
    {
        const float edge = smoothstep(0.002, 0.012, uv.x) * (1 - smoothstep(0.024, 0.047, uv.x));
        const float polish = (0.33 + 0.67 * edge) * (1 - smoothstep(0.048, 0.146, uv.y));
        response = gloss * polish * (0.11 * exp(-1.72 * d - 8.1 * h) + 0.17 * lacquer + 0.104 * exp(-1.31 * d - 3.2 * h));
    }
    return PI * response * (1 - 0.93 * shade.x) * saturate(dot(cloth.normal, l));
}

// The soft boxes of a studio that metal is photographed in.
float3 MetalStudio(float3 color, float3 ray, float roughness, float metallic)
{
    const float blur = 0.016 + 0.45 * roughness * roughness;
    float studio = 0.014 + 0.23 * smoothstep(-0.18, 0.54, ray.y) + 0.13 * smoothstep(0.4, 0.95, -ray.y);
    float panels = 0.87 * (1 - smoothstep(0.18 - blur, 0.18 + blur, abs(ray.x + 0.55))) * smoothstep(-0.68, -0.68 + blur, ray.y);
    panels += 1.15 * (1 - smoothstep(0.08 - blur, 0.08 + blur, abs(ray.x - 0.55 + ray.y * 0.16)));
    panels += 0.58 * (1 - smoothstep(0.14 - blur, 0.14 + blur, abs(ray.y - 0.68)));
    panels += 0.38 * (1 - smoothstep(0.12 - blur, 0.12 + blur, abs(ray.z + 0.51)));
    panels += 0.93 * (1 - smoothstep(0.047 - blur, 0.047 + blur, abs(ray.y + 0.35 + ray.z * 0.18)));
    // Fine links reflect a narrow strip of them, and keep their shadows between the glints.
    studio = lerp(0.42 * studio + 1.52 * panels, 0.18, roughness);
    return color * studio * metallic;
}

// The finished light of a garment, less what its folds and the layers over it hide. ambient: the part of it that comes
// from all around.
float3 HideInFolds(ClothSurface cloth, float3 light, float3 ambient, float2 uv, float2 shade)
{
    if (cloth.kind == CLOTH_THREAD)
    {
        const float phase = uv.y * 258;
        const float knot = smoothstep(-0.93, -0.44, sin(6.2831853 * phase));
        light *= lerp(0.77, 0.21 + 0.79 * knot, ClothResolved(float2(phase, 0)));
    }
    if (cloth.kind == CLOTH_RUBBER)
        light *= 1 - 0.79 * smoothstep(0.76, 0.98, shade.x);
    light *= 1 - 0.76 * shade.x;
    return light * (1 - shade.y * (0.39 + 0.60 * saturate(ambient / max(light, 1e-5))));
}
