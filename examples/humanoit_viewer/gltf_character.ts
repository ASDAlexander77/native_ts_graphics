// A rigged glTF model, flattened for drawing: one vertex and one index buffer, its draws (a node's primitives), materials,
// textures with their levels, node hierarchy, skins, clips and expressions (its morph targets). It keeps what Donut's importer
// drops and Humanoit's exports need: vertex colors (the brows', lashes' and teeth's pigment), KHR_texture_transform (the
// fabrics' tiling, each map its own) and KHR_materials_anisotropy (the hair cards' strand direction).
//
// core/donut.ts' GltfFile reads the file (cgltf), gltf_file.ts its images (stb_image). Imported with `import { GltfCharacter } from "./gltf_character";` and listed
// in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfFile } from "../../core/donut";
import { TextureLevels, TextureSource, decodeTexture } from "./gltf_textures";
import { JsonTree } from "../../core/json_tree";
import { ExpressionTrack, Expressions } from "./gltf_expressions";

// The C library's, in single precision.
@nodrops declare function cosf(x: f32): f32;
@nodrops declare function sinf(x: f32): f32;

// What GltfCharacter.getCount counts.
export enum GltfCharacterCount {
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

// copyVertices' floats of a vertex, and where each attribute's start.
const FLOATS: int = 25;
const TANGENT: int = 6;
const TEXCOORD: int = 10;
const COLOR: int = 12;
const WEIGHTS: int = 16;
const SHADE: int = 20;
const THICKNESS: int = 24;
// shaders/humanoit_viewer.hlsl's vertex: those with the joints, 16 bits each, before the weights.
const PACKED: int = 27;
// As thick as the skin's body gets (skin_measures.ts), in millimetres.
const SOLID = <f32>32.0;

// copyMaterial's floats and ints of a material, and where the maps' texture coordinates and the eye's values start.
const FACTORS: int = 38;
const TRANSFORMS: int = 10;
const EYE: int = 34;
const STATES: int = 6;
const MAPS: int = 2;

// OpenGL's GL_REPEAT, a glTF sampler's default wrap mode.
const REPEAT = 10497.0;
const TRIANGLES = 4.0;

const ZERO = <f32>0.0;
const ONE = <f32>1.0;

// Copies an array's numbers into dst from `at` on, if it's there.
function copyNumbers(json: JsonTree, array: int, dst: f32[], at: int) {
    for (let i = 0; i < json.size(array); i++) {
        dst[at + i] = <f32>json.numberAt(json.at(array, i));
    }
}

function clamp01(x: f32): f32 {
    return x < ZERO ? ZERO : x > ONE ? ONE : x;
}

// The translation, rotation (x, y, z, w) and scale of a matrix by columns.
function decompose(m: f32[], trs: f32[]) {
    for (let c = 0; c < 3; c++) {
        trs[c] = m[12 + c];
        trs[7 + c] = <f32>Math.sqrt(m[c * 4] * m[c * 4] + m[c * 4 + 1] * m[c * 4 + 1] + m[c * 4 + 2] * m[c * 4 + 2]);
    }
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < ZERO) {
        trs[7] = -trs[7];
    }
    const axes: f32[] = [];
    for (let c = 0; c < 3; c++) {
        for (let r = 0; r < 3; r++) {
            axes.push(trs[7 + c] != ZERO ? m[c * 4 + r] / trs[7 + c] : r == c ? ONE : ZERO);
        }
    }
    // The largest component first (Shepperd).
    const quarter = <f32>0.25;
    const two = <f32>2.0;
    const trace = axes[0] + axes[4] + axes[8];
    if (trace > ZERO) {
        const s = <f32>Math.sqrt(trace + ONE) * two;
        trs[6] = quarter * s;
        trs[3] = (axes[5] - axes[7]) / s;
        trs[4] = (axes[6] - axes[2]) / s;
        trs[5] = (axes[1] - axes[3]) / s;
    } else {
        const i = axes[0] > axes[4] ? (axes[0] > axes[8] ? 0 : 2) : axes[4] > axes[8] ? 1 : 2;
        const j = (i + 1) % 3;
        const k = (i + 2) % 3;
        const least = <f32>1e-12;
        const square = ONE + axes[i * 4] - axes[j * 4] - axes[k * 4];
        const s = <f32>Math.sqrt(square < least ? least : square) * two;
        trs[3 + i] = quarter * s;
        trs[6] = (axes[j * 3 + k] - axes[k * 3 + j]) / s;
        trs[3 + j] = (axes[i * 3 + j] + axes[j * 3 + i]) / s;
        trs[3 + k] = (axes[i * 3 + k] + axes[k * 3 + i]) / s;
    }
}

// A map's texture coordinates: u' = [0] u + [1] v + [2], v' = [3] u + [4] v + [5].
function readTransform(json: JsonTree, view: int, factors: f32[], at: int) {
    const transform = json.get(json.get(view, "extensions"), "KHR_texture_transform");
    if (transform < 0) {
        return;
    }
    const scale: f32[] = [ONE, ONE];
    const offset: f32[] = [ZERO, ZERO];
    copyNumbers(json, json.get(transform, "scale"), scale, 0);
    copyNumbers(json, json.get(transform, "offset"), offset, 0);
    const rotation = <f32>json.number(transform, "rotation", 0.0);
    const c = cosf(rotation);
    const s = sinf(rotation);
    factors[at] = c * scale[0];
    factors[at + 1] = s * scale[1];
    factors[at + 2] = offset[0];
    factors[at + 3] = -s * scale[0];
    factors[at + 4] = c * scale[1];
    factors[at + 5] = offset[1];
}

function interpolationOf(json: JsonTree, sampler: int): int {
    const name = json.text(sampler, "interpolation", "LINEAR");
    return name == "STEP" ? 1 : name == "CUBICSPLINE" ? 2 : 0;
}

@final
class CharacterMaterial {
    readonly factors: f32[] = [ONE, ONE, ONE, ONE, ONE, ONE, ONE, <f32>0.5, ZERO, ZERO];
    readonly state: int[] = [0, 0, -1, -1, -1, -1];

    constructor(readonly name: string) {
        for (let map = 0; map < 4; map++) {
            const same: f32[] = [ONE, ZERO, ZERO, ZERO, ONE, ZERO];
            for (let i = 0; i < 6; i++) {
                this.factors.push(same[i]);
            }
        }
        // Humanoit's defaults.
        this.factors.push(<f32>6.04);
        this.factors.push(<f32>0.55);
        this.factors.push(<f32>0.62);
        this.factors.push(ZERO);
    }
}

@final
class CharacterSkin {
    readonly joints: int[] = [];
    readonly inverseBind: f32[] = [];
}

@final
class CharacterAnimation {
    duration = <f32>0.0;
    // copyAnimationChannel's 6 ints each.
    readonly channels: int[] = [];
    readonly tracks: ExpressionTrack[] = [];

    constructor(readonly name: string) {}
}

function decodeOnThread(texture: Shared<TextureLevels>, file: GltfFile, image: int, relief: int, flat: boolean, srgb: boolean): ThreadHandle<int> {
    return Thread.spawn((): int => decodeTexture(texture.value, file, image, relief, flat, srgb));
}

@final
export class GltfCharacter {
    // Every draw's vertices, FLOATS each, and their 4 joints in the draw's skin.
    private floats: f32[] = [];
    private joints: int[] = [];
    private packed: f32[] = [];
    private indices: int[] = [];
    // copyDraw's 6 ints each.
    private draws: int[] = [];
    private readonly materials: CharacterMaterial[] = [];
    private readonly sources: TextureSource[] = [];
    private textures: Shared<TextureLevels>[] = [];
    private readonly skins: CharacterSkin[] = [];
    private readonly animations: CharacterAnimation[] = [];
    private readonly keys: f32[] = [];
    private readonly nodeNames: string[] = [];
    private readonly nodeParents: int[] = [];
    private readonly nodeOrder: int[] = [];
    private readonly nodeTransforms: f32[] = [];
    private readonly expressions = new Expressions();
    // The first vertex of accessors' (positions, texture coordinates, first expression), 4 ints each.
    private readonly shared: int[] = [];
    private readonly decoding: ThreadHandle<int>[] = [];

    private constructor(private readonly file: GltfFile) {}

    // A .glb or .gltf file, its path relative to the executable's directory or absolute. Null (after logging why) on failure.
    static load(path: string): Shared<GltfCharacter> | null {
        const file = GltfFile.open(path);
        if (file.isNull()) {
            return null;
        }
        if (!file.isValid()) {
            console.error(`GltfCharacter: invalid glTF: ${path}`);
            file.close();
            return null;
        }
        const character = new GltfCharacter(file);
        const json = new JsonTree(file.getJson());
        const wrong = character.read(json);
        if (wrong != "") {
            console.error(`GltfCharacter: ${wrong} ${path}`);
            file.close();
            return null;
        }
        character.startTextures();
        return new Shared<GltfCharacter>(character);
    }

    private startTextures() {
        for (let t = 0; t < this.sources.length; t++) {
            const source = this.sources[t];
            const texture = new Shared(new TextureLevels());
            this.decoding.push(decodeOnThread(texture, this.file, source.image, source.relief, source.flat, source.srgb));
            this.textures.push(texture);
        }
    }

    // Waits for the textures, which are decoded on other threads: once, before anything asks for them. False (after logging why)
    // if one of them can't be.
    finishTextures(): boolean {
        let decoded = true;
        for (let t = 0; t < this.decoding.length; t++) {
            decoded = this.decoding[t].join() > 0 && decoded;
        }
        this.file.close();
        if (!decoded) {
            console.error("GltfCharacter: cannot decode a texture");
        }
        return decoded;
    }

    // What's wrong with the file, or nothing.
    private read(json: JsonTree): string {
        const required = json.get(0, "extensionsRequired");
        for (let i = 0; i < json.size(required); i++) {
            const name = json.textAt(json.at(required, i));
            if (name != "KHR_texture_transform" && name != "KHR_materials_anisotropy" && name != "KHR_materials_clearcoat"
                && name != "KHR_materials_ior" && name != "KHR_materials_transmission" && name != "KHR_materials_volume") {
                return `unsupported extension ${name} required by`;
            }
        }
        const materials = json.get(0, "materials");
        for (let m = 0; m < json.size(materials); m++) {
            this.readMaterial(json, json.at(materials, m));
        }
        this.materials.push(new CharacterMaterial("")); // for the primitives without one
        const nodes = json.get(0, "nodes");
        this.readNodes(json, nodes);
        for (let n = 0; n < json.size(nodes); n++) {
            if (json.int(json.at(nodes, n), "mesh") >= 0 && !this.readMesh(json, n)) {
                return "unsupported geometry in";
            }
        }
        if (this.draws.length == 0) {
            return "no triangles in";
        }
        this.expressions.grow(this.getCount(GltfCharacterCount.Vertices));
        const skins = json.get(0, "skins");
        for (let s = 0; s < json.size(skins); s++) {
            this.readSkin(json, json.at(skins, s));
        }
        const animations = json.get(0, "animations");
        for (let a = 0; a < json.size(animations); a++) {
            this.readAnimation(json, json.at(animations, a));
        }
        return "";
    }

    // The texture of a material's map, -1 for none. The same image in sRGB (base colors) and in linear is two.
    private textureOf(json: JsonTree, view: int, srgb: boolean): int {
        const index = json.int(view, "index");
        if (index < 0) {
            return -1;
        }
        const texture = json.at(json.get(0, "textures"), index);
        const image = json.int(texture, "source");
        if (image < 0) {
            return -1;
        }
        const sampler = json.int(texture, "sampler");
        const repeat = sampler < 0 || json.number(json.at(json.get(0, "samplers"), sampler), "wrapS", REPEAT) == REPEAT;
        for (let t = 0; t < this.sources.length; t++) {
            const source = this.sources[t];
            if (source.image == image && source.srgb == srgb && source.repeat == repeat) {
                return t;
            }
        }
        this.sources.push(new TextureSource(image, srgb, repeat));
        return this.sources.length - 1;
    }

    private readMap(json: JsonTree, view: int, srgb: boolean, material: CharacterMaterial, map: int) {
        material.state[MAPS + map] = this.textureOf(json, view, srgb);
        readTransform(json, view, material.factors, TRANSFORMS + map * 6);
    }

    private readMaterial(json: JsonTree, source: int) {
        const material = new CharacterMaterial(json.text(source, "name", "") + "");
        const pbr = json.get(source, "pbrMetallicRoughness");
        if (pbr >= 0) {
            copyNumbers(json, json.get(pbr, "baseColorFactor"), material.factors, 0);
            material.factors[4] = <f32>json.number(pbr, "metallicFactor", 1.0);
            material.factors[5] = <f32>json.number(pbr, "roughnessFactor", 1.0);
            this.readMap(json, json.get(pbr, "baseColorTexture"), true, material, 0);
            this.readMap(json, json.get(pbr, "metallicRoughnessTexture"), false, material, 1);
        }
        const normals = json.get(source, "normalTexture");
        this.readMap(json, normals, false, material, 2);
        material.factors[6] = <f32>json.number(normals, "scale", 1.0);
        material.factors[7] = <f32>json.number(source, "alphaCutoff", 0.5);
        const anisotropy = json.get(json.get(source, "extensions"), "KHR_materials_anisotropy");
        if (anisotropy >= 0) {
            material.factors[8] = <f32>json.number(anisotropy, "anisotropyStrength", 0.0);
            material.factors[9] = <f32>json.number(anisotropy, "anisotropyRotation", 0.0);
            this.readMap(json, json.get(anisotropy, "anisotropyTexture"), false, material, 3);
        }
        const mode = json.text(source, "alphaMode", "OPAQUE");
        material.state[0] = mode == "MASK" ? 1 : mode == "BLEND" ? 2 : 0;
        material.state[1] = json.number(source, "doubleSided", 0.0) != 0.0 ? 1 : 0;
        this.readEye(json, source, material);
        this.materials.push(material);
    }

    // What the glTF extensions have of an eye, in exports with the iris' relief as a normal map (cornea.js' portableEye): the
    // iris' radius in Humanoit's millimetres, the depth of the chamber before it and the wetness (0 to 1), and how it's exported:
    // 0 with the relief as the base color's alpha, 1 as a normal map, 2 as the normal map of an iris of Epic's.
    private readEye(json: JsonTree, source: int, material: CharacterMaterial) {
        const extensions = json.get(source, "extensions");
        const volume = json.get(extensions, "KHR_materials_volume");
        if (material.name != "Cornea and iris" || material.state[MAPS] < 0 || material.state[MAPS + 2] < 0 || volume < 0) {
            return;
        }
        const ior = json.get(extensions, "KHR_materials_ior");
        const creator = ior >= 0 && <f32>json.number(ior, "ior", 1.5) > <f32>1.38;
        const factors = material.factors;
        factors[EYE + 3] = creator ? <f32>2.0 : ONE;
        const color = this.sources[material.state[MAPS]];
        color.flat = creator;
        color.relief = creator ? -1 : this.sources[material.state[MAPS + 2]].image;
        factors[EYE + 1] = clamp01((<f32>json.number(volume, "thicknessFactor", 0.0) * <f32>1000.0 - <f32>1.05) / <f32>3.1);
        const coat = json.get(extensions, "KHR_materials_clearcoat");
        if (coat >= 0) {
            factors[EYE + 2] = clamp01((<f32>json.number(coat, "clearcoatFactor", 0.0) - <f32>0.12) / <f32>0.77);
        }
        const mask = json.int(json.get(volume, "thicknessTexture"), "index");
        const image = mask < 0 ? -1 : json.int(json.at(json.get(0, "textures"), mask), "source");
        if (image < 0) {
            return;
        }
        // The thickness is 1 - r * r of the iris, in green: half its area altogether.
        const thickness = new TextureLevels();
        if (decodeTexture(thickness, this.file, image, -1, false, false) == 0) {
            return;
        }
        const texels = thickness.levels[0];
        let area = 0.0;
        for (let i = 0; i < texels.length; i++) {
            area += ((texels[i] >> 8) & 255) / 255.0;
        }
        const radius = 26.18 * Math.sqrt(2.0 * area / (3.14159265 * thickness.width * thickness.height));
        if (radius > 3.0 && radius < 10.0) {
            factors[EYE] = <f32>radius;
        }
    }

    private readNodes(json: JsonTree, nodes: int) {
        const count = json.size(nodes);
        for (let n = 0; n < count; n++) {
            this.nodeParents.push(-1);
        }
        for (let n = 0; n < count; n++) {
            const node = json.at(nodes, n);
            this.nodeNames.push(json.text(node, "name", ""));
            const children = json.get(node, "children");
            for (let c = 0; c < json.size(children); c++) {
                const child = <int>json.numberAt(json.at(children, c));
                this.nodeParents[child] = n;
            }
            const trs: f32[] = [ZERO, ZERO, ZERO, ZERO, ZERO, ZERO, ONE, ONE, ONE, ONE];
            const matrix = json.get(node, "matrix");
            if (matrix >= 0) {
                const m: f32[] = [];
                m.length = 16;
                copyNumbers(json, matrix, m, 0);
                decompose(m, trs);
            } else {
                copyNumbers(json, json.get(node, "translation"), trs, 0);
                copyNumbers(json, json.get(node, "rotation"), trs, 3);
                copyNumbers(json, json.get(node, "scale"), trs, 7);
            }
            for (let k = 0; k < 10; k++) {
                this.nodeTransforms.push(trs[k]);
            }
        }
        // Parents before their children.
        for (let n = 0; n < count; n++) {
            if (this.nodeParents[n] < 0) {
                this.nodeOrder.push(n);
            }
        }
        for (let i = 0; i < this.nodeOrder.length; i++) {
            const children = json.get(json.at(nodes, this.nodeOrder[i]), "children");
            for (let c = 0; c < json.size(children); c++) {
                this.nodeOrder.push(<int>json.numberAt(json.at(children, c)));
            }
        }
    }

    private readMesh(json: JsonTree, n: int): boolean {
        const node = json.at(json.get(0, "nodes"), n);
        const meshExpressions = this.expressionsOf(json, node);
        const primitives = json.get(json.at(json.get(0, "meshes"), json.int(node, "mesh")), "primitives");
        const skin = json.int(node, "skin");
        for (let p = 0; p < json.size(primitives); p++) {
            const primitive = json.at(primitives, p);
            if (json.number(primitive, "mode", TRIANGLES) != TRIANGLES) {
                continue;
            }
            if (json.get(json.get(primitive, "extensions"), "KHR_draco_mesh_compression") >= 0) {
                return false;
            }
            const material = json.int(primitive, "material");
            const base = this.addVertices(json, primitive, skin >= 0, meshExpressions);
            if (base < 0) {
                return false;
            }
            const indices = json.int(primitive, "indices");
            const count = this.accessorCount(json, indices >= 0 ? indices : json.int(json.get(primitive, "attributes"), "POSITION"));
            const first = this.indices.length;
            this.indices.length = first + count;
            if (indices >= 0) {
                if (count > 0 && !this.file.readIndices(indices, Ref(this.indices[first]), count)) {
                    return false;
                }
            } else {
                for (let i = 0; i < count; i++) {
                    this.indices[first + i] = i;
                }
            }
            this.pushDraw(n, skin, material >= 0 ? material : this.materials.length - 1, first, count, base);
        }
        return true;
    }

    private pushDraw(node: int, skin: int, material: int, firstIndex: int, indexCount: int, baseVertex: int) {
        this.draws.push(node);
        this.draws.push(skin);
        this.draws.push(material);
        this.draws.push(firstIndex);
        this.draws.push(indexCount);
        this.draws.push(baseVertex);
    }

    private accessorCount(json: JsonTree, accessor: int): int {
        return json.int(json.at(json.get(0, "accessors"), accessor), "count");
    }

    // The numbers of an accessor of count elements, `components` each; none if there's no accessor, or its elements are others.
    private readAccessor(json: JsonTree, accessor: int, count: int, components: int): f32[] {
        const numbers: f32[] = [];
        if (accessor < 0 || count == 0) {
            return numbers;
        }
        const source = json.at(json.get(0, "accessors"), accessor);
        const type = json.text(source, "type", "");
        const own = type == "SCALAR" ? 1 : type == "VEC2" ? 2 : type == "VEC3" ? 3 : type == "VEC4" ? 4 : type == "MAT4" ? 16 : 0;
        if (own != components || json.int(source, "count") != count) {
            return numbers;
        }
        numbers.length = count * components;
        if (!this.file.readFloats(accessor, Ref(numbers[0]), count * components)) {
            numbers.length = 0;
        }
        return numbers;
    }

    // Copies an attribute of `components` floats a vertex to the vertices from base on.
    private setAttribute(base: int, count: int, at: int, components: int, numbers: f32[]) {
        if (numbers.length == 0) {
            return;
        }
        const floats = this.floats;
        for (let i = 0; i < count; i++) {
            const to = (base + i) * FLOATS + at;
            const from = i * components;
            for (let k = 0; k < components; k++) {
                floats[to + k] = numbers[from + k];
            }
        }
    }

    // The first vertex of the primitive's, shared by the primitives of the same vertices; -1 if they aren't supported.
    private addVertices(json: JsonTree, primitive: int, skinned: boolean, meshExpressions: int[]): int {
        const attributes = json.get(primitive, "attributes");
        const positions = json.int(attributes, "POSITION");
        if (positions < 0) {
            return -1;
        }
        const normals = json.int(attributes, "NORMAL");
        // One set of texture coordinates for the material: the base color's, else the normal map's.
        const material = json.int(primitive, "material");
        let set = 0;
        if (material >= 0) {
            const source = json.at(json.get(0, "materials"), material);
            const color = json.get(json.get(source, "pbrMetallicRoughness"), "baseColorTexture");
            set = this.texCoordSet(json, color < 0 ? json.get(source, "normalTexture") : color);
        }
        const texCoords = json.int(attributes, `TEXCOORD_${set}`);
        const targets = json.get(primitive, "targets");
        const targetCount = json.size(targets);
        const firstTarget = targetCount > 0 ? <int>json.numberAt(json.at(json.at(targets, 0), 0)) : -1;
        if (normals >= 0) {
            for (let i = 0; i < this.shared.length; i += 4) {
                if (this.shared[i] == positions && this.shared[i + 1] == texCoords && this.shared[i + 2] == firstTarget) {
                    return this.shared[i + 3];
                }
            }
        }

        const base = this.getCount(GltfCharacterCount.Vertices);
        const count = this.accessorCount(json, positions);
        this.addBlankVertices(count);
        this.setAttribute(base, count, 0, 3, this.readAccessor(json, positions, count, 3));
        this.setAttribute(base, count, 3, 3, this.readAccessor(json, normals, count, 3));
        this.setAttribute(base, count, TANGENT, 4, this.readAccessor(json, json.int(attributes, "TANGENT"), count, 4));
        const colors = json.int(attributes, "COLOR_0");
        if (colors >= 0) {
            const components = json.text(json.at(json.get(0, "accessors"), colors), "type", "") == "VEC3" ? 3 : 4;
            this.setAttribute(base, count, COLOR, components, this.readAccessor(json, colors, count, components));
        }
        this.setAttribute(base, count, TEXCOORD, 2, this.readAccessor(json, texCoords, count, 2));
        // Of Humanoit's garments. (Layer contact has the occlusion again before what's its own.)
        this.setAttribute(base, count, SHADE, 2, this.readAccessor(json, json.int(attributes, "_LAYERCONTACT"), count, 2));
        this.setAttribute(base, count, SHADE, 1, this.readAccessor(json, json.int(attributes, "_OCCLUSION"), count, 1));
        const joints = json.int(attributes, "JOINTS_0");
        const weights = json.int(attributes, "WEIGHTS_0");
        if (skinned && joints >= 0 && weights >= 0) {
            this.setJoints(base, count, this.readAccessor(json, joints, count, 4), this.readAccessor(json, weights, count, 4));
        }
        for (let t = 0; t < targetCount && t < meshExpressions.length; t++) {
            const target = json.at(targets, t);
            this.expressions.addDeltas(meshExpressions[t], base, count, this.readAccessor(json, json.int(target, "POSITION"), count, 3),
                this.readAccessor(json, json.int(target, "NORMAL"), count, 3));
        }
        if (normals >= 0) {
            this.shared.push(positions);
            this.shared.push(texCoords);
            this.shared.push(firstTarget);
            this.shared.push(base);
        }
        return base;
    }

    // The set of texture coordinates of a map.
    private texCoordSet(json: JsonTree, view: int): int {
        const transform = json.get(json.get(view, "extensions"), "KHR_texture_transform");
        const own = json.number(view, "texCoord", 0.0);
        return <int>json.number(transform, "texCoord", own);
    }

    // White ones, all of joint 0: a mesh without a skin has it at full weight, its draw's palette entry its node's transform.
    private addBlankVertices(count: int) {
        const base = this.getCount(GltfCharacterCount.Vertices);
        const floats = this.floats;
        const joints = this.joints;
        floats.length = (base + count) * FLOATS;
        joints.length = (base + count) * 4;
        for (let i = base * FLOATS; i < (base + count) * FLOATS; i++) {
            floats[i] = ZERO;
        }
        for (let i = base * 4; i < (base + count) * 4; i++) {
            joints[i] = 0;
        }
        for (let v = base; v < base + count; v++) {
            const at = v * FLOATS;
            for (let k = 0; k < 4; k++) {
                floats[at + COLOR + k] = ONE;
            }
            floats[at + WEIGHTS] = ONE;
            floats[at + THICKNESS] = SOLID;
        }
    }

    private setJoints(base: int, count: int, joints: f32[], weights: f32[]) {
        if (joints.length == 0 || weights.length == 0) {
            return;
        }
        for (let i = 0; i < count; i++) {
            const at = i * 4;
            const sum = weights[at] + weights[at + 1] + weights[at + 2] + weights[at + 3];
            for (let k = 0; k < 4; k++) {
                this.joints[(base + i) * 4 + k] = <int>joints[at + k];
                this.floats[(base + i) * FLOATS + WEIGHTS + k] = sum > ZERO ? weights[at + k] / sum : k == 0 ? ONE : ZERO;
            }
        }
    }

    // The expressions of a node's mesh, one a morph target: meshes share those of the same name.
    private expressionsOf(json: JsonTree, node: int): int[] {
        const found: int[] = [];
        const mesh = json.at(json.get(0, "meshes"), json.int(node, "mesh"));
        const primitives = json.get(mesh, "primitives");
        if (json.size(primitives) == 0) {
            return found;
        }
        const count = json.size(json.get(json.at(primitives, 0), "targets"));
        const names = json.get(json.get(mesh, "extras"), "targetNames");
        const nodeWeights = json.get(node, "weights");
        const meshWeights = json.get(mesh, "weights");
        for (let t = 0; t < count; t++) {
            const name = t < json.size(names) ? json.textAt(json.at(names, t)) : `Morph target ${t + 1}`;
            const expression = this.expressions.find(name);
            const weights = t < json.size(nodeWeights) ? nodeWeights : meshWeights;
            if (t < json.size(weights)) {
                const weight = <f32>json.numberAt(json.at(weights, t));
                this.expressions.weights[expression] = weight;
            }
            found.push(expression);
        }
        return found;
    }

    private readSkin(json: JsonTree, source: int) {
        const skin = new CharacterSkin();
        const joints = json.get(source, "joints");
        const count = json.size(joints);
        for (let j = 0; j < count; j++) {
            skin.joints.push(<int>json.numberAt(json.at(joints, j)));
            for (let k = 0; k < 16; k++) {
                skin.inverseBind.push(k % 5 == 0 ? ONE : ZERO);
            }
        }
        const matrices = json.int(source, "inverseBindMatrices");
        if (matrices >= 0 && count > 0) {
            this.file.readFloats(matrices, Ref(skin.inverseBind[0]), count * 16);
        }
        this.skins.push(skin);
    }

    // Adds an accessor's numbers to the keys. Where they start.
    private appendKeys(accessor: int, count: int): int {
        const first = this.keys.length;
        this.keys.length = first + count;
        this.file.readFloats(accessor, Ref(this.keys[first]), count);
        return first;
    }

    private readAnimation(json: JsonTree, source: int) {
        const animation = new CharacterAnimation(json.text(source, "name", `Clip ${this.animations.length + 1}`) + "");
        const channels = json.get(source, "channels");
        const samplers = json.get(source, "samplers");
        for (let i = 0; i < json.size(channels); i++) {
            const channel = json.at(channels, i);
            const target = json.get(channel, "target");
            const node = json.int(target, "node");
            if (node < 0) {
                continue;
            }
            const sampler = json.at(samplers, json.int(channel, "sampler"));
            const path = json.text(target, "path", "");
            if (path == "weights" && json.int(json.at(json.get(0, "nodes"), node), "mesh") >= 0) {
                this.readTrack(json, node, sampler, animation);
                continue;
            }
            const kind = path == "translation" ? 0 : path == "rotation" ? 1 : path == "scale" ? 2 : -1;
            const input = json.int(sampler, "input");
            const output = json.int(sampler, "output");
            const count = this.accessorCount(json, input);
            if (kind < 0 || count == 0) {
                continue;
            }
            animation.channels.push(node);
            animation.channels.push(kind);
            animation.channels.push(interpolationOf(json, sampler));
            animation.channels.push(count);
            animation.channels.push(this.appendKeys(input, count));
            const last = this.keys[this.keys.length - 1];
            animation.duration = last > animation.duration ? last : animation.duration;
            animation.channels.push(this.appendKeys(output, this.accessorCount(json, output) * (kind == 1 ? 4 : 3)));
        }
        if (animation.channels.length > 0 || animation.tracks.length > 0) {
            this.animations.push(animation);
        }
    }

    private readTrack(json: JsonTree, node: int, sampler: int, animation: CharacterAnimation) {
        const expressions = this.expressionsOf(json, json.at(json.get(0, "nodes"), node));
        const interpolation = interpolationOf(json, sampler);
        const input = json.int(sampler, "input");
        const keyCount = this.accessorCount(json, input);
        const times = this.readAccessor(json, input, keyCount, 1);
        const valueCount = keyCount * expressions.length * (interpolation == 2 ? 3 : 1);
        const values = this.readAccessor(json, json.int(sampler, "output"), valueCount, 1);
        if (times.length == 0 || values.length == 0) {
            return;
        }
        const last = times[times.length - 1];
        animation.duration = last > animation.duration ? last : animation.duration;
        animation.tracks.push(new ExpressionTrack(expressions, interpolation, times, values));
    }

    getCount(what: GltfCharacterCount): int {
        switch (what) {
            case GltfCharacterCount.Vertices:
                return this.joints.length / 4;
            case GltfCharacterCount.Indices:
                return this.indices.length;
            case GltfCharacterCount.Draws:
                return this.draws.length / 6;
            case GltfCharacterCount.Materials:
                return this.materials.length;
            case GltfCharacterCount.Textures:
                return this.sources.length;
            case GltfCharacterCount.Nodes:
                return this.nodeParents.length;
            case GltfCharacterCount.Skins:
                return this.skins.length;
            case GltfCharacterCount.Animations:
                return this.animations.length;
            case GltfCharacterCount.Keys:
                return this.keys.length;
            case GltfCharacterCount.Expressions:
                return this.expressions.names.length;
        }
        return 0;
    }

    // Every draw's vertices as the vertex buffer has them, 108 bytes each: position and normal (float3), tangent (float4, w 0 for
    // none), texture coordinates (float2), color (float4), joints (ushort4), weights (float4), shade (float4) and thickness; and
    // the 32-bit indices. Valid until the uploads are released.
    getVertices(): Opaque {
        const count = this.getCount(GltfCharacterCount.Vertices);
        const packed = this.packed;
        const floats = this.floats;
        const joints = this.joints;
        packed.length = count * PACKED;
        for (let v = 0; v < count; v++) {
            const from = v * FLOATS;
            const to = v * PACKED;
            for (let k = 0; k < WEIGHTS; k++) {
                packed[to + k] = floats[from + k];
            }
            for (let k = WEIGHTS; k < FLOATS; k++) {
                packed[to + 2 + k] = floats[from + k];
            }
        }
        const words = <Ref<int>><Opaque>Ref(packed[0]);
        for (let v = 0; v < count; v++) {
            Deref(words[v * PACKED + WEIGHTS]) = (joints[v * 4] & 0xFFFF) | (joints[v * 4 + 1] << 16);
            Deref(words[v * PACKED + WEIGHTS + 1]) = (joints[v * 4 + 2] & 0xFFFF) | (joints[v * 4 + 3] << 16);
        }
        return <Opaque>Ref(packed[0]);
    }

    getIndices(): Opaque {
        return <Opaque>Ref(this.indices[0]);
    }

    // Of count vertices from first on, 25 floats each: position, normal, tangent (4), texture coordinates, color, weights (4),
    // shade (4) and thickness; and their 4 joints in the draw's skin.
    // Shade: how much the garment's folds, and the layers over it, hide from the light; the skin's place on the makeup's chart,
    // and how much of it is a lid's wet edge or the tear duct, where there's no makeup; and the chart's row for the place's folds
    // (humanoit_viewer_folds.hlsli), which the lips' outline doesn't bend. Thickness: how many millimetres of the skin light goes
    // through to get here from behind.
    copyVertices(first: int, count: int, floats: Ref<f32>, joints: Ref<int>) {
        for (let i = 0; i < count * FLOATS; i++) {
            Deref(floats[i]) = this.floats[first * FLOATS + i];
        }
        for (let i = 0; i < count * 4; i++) {
            Deref(joints[i]) = this.joints[first * 4 + i];
        }
    }

    copyIndices(first: int, count: int, dst: Ref<int>) {
        for (let i = 0; i < count; i++) {
            Deref(dst[i]) = this.indices[first + i];
        }
    }

    // Before the uploads: has a vertex go with one joint of its draw's skin.
    setVertexJoint(vertex: int, joint: int) {
        for (let k = 0; k < 4; k++) {
            this.joints[vertex * 4 + k] = joint;
            this.floats[vertex * FLOATS + WEIGHTS + k] = k == 0 ? ONE : ZERO;
        }
    }

    // Before the uploads: adds indices for more of a draw's triangles. Where the first is.
    addIndices(indices: Ref<int>, count: int): int {
        const first = this.indices.length;
        for (let i = 0; i < count; i++) {
            this.indices.push(Deref(indices[i]));
        }
        return first;
    }

    // Before the uploads: has a vertex go with two joints of its draw's skin, the first by a share.
    setVertexJoints(vertex: int, first: int, second: int, share: number) {
        this.setVertexJoint(vertex, first);
        this.joints[vertex * 4 + 1] = second;
        this.floats[vertex * FLOATS + WEIGHTS] = share;
        this.floats[vertex * FLOATS + WEIGHTS + 1] = 1.0 - share;
    }

    // Before the uploads: leaves out the triangle whose first index is there.
    hideTriangle(first: int) {
        this.indices[first + 1] = this.indices[first];
        this.indices[first + 2] = this.indices[first];
    }

    // Before the uploads: sets size of copyVertices' 25 floats, from part on, of count vertices from first on.
    setVertexValues(first: int, count: int, part: int, size: int, values: Ref<f32>) {
        for (let i = 0; i < count; i++) {
            for (let k = 0; k < size; k++) {
                this.floats[(first + i) * FLOATS + part + k] = Deref(values[i * size + k]);
            }
        }
    }

    // Before the uploads: adds a material, its values as copyMaterial has them, or a draw with another one's node and skin, its
    // vertices as copyVertices has them and its indices from 0. Which it is.
    addMaterial(name: string, factors: Ref<f32>, state: Ref<int>): int {
        const material = new CharacterMaterial(name + "");
        for (let i = 0; i < FACTORS; i++) {
            material.factors[i] = Deref(factors[i]);
        }
        for (let i = 0; i < STATES; i++) {
            material.state[i] = Deref(state[i]);
        }
        this.materials.push(material);
        return this.materials.length - 1;
    }

    addDraw(like: int, material: int, floats: Ref<f32>, joints: Ref<int>, vertexCount: int, indices: Ref<int>, indexCount: int): int {
        const base = this.getCount(GltfCharacterCount.Vertices);
        for (let i = 0; i < vertexCount * FLOATS; i++) {
            this.floats.push(Deref(floats[i]));
        }
        for (let i = 0; i < vertexCount * 4; i++) {
            this.joints.push(Deref(joints[i]));
        }
        const first = this.addIndices(indices, indexCount);
        this.expressions.grow(base + vertexCount);
        this.pushDraw(this.draws[like * 6], this.draws[like * 6 + 1], material, first, indexCount, base);
        return this.getCount(GltfCharacterCount.Draws) - 1;
    }

    // Frees what only the upload to the GPU needs: the vertices, indices and texels.
    releaseUploads() {
        this.floats = [];
        this.joints = [];
        this.packed = [];
        this.indices = [];
        this.textures = [];
    }

    // Expressions: the morph targets, meshes sharing those of the same name. Their weights, a float each: the
    // file's; an animation's at a time in seconds (over those it has keys for).
    getExpressionName(expression: int): string {
        return this.expressions.names[expression] + "";
    }

    copyExpressionWeights(weights: Ref<f32>) {
        for (let e = 0; e < this.expressions.weights.length; e++) {
            Deref(weights[e]) = this.expressions.weights[e];
        }
    }

    sampleExpressions(animation: int, time: number, weights: Ref<f32>) {
        const tracks = this.animations[animation].tracks;
        for (let t = 0; t < tracks.length; t++) {
            tracks[t].sample(<f32>time, weights);
        }
    }

    // The vertices an expression moves, and what it adds to their positions and normals, 6 floats each.
    getExpressionDeltaCount(expression: int): int {
        return this.expressions.deltaCount(expression);
    }

    copyExpressionDeltas(expression: int, vertices: Ref<int>, deltas: Ref<f32>) {
        this.expressions.copyDeltas(expression, vertices, deltas);
    }

    // Blends the expressions by their weights; false if they are the last blend's (at first all 0).
    blendExpressions(weights: Ref<f32>): boolean {
        return this.expressions.blend(weights);
    }

    // 2 ints into dst: the first vertex any expression moves, and how many there are from it to the last.
    copyMorphRange(dst: Ref<int>) {
        this.expressions.copyRange(dst);
    }

    // What the blend adds to the vertices from firstVertex on, 24 bytes each: position and normal (float3).
    getMorphs(firstVertex: int): Opaque {
        return this.expressions.morphsFrom(firstVertex);
    }

    // The same of one vertex, 6 floats.
    copyMorph(vertex: int, dst: Ref<f32>) {
        this.expressions.copyMorph(vertex, dst);
    }

    // 6 ints into dst (Ref of an int array element): node, skin (-1 for none), material, first index, index
    // count, base vertex.
    copyDraw(draw: int, dst: Ref<int>) {
        for (let i = 0; i < 6; i++) {
            Deref(dst[i]) = this.draws[draw * 6 + i];
        }
    }

    // The box around a draw's vertices as skinned by the matrices of palette (16 floats each, by columns) from
    // firstJoint on: 6 floats into dst, least then greatest corner.
    copyDrawBounds(draw: int, palette: Ref<f32>, firstJoint: int, dst: Ref<f32>) {
        const first = this.draws[draw * 6 + 3];
        const count = this.draws[draw * 6 + 4];
        const base = this.draws[draw * 6 + 5];
        const floats = this.floats;
        const joints = this.joints;
        for (let k = 0; k < 3; k++) {
            let least = <f32>Infinity;
            let most = <f32>-Infinity;
            for (let i = 0; i < count; i++) {
                const vertex = base + this.indices[first + i];
                const v = vertex * FLOATS;
                let p = ZERO;
                for (let j = 0; j < 4; j++) {
                    const m = (firstJoint + joints[vertex * 4 + j]) * 16 + k;
                    p += floats[v + WEIGHTS + j] * (Deref(palette[m]) * floats[v] + Deref(palette[m + 4]) * floats[v + 1]
                        + Deref(palette[m + 8]) * floats[v + 2] + Deref(palette[m + 12]));
                }
                least = p < least ? p : least;
                most = p > most ? p : most;
            }
            Deref(dst[k]) = least;
            Deref(dst[3 + k]) = most;
        }
    }

    // Materials, one more than the file's: the last is for primitives without one. 38 floats into factors
    // (base color, metallic, roughness, normal scale, alpha cutoff, anisotropy strength and rotation; then of the
    // base color, metallic-roughness, normal and anisotropy maps' texture coordinates, 6 each: u' = [0] u + [1] v
    // + [2], v' = [3] u + [4] v + [5]; then of an eye the iris' radius in millimetres of Humanoit's, the depth before
    // it and the wetness, 0 to 1, and how its relief was exported: 0 as alpha, 1 a normal map, 2 one of Epic's), 6 ints
    // into state (alpha mode: 0 opaque, 1 mask, 2 blend; double sided; the base color, metallic-roughness,
    // normal and anisotropy textures, -1 for none).
    getMaterialName(material: int): string {
        return this.materials[material].name + "";
    }

    copyMaterial(material: int, factors: Ref<f32>, state: Ref<int>) {
        const from = this.materials[material];
        for (let i = 0; i < FACTORS; i++) {
            Deref(factors[i]) = from.factors[i];
        }
        for (let i = 0; i < STATES; i++) {
            Deref(state[i]) = from.state[i];
        }
    }

    // 5 ints into dst: width, height, level count, 1 for sRGB, 1 for repeating. A level's RGBA8 texels, its
    // rows unpadded.
    copyTexture(texture: int, dst: Ref<int>) {
        const from = this.textures[texture].value;
        Deref(dst[0]) = from.width;
        Deref(dst[1]) = from.height;
        Deref(dst[2]) = from.levels.length;
        Deref(dst[3]) = this.sources[texture].srgb ? 1 : 0;
        Deref(dst[4]) = this.sources[texture].repeat ? 1 : 0;
    }

    getTextureLevel(texture: int, level: int): Opaque {
        return <Opaque>Ref(this.textures[texture].value.levels[level][0]);
    }

    // A texel of a level, before the uploads are released: red, and green and blue a byte and two higher.
    getTexel(texture: int, level: int, x: int, y: int): int {
        const from = this.textures[texture].value;
        const width = (from.width >> level) > 1 ? from.width >> level : 1;
        return from.levels[level][y * width + x] & 0xFFFFFF;
    }

    getNodeName(node: int): string {
        return this.nodeNames[node] + "";
    }

    // Per node: its parent (-1 for none); the nodes with parents before children; 10 floats each of
    // translation, rotation (x, y, z, w) and scale.
    copyNodes(parents: Ref<int>, order: Ref<int>, transforms: Ref<f32>) {
        for (let n = 0; n < this.nodeParents.length; n++) {
            Deref(parents[n]) = this.nodeParents[n];
            Deref(order[n]) = this.nodeOrder[n];
        }
        for (let i = 0; i < this.nodeTransforms.length; i++) {
            Deref(transforms[i]) = this.nodeTransforms[i];
        }
    }

    getSkinJointCount(skin: int): int {
        return this.skins[skin].joints.length;
    }

    // A skin's joints (nodes) and their inverse bind matrices, 16 floats each by columns.
    copySkin(skin: int, joints: Ref<int>, inverseBind: Ref<f32>) {
        const from = this.skins[skin];
        for (let j = 0; j < from.joints.length; j++) {
            Deref(joints[j]) = from.joints[j];
        }
        for (let i = 0; i < from.inverseBind.length; i++) {
            Deref(inverseBind[i]) = from.inverseBind[i];
        }
    }

    getAnimationName(animation: int): string {
        return this.animations[animation].name + "";
    }

    getAnimationDuration(animation: int): number {
        return this.animations[animation].duration;
    }

    getAnimationChannelCount(animation: int): int {
        return this.animations[animation].channels.length / 6;
    }

    // 6 ints into dst: node, path (0 translation, 1 rotation, 2 scale), interpolation (0 linear, 1 step, 2 cubic
    // spline), key count, and where in the keys (copyKeys, every channel's) its times and values start.
    copyAnimationChannel(animation: int, channel: int, dst: Ref<int>) {
        for (let i = 0; i < 6; i++) {
            Deref(dst[i]) = this.animations[animation].channels[channel * 6 + i];
        }
    }

    copyKeys(dst: Ref<f32>) {
        for (let i = 0; i < this.keys.length; i++) {
            Deref(dst[i]) = this.keys[i];
        }
    }
}
