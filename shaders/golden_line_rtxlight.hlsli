// The Golden Line's RTX showcase (-rtx; not part of the original page): the lighting rays. One cosine-distributed ray a
// pixel from a traced material (the ground, the structures, the train's paint, the trees): a miss leaves the raster's
// ambient light for that pixel as it is (the sky is in sight), a hit takes it away (the sky hidden) and brings back the
// light of what it hit (one bounce). DLSS-RR denoises the one sample. Included by golden_line_common.hlsli after
// golden_line_rtxhit.hlsli, under GL_RTX (golden_line_shadow.hlsli's GL_RTX_SHADOWS). See
// docs/superpowers/specs/2026-12-07-golden-line-rtx-showcase-design.md.

#ifndef GOLDEN_LINE_RTXLIGHT_HLSLI
#define GOLDEN_LINE_RTXLIGHT_HLSLI

#if GL_RTX_SHADOWS

// what the lighting rays may hit: what the reflections may (no grass: its crop depth and fill model the canopy)
#define RTX_MASK_LIGHT RTX_MASK_REFLECT

// -rtxView 4: a traced pixel's mark in the albedo guide's alpha (golden_line_rtxframe.hlsl's view shows the rest grey)
static const float RTX_LIGHT_VIEW_MARK = 0.2;

// this pixel's sky visibility, once rtxAmbient traced it (-1: untraced)
static float rtxLightVisibility = -1;

struct RtxSkyLight
{
    float visibility;   // 1: the ray reached the sky; 0: it hit something
    float3 bounce;      // the light the hit sends back along the ray
    float t;            // the ray's hit distance (RTX_SUN_MISS on a miss)
};

// One cosine-weighted ray about n from world (rsh.light.z off the surface; from tMin on, out to rsh.light.y), seeded by
// the pixel and the frame apart from the shadow and reflection rays.
RtxSkyLight rtxSkyLight(float3 world, float3 n, float2 pixel, float tMin)
{
    uint seed = rtxHash((uint(pixel.x) + uint(pixel.y) * 4099U + uint(rsh.sun.w) * 6151U) ^ 0x85EBCA6BU);
    float2 u = float2(seed & 0xFFFF, seed >> 16) / 65536.0;
    float3 t = normalize(abs(n.y) < 0.99 ? cross(n, float3(0, 1, 0)) : cross(n, float3(1, 0, 0)));
    float3 b = cross(n, t);
    float r = sqrt(u.x);
    float phi = 2 * PI * u.y;
    float3 dir = normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(0, 1 - u.x)));
    RtxHit h = rtxTrace(world + n * rsh.light.z, dir, tMin, rsh.light.y, RTX_MASK_LIGHT);
    RtxSkyLight l;
    l.visibility = h.hit ? 0 : 1;
    l.bounce = 0;
    l.t = h.hit ? h.t : RTX_SUN_MISS;
    // one bounce: what the hit sends back, unless it was seen from behind (under the hill, inside a bore: no light)
    if (h.hit && !h.backFace)
    {
        float3 c = rtxHitShade(h, pixel);
        if (any(isnan(c)) || any(isinf(c)))
        {
            c = 0;
        }
        l.bounce = min(c, RTX_REFLECT_MAX);
    }
    return l;
}

// A traced material's ambient diffuse light: raster (its hemisphere, environment and fill terms, before its ao) where
// the ray sees the sky, plus diffuseWeight times the bounce where it hits; raster as it is with the lighting off.
// -rtxView 4 (rsh.light.w): the visibility written in the albedo guide's place, marked as traced. tMin: past the
// raster's sway (the trees: RTX_TREE_TMIN, as their shadow rays), else 0.
float3 rtxAmbient(float3 raster, float3 diffuseWeight, float3 world, float3 n, float2 pixel, float tMin)
{
    if (rsh.light.x <= 0.5)
    {
        return raster;
    }
    // (the split's later passes: the first's ray; from the third on none of its light, nor the fill's share)
    int slot = glRaySlot();
    if (gl_sunPass >= 3)
    {
        rtxLightVisibility = 0;
        return 0;
    }
    RtxSkyLight l;
    if (gl_sunPass == 2 && slot < GL_RAY_CACHE)
    {
        l.bounce = gl_rayCache[slot].rgb;
        l.visibility = gl_rayCache[slot].a;
    }
    else
    {
        l = rtxSkyLight(world, n, pixel, tMin);
        if (gl_sunPass == 1)
        {
            gl_diffHitT = l.t;
            if (slot < GL_RAY_CACHE)
            {
                gl_rayCache[slot] = float4(l.bounce, l.visibility);
            }
        }
    }
    rtxLightVisibility = l.visibility;
    if (rsh.light.w > 0.5)
    {
        gl_guideAlbedo = float4(l.visibility.xxx, RTX_LIGHT_VIEW_MARK);
    }
    return raster * l.visibility + diffuseWeight * l.bounce;
}

// The share of the raster's fill light that stays (the visibility once traced, else 1).
float rtxLightShare()
{
    return rtxLightVisibility >= 0 ? rtxLightVisibility : 1;
}

#endif

#endif
