// humanoit_viewer's constants of a frame (humanoit_viewer.ts' FRAME_...).
//
// Matrices are by columns for column vectors, as glTF's: read as row-major, they're for mul(vector, matrix).
#pragma pack_matrix(row_major)

#include <donut/shaders/binding_helpers.hlsli>

cbuffer c_Frame : register(b0)
{
    float4x4 g_ViewProj;
    float4x4 g_ShadowViewProj;
    float4x4 g_ClipToWorld;
    float4 g_CameraPosition; // w: exposure
    float4 g_CameraForward;  // w: the shadow map's texel, in world units
    float4 g_LightDirection[4]; // towards the key, fill, edge and back lights; w: intensity
    float4 g_LightColor[4];
    float4 g_SkyColor;       // the hemisphere light's, times its intensity
    float4 g_GroundColor;
    float4 g_BackdropCenter; // w: the floor's height
    float4 g_BackdropEdge;   // w: the floor's radius
    float4 g_Focus;          // the character's middle; w: whether shadows are on
    float g_ViewMode;
    float g_ClothDetail;     // 1: the garments' materials and folds (humanoit_viewer_cloth.hlsli)
    float g_SkinDetail;      // how strong the skin's finest relief is (humanoit_viewer_skin.hlsli)
    float g_SkinGlow;        // how much light comes through thin skin and catches on its down (ThroughSkin)
    float4 g_ViewRight;
    float4 g_ViewUp;
    float4 g_HeadCenter;     // w: the head's radius
    // The anime look: shadow strength, softness, warmth and line weight; highlights, bands and inner lines.
    float4 g_Anime0;
    float4 g_Anime1;
    // The drawn head's (drawn_head.ts): its frame, in heights of the head.
    float4x4 g_HeadToWorld;
    float4x4 g_WorldToHead;
    float4 g_SkinTone;       // w: whether the head is drawn
    float4 g_HeadLight;      // towards the key light, in the head's frame; w: how far the jaw is open
    float4 g_HeadFill;       // the light opposite; w: how closed and unmoved the mouth is
    float4 g_HeadView;       // towards the camera; w: half the mouth's width
    float4 g_NeckAxis;       // w: the height of the body's opening
    float4 g_NeckCenter;
    float4 g_NeckFade;
    float4 g_OutlineRects[3];
    float4 g_Gaze;           // the irises' movement in the left and the right eye
    float4x4 g_HairToWorld;  // the solid locks' (hair_locks.ts) and the fine strands' (hair_strands.ts)
    // The fine strands': where their density volume starts, w: cells a metre (0 if they aren't drawn).
    float4 g_HairGrid;
    float4 g_HairFinish;     // gloss, dark roots, light tips, and how much they shade each other
    float4 g_HairStyle;      // half a strand's width, color contrast, pixels a metre 1 m away is (always there), exposure
    // The left and the right eye's, in the model's own pose (gltf_character.cpp's CopyEye): the axes that turned with it;
    // the lids' inner corner and how far the outer one is, and a millimetre of Humanoit's (0: not found); and the heights of
    // the upper and the lower lid at 33 places from corner to corner, two of them each.
    float4 g_EyeAxes[6];
    float4 g_EyeSpan[2];
    float4 g_EyeLids[34];
    // The makeup (humanoit_viewer_makeup.hlsli): how opaque foundation, eye makeup, blush and lipstick are, and how rough;
    // how opaque the concealer is, how metallic the eye makeup and the lipstick, and the concealer's roughness; how sharp the
    // eye makeup's edges are, its liner's strength, and whether there's any makeup.
    float4 g_PaintOpacity;
    float4 g_PaintFinish;
    float4 g_PaintExtra;
    float4 g_PaintShape;
    float4 g_PaintColor[6]; // foundation, concealer, blush, the eyes' powder and liner, lipstick
    // How far the expression takes the skin of the left and the right half of the face (skin_response.ts), 0 to 1: raised
    // brows, a frown, a squint, a smile; a sneer, pursed lips, an open jaw, a smile with a squint. And the mouth's left and
    // right corners pulled down, and how strong the skin's flush and its folds are (humanoit_viewer_folds.hlsli).
    float4 g_FaceUpper[2];
    float4 g_FaceLower[2];
    float4 g_FaceDetail;
    // How the skin looks other than its maps (skin_looks.ts, humanoit_viewer_looks.hlsli), as differences but for the gains
    // and the freckles: what its color is times, and whether there's any; how dense, large and dark freckles are, and how dense
    // on the body; more spots, pigment by the sun, mottling and flush; darker under the eyes, fine lines, dryness and roughness;
    // oil, oil on the forehead and nose, sweat, and the width of the oil's highlight (times); the reflections and the down
    // (times), how high the eyes' corners are in the model's own pose, and metres of Humanoit's a unit of it is (0: no eyes).
    float4 g_LookGain;
    float4 g_LookFreckles;
    float4 g_LookColor;
    float4 g_LookWear;
    float4 g_LookOil;
    float4 g_LookShine;
    // Another color of the hair than the export's (hair_colors.ts); w: how many metres the one below fades into it over (0: it
    // has the export's). The one it has grown out in from the scalp; w: how many metres. The brows'; w: whether they have one.
    float4 g_HairDye;
    float4 g_HairRoot;
    float4 g_BrowDye;
    float4 g_EyeLife;        // how much wider the pupils are, in shares of the iris; y: 1 if the irises have another color
    // The realistic look's light rig (light_moods.ts): its backdrop's colors, as the image has them, w: where; the middle of the
    // backdrop in the image, how dark the floor is, and how wide the key light's source is, in metres 1 m away (0: a point).
    float4 g_BackdropStops[4];
    float4 g_Studio;
    // The hair's accent color and the share of its locks that have it; and the lashes' color, w: whether they have another than
    // the export's (hair_colors.ts).
    float4 g_HairAccent;
    float4 g_LashDye;
};

// A lock's color, along it from 0 at the scalp to 1: locks of the accent color take it on a little way down.
float3 HairAccent(float3 color, float id, float along)
{
    return frac(id * 0.7548777 + 0.31) < g_HairAccent.w ? lerp(color, g_HairAccent.rgb, smoothstep(0.14, 0.44, along)) : color;
}

// The other color of the hair arc metres from the scalp, along the lock from 0 to 1: every lock (id) has grown out a little differently, and with seed, 0
// to 1, every strand. Mixed as densities, which keeps the dark tones in between.
float3 HairPigment(float arc, float id, float seed, float along)
{
    const float3 color = HairAccent(g_HairDye.rgb, id, along);
    if (g_HairRoot.w <= 0)
        return color;
    const float start = g_HairRoot.w * (0.77 + 0.32 * frac(id * 0.618034) + 0.15 * seed);
    return exp(lerp(log(max(g_HairRoot.rgb, 1e-4)), log(max(color, 1e-4)), smoothstep(start, start + g_HairDye.w, arc)));
}
