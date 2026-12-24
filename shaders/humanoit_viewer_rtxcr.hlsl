// The realistic look's fine strands (humanoit_viewer_strands.hlsl), lit by NVIDIA's RTX Character Rendering
// (github.com/NVIDIA-RTX/RTXCR) far-field hair BCSDF in place of Humanoit's formula. Built only with a checkout of it
// (HUMANOIT_RTXCR_DIR in CMakeLists.txt), whose headers this includes: nothing of them is in this repository.
//
// This software contains source code provided by NVIDIA Corporation, under the NVIDIA RTX SDKs License.

#include <rtxcr/HairFarFieldBCSDF.hlsli>

#define SHADE_STRAND ShadeStrandRtxcr
#include "humanoit_viewer_strands.hlsl"

// A hair's: the width of its highlights along it, its index of refraction and how far its scales stand off, in degrees.
static const float ROUGHNESS = 0.24;
static const float REFRACTION = 1.55;
static const float SCALES = 3;
// The share of light the BCSDF's diffuse lobe takes: what strands pass on to each other, which gives pale hair its color.
static const float SHARED = 0.45;
// Strands scatter light all around, skin only outwards: the lamps' exposure that has the hair as bright as Humanoit's formula.
static const float STRAND_EXPOSURE = 2.4;
// The studio's fill and rim lights are strong for the skin's edges; Humanoit's hair takes a small part of them too.
static const float OTHER_LAMPS = 0.22;

float3 ShadeStrandRtxcr(float3 rest, float3 strand, float3 v, float3 dye, float shade, float along, float arc)
{
    float3 size;
    t_Volume.GetDimensions(size.x, size.y, size.z);
    const float3 cell = 1 / size;
    const float3 q = ((rest - g_HairGrid.xyz) * g_HairGrid.w + 0.5) * cell;

    RTXCR_HairMaterialData hair;
    hair.baseColor = StrandPigment(dye, shade, along, arc);
    hair.longitudinalRoughness = ROUGHNESS * (0.85 + 0.3 * saturate((shade - 0.72) / 0.56));
    hair.azimuthalRoughness = hair.longitudinalRoughness;
    hair.ior = REFRACTION;
    hair.eta = 1 / REFRACTION;
    hair.fresnelApproximation = 1;
    hair.absorptionModel = RTXCR_HairAbsorptionModel_Color;
    hair.melanin = 0;
    hair.melaninRedness = 0;
    hair.cuticleAngleInDegrees = SCALES;
    RTXCR_HairMaterialInteractionBcsdf fiber = RTXCR_CreateHairMaterialInteractionBcsdf(hair, hair.baseColor, SHARED,
        hair.longitudinalRoughness);
    // The dye is the finished hair's color, RTXCR's color models are for one of the many strands light meets in it, much
    // clearer. Few are met here, so that light through one comes out as the dye.
    fiber.absorptionCoefficient = -0.5 * log(clamp(hair.baseColor, 0.001, 1));

    // The strand along x, the side towards the eye along z.
    const float3 across = normalize(cross(v, strand) + 1e-7);
    const float3x3 basis = float3x3(strand, across, cross(strand, across));
    RTXCR_HairInteractionSurface surface;
    surface.incidentRayDirection = mul(basis, v);
    surface.shadingNormal = float3(0, 0, 1);
    surface.tangent = float3(1, 0, 0);

    float3 light = 0;
    [unroll]
    for (int i = 0; i < 4; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float reach = Transmittance(q, cell * normalize(mul((float3x3)g_HairToWorld, l)));
        float3 direct, passed;
        float pdf;
        RTXCR_HairFarFieldBcsdfEval(surface, fiber, mul(basis, l), surface.incidentRayDirection, direct, passed, pdf);
        // The light passed on gets around the strands in its way.
        light += STRAND_EXPOSURE * (i == 0 ? 1 : OTHER_LAMPS) * Lamp(i) * (reach * direct + sqrt(reach) * passed);
    }

    // The sky's light comes from everywhere: what the BCSDF gives is the share the strand doesn't absorb.
    const float around = t_Volume.SampleLevel(s_Volume, q, 0).g;
    const float sky = exp(-1.9 * g_HairFinish.w * around / max(0.002, 1 - around));
    light += g_SkyColor.rgb * sky * lerp(exp(-2 * fiber.absorptionCoefficient), hair.baseColor, SHARED);
    return light;
}
