/// <reference path="../donut_handles.d.ts" />
// glTF characters (examples/humanoit_viewer/gltf_character.cpp)

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class GltfCharacterHandle { private readonly __gltfCharacter: index; }

// What Donut_GetGltfCharacterCount counts.
enum GltfCharacterCount {
    Vertices = 0,
    Indices = 1,
    Draws = 2,
    Materials = 3,
    Textures = 4,
    Nodes = 5,
    Skins = 6,
    Animations = 7,
    Keys = 8,
    Expressions = 9
}

// A rigged glTF model (examples/humanoit_viewer/gltf_character.cpp, linked only into the examples that list it):
// a .glb or .gltf file, its path relative to the executable's directory or absolute, flattened for drawing.
// Null (after logging why) on failure; free it with Donut_DestroyGltfCharacter. Strings and data are
// valid as long as it is.
@nodrops declare function Donut_LoadGltfCharacter(path: string): GltfCharacterHandle;
@nodrops declare function Donut_DestroyGltfCharacter(gltfCharacter: GltfCharacterHandle): void;
@nodrops declare function Donut_GetGltfCharacterCount(gltfCharacter: GltfCharacterHandle, what: GltfCharacterCount): int;
// Every draw's vertices, 100 bytes each: position and normal (float3), tangent (float4, w 0 for none),
// texture coordinates (float2), color (float4), joints (ushort4), weights (float4) and shade (float3); and
// the 32-bit indices.
@nodrops declare function Donut_GetGltfCharacterVertices(gltfCharacter: GltfCharacterHandle): Opaque;
@nodrops declare function Donut_GetGltfCharacterIndices(gltfCharacter: GltfCharacterHandle): Opaque;
// Of count vertices from first on, 25 floats each: position, normal, tangent (4), texture coordinates, color, weights (4),
// shade (4) and thickness; and their 4 joints in the draw's skin.
@nodrops declare function Donut_CopyGltfCharacterVertices(gltfCharacter: GltfCharacterHandle, first: int, count: int, floats: Ref<f32>, joints: Ref<int>): void;
@nodrops declare function Donut_CopyGltfCharacterIndices(gltfCharacter: GltfCharacterHandle, first: int, count: int, dst: Ref<int>): void;
// Before the uploads: adds a material, its values as Donut_CopyGltfCharacterMaterial has them, or a draw with another one's node
// and skin, its vertices as Donut_CopyGltfCharacterVertices has them and its indices from 0. Which it is.
@nodrops declare function Donut_AddGltfCharacterMaterial(gltfCharacter: GltfCharacterHandle, name: string, factors: Ref<f32>, state: Ref<int>): int;
@nodrops declare function Donut_AddGltfCharacterDraw(gltfCharacter: GltfCharacterHandle, like: int, material: int, floats: Ref<f32>, joints: Ref<int>, vertexCount: int, indices: Ref<int>, indexCount: int): int;
// Frees what only the upload to the GPU needs: the vertices, indices and texels (their counts are 0 then).
@nodrops declare function Donut_ReleaseGltfCharacterUploads(gltfCharacter: GltfCharacterHandle): void;
// Expressions: the morph targets, meshes sharing those of the same name. Their weights, a float each: the
// file's; an animation's at a time in seconds (over those it has keys for).
@nodrops declare function Donut_GetGltfCharacterExpressionName(gltfCharacter: GltfCharacterHandle, expression: int): string;
@nodrops declare function Donut_CopyGltfCharacterExpressionWeights(gltfCharacter: GltfCharacterHandle, weights: Ref<f32>): void;
@nodrops declare function Donut_SampleGltfCharacterExpressions(gltfCharacter: GltfCharacterHandle, animation: int, time: number, weights: Ref<f32>): void;
// Blends the expressions by their weights; false if they are the last blend's (at first all 0).
@nodrops declare function Donut_BlendGltfCharacterExpressions(gltfCharacter: GltfCharacterHandle, weights: Ref<f32>): boolean;
// 2 ints into dst: the first vertex any expression moves, and how many there are from it to the last.
@nodrops declare function Donut_CopyGltfCharacterMorphRange(gltfCharacter: GltfCharacterHandle, dst: Ref<int>): void;
// What the blend adds to the vertices from firstVertex on, 24 bytes each: position and normal (float3).
@nodrops declare function Donut_GetGltfCharacterMorphs(gltfCharacter: GltfCharacterHandle, firstVertex: int): Opaque;
// 6 ints into dst (Ref of an int array element): node, skin (-1 for none), material, first index, index
// count, base vertex.
@nodrops declare function Donut_CopyGltfCharacterDraw(gltfCharacter: GltfCharacterHandle, draw: int, dst: Ref<int>): void;
// The box around a draw's vertices as skinned by the matrices of palette (16 floats each, by columns) from
// firstJoint on: 6 floats into dst, least then greatest corner.
@nodrops declare function Donut_CopyGltfCharacterDrawBounds(gltfCharacter: GltfCharacterHandle, draw: int, palette: Ref<f32>, firstJoint: int, dst: Ref<f32>): void;
// Appends a draw's triangles without the head's to the indices: those from a cut around the neck up. The cut (4
// floats): its height, how much lower it is in front, and the z that drop starts and ends at. 3 ints into dst: the
// first index, how many, and the vertices around the opening; into tone (3 floats) the linear base color there. False
// if the cut doesn't leave a single opening.
@nodrops declare function Donut_CutGltfCharacterNeck(gltfCharacter: GltfCharacterHandle, draw: int, cut: Ref<f32>, dst: Ref<int>, tone: Ref<f32>): boolean;
// The opening's vertices in order, to the character's left in front, 14 floats each: position, normal, joints and
// weights (4 each).
@nodrops declare function Donut_CopyGltfCharacterNeckRing(gltfCharacter: GltfCharacterHandle, dst: Ref<f32>): void;
// Takes a draw of hair cards, or of strands, apart into strands, limit at most: how many, 0 if it isn't such hair.
@nodrops declare function Donut_SampleGltfCharacterHair(gltfCharacter: GltfCharacterHandle, draw: int, limit: int, curved: boolean): int;
// The strands, where the file has them: 24 points and 24 linear colors each, from the root to the tip, 3 floats
// apiece, and the card each is from.
@nodrops declare function Donut_CopyGltfCharacterHair(gltfCharacter: GltfCharacterHandle, points: Ref<f32>, colors: Ref<f32>, cards: Ref<int>): void;
// Of the last such draw, 3 floats: if it was strands (Humanoit's "Hair strands"), half their width at the root in the file's
// units, how many of them there are for one of those found, and their joint in the draw's skin; the first is 0 for cards.
@nodrops declare function Donut_CopyGltfCharacterRibbons(gltfCharacter: GltfCharacterHandle, dst: Ref<f32>): void;
// How far a draw's surface is out from the middle of the scalp in Humanoit's space (0, 1.61, 0.01): 160 longitudes,
// from behind to the character's right, front and left, by 96 latitudes from below, a float each. The surface is as
// skinned by palette's matrices from firstJoint on, and hairMatrix is the one there that takes the space to theirs.
@nodrops declare function Donut_CopyGltfCharacterScalp(gltfCharacter: GltfCharacterHandle, draw: int, palette: Ref<f32>, firstJoint: int, hairMatrix: int, dst: Ref<f32>): void;
// Non-zero if the build has the shader that lights the hair with RTXCR's formula (HUMANOIT_RTXCR_DIR).
declare function Donut_HasRtxcrHair(): int;
// How far the body and its clothes, without head and arms, are out from an upright axis: 96 longitudes, from behind to
// the character's right, front and left, by 80 heights from 0.8 to 1.56, a float each (0: nothing there); then the
// axis' x and z. The skins' matrices follow each other in palette.
@nodrops declare function Donut_CopyGltfCharacterTorso(gltfCharacter: GltfCharacterHandle, palette: Ref<f32>, dst: Ref<f32>): void;
// The least of a plane's values (x, y, z and an offset, 4 floats) over the soles of the left (0) or right (1) foot and what it
// wears, skinned by palette, where the skins' matrices follow each other; 0 if there are none.
@nodrops declare function Donut_GetGltfCharacterSoleHeight(gltfCharacter: GltfCharacterHandle, palette: Ref<f32>, side: int, plane: Ref<f32>): number;
// Finds the lids around an eye from the draws of its ball and of the skin, before the uploads are released: false if it
// can't. Then as the last blend has them, in the model's own pose, 78 floats of the left (0) or right (1) eye: the axes that turn
// with the ball (9), the inner corner's |x|, how far the outer one is and a millimetre of Humanoit's (0: no eye found),
// and the heights of the upper and lower lid at 33 places from corner to corner.
@nodrops declare function Donut_FindGltfCharacterEye(gltfCharacter: GltfCharacterHandle, eyeDraw: int, skinDraw: int): boolean;
@nodrops declare function Donut_CopyGltfCharacterEye(gltfCharacter: GltfCharacterHandle, eye: int, dst: Ref<f32>): void;
// Before the vertices are uploaded: finds where on the chart of makeup.ts the skin's points are, and the forehead's linear
// color (3 floats) into tone. False if the character has no eyes with lids to find them by.
@nodrops declare function Donut_PlaceGltfCharacterMakeup(gltfCharacter: GltfCharacterHandle, tone: Ref<f32>): boolean;
// Materials, one more than the file's: the last is for primitives without one. 38 floats into factors
// (base color, metallic, roughness, normal scale, alpha cutoff, anisotropy strength and rotation; then of the
// base color, metallic-roughness, normal and anisotropy maps' texture coordinates, 6 each: u' = [0] u + [1] v
// + [2], v' = [3] u + [4] v + [5]; then of an eye the iris' radius in millimetres of Humanoit's, the depth before
// it and the wetness, 0 to 1, and how its relief was exported: 0 as alpha, 1 a normal map, 2 one of Epic's), 6 ints
// into state (alpha mode: 0 opaque, 1 mask, 2 blend; double sided; the base color, metallic-roughness,
// normal and anisotropy textures, -1 for none).
@nodrops declare function Donut_GetGltfCharacterMaterialName(gltfCharacter: GltfCharacterHandle, material: int): string;
@nodrops declare function Donut_CopyGltfCharacterMaterial(gltfCharacter: GltfCharacterHandle, material: int, factors: Ref<f32>, state: Ref<int>): void;
// 5 ints into dst: width, height, level count, 1 for sRGB, 1 for repeating. A level's RGBA8 texels, its
// rows unpadded.
@nodrops declare function Donut_CopyGltfCharacterTexture(gltfCharacter: GltfCharacterHandle, texture: int, dst: Ref<int>): void;
@nodrops declare function Donut_GetGltfCharacterTextureLevel(gltfCharacter: GltfCharacterHandle, texture: int, level: int): Opaque;
@nodrops declare function Donut_GetGltfCharacterNodeName(gltfCharacter: GltfCharacterHandle, node: int): string;
// Per node: its parent (-1 for none); the nodes with parents before children; 10 floats each of
// translation, rotation (x, y, z, w) and scale.
@nodrops declare function Donut_CopyGltfCharacterNodes(gltfCharacter: GltfCharacterHandle, parents: Ref<int>, order: Ref<int>, transforms: Ref<f32>): void;
@nodrops declare function Donut_GetGltfCharacterSkinJointCount(gltfCharacter: GltfCharacterHandle, skin: int): int;
// A skin's joints (nodes) and their inverse bind matrices, 16 floats each by columns.
@nodrops declare function Donut_CopyGltfCharacterSkin(gltfCharacter: GltfCharacterHandle, skin: int, joints: Ref<int>, inverseBind: Ref<f32>): void;
// What Donut_CopyGltfCharacterSkirt copies one of.
enum GltfSkirtPart {
    // Floats: how free it is of the bones (0 to 1) and how far it is at most from the point it hangs from; int: that (-1: none).
    Points = 0,
    // Its length and stiffness; and its two points.
    Links = 1,
    // How far off the net along its normal, and the weights of 8 points; and the point that's sewn, and those 8.
    Seams = 2,
    // On which side of another layer's point, and how far away, a point is; and the two.
    Layers = 3,
    // Three points.
    Triangles = 4,
    // The origin, the axis, the side and the front of a part of the body, where it begins and ends along the axis, and by 16 heights
    // and 24 longitudes how far out it goes; and its matrix in the palette.
    Bones = 5,
    // Of a point: how far it is outside each of the bones in the file.
    Gaps = 6,
    // The first of the file's vertices that are a skirt's, and how many follow.
    Ranges = 7,
    // Int: one of the file's vertices that are a skirt's.
    Vertices = 8
}

// Finds the skirts of the clothes, before the vertices are uploaded: from then on those are where
// Donut_DeformGltfCharacterSkirt has them. False if there are none.
@nodrops declare function Donut_FindGltfCharacterSkirts(gltfCharacter: GltfCharacterHandle): boolean;
@nodrops declare function Donut_GetGltfCharacterSkirtCount(gltfCharacter: GltfCharacterHandle, part: GltfSkirtPart): int;
@nodrops declare function Donut_CopyGltfCharacterSkirt(gltfCharacter: GltfCharacterHandle, part: GltfSkirtPart, index: int, floats: Ref<f32>, ints: Ref<int>): void;
// Where the pose of the rig's palette has the skirts' points: 3 floats each.
@nodrops declare function Donut_CopyGltfCharacterSkirtTargets(gltfCharacter: GltfCharacterHandle, palette: Ref<f32>, dst: Ref<f32>): void;
// Has the vertices' morphs take them to where the points are, or for an amount of 0 to where their bones have them.
@nodrops declare function Donut_DeformGltfCharacterSkirt(gltfCharacter: GltfCharacterHandle, palette: Ref<f32>, points: Ref<f32>, amount: number): void;
// Adds skeleton movements to the character's animations, fitted to its skeleton, by the files' names: of a binary .fbx file with
// Mixamo's skeleton, or of all in a folder or a .zip archive. How many; why others can't be used is logged.
@nodrops declare function Donut_AddGltfCharacterMotions(gltfCharacter: GltfCharacterHandle, path: string): int;
@nodrops declare function Donut_GetGltfCharacterAnimationName(gltfCharacter: GltfCharacterHandle, animation: int): string;
@nodrops declare function Donut_GetGltfCharacterAnimationDuration(gltfCharacter: GltfCharacterHandle, animation: int): number;
@nodrops declare function Donut_GetGltfCharacterAnimationChannelCount(gltfCharacter: GltfCharacterHandle, animation: int): int;
// 6 ints into dst: node, path (0 translation, 1 rotation, 2 scale), interpolation (0 linear, 1 step, 2 cubic
// spline), key count, and where in the keys (Donut_CopyGltfCharacterKeys, every channel's) its times and
// values start.
@nodrops declare function Donut_CopyGltfCharacterAnimationChannel(gltfCharacter: GltfCharacterHandle, animation: int, channel: int, dst: Ref<int>): void;
@nodrops declare function Donut_CopyGltfCharacterKeys(gltfCharacter: GltfCharacterHandle, dst: Ref<f32>): void;
