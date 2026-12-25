// The eyes: an iris under a wet cornea that bends what's seen of it, between lids that shade the ball and leave a line
// of tears along the lower one.
//
// Ported from Humanoit (github.com/azakhary/humanoit, src/portrait/cornea.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: humanoit_viewer.hlsl has its text. Lengths are in millimetres of
// Humanoit's eye, 26.18 across its texture, whose alpha is the iris' relief
// (exports since the end of 2026 have that as a normal map: gltf_character.cpp's RestoreHeight).

static const float EYE_DIAMETER = 26.18;
// Humanoit's default iris, which is what the other colors (eye_colors.ts) are painted for.
static const float EYE_IRIS_RADIUS = 6.04;
#define LID_STATIONS 33

float Bell(float x)
{
    return exp(-x * x);
}

struct EyeSurface
{
    float3 color;    // the iris and the white, as the lids shade them
    float3 diffuseNormal;
    float3 wetNormal;
    float2 irisPoint; // where the ray meets the iris, in its radii
    float corneal;
    float across;    // from the nose to the temple between the lids' corners
    float above;     // to the upper and from the lower lid
    float below;
    float open;
    float opening;   // between the lids
    float corners;
};

float2 EyeLids(uint eye, uint station)
{
    const float4 pair = g_EyeLids[eye * 17 + station / 2];
    return (station & 1) != 0 ? pair.zw : pair.xy;
}

// rest: the point in the model's own pose, as the lids are; axes: the eye's right, up and front in the world.
EyeSurface LookIntoEye(int eye, float2 uv, float3 rest, float3 normal, float3x3 axes, float3 v)
{
    EyeSurface s;
    const float2 q = (uv - 0.5) * EYE_DIAMETER - float2(eye == 0 ? -0.37 : 0.37, -1.18);
    const bool own = g_EyeLife.y == 0;
    const bool creator = own && g_Eye.w > 1.5;
    const float radius = own ? g_Eye.x : EYE_IRIS_RADIUS;
    const float ior = creator ? 1.41 : 1.336;
    const float r = length(q) / radius;
    s.corneal = 1 - smoothstep(0.78, 1.12, r);
    const float2 dome = q / (radius * 1.39);
    const float3 cap = normalize(float3(dome, sqrt(max(0.01, 1 - dot(dome, dome)))));
    // The frontal ray's bend is left out: the texture has the iris as it's seen from the front.
    const float3 ray = refract(-mul(axes, v), cap, 1 / ior);
    const float3 axial = refract(float3(0, 0, -1), cap, 1 / ior);
    const float chamber = (1.05 + 3.1 * g_Eye.y) * max(0, 1 - r * r);
    float2 travel = (ray.xy / max(0.32, -ray.z) - axial.xy / max(0.32, -axial.z)) * chamber;
    if (g_Eye.w > 0 && dot(travel, travel) > 1e-6)
    {
        // At grazing angles the ray would come out beyond the iris: it gets no further than its rim.
        const float d = dot(q, normalize(travel));
        const float reach = max(0.001, sqrt(max(0, d * d + radius * radius - dot(q, q))) - d);
        travel *= rsqrt(1 + dot(travel, travel) / (reach * reach));
    }
    s.irisPoint = (q + travel) / radius;
    // The pupil opens and closes, the iris' rim and the vessels stay.
    const float2 inner = q + travel;
    const float2 pulse = inner * g_EyeLife.x * (1 - smoothstep(0.33, 0.94, length(inner) / radius));
    const float2 through = uv + (travel - pulse) / EYE_DIAMETER;
    const float4 stroma = t_BaseColor.Sample(s_Surface, through);
    const float4 fibre = t_BaseColor.Sample(s_Surface, through - travel * 0.105 / EYE_DIAMETER);
    float3 tissue = lerp(stroma.rgb, fibre.rgb, 0.33 * fibre.a);
    tissue *= 1 + (creator ? 0.08 : 0.39) * (stroma.a - 0.5);
    s.color = lerp(tissue, dot(tissue, float3(0.28, 0.59, 0.13)), 0.14 * s.corneal);

    const float4 span = g_EyeSpan[eye];
    s.across = clamp((abs(rest.x) - span.x) / span.y, 0, 0.99999);
    const float slot = s.across * (LID_STATIONS - 1);
    const float2 lid = lerp(EyeLids(eye, uint(slot)), EyeLids(eye, uint(slot) + 1), frac(slot));
    s.above = (lid.x - rest.y) / span.z;
    s.below = (rest.y - lid.y) / span.z;
    s.opening = max(0, (lid.x - lid.y) / span.z);
    s.open = smoothstep(0.12, 2.8, s.opening);
    s.corners = smoothstep(0.02, 0.31, s.across) * (1 - smoothstep(0.76, 1, s.across));
    float contact = (0.16 + 0.84 * smoothstep(-0.6, 4.8, s.above)) * (0.33 + 0.67 * smoothstep(-0.13, 1.87, s.below));
    contact *= lerp(0.47, 1, s.corners);
    s.color *= contact * lerp(float3(1.23, 0.77, 0.74), 1, s.corners);

    // Diffuse light reaches a slightly hollow iris; what the surface reflects, the cornea's bulge.
    s.wetNormal = normalize(lerp(normal, mul(cap, axes), s.corneal));
    float2 tilt = -(g_Eye.w > 0 ? inner : q) * 0.049;
    if (creator)
    {
        const float3 map = t_Normal.Sample(s_Surface, through).xyz * 2 - 1;
        tilt += map.xy / max(map.z, 0.05);
    }
    s.diffuseNormal = normalize(lerp(normal, normalize(mul(float3(tilt, 1), axes)), s.corneal));
    return s;
}

// What the eye's surface adds to its diffuse light: the lamps' panels and the sky in it, light the cornea gathers on the
// iris, and the line of tears.
float3 EyeShine(EyeSurface s, float3x3 axes, float3 v)
{
    static const float3 UP = float3(0, 1, 0);
    const float3 r = reflect(-v, s.wetNormal);
    const float fresnel = 0.022 + 0.978 * pow(1 - saturate(dot(s.wetNormal, v)), 5);
    const float lower = s.below - 0.25 - 0.035 * sin(41 * s.across);
    const float aa = max(0.04, 0.55 * fwidth(s.below));
    const float meniscus = Bell(lower / (0.065 + aa)) * 0.11 / (0.065 + aa) + 0.14 * Bell((lower - 0.12) / (0.24 + aa));
    const float visibility = smoothstep(-0.27, 0.66, s.above) * smoothstep(-0.19, 0.67, s.below) * s.open;
    const float glintAA = clamp(0.45 * length(fwidth(r)), 0.008, 0.23);
    float3 shine = 0;
    float3 film = 0;
    float3 focused = 0;
    for (int i = 0; i < 4; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float3 power = g_LightColor[i].rgb * g_LightDirection[i].w * PI;
        const float3 right = normalize(cross(UP, l) + 1e-5);
        // A broad diffuser and its narrower side strip.
        float2 panel = float2(dot(r, right), dot(r, cross(l, right)));
        const float facing = smoothstep(0.5, 0.95, dot(r, l));
        panel.y += 0.061;
        const float distanceToLight = length(max(abs(panel) - float2(0.092, 0.053), 0)) - 0.051;
        float box = 1 - smoothstep(-glintAA, glintAA + 0.011, distanceToLight);
        box *= 0.68 + 0.32 * smoothstep(-0.08, 0.08, panel.y);
        box *= 1 - 0.45 * Bell((panel.x - 0.066) / (0.007 + 0.28 * glintAA));
        const float strip = Bell((panel.x + 0.201) / (0.016 + glintAA)) * Bell(panel.y / 0.088);
        shine += power * facing * (box * 25 + strip * 9 + exp(-11 * dot(panel, panel)) * 1.92);
        // A soft crescent opposite the lamp.
        const float3 source = mul(axes, l);
        focused += power * smoothstep(0.08, 0.48, -dot(s.irisPoint, source.xy)) * max(0, source.z) * Bell((length(s.irisPoint) - 0.68) / 0.21);
        film += power * max(0, l.y) * (0.044 + 0.33 * Bell(dot(r - l, right) / 0.28));
    }
    const float sky = smoothstep(-0.18, 0.55, r.y);
    const float3 reflected = shine + float3(0.68, 0.97, 1.38) * sky * (0.31 + 0.69 * s.corneal);
    const float gloss = lerp(0.09, 1.55, g_Eye.z);
    float3 light = s.color * focused * s.corneal * 0.34;
    light += gloss * visibility * lerp(0.18, 1, s.corneal) * min(0.22, fresnel) * reflected;
    light += gloss * s.open * meniscus * film * s.corners * (0.68 + 0.19 * sin(127 * s.across) + 0.13 * cos(69 * s.across));
    return light;
}
