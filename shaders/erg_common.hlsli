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
    // the look, 0 to 2
    float4 g_look;
    float4 g_unused[1];
};

// how the camera's place in g_sand repeats: a whole number of every window's
static const float SAND_REPEATS = 4096.0;

struct Look
{
    // what the sun gives, and the sky and the ground's light into the shade
    float3 sunLight;
    float3 skyLight;
    float3 groundLight;
    // the sky at the horizon and overhead, and how fast the one becomes the other
    float3 horizon;
    float3 overhead;
    float rising;
    // around the sun
    float3 glow;
    // how far one sees, metres
    float clear;
    float3 sand;
};

// (assigned one by one: a static array of these is read wrongly on Vulkan)
Look lookNow()
{
    Look look;
    if (g_look.x == 0.0)
    {
        // a late afternoon
        look.sunLight = float3(3.9, 2.75, 1.6);
        look.skyLight = float3(0.2, 0.2, 0.22);
        look.groundLight = float3(0.16, 0.1, 0.055);
        look.horizon = float3(0.98, 0.68, 0.4);
        look.overhead = float3(0.3, 0.3, 0.3);
        look.rising = 3.2;
        look.glow = float3(2.0, 1.2, 0.55);
        look.clear = 1500.0;
        look.sand = float3(0.5, 0.31, 0.155);
    }
    else if (g_look.x == 1.0)
    {
        // bleached: the sun behind dust
        look.sunLight = float3(4.6, 4.0, 3.0);
        look.skyLight = float3(0.5, 0.44, 0.34);
        look.groundLight = float3(0.3, 0.23, 0.15);
        look.horizon = float3(2.0, 1.66, 1.15);
        look.overhead = float3(0.95, 0.82, 0.62);
        look.rising = 2.2;
        look.glow = float3(4.5, 3.8, 2.6);
        look.clear = 950.0;
        look.sand = float3(0.56, 0.41, 0.26);
    }
    else
    {
        // the last light
        look.sunLight = float3(3.9, 1.9, 0.75);
        look.skyLight = float3(0.1, 0.085, 0.1);
        look.groundLight = float3(0.08, 0.04, 0.025);
        look.horizon = float3(0.78, 0.33, 0.12);
        look.overhead = float3(0.085, 0.07, 0.085);
        look.rising = 3.6;
        look.glow = float3(2.2, 0.85, 0.22);
        look.clear = 2000.0;
        look.sand = float3(0.5, 0.3, 0.16);
    }
    return look;
}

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
    const Look look = lookNow();
    const float3 ambient = lerp(look.groundLight, look.skyLight, normal.y * 0.5 + 0.5);
    return colour * (look.sunLight * seen * saturate(dot(normal, g_sun.xyz)) + ambient);
}

// The sky in a direction, without the sun itself: brighter towards it, most of all low over the ground.
float3 skyColour(float3 direction)
{
    const Look look = lookNow();
    const float up = max(direction.y, 0.0);
    const float towards = saturate(dot(direction, g_sun.xyz) * 0.5 + 0.5);
    const float low = exp(-look.rising * up);
    float3 colour = lerp(look.overhead, look.horizon, low) * (0.62 + 0.38 * towards);
    colour += look.glow * (0.22 * pow(towards, 8.0) * low + 0.4 * pow(towards, 60.0) + 0.9 * pow(towards, 900.0));
    return colour;
}

// (into the sky behind: no edge where the ground ends)
float3 hazed(float3 colour, float3 position)
{
    const float d = length(position);
    const Look look = lookNow();
    const float clear = exp(-pow(d / look.clear, 1.4)) * saturate((HAZE_FULL - d) / 400.0);
    return lerp(skyColour(position / d), colour, clear);
}

// What the vignette leaves of a colour: all of it up to 30 degrees from where the eye looks, nothing from 50.
float vignette(uint view, float3 position)
{
    const float3 direction = normalize(position - g_eyes[view].offset.xyz);
    const float angle = degrees(acos(clamp(dot(direction, g_eyes[view].forward.xyz), -1.0, 1.0)));
    return 1.0 - g_sun.w * smoothstep(30.0, 50.0, angle);
}
