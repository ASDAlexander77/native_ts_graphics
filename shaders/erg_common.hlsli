// erg: what its scene's shaders share: the frame's constants, the light, the haze and the vignette.
//
// Positions are relative to the camera (between the eyes, with two), in metres, y up. ERG_MULTIVIEW: both eyes in one
// pass, a layer each (SV_ViewID).

struct EyeConstants
{
    // rows: a position's clip coordinates (reversed depth, the far plane at infinity)
    float4 clip[4];
    // where the eye is from the camera, and the way it looks
    float4 offset;
    float4 forward;
    // the ray through a point of the image: base + across * x + up * y, x and y in -1..1
    float4 rayBase;
    float4 rayAcross;
    float4 rayUp;
    float4 unused[7];
};

cbuffer Constants : register(b0)
{
    EyeConstants g_eyes[2];
    // each ring of the ground: its first corner (x, z), and that corner's lattice point (modulo 4 HEIGHTS)
    float4 g_rings[4];
    // the lattice points of the ring where the one inside it covers it: between (x, y) and (z, w)
    float4 g_holes[4];
    // towards the sun; w: the vignette, 0 to 1
    float4 g_sun;
    // the camera: its height, and its x and z modulo RIPPLES; w: the slope under which there must be ground, for a
    // test to see its gaps (or 0)
    float4 g_camera;
    // the moved sand: the camera's x and z modulo SAND_REPEATS, and the middle of its windows
    float4 g_sand;
    // the creature's shadow map: rows, a position's place in it, -1..1, and how near to the sun it is, 0 to 1
    float4 g_light[3];
    float4 g_unused[2];
};

// how the camera's place in g_sand repeats: a whole number of every window's
static const float SAND_REPEATS = 4096.0;

static const float3 SUN_LIGHT = float3(3.3, 2.65, 1.95);
static const float3 SKY_LIGHT = float3(0.17, 0.22, 0.31);
static const float3 GROUND_LIGHT = float3(0.17, 0.11, 0.06);
static const float3 HAZE = float3(0.62, 0.5, 0.38);
static const float3 ZENITH = float3(0.09, 0.2, 0.5);
// the haze is complete before the ground ends (2560 m)
static const float HAZE_FULL = 2450.0;

#ifdef ERG_MULTIVIEW
#define VIEW_INPUT , uint viewId : SV_ViewID
#define VIEW viewId
#else
#define VIEW_INPUT
#define VIEW 0
#endif

float4 toClip(uint view, float3 position)
{
    const EyeConstants eye = g_eyes[view];
    const float4 p = float4(position, 1.0);
    return float4(dot(eye.clip[0], p), dot(eye.clip[1], p), dot(eye.clip[2], p), dot(eye.clip[3], p));
}

// (seen: how much of the sun is)
float3 sunlit(float3 colour, float3 normal, float seen)
{
    const float3 ambient = lerp(GROUND_LIGHT, SKY_LIGHT, normal.y * 0.5 + 0.5);
    return colour * (SUN_LIGHT * seen * saturate(dot(normal, g_sun.xyz)) + ambient);
}

float3 hazed(float3 colour, float3 position)
{
    const float d = length(position);
    const float clear = exp(-pow(d / 1100.0, 1.4)) * saturate((HAZE_FULL - d) / 400.0);
    return lerp(HAZE, colour, clear);
}

// What the vignette leaves of a colour: all of it up to 30 degrees from where the eye looks, nothing from 50.
float vignette(uint view, float3 position)
{
    const float3 direction = normalize(position - g_eyes[view].offset.xyz);
    const float angle = degrees(acos(clamp(dot(direction, g_eyes[view].forward.xyz), -1.0, 1.0)));
    return 1.0 - g_sun.w * smoothstep(30.0, 50.0, angle);
}
