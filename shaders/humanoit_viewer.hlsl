// The character pass of humanoit_viewer: skinning, the studio lights and the materials of a Humanoit
// (github.com/azakhary/humanoit) export. The light rig's directions and colors are Humanoit's portrait
// rig (src/studio/rig-light.js):
//
//   MIT License
//
//   Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

#include "humanoit_viewer_common.hlsli"

PSInput character_vs(VSInput input)
{
    const float4x4 world = Skin(input.joints, input.weights);
    const float morph = g_Draw.withoutMorphs ? 0 : 1;
    PSInput output;
    output.rest = input.position + morph * input.morphPosition;
    output.neutral = input.position;
    output.world = mul(float4(output.rest, 1), world).xyz;
    output.color = input.color;
    if (g_Class == CLASS_FIBER || g_Class == CLASS_LASH)
    {
        // Hairs finer than a pixel are drawn a pixel wide and as much fainter. The tangent is half the hair's width.
        const float3 across = mul(input.tangent.xyz, (float3x3)world);
        const float width = 2 * length(across - g_CameraForward.xyz * dot(across, g_CameraForward.xyz)) * g_HairStyle.z
            / max(dot(output.world - g_CameraPosition.xyz, g_CameraForward.xyz), 1e-3);
        const float spread = clamp(1.16 / max(width, 1e-3), 1, 12);
        output.world += across * (spread - 1);
        output.color.a /= spread;
    }
    output.clip = mul(float4(output.world, 1), g_ViewProj);
    output.normal = mul(input.normal + morph * input.morphNormal, (float3x3)world);
    output.tangent = float4(mul(input.tangent.xyz, (float3x3)world), input.tangent.w);
    if (g_Class == CLASS_FABRIC && morph * dot(input.morphNormal, input.morphNormal) > 1e-6)
    {
        // Cloth that has turned took its tangent along.
        const float3 from = normalize(input.normal);
        const float3 to = normalize(input.normal + input.morphNormal);
        const float3 axis = cross(from, to);
        const float along = dot(from, to);
        const float3 t = input.tangent.xyz;
        output.tangent.xyz = mul(along * t + cross(axis, t) + axis * (dot(axis, t) / max(1 + along, 1e-3)), (float3x3)world);
    }
    output.texCoord = input.texCoord;
    output.shade = input.shade;
    output.thickness = input.thickness;
    const int eye = output.rest.x < 0 ? 3 : 0;
    output.eyeRight = normalize(mul(g_EyeAxes[eye].xyz, (float3x3)world) + 1e-9);
    output.eyeFront = normalize(mul(g_EyeAxes[eye + 2].xyz, (float3x3)world) + 1e-9);
    return output;
}

// --- Shadow map ----------------------------------------------------------------------------------

struct ShadowPSInput
{
    float4 clip : SV_Position;
    float2 texCoord : TEXCOORD;
    float alpha : ALPHA;
};

// VSInput without what the shadow pass has no use for.
struct ShadowVSInput
{
    float3 position : POSITION;
    float2 texCoord : TEXCOORD;
    float4 color : COLOR;
    uint4 joints : JOINTS;
    float4 weights : WEIGHTS;
    float3 morphPosition : MORPHPOSITION;
};

ShadowPSInput shadow_vs(ShadowVSInput input)
{
    ShadowPSInput output;
    output.clip = mul(mul(float4(input.position + (g_Draw.withoutMorphs ? 0 : 1) * input.morphPosition, 1), Skin(input.joints, input.weights)), g_ShadowViewProj);
    output.texCoord = input.texCoord;
    output.alpha = input.color.a;
    return output;
}

void shadow_ps(ShadowPSInput input)
{
    if (g_AlphaMode != 0)
        clip(t_BaseColor.Sample(s_Surface, MapUV(MAP_BASE_COLOR, input.texCoord)).a * g_BaseColor.a * input.alpha - (g_AlphaMode == 1 ? g_AlphaCutoff : 0.5));
}

// --- Light ---------------------------------------------------------------------------------------

float3 Hemisphere(float3 direction)
{
    return lerp(g_GroundColor.rgb, g_SkyColor.rgb, direction.y * 0.5 + 0.5);
}

// The studio as a reflection sees it: the hemisphere, and the key and fill lights as soft boxes whose
// edges the roughness blurs.
float3 Studio(float3 direction, float roughness)
{
    float3 light = Hemisphere(direction) * 0.35;
    for (int i = 0; i < 2; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float3 side = normalize(cross(float3(0, 1, 0), l));
        const float3 up = cross(l, side);
        const float2 p = float2(dot(direction, side), dot(direction, up)) / max(dot(direction, l), 1e-3);
        const float blur = 0.03 + roughness * 0.9;
        const float2 box = smoothstep(0.32 + blur, 0.32 - blur, abs(p));
        light += dot(direction, l) > 0 ? box.x * box.y * g_LightColor[i].rgb * g_LightDirection[i].w * 1.2 / (1 + 12 * blur) : 0;
    }
    return light;
}

// The split sum's second half, fitted (Karis, "Physically Based Shading on Mobile").
float3 EnvironmentBrdf(float3 f0, float roughness, float nDotV)
{
    const float4 c0 = float4(-1, -0.0275, -0.572, 0.022);
    const float4 c1 = float4(1, 0.0425, 1.04, -0.04);
    const float4 r = roughness * c0 + c1;
    const float a004 = min(r.x * r.x, exp2(-9.28 * nDotV)) * r.x + r.y;
    const float2 ab = float2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}

// GGX with Smith's visibility and Schlick's Fresnel, times pi (as the lights' intensities are irradiance).
float3 Specular(float3 n, float3 v, float3 l, float3 f0, float roughness, float rim = 1)
{
    const float3 h = normalize(v + l);
    const float nDotL = saturate(dot(n, l));
    const float nDotV = max(dot(n, v), 1e-3);
    const float nDotH = saturate(dot(n, h));
    const float a = roughness * roughness;
    const float a2 = a * a;
    const float d = nDotH * nDotH * (a2 - 1) + 1;
    const float visibility = 0.5 / max(nDotL * sqrt(nDotV * nDotV * (1 - a2) + a2) + nDotV * sqrt(nDotL * nDotL * (1 - a2) + a2), 1e-4);
    const float3 fresnel = f0 + (rim - f0) * pow(1 - saturate(dot(v, h)), 5);
    return fresnel * (a2 / (d * d) * visibility * nDotL);
}

// Kajiya and Kay's highlight along a strand.
float StrandLobe(float3 strand, float3 v, float3 l, float power)
{
    const float tDotH = dot(strand, normalize(v + l));
    return smoothstep(-1, 0, tDotH) * pow(sqrt(saturate(1 - tDotH * tDotH)), power);
}

#include "humanoit_viewer_eyes.hlsli"
#include "humanoit_viewer_cloth.hlsli"
#include "humanoit_viewer_makeup.hlsli"
#include "humanoit_viewer_skin.hlsli"
#include "humanoit_viewer_folds.hlsli"
#include "humanoit_viewer_looks.hlsli"

// --- Character -----------------------------------------------------------------------------------

// A tangent frame from the screen's derivatives (Mikkelsen), for meshes without tangents.
void DerivativeFrame(float3 n, float3 world, float2 uv, out float3 tangent, out float3 bitangent)
{
    const float3 dx = ddx(world);
    const float3 dy = ddy(world);
    const float2 ux = ddx(uv);
    const float2 uy = ddy(uv);
    const float3 px = cross(dy, n);
    const float3 py = cross(n, dx);
    tangent = px * ux.x + py * uy.x;
    bitangent = px * ux.y + py * uy.y;
    const float scale = rsqrt(max(max(dot(tangent, tangent), dot(bitangent, bitangent)), 1e-30));
    tangent *= scale;
    bitangent *= scale;
}

// The light from behind that comes through ears, nostrils and fingers, red as it goes the deepest. After Humanoit's
// src/skin/diffusion.js with its default skin: Backlight 48, Penetration 4 mm, Forward scatter 45.
float3 ThroughSkin(float thickness, float3 normal, float3 v, float3 l)
{
    const float back = saturate(-dot(normal, l));
    const float phase = lerp(1, pow(saturate(-dot(l, v)), 4), 0.45);
    thickness = clamp(thickness, 0, 32);
    const float depth = thickness / (4 * (0.62 + 0.38 * back));
    return exp(-depth * float3(1, 2.45, 3.65)) * float3(0.86, 0.46, 0.32)
        * (0.48 * back * phase * (1 - smoothstep(19, 31, thickness)));
}

// The down of the skin, which light catches on along the outline: there too, Peach fuzz 22 and Specular level 52. (Pi: the
// lights' intensities here are divided by it.)
float SkinDown(float3 normal, float3 v, float3 l)
{
    return 3.14159265 * 0.19 * 0.22 * (0.52 * 1.56) * pow(1 - saturate(dot(normal, v)), 3) * (0.14 + 0.86 * saturate(dot(normal, l)));
}

PSOutput Shade(PSInput input, bool front)
{
    const float4 texel = ClothTexel(input.texCoord);
    float4 base = texel * g_BaseColor * input.color;
    if (IsDyed())
        base.rgb = texel.rgb * Dye(input.color.rgb);
    if (g_AlphaMode == 0)
        base.a = 1;
    base.a = ClothCoverage(base.a, texel, input.shade.xy);
    if (g_Class == CLASS_LASH)
        // Fainter towards their tips and edges (as eyes.js).
        base.a *= (1 - 0.59 * smoothstep(0.52, 1, input.texCoord.y)) * (1 - 0.46 * smoothstep(0.26, 0.5, abs(input.texCoord.x - 0.5)));
    if (g_AlphaMode == 1)
        clip(base.a - g_AlphaCutoff);
    if (g_AlphaMode == 2)
        clip(g_Draw.solidPass ? base.a - 0.75 : base.a - 0.004);

    const float3 v = normalize(g_CameraPosition.xyz - input.world);
    float3 geometric = normalize(input.normal);
    if (!front)
        geometric = -geometric;

    float3 tangent, bitangent;
    if (input.tangent.w != 0 && g_Class != CLASS_FIBER && g_Class != CLASS_LASH)
    {
        tangent = normalize(input.tangent.xyz - geometric * dot(geometric, input.tangent.xyz));
        bitangent = cross(geometric, tangent) * (input.tangent.w * (front ? 1 : -1));
    }
    else
        DerivativeFrame(geometric, input.world, input.texCoord, tangent, bitangent);

    float3 n = geometric;
    if (g_HasNormalMap)
    {
        float3 map = t_Normal.Sample(s_Surface, MapUV(MAP_NORMAL, input.texCoord)).xyz * 2 - 1;
        map.xy *= g_NormalScale;
        n = normalize(tangent * map.x + bitangent * map.y + geometric * max(map.z, 1e-3));
    }

    const float4 mr = t_MetallicRoughness.Sample(s_Surface, MapUV(MAP_METALLIC_ROUGHNESS, input.texCoord));
    float metallic = g_Metallic * mr.b;
    float roughness = clamp(g_Roughness * mr.g, 0.08, 1);
    int materialClass = g_Class;
    float3 color = base.rgb;
    if (materialClass == CLASS_LASH)
        materialClass = CLASS_FIBER;
    if (g_ViewMode == VIEW_CLAY)
    {
        color = 0.42;
        metallic = 0;
        roughness = 0.62;
        materialClass = CLASS_STANDARD;
    }

    const float2 shade = saturate(input.shade.xy) * g_ClothDetail;
    const bool detailed = materialClass == CLASS_FABRIC && g_ClothDetail > 0;
    ClothSurface cloth = (ClothSurface)0;
    if (detailed)
    {
        // A boot's maps have the weave of cloth.
        if (g_Cloth >= CLOTH_UPPER && g_Cloth <= CLOTH_THREAD)
            color = g_BaseColor.rgb * input.color.rgb;
        cloth = MakeCloth(g_Cloth, input.texCoord, shade, color, n, geometric, tangent, bitangent, roughness, saturate(dot(geometric, v)));
        color = cloth.color;
        n = cloth.normal;
        roughness = cloth.roughness;
    }

    const int eye = input.rest.x < 0 ? 1 : 0;
    const bool wetEye = materialClass == CLASS_EYE && g_EyeSpan[eye].z > 0 && g_ViewMode != VIEW_NORMALS;
    const float3x3 axes = float3x3(input.eyeRight, cross(input.eyeFront, input.eyeRight), input.eyeFront);
    EyeSurface surface = (EyeSurface)0;
    if (wetEye)
    {
        surface = LookIntoEye(eye, input.texCoord, input.rest, geometric, axes, v);
        // The bulge of the cornea comes through lids that are closing (but not at their corners).
        clip(surface.above + 0.5 + surface.opening + 8 * saturate(1 - 12 * min(surface.across, 1 - surface.across)));
        color = surface.color * g_BaseColor.rgb;
        n = surface.diffuseNormal;
    }

    // What little light gets into the nostrils and other hollows is red (gltf_character.cpp's MeasureVisibility).
    float hollow = materialClass == CLASS_SKIN ? saturate((input.color.a - 0.28) / 0.44) : 1;
    Paint paint = (Paint)0;
    float3 painted = color;
    SkinRelief relief = (SkinRelief)0;
    SkinMotion motion = (SkinMotion)0;
    motion.oil = 1;
    motion.lit = 1;
    SkinLook look = (SkinLook)0;
    look.film = 1;
    look.specular = 1;
    look.down = 1;
    float3 shine = n; // the normal of what's reflected
    if (materialClass == CLASS_SKIN)
    {
        relief = FindRelief(input.neutral, input.shade.xy, MapUV(MAP_NORMAL, input.texCoord), hollow);
        const bool folds = g_FaceDetail.z + g_FaceDetail.w > 0;
        if (folds)
        {
            motion = MoveSkin(input.neutral, input.shade, hollow);
            relief.rise += motion.rise;
            color *= motion.tint;
            roughness = clamp(roughness + motion.roughness, 0.08, 1);
        }
        if (g_LookGain.w > 0)
        {
            look = LookAtSkin(input.neutral, input.shade, hollow);
            relief.rise += look.rise;
            color = saturate(color * look.tint);
            roughness = clamp(roughness + look.roughness, 0.08, 1);
        }
        if (g_SkinDetail > 0 || folds || g_LookGain.w > 0)
        {
            shine = ReliefNormal(relief, n, input.neutral, input.world);
            color *= relief.tint;
            roughness = clamp(roughness + relief.roughness, 0.08, 1);
        }
        paint = FindPaint(input.shade.xyz, hollow);
        color = ColorSkin(paint, color);
        painted = ColorOver(paint, color);
        roughness = PaintRoughness(paint, roughness);
        metallic = PaintMetal(paint);
    }

    PSOutput output;
    output.diffuse = 0;
    if (g_ViewMode == VIEW_NORMALS)
    {
        output.color = float4(pow(shine * 0.5 + 0.5, 2.2), base.a);
        return output;
    }

    // Normal maps and interpolation can turn a normal away from the viewer.
    const float nDotV = max(dot(shine, v), 1e-3);
    float3 f0 = lerp(materialClass == CLASS_SKIN ? 0.028 : 0.04, painted, metallic);
    const float3 albedo = color * (1 - metallic);
    // Humanoit's shadows keep some of the light.
    const float key = lerp(1, (g_Studio.w > 0 && materialClass != CLASS_EYE
        ? SoftKeyLight(input.world, geometric, input.clip.xy) : KeyLight(input.world, geometric, materialClass == CLASS_EYE ? 5 : 2.5, input.clip.xy)), 0.76);
    const float3 reached = lerp(float3(0.05, 0.025, 0.02), 1, hollow * hollow * (3 - 2 * hollow));

    // The oil on the skin and the film on the lips, where they're bare; the light goes in through a smoother surface than
    // the one that reflects it.
    const float oil = lerp(clamp(0.3 + look.oil, 0, 0.9), 0.94, relief.wet) * BareSkin(paint) * motion.oil;
    // (How wide the oil's highlight is has nothing to do with how rough a look makes the skin under it.)
    const float film = lerp(clamp((roughness - look.roughness) * 0.6 * look.film, 0.08, 1), min(roughness * 0.6, 0.19), relief.wet);
    if (materialClass == CLASS_SKIN && (g_SkinDetail > 0 || g_FaceDetail.z + g_FaceDetail.w > 0 || g_LookGain.w > 0))
        n = normalize(lerp(n, shine, 0.35));

    float access;
    const float4 lamps = HairLight(input.world, geometric, access);

    float3 diffuse = Hemisphere(n) * access;
    float3 polish = 0;
    if (detailed)
        f0 *= lerp(cloth.reflection, 1, metallic);
    const float rim = detailed ? lerp(cloth.rim, 1, metallic) : 1;
    if (detailed && IS_HIDE(cloth.kind))
        diffuse *= 1 - 0.8 * smoothstep(0.55, 0.96, shade.x);
    const float3 ambient = diffuse * albedo;
    float3 specular = 0;
    float3 strand = 0;
    if (materialClass == CLASS_HAIR)
    {
        // The anisotropy map: the direction of the highlight's wide axis, across the strand.
        const float3 map = t_Anisotropy.Sample(s_Surface, MapUV(MAP_ANISOTROPY, input.texCoord)).xyz;
        float s, c;
        sincos(g_AnisotropyRotation, s, c);
        const float2 d = map.xy * 2 - 1;
        const float2 across = float2(d.x * c - d.y * s, d.x * s + d.y * c);
        const float3 wide = tangent * across.x + bitangent * across.y;
        strand = cross(geometric, dot(wide, wide) > 1e-4 ? normalize(wide) : tangent);
    }

    for (int i = 0; i < 4; i++)
    {
        const float3 l = g_LightDirection[i].xyz;
        const float3 light = g_LightColor[i].rgb * g_LightDirection[i].w * lamps[i] * (i == 0 ? key : 1);
        const float nDotL = dot(n, l);
        if (materialClass == CLASS_HAIR)
        {
            // Light wraps around the strands; two highlights, the second tinted by the hair.
            diffuse += light * saturate(nDotL * 0.65 + 0.35) * 0.8;
            const float visible = saturate(dot(geometric, l) * 2 + 0.6);
            specular += light * visible * (0.10 * StrandLobe(normalize(strand + geometric * 0.08), v, l, 90)
                + 0.45 * color * StrandLobe(normalize(strand - geometric * 0.12), v, l, 24));
        }
        else if (materialClass == CLASS_FIBER)
            diffuse += light * saturate(nDotL);
        else
        {
            diffuse += light * saturate(nDotL);
            if (materialClass == CLASS_SKIN)
            {
                // Two lobes: the skin's surface, and the oil over it where it's bare.
                specular += look.specular * light * (1 + 1.52 * relief.wet) * lerp(Specular(shine, v, l, f0, roughness), Specular(shine, v, l, f0, film), oil);
                diffuse += g_SkinGlow * light * ThroughSkin(input.thickness, geometric, v, l);
                specular += g_SkinGlow * look.down * light * SkinDown(geometric, v, l);
            }
            else if (materialClass != CLASS_EYE)
                specular += light * Specular(n, v, l, f0, roughness, rim);
            if (detailed && IS_HIDE(cloth.kind))
                polish += light * Polish(cloth, input.texCoord, shade, v, l);
            if (materialClass == CLASS_FABRIC && !(detailed && cloth.kind != CLOTH_PLAIN))
                // The fuzz of the fibers at grazing angles.
                specular += light * saturate(nDotL) * 0.35 * albedo * pow(1 - nDotV, 3);
        }
    }

    const float3 r = reflect(-v, materialClass == CLASS_SKIN ? shine : n);
    // Grazing reflections of what's below the surface.
    const float horizon = saturate(1 + dot(r, geometric));
    if (wetEye)
    {
        diffuse *= lerp(1, 0.78, surface.corneal);
        specular = EyeShine(surface, axes, v);
    }
    else if (materialClass == CLASS_EYE)
    {
        // The iris under a smooth cornea; the lids shade the top of the ball.
        const float lids = lerp(0.55, 1, saturate(1 - geometric.y * 1.6));
        diffuse *= lids;
        const float fresnel = 0.025 + 0.975 * pow(1 - nDotV, 5);
        specular = access * Studio(reflect(-v, geometric), 0.02) * min(fresnel, 0.35) * lerp(0.25, 1, key);
    }
    else if (detailed && cloth.kind == CLOTH_METAL)
    {
        const float3 lit = diffuse * albedo + specular + access * MetalStudio(color, r, roughness, metallic);
        specular = lerp(specular, lit / (1 + 0.65 * lit) - diffuse * albedo, metallic);
    }
    else if (detailed && IS_HIDE(cloth.kind))
    {
        specular += polish;
        specular *= (1 - 0.81 * shade.x) / (1 + 2.62 * specular);
    }
    else if (detailed && cloth.kind != CLOTH_PLAIN)
        ; // no studio to reflect: only the lights
    else if (materialClass != CLASS_FIBER && materialClass != CLASS_HAIR)
        specular += look.specular * access * Studio(r, roughness) * EnvironmentBrdf(f0, roughness, nDotV) * horizon * horizon * (metallic > 0.5 ? 1 : 0.6)
            * (1 + 0.94 * relief.wet);

    // The mouth hides the studio from the teeth: what the key light doesn't reach reflects little.
    if (materialClass == CLASS_TEETH)
        specular *= lerp(0.06, 1, key) * dot(input.color.rgb, 1.0 / 3);

    if (materialClass == CLASS_SKIN)
    {
        // Where makeup lies over it, the skin's scattered light is as much less (composite_ps), and the makeup's, which
        // doesn't scatter, is in its place.
        const float bare = BareOfCover(paint);
        const float3 cover = max(0, painted - color * bare) * (1 - metallic);
        output.color = float4(specular * reached.r * hollow + diffuse * cover * reached, bare * motion.lit);
        output.diffuse = float4(diffuse * color * reached, dot(input.world - g_CameraPosition.xyz, g_CameraForward.xyz));
    }
    else
    {
        float3 light = diffuse * albedo + specular;
        if (detailed)
            light = HideInFolds(cloth, light, ambient, input.texCoord, shade);
        output.color = float4(light, g_AlphaMode == 2 && !g_Draw.solidPass ? base.a : 1);
        // What blends over the skin covers its diffuse light as well (the pipeline keeps its distance).
        output.diffuse = float4(0, 0, 0, g_AlphaMode == 2 && !g_Draw.solidPass ? base.a : 0);
    }
    return output;
}

PSOutput character_ps(PSInput input, bool front : SV_IsFrontFace)
{
    return Shade(input, front);
}

// --- Backdrop ------------------------------------------------------------------------------------

struct BackdropPSInput
{
    float4 clip : SV_Position;
    float2 ndc : NDC;
};

BackdropPSInput backdrop_vs(uint vertex : SV_VertexID)
{
    BackdropPSInput output;
    output.ndc = float2(vertex == 1 ? 3 : -1, vertex == 2 ? 3 : -1);
    output.clip = float4(output.ndc, 0, 1);
    return output;
}

// The image's colors for light, and the light for them.
float3 Encode(float3 light)
{
    light = saturate(light);
    return lerp(1.055 * pow(max(light, 1e-6), 1 / 2.4) - 0.055, light * 12.92, step(light, 0.0031308));
}

float3 Decode(float3 color)
{
    return lerp(pow((color + 0.055) / 1.055, 2.4), color / 12.92, step(color, 0.04045));
}

// How much of the floor around a point, reach metres far, something is over: falling off with its height, twice.
// Humanoit projects the character from above; here it's what the key light's shadow map has close to the floor.
float2 Contact(float3 ground, float reach, float2 falloff, int taps)
{
    float2 size;
    t_Shadow.GetDimensions(size.x, size.y);
    const float across = g_CameraForward.w * size.x; // the shadow map's width in metres, and its depth
    float2 sum = 0;
    for (int i = 0; i < taps; i++)
    {
        float s, c;
        sincos(2.3999632 * i, s, c);
        const float2 p = float2(c, s) * sqrt((i + 0.5) / taps) * reach;
        const float4 at = mul(float4(ground + float3(p.x, 0, p.y), 1), g_ShadowViewProj);
        const float depth = t_Shadow.SampleLevel(s_Shadow, float2(at.x * 0.5 + 0.5, 0.5 - at.y * 0.5), 0);
        const float height = (at.z - depth) * across * g_LightDirection[0].y;
        sum += depth < 1 && height > -0.004 ? exp(-max(height, 0) * falloff) : 0;
    }
    return sum / taps;
}

// A glow behind the character, and the studio's floor: a pool of light, a ring and the character's contact. After
// Humanoit's src/studio/floor.js.
PSOutput backdrop_ps(BackdropPSInput input)
{
    const float4 nearPoint = mul(float4(input.ndc, 1, 1), g_ClipToWorld);
    const float3 direction = normalize(nearPoint.xyz / nearPoint.w - g_CameraPosition.xyz);
    float3 color;
    if (g_ViewMode == VIEW_ANIME)
        color = lerp(g_BackdropCenter.rgb, g_BackdropEdge.rgb, smoothstep(0, 1.25, length(input.ndc * float2(0.75, 0.9))));
    else
    {
        // Humanoit's: an ellipse to the farthest corner, its colors mixed as the image has them.
        const float2 uv = float2(input.ndc.x, -input.ndc.y) * 0.5 + 0.5;
        const float t = length((uv - g_Studio.xy) / max(g_Studio.xy, 1 - g_Studio.xy)) * 0.70710678;
        const int from = t < g_BackdropStops[1].w ? 0 : t < g_BackdropStops[2].w ? 1 : 2;
        const float4 a = g_BackdropStops[from];
        const float4 b = g_BackdropStops[from + 1];
        const float3 mixed = lerp(a.rgb, b.rgb, saturate((t - a.w) / (b.w - a.w)));
        color = Decode(mixed) / max(g_CameraPosition.w, 1e-3);
    }
    const float t = (g_BackdropCenter.w - g_CameraPosition.y) / min(direction.y, -1e-4);
    if (direction.y < 0 && t > 0)
    {
        const float3 ground = g_CameraPosition.xyz + direction * t;
        const float r = length(ground.xz - g_Focus.xz);
        if (r < 1.8)
        {
            float shadow = 0;
            if (g_Focus.w != 0)
            {
                const float2 tight = Contact(ground, 0.03, float2(48, 7.5), 32);
                shadow = clamp(0.84 * tight.x + 0.34 * tight.y + 0.59 * Contact(ground, 0.25, 3.65, 64).x, 0, 0.97);
            }
            const float deep = g_ViewMode == VIEW_ANIME ? 1 : g_Studio.z;
            const float3 lit = lerp(float3(0.92, 0.94, 0.98), float3(0.71, 0.76, 0.84), deep);
            const float a = (0.4 + 0.36 * deep) * exp(-lerp(1.95, 1.6, deep) * r * r);
            const float ring = 0.22 * (1 - smoothstep(0, 0.6 * fwidth(r) + 0.0005, abs(r - 0.676)));
            const float opacity = 1 - (1 - a) * (1 - ring) * (1 - shadow);
            float3 floorColor = lerp(lerp(float3(0.62, 0.64, 0.71), float3(0.024, 0.028, 0.045), deep), lit, exp(-1.65 * r * r));
            floorColor = lerp(floorColor, lit, ring / (ring + a + 1e-5));
            floorColor = lerp(floorColor, float3(0.035, 0.035, 0.064), shadow / max(1e-4, opacity));
            const float exposure = max(g_CameraPosition.w, 1e-3);
            color = Decode(lerp(Encode(color * exposure), floorColor, opacity * smoothstep(0, 0.24, 1.8 - r))) / exposure;
        }
    }
    PSOutput output;
    output.color = float4(color, 1);
    output.diffuse = 0;
    return output;
}

// Brows and lashes over the finished skin, whose light would scatter into them: as the fine strands, the image's colors
// times their share.
float4 fiber_ps(PSInput input, bool front : SV_IsFrontFace) : SV_Target0
{
    const float4 light = Shade(input, front).color;
    return float4(Encode(light.rgb * g_CameraPosition.w) * light.a, light.a);
}
