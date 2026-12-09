// The Golden Line's RTX showcase (-rtx; not part of the original page): reflection rays and the hit material that
// shades their hits. A ray's closest hit in the scene's TLAS (alpha-tested as the shadow rays are) is shaded by its
// kind's records (golden_line_rtxhitdata.hlsli): the terrain's, the train's, the trees' foliage; lit by the sun through
// its own shadow ray and by the hemisphere, fogged as the frame is; a miss is the sky. Included by
// golden_line_common.hlsli after the sky's functions, under GL_RTX (golden_line_shadow.hlsli's GL_RTX_SHADOWS).

#ifndef GOLDEN_LINE_RTXHIT_HLSLI
#define GOLDEN_LINE_RTXHIT_HLSLI

#if GL_RTX_SHADOWS
#include "golden_line_rtxhitdata.hlsli"

// the terrain's hit records (RtxTerrain's slots) and the train's (RtxScene.addTrain)
ByteAddressBuffer t_rtxTerrainHit : register(t11, space1);
ByteAddressBuffer t_rtxTrainHit : register(t12, space1);
// the structures' (RtxStructures' slots)
ByteAddressBuffer t_rtxStructureHit : register(t13, space1);

// what reflection rays may hit (golden_line_rtx.ts's RTX_MASK_REFLECT): not the grass (the mirror never showed it)
#define RTX_MASK_REFLECT (RTX_MASK_TERRAIN | RTX_MASK_TRAIN | RTX_MASK_TREES | RTX_MASK_STRUCTURES | RTX_MASK_TREES_FAR)
// the trees' bark, and their far casters (the whole crown), in the rays' hits
static const float3 RTX_BARK_ALBEDO = float3(0.18, 0.13, 0.09);
static const float3 RTX_FAR_TREE_ALBEDO = float3(0.09, 0.1, 0.04);
// a reflection's radiance at most (no firefly may outshine the sun's glitter)
static const float RTX_REFLECT_MAX = 64.0;
static const float RTX_REFLECT_REACH = 4000.0;
// the roughest paint that reflects by rays (rougher keeps the raster's environment terms: no ray, no noise)
static const float RTX_REFLECT_MAX_ROUGHNESS = 0.6;

struct RtxHit
{
    RtxSurface surface;
    float3 world;
    bool hit;
    // the hit surface's back was hit (its normal, before it is turned to the ray, away from the ray's origin); never for
    // the trees, whose leaves are two-sided cards
    bool backFace;
    // the distance along the ray to the hit (tMax on a miss)
    float t;
};

// The closest hit along origin + dir * (tMin..tMax) of the instances in mask, its surface turned to world space.
RtxHit rtxTrace(float3 origin, float3 dir, float tMin, float tMax, uint mask)
{
    RayDesc ray;
    ray.Origin = origin;
    ray.Direction = dir;
    ray.TMin = tMin;
    ray.TMax = tMax;
#ifdef SPIRV
    RayQuery<RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES> q;
#else
    RayQuery<RAY_FLAG_SKIP_PROCEDURAL_PRIMITIVES, RAYQUERY_FLAG_ALLOW_OPACITY_MICROMAPS> q;
#endif
    q.TraceRayInline(t_rtxScene, RAY_FLAG_NONE, mask, ray);
    while (q.Proceed())
    {
        if (q.CandidateType() == CANDIDATE_NON_OPAQUE_TRIANGLE
            && rtxCandidateSolid(q.CandidateInstanceID(), q.CandidateGeometryIndex(), q.CandidatePrimitiveIndex(),
                q.CandidateTriangleBarycentrics()))
        {
            q.CommitNonOpaqueTriangleHit();
        }
    }
    RtxHit h;
    h.hit = q.CommittedStatus() == COMMITTED_TRIANGLE_HIT;
    h.t = h.hit ? q.CommittedRayT() : tMax;
    h.world = origin + dir * h.t;
    h.backFace = false;
    h.surface.albedo = 0;
    h.surface.normal = -dir;
    h.surface.roughness = 1;
    h.surface.metal = 0;
    if (!h.hit)
    {
        return h;
    }
    uint id = q.CommittedInstanceID();
    uint kind = id >> RTX_ID_KIND_SHIFT;
    uint payload = id & ((1u << RTX_ID_KIND_SHIFT) - 1);
    uint geometry = q.CommittedGeometryIndex();
    uint primitive = q.CommittedPrimitiveIndex();
    float2 bary = q.CommittedTriangleBarycentrics();
    if (kind == RTX_KIND_SOLID)
    {
        // the terrain (only translated: its normals are the world's)
        h.surface = rtxTerrainSurface(t_rtxTerrainHit, payload, geometry, primitive, bary);
    }
    else if (kind == RTX_KIND_TRAIN)
    {
        h.surface = rtxMeshSurface(t_rtxTrainHit, payload, primitive, bary);
        float3x4 toWorld = q.CommittedObjectToWorld3x4();
        h.surface.normal = normalize(mul((float3x3)toWorld, h.surface.normal));
    }
    else if (kind == RTX_KIND_STRUCTURE)
    {
        // (only translated: the normals are the world's)
        h.surface = rtxStructureSurface(t_rtxStructureHit, payload, primitive, bary);
    }
    else if (kind == RTX_KIND_TREE)
    {
        // the leaves (near geometry 1): the foliage's colour where it's hit; the wood and the far casters a flat one.
        // Their normal faces the ray, leaning up.
        bool far = (payload & 16) != 0;
        h.surface.albedo = far ? RTX_FAR_TREE_ALBEDO : RTX_BARK_ALBEDO;
        if (!far && geometry == 1)
        {
            uint proto = payload & 15;
            uint firstIndex = (uint)rsh.leafFirst[proto >> 2][proto & 3] + primitive * 3;
            uint3 v = t_rtxTreeIndices.Load3(firstIndex * 4);
            float2 uv0 = asfloat(t_rtxTreeTexCoords.Load2(v.x * 8));
            float2 uv1 = asfloat(t_rtxTreeTexCoords.Load2(v.y * 8));
            float2 uv2 = asfloat(t_rtxTreeTexCoords.Load2(v.z * 8));
            float2 uv = uv0 * (1 - bary.x - bary.y) + uv1 * bary.x + uv2 * bary.y;
            h.surface.albedo = t_rtxFoliage.SampleLevel(s_rtxFoliage, uv, 0).rgb;
        }
        h.surface.normal = normalize(lerp(-dir, float3(0, 1, 0), 0.4));
        h.surface.roughness = 0.8;
    }
    // (both faces: a hit from behind is lit as from in front, and marked so)
    if (dot(h.surface.normal, dir) > 0)
    {
        h.backFace = kind != RTX_KIND_TREE;
        h.surface.normal = -h.surface.normal;
    }
    return h;
}

// The light a hit h sends back (unfogged): the hit material lit by the sun through its own shadow ray (the solid
// casters'; none with -noShadows, sh.params.x 0, as the frame's own surfaces then cast none) and by the hemisphere.
float3 rtxHitShade(RtxHit h, float2 pixel)
{
    float3 n = h.surface.normal;
    float3 L = normalize(g.sunDir.xyz);
    float3 sun = g.sunColor.rgb * g.sunColor.w * g.lightDir.w;
    float lit = max(dot(n, L), 0);
    if (lit > 0 && sh.params.x > 0.5)
    {
        lit *= rtxSunVisibility(h.world + n * 0.05, pixel, RTX_MASK_TERRAIN | RTX_MASK_TRAIN | RTX_MASK_TREES | RTX_MASK_STRUCTURES, 0.02);
    }
    float3 hemi = lerp(g.hemiGround.rgb, g.hemiSky.rgb, n.y * 0.5 + 0.5);
    float3 diffuse = h.surface.albedo * (1 - h.surface.metal);
    return diffuse / PI * (sun * lit + hemi) + h.surface.albedo * h.surface.metal * hemi * 0.5;
}

// The light a reflection ray brings back from its hit h (or the sky on a miss), fogged from the eye as the frame's
// surfaces are.
float3 rtxHitRadiance(RtxHit h, float3 dir, float2 pixel)
{
    if (!h.hit)
    {
        return skyColor(dir, false, true, false, false, false, 0);
    }
    return applyFog(rtxHitShade(h, pixel), h.world);
}

// A sample of GGX's visible normals (Heitz 2018) for the view Ve (tangent space, z the normal) at alpha, from u.
float3 rtxSampleGGXVNDF(float3 Ve, float alpha, float2 u)
{
    float3 Vh = normalize(float3(alpha * Ve.x, alpha * Ve.y, Ve.z));
    float lensq = Vh.x * Vh.x + Vh.y * Vh.y;
    float3 T1 = lensq > 0 ? float3(-Vh.y, Vh.x, 0) * rsqrt(lensq) : float3(1, 0, 0);
    float3 T2 = cross(Vh, T1);
    float r = sqrt(u.x);
    float phi = 2 * PI * u.y;
    float t1 = r * cos(phi);
    float t2 = r * sin(phi);
    float s = 0.5 * (1 + Vh.z);
    t2 = (1 - s) * sqrt(1 - t1 * t1) + s * t2;
    float3 Nh = t1 * T1 + t2 * T2 + sqrt(max(0, 1 - t1 * t1 - t2 * t2)) * Vh;
    return normalize(float3(alpha * Nh.x, alpha * Nh.y, max(0, Nh.z)));
}

// What a surface at world (normal N, roughness) reflects toward V (unit, toward the eye): one ray a pixel and frame,
// importance-sampled by GGX's visible normals, from tMin on; its light finite and at most RTX_REFLECT_MAX.
float3 rtxReflect(float3 world, float3 V, float3 N, float roughness, float2 pixel, float tMin)
{
    // (the split's later passes: the first's ray; in the fourth none of its light)
    int slot = glRaySlot();
    if (gl_sunPass >= 4)
    {
        return 0;
    }
    if (gl_sunPass >= 2 && slot < GL_RAY_CACHE)
    {
        return gl_rayCache[slot].rgb;
    }
    uint seed = rtxHash((uint(pixel.x) + uint(pixel.y) * 4099U + uint(rsh.sun.w) * 6151U) ^ 0x9E3779B9U);
    float2 u = float2(seed & 0xFFFF, seed >> 16) / 65536.0;
    float3 t = normalize(abs(N.y) < 0.99 ? cross(N, float3(0, 1, 0)) : cross(N, float3(1, 0, 0)));
    float3 b = cross(N, t);
    float3 Ve = float3(dot(V, t), dot(V, b), max(dot(V, N), 1e-4));
    float alpha = max(roughness * roughness, 1e-4);
    float3 He = rtxSampleGGXVNDF(normalize(Ve), alpha, u);
    float3 H = t * He.x + b * He.y + N * He.z;
    float3 R = reflect(-V, H);
    if (dot(R, N) <= 0)
    {
        R = reflect(-V, N);
    }
    R = normalize(R);
    RtxHit h = rtxTrace(world, R, tMin, RTX_REFLECT_REACH, RTX_MASK_REFLECT);
    float3 c = rtxHitRadiance(h, R, pixel);
    if (any(isnan(c)) || any(isinf(c)))
    {
        c = 0;
    }
    c = min(c, RTX_REFLECT_MAX);
    if (gl_sunPass == 1)
    {
        gl_specHitT = h.hit ? h.t : RTX_SUN_MISS;
        if (slot < GL_RAY_CACHE)
        {
            gl_rayCache[slot] = float4(c, 0);
        }
    }
    return c;
}
#endif

#endif
