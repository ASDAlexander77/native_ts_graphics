// The Golden Line's puff atlas, baked at start-up: a port of golden-line's src/effects/puff-atlas.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// puff_density_cs fills a 128^3 volume with one variant's cauliflower (lobes blended into one body,
// eroded by turbulence, torn for the wispy variants); puff_march_cs marches it toward the viewer for
// each texel of the variant's tile, lighting every sample from six directions (eight growing steps toward
// each light; two exponentials stand in for multiple scattering). examples/golden_line/golden_line_puffs.ts runs both for
// the sixteen variants in turn.

#include <donut/shaders/binding_helpers.hlsli>

static const uint TILE = 256;
static const uint GRID = 128;
static const uint SPHERES = 40;
static const uint COLS = 4;
static const float PERLIN_PERIOD = 16;

struct PuffPush
{
    uint tile;
    uint pad0;
    uint pad1;
    uint pad2;
};

DECLARE_PUSH_CONSTANTS(PuffPush, push, 0, 0);

Texture3D<float4> t_perlin : register(t0);
// per variant: 40 lobes (centre, radius), then (seed xyz, wispy)
StructuredBuffer<float4> t_variants : register(t2);
SamplerState s_wrap : register(s0);
SamplerState s_clamp : register(s1);

// Gradient noise read from a small tiling volume.
float gradientNoise(float3 x)
{
    return t_perlin.SampleLevel(s_wrap, x / PERLIN_PERIOD, 0).r * 2 - 1;
}

#ifdef PUFF_DENSITY

VK_IMAGE_FORMAT("rgba8") RWTexture3D<float4> u_volume : register(u0);

[numthreads(4, 4, 4)]
void puff_density_cs(uint3 id : SV_DispatchThreadID)
{
    uint base = push.tile * (SPHERES + 1);
    float4 seedWispy = t_variants[base + SPHERES];
    float3 seed = seedWispy.xyz;
    float wispy = seedWispy.w;
    float3 p = (float3(id) + 0.5) / GRID * 2 - 1;

    // Gentle domain warp so no lobe stays a perfect sphere (torn variants warp much harder).
    float warpAmount = lerp(0.07, 0.24, wispy);
    float3 warp = float3(
        gradientNoise(p * 2.1 + seed),
        gradientNoise(p * 2.1 + (seed + float3(19.1, 7.3, 3.9))),
        gradientNoise(p * 2.1 + (seed + float3(5.7, 31.2, 13.4))));
    float3 q = p + warp * warpAmount;

    float sdf = 10;
    for (uint i = 0; i < SPHERES; i++)
    {
        float4 s = t_variants[base + i];
        float d = length(q - s.xyz) - s.w;
        float k = 0.055;
        float h = max(k - abs(sdf - d), 0) / k;
        sdf = min(sdf, d) - h * h * k * 0.25;
    }

    // Turbulence billows: |noise| makes round bumps separated by sharp creases, the cauliflower look.
    float b1 = abs(gradientNoise(q * 4.6 + seed * 1.7));
    float b2 = abs(gradientNoise(q.zxy * 9.7 + seed * 2.3));
    float b3 = abs(gradientNoise(q.yzx * 20.5 + seed * 3.1));
    sdf += 0.07 - (b1 * 0.19 + b2 * 0.112 + b3 * 0.056);

    // A firm but soft skin, with uneven interior density.
    float body = smoothstep(0.035, -0.05, sdf);
    float grain = clamp(gradientNoise(q * 7.3 + seed * 0.61) * 0.55 + 0.78, 0.3, 1.0);
    float rho = body * grain;

    // Ragged wisps trailing just outside the skin.
    float wn = gradientNoise(q * 3.4 + seed * 4.2) + gradientNoise(q * 7.9 + seed * 5.9) * 0.55;
    float halo = smoothstep(0.2, 0.0, sdf) * smoothstep(0.08, 0.75, wn) * 0.16;
    rho = max(rho, halo);

    // Torn variants are eaten into by large holes and stretched shreds.
    float tear = gradientNoise(q * float3(2.6, 3.9, 3.0) + seed * 7.7)
        + gradientNoise(q * float3(5.8, 8.1, 6.4) + seed * 9.1) * 0.6;
    float shred = smoothstep(-0.12, 0.62, tear);
    rho *= lerp(1.0, shred * 0.72, wispy);

    rho *= smoothstep(0.97, 0.84, length(p));
    u_volume[id] = float4(saturate(rho), 0, 0, 1);
}

#else

Texture3D<float4> t_volume : register(t1);
VK_IMAGE_FORMAT("rgba8") RWTexture2D<float4> u_atlasA : register(u0);
VK_IMAGE_FORMAT("rgba8") RWTexture2D<float4> u_atlasB : register(u1);

float sampleRho(float3 p)
{
    return t_volume.SampleLevel(s_clamp, p * 0.5 + 0.5, 0).r;
}

// Short, growing steps toward the light: contact creases first, then the broad body of the puff.
static const float STEPS[8] = { 0.028, 0.04, 0.056, 0.078, 0.108, 0.15, 0.2, 0.27 };
// Direction and extinction for: +X, +Y, -X, -Y, front, behind.
static const float4 LIGHTS[6] = {
    float4(1, 0, 0, 8.5), float4(0, 1, 0, 8.5), float4(-1, 0, 0, 8.5), float4(0, -1, 0, 8.5), float4(0, 0, 1, 7.5), float4(0, 0, -1, 6.0)
};

[numthreads(8, 8, 1)]
void puff_march_cs(uint2 id : SV_DispatchThreadID)
{
    float3 xy = float3((float2(id) + 0.5) / TILE * 2 - 1, 0);
    float T = 1;
    float4 sideA = 0;
    float2 sideB = 0;      // front, behind
    float thick = 0;
    float dz = 2.0 / GRID;
    for (uint i = 0; i < GRID; i++)
    {
        float z = 1 - (i + 0.5) * dz;          // front (+Z) to back
        float3 p = float3(xy.x, xy.y, z);
        float rho = sampleRho(p);
        if (rho > 0.006)
        {
            float a = 1 - exp(rho * dz * -15.0);
            float w = T * a;
            float through[6];
            for (uint l = 0; l < 6; l++)
            {
                float4 light = LIGHTS[l];
                float tau = 0;
                float travelled = 0;
                for (uint k = 0; k < 8; k++)
                {
                    float len = STEPS[k];
                    tau += sampleRho(p + light.xyz * (travelled + len * 0.5)) * len;
                    travelled += len;
                }
                // Two exponentials stand in for multiple scattering: crisp creases that never fall to black.
                float t = tau * light.w;
                through[l] = exp(-t) * 0.68 + exp(t * -0.22) * 0.32;
            }
            sideA += float4(through[0], through[1], through[2], through[3]) * w;
            sideB += float2(through[4], through[5]) * w;
            thick += rho * dz;
            T *= 1 - a;
        }
        if (T < 0.004)
        {
            break;
        }
    }
    uint2 at = uint2((push.tile % COLS) * TILE, (push.tile / COLS) * TILE) + id;
    u_atlasA[at] = saturate(sideA);
    u_atlasB[at] = saturate(float4(sideB.x, sideB.y, 1 - T, thick * 1.4));
}

#endif
