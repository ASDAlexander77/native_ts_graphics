// A glTF scene as Donut's engine loads it (GltfImporter, SceneGraph, Scene), for the NRI ports of the Donut examples that draw Donut
// scenes: the buffers Donut's scene shaders read (donut/shaders/bindless.h's InstanceData and GeometryData, material_cb.h's
// MaterialConstants), the vertices as Donut's BufferGroup holds them (each attribute's stream after the other: positions, texture
// coordinates, snorm8 normals and tangents, the missing tangents generated as GltfImporter generates them), the indices, and the
// acceleration structures, with Donut's own math, so the ports draw the same pixels. The materials' textures are numbered in the
// order the materials first use them (Donut numbers them as its loader threads finish: the shaders only follow the numbers). Not
// imported: skins and animations (nri_donut_animated_scene.ts), curves, second texture coordinates, lights, cameras.
//
// Imported with `import { DonutScene } from "../../core/nri_donut_scene";` (from examples/nri/). cgltf reads the files
// (core/nri/nri_gltf.cpp).

/// <reference path="nri/nri_interop.d.ts" />
import { JsonTree } from "./json_tree";
import { NriAccelerationStructure, NriBlasDesc, NriBuffer, NriDescriptor, NriDevice, NriGltfFile, NriQueue, NriTopLevelAS } from "./nri";
import { NodePose, compose, identityTransform } from "./scene_transform";

const ZERO = <f32>0.0;
const ONE = <f32>1.0;
const SNORM8 = <f32>127.0;

// The structures' sizes, in 32-bit words.
export const INSTANCE_WORDS: int = 28;
export const GEOMETRY_WORDS: int = 16;
export const MATERIAL_WORDS: int = 52;

// InstanceData's members' places (its float3x4 transforms' first).
export const INSTANCE_FIRST_GEOMETRY_INSTANCE: int = 1;
export const INSTANCE_FIRST_GEOMETRY: int = 2;
export const INSTANCE_GEOMETRY_COUNT: int = 3;
export const INSTANCE_TRANSFORM: int = 4;
export const INSTANCE_PREVIOUS_TRANSFORM: int = 16;

// GeometryData's.
export const GEOMETRY_INDEX_COUNT: int = 0;
export const GEOMETRY_VERTEX_COUNT: int = 1;
const GEOMETRY_INDEX_BUFFER: int = 2;
export const GEOMETRY_INDEX_OFFSET: int = 3;
export const GEOMETRY_VERTEX_BUFFER: int = 4;
export const GEOMETRY_POSITION_OFFSET: int = 5;
export const GEOMETRY_PREVIOUS_POSITION_OFFSET: int = 6;
export const GEOMETRY_TEXCOORD_OFFSET: int = 7;
export const GEOMETRY_SECOND_TEXCOORD_OFFSET: int = 8;
export const GEOMETRY_NORMAL_OFFSET: int = 9;
export const GEOMETRY_TANGENT_OFFSET: int = 10;
export const GEOMETRY_CURVE_RADIUS_OFFSET: int = 11;
export const GEOMETRY_MATERIAL: int = 12;

// MaterialConstants'.
const MATERIAL_COLOR: int = 0;
const MATERIAL_FLAGS: int = 3;
const MATERIAL_SPECULAR: int = 4;
const MATERIAL_ID: int = 7;
const MATERIAL_EMISSIVE: int = 8;
const MATERIAL_DOMAIN: int = 11;
const MATERIAL_OPACITY: int = 12;
const MATERIAL_ROUGHNESS: int = 13;
const MATERIAL_METALNESS: int = 14;
const MATERIAL_NORMAL_SCALE: int = 15;
const MATERIAL_OCCLUSION: int = 16;
const MATERIAL_ALPHA_CUTOFF: int = 17;
const MATERIAL_TRANSMISSION: int = 18;
const MATERIAL_NORMAL_TRANSFORM_SCALE: int = 26;

// A material's texture slots, as the G-buffer and forward passes bind them (t0 to t6): each's texture index in MaterialConstants,
// and its flag.
export const SLOT_COUNT: int = 7;
const SLOT_COLOR: int = 0;
const SLOT_SPECULAR: int = 1;
const SLOT_NORMAL: int = 2;
const SLOT_EMISSIVE: int = 3;
const SLOT_OCCLUSION: int = 4;
const SLOT_TRANSMISSION: int = 5;
export const SLOT_WORDS: int[] = [19, 20, 22, 21, 23, 24, 25];
const SLOT_FLAGS: int[] = [0x8, 0x4, 0x20, 0x10, 0x40, 0x80, 0x200];
const FLAG_SPECULAR_GLOSS: int = 0x1;
const FLAG_DOUBLE_SIDED: int = 0x2;

const DOMAIN_ALPHA_TESTED: int = 1;
const DOMAIN_ALPHA_BLENDED: int = 2;
// Added to an opaque, alpha-tested or alpha-blended domain.
const DOMAIN_TRANSMISSIVE: int = 3;

// The vertex streams, and their words a vertex.
export const STREAM_POSITION: int = 0;
export const STREAM_TEXCOORD: int = 1;
export const STREAM_NORMAL: int = 2;
export const STREAM_TANGENT: int = 3;
export const STREAM_COUNT: int = 4;

// A glTF primitive's mode.
const TRIANGLES: int = 4;

function storeFloat(words: int[], at: int, value: f32) {
    Deref(<Ref<f32>><Opaque>Ref(words[at])) = value;
}

function loadFloat(words: int[], at: int): f32 {
    return Deref(<Ref<f32>><Opaque>Ref(words[at]));
}

// Some of words as floats, for the functions that take them so.
export function floatsAt(words: int[], at: int): Ref<f32> {
    return <Ref<f32>><Opaque>Ref(words[at]);
}

export function addZeros(words: int[], count: int) {
    for (let i = 0; i < count; i++) {
        words.push(0);
    }
}

export function zeroFloats(count: int): f32[] {
    const values: f32[] = [];
    for (let i = 0; i < count; i++) {
        values.push(ZERO);
    }
    return values;
}

// A path's folder, its slash included.
export function folderOf(path: string): string {
    const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return slash < 0 ? "" : path.substring(0, slash + 1);
}

// The elements of an accessor.
export function accessorCount(json: JsonTree, accessor: int): int {
    return accessor < 0 ? 0 : json.int(json.at(json.get(0, "accessors"), accessor), "count");
}

// The numbers of each; 0 for a missing one's.
export function componentCount(json: JsonTree, accessor: int): int {
    const type = json.text(json.at(json.get(0, "accessors"), accessor), "type", "");
    return type == "SCALAR" ? 1 : type == "VEC2" ? 2 : type == "VEC3" ? 3 : type == "VEC4" ? 4 : type == "MAT4" ? 16 : 0;
}

// Reads the first `count` elements of an accessor of `components` numbers (fewer if it hasn't as many); a missing one's, or one's of
// another type, stay as they are. How many it has read.
export function readFloats(file: NriGltfFile, json: JsonTree, accessor: int, components: int, dst: Ref<f32>, count: int): int {
    return accessor < 0 || count <= 0 || componentCount(json, accessor) != components ? 0
        : file.readFloats(accessor, dst, count * components) / components;
}

// A float as a signed byte, as a C++ compiler's conversion for x64 has it: 0 for what doesn't fit an int.
function toByte(value: f32): int {
    const most = <f32>2147483648.0;
    return value > -most && value < most ? <int>value & 0xff : 0;
}

// Donut's vectorToSnorm8(float4): normalized by its x, y and z.
function toSnorm8(x: f32, y: f32, z: f32, w: f32): int {
    const scale = <f32>(SNORM8 / <f32>Math.sqrt(x * x + y * y + z * z));
    return toByte(x * scale) | (toByte(y * scale) << 8) | (toByte(z * scale) << 16) | (toByte(w * scale) << 24);
}

// GltfImporter's tangents of a primitive without them: each triangle's tangent and bitangent from its texture coordinates,
// normalized, summed per vertex, normalized again, the sign from the normal. (A triangle whose texture coordinates have no area
// has an infinite or undefined one, as there.) Its vertices are in words from `positions` and `texCoords` on, its indices in
// `indices` from firstIndex on; the tangents go to words from `tangents` on.
function generateTangents(words: int[], positions: int, texCoords: int, normals: f32[], count: int, indices: int[], firstIndex: int,
    indexCount: int, tangents: int) {
    const sums = zeroFloats(count * 6);
    const triangles: int = indexCount / 3;
    for (let t = 0; t < triangles; t++) {
        const a = indices[firstIndex + t * 3];
        const b = indices[firstIndex + t * 3 + 1];
        const c = indices[firstIndex + t * 3 + 2];

        const x = loadFloat(words, positions + a * 3);
        const y = loadFloat(words, positions + a * 3 + 1);
        const z = loadFloat(words, positions + a * 3 + 2);
        const sx = loadFloat(words, positions + b * 3) - x;
        const sy = loadFloat(words, positions + b * 3 + 1) - y;
        const sz = loadFloat(words, positions + b * 3 + 2) - z;
        const tx = loadFloat(words, positions + c * 3) - x;
        const ty = loadFloat(words, positions + c * 3 + 1) - y;
        const tz = loadFloat(words, positions + c * 3 + 2) - z;

        const u = loadFloat(words, texCoords + a * 2);
        const v = loadFloat(words, texCoords + a * 2 + 1);
        const su = loadFloat(words, texCoords + b * 2) - u;
        const sv = loadFloat(words, texCoords + b * 2 + 1) - v;
        const tu = loadFloat(words, texCoords + c * 2) - u;
        const tv = loadFloat(words, texCoords + c * 2 + 1) - v;

        const r = <f32>(ONE / (su * tv - sv * tu));
        const px = r * (sx * tv - tx * sv);
        const py = r * (sy * tv - ty * sv);
        const pz = r * (sz * tv - tz * sv);
        const qx = r * (tx * su - sx * tu);
        const qy = r * (ty * su - sy * tu);
        const qz = r * (tz * su - sz * tu);
        const pLength = <f32>Math.sqrt(px * px + py * py + pz * pz);
        const qLength = <f32>Math.sqrt(qx * qx + qy * qy + qz * qz);
        if (pLength > ZERO && qLength > ZERO) {
            for (let k = 0; k < 3; k++) {
                const at = indices[firstIndex + t * 3 + k] * 6;
                sums[at] += <f32>(px / pLength);
                sums[at + 1] += <f32>(py / pLength);
                sums[at + 2] += <f32>(pz / pLength);
                sums[at + 3] += <f32>(qx / qLength);
                sums[at + 4] += <f32>(qy / qLength);
                sums[at + 5] += <f32>(qz / qLength);
            }
        }
    }

    for (let v = 0; v < count; v++) {
        let px = sums[v * 6];
        let py = sums[v * 6 + 1];
        let pz = sums[v * 6 + 2];
        let qx = sums[v * 6 + 3];
        let qy = sums[v * 6 + 4];
        let qz = sums[v * 6 + 5];
        let sign = ZERO;
        const pLength = <f32>Math.sqrt(px * px + py * py + pz * pz);
        const qLength = <f32>Math.sqrt(qx * qx + qy * qy + qz * qz);
        if (pLength > ZERO && qLength > ZERO) {
            px = <f32>(px / pLength);
            py = <f32>(py / pLength);
            pz = <f32>(pz / pLength);
            qx = <f32>(qx / qLength);
            qy = <f32>(qy / qLength);
            qz = <f32>(qz / qLength);
            const nx = normals[v * 3];
            const ny = normals[v * 3 + 1];
            const nz = normals[v * 3 + 2];
            const cx = ny * pz - nz * py;
            const cy = nz * px - nx * pz;
            const cz = nx * py - ny * px;
            sign = cx * qx + cy * qy + cz * qz > ZERO ? -ONE : ONE;
        }
        const packed = toSnorm8(px, py, pz, sign);
        words[tangents + v] = packed;
    }
}

// An instance's float3x4 of a transform, by columns (affineToColumnMajor), into its InstanceData from `at` on.
export function storeTransform(words: int[], at: int, transform: number[]) {
    for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 4; row++) {
            storeFloat(words, at + column * 4 + row, <f32>transform[row * 3 + column]);
        }
    }
}

// A glTF node's pose; false if it has none.
export function readPose(json: JsonTree, node: int, pose: NodePose): boolean {
    const matrix = json.get(node, "matrix");
    if (matrix >= 0) {
        const m: f32[] = [];
        for (let i = 0; i < 16; i++) {
            m.push(<f32>json.numberAt(json.at(matrix, i)));
        }
        pose.setMatrix(m);
        return true;
    }
    const translation = json.get(node, "translation");
    const rotation = json.get(node, "rotation");
    const scale = json.get(node, "scale");
    if (translation >= 0) {
        copyRounded(json, translation, pose.translation);
    }
    if (rotation >= 0) {
        copyRounded(json, rotation, pose.rotation);
    }
    if (scale >= 0) {
        copyRounded(json, scale, pose.scale);
    }
    return translation >= 0 || rotation >= 0 || scale >= 0;
}

function copyRounded(json: JsonTree, values: int, dst: number[]) {
    for (let i = 0; i < dst.length; i++) {
        const value = <f32>json.numberAt(json.at(values, i));
        dst[i] = value;
    }
}

// The nodes a file's scene starts with (its "scene", else its first): an array of node numbers, -1 without a scene.
export function sceneRoots(json: JsonTree): int {
    return json.get(json.at(json.get(0, "scenes"), <int>json.number(0, "scene", 0.0)), "nodes");
}

@final
export class DonutScene {
    // The mesh buffers: Donut's BufferGroup of the file (the vertex buffer's streams one after the other, their starts in bytes),
    // the bindless buffers 0 (vertices) and 1 (indices, each geometry's from its first vertex).
    readonly vertices: int[] = [];
    readonly streamOffsets: int[] = [];
    readonly indices: int[] = [];
    // The InstanceData, GeometryData and MaterialConstants, and each geometry's first vertex in the streams (GeometryData has their
    // byte offsets).
    readonly instances: int[] = [];
    readonly geometries: int[] = [];
    readonly firstVertices: int[] = [];
    readonly materials: int[] = [];
    // Each material's textures by slot (-1: none), and whether it's double-sided.
    readonly materialTextures: int[] = [];
    readonly materialDoubleSided: boolean[] = [];
    // The textures' files (relative to the library's folder) and whether they're sRGB, by number.
    readonly textures: string[] = [];
    readonly textureSrgb: boolean[] = [];
    // The scene's bounds (its scene graph root's global bounding box): min x, y, z, max x, y, z.
    readonly bounds: f32[] = emptyBounds();
    // The meshes: their first geometries, geometry counts and object-space bounds.
    readonly meshFirstGeometries: int[] = [];
    readonly meshGeometryCounts: int[] = [];
    private readonly meshBounds: f32[][] = [];
    // The nodes' names and world-space positions, in the order the tree has them.
    private readonly nodeNames: string[] = [];
    private readonly nodePositions: f32[] = [];

    // A glTF scene, its path relative to the executable's folder; null (after printing why) on failure.
    static load(path: string): DonutScene | null {
        const file = NriGltfFile.open(path);
        if (!file) {
            return null;
        }
        const json = new JsonTree(file.getJson());
        const scene = new DonutScene();
        const loaded = scene.readMeshes(file, json, path);
        file.close();
        if (!loaded) {
            return null;
        }
        const roots = sceneRoots(json);
        for (let i = 0; i < json.size(roots); i++) {
            scene.addNode(json, <int>json.numberAt(json.at(roots, i)), identityTransform());
        }
        return scene;
    }

    // The file's materials, textures and meshes; false (after printing why) on failure.
    readMeshes(file: NriGltfFile, json: JsonTree, path: string): boolean {
        const numbers: int[] = [];
        for (let i = 0; i < json.size(json.get(0, "images")); i++) {
            numbers.push(-1);
        }
        const materials = json.get(0, "materials");
        for (let m = 0; m < json.size(materials); m++) {
            this.addMaterial(file, json, json.at(materials, m), folderOf(path), numbers);
        }

        // The vertices, whose streams follow each other.
        const meshes = json.get(0, "meshes");
        let vertexCount: int = 0;
        for (let m = 0; m < json.size(meshes); m++) {
            const primitives = json.get(json.at(meshes, m), "primitives");
            for (let p = 0; p < json.size(primitives); p++) {
                const primitive = json.at(primitives, p);
                if (<int>json.number(primitive, "mode", 4.0) != TRIANGLES) {
                    console.log(`ERROR: ${path}: only triangle lists are supported`);
                    return false;
                }
                const positions = json.int(json.get(primitive, "attributes"), "POSITION");
                if (positions < 0) {
                    console.log(`ERROR: ${path}: a primitive has no positions`);
                    return false;
                }
                vertexCount += accessorCount(json, positions);
            }
        }
        this.streamOffsets.push(0);
        this.streamOffsets.push(vertexCount * 12);
        this.streamOffsets.push(vertexCount * 20);
        this.streamOffsets.push(vertexCount * 24);
        addZeros(this.vertices, vertexCount * 7);

        // Donut's default material, once a primitive without one needs it.
        let defaultMaterial: int = -1;
        let firstVertex: int = 0;
        for (let m = 0; m < json.size(meshes); m++) {
            const primitives = json.get(json.at(meshes, m), "primitives");
            this.meshFirstGeometries.push(this.getGeometryCount());
            this.meshGeometryCounts.push(json.size(primitives));
            const bounds = emptyBounds();
            for (let p = 0; p < json.size(primitives); p++) {
                const primitive = json.at(primitives, p);
                let material = json.int(primitive, "material");
                if (material < 0) {
                    if (defaultMaterial < 0) {
                        defaultMaterial = this.addDefaultMaterial();
                    }
                    material = defaultMaterial;
                }
                firstVertex += this.addGeometry(file, json, primitive, material, firstVertex, bounds);
            }
            this.meshBounds.push(bounds);
        }
        return true;
    }

    // A primitive's GeometryData, indices and vertices, from firstVertex on; how many vertices it has.
    private addGeometry(file: NriGltfFile, json: JsonTree, primitive: int, material: int, firstVertex: int, bounds: f32[]): int {
        const attributes = json.get(primitive, "attributes");
        const positions = json.int(attributes, "POSITION");
        const texCoords = json.int(attributes, "TEXCOORD_0");
        const normals = json.int(attributes, "NORMAL");
        const tangents = json.int(attributes, "TANGENT");
        const indexAccessor = json.int(primitive, "indices");
        const count = accessorCount(json, positions);

        // Its indices (or 0, 1, 2... without), relative to its first vertex.
        const firstIndex = this.indices.length;
        const indexCount = indexAccessor < 0 ? count : accessorCount(json, indexAccessor);
        if (indexAccessor < 0) {
            for (let i = 0; i < count; i++) {
                this.indices.push(i);
            }
        } else if (indexCount > 0) {
            addZeros(this.indices, indexCount);
            file.readIndices(indexAccessor, Ref(this.indices[firstIndex]), indexCount);
        }

        const texCoordOffset = this.streamOffsets[STREAM_TEXCOORD] + firstVertex * 8;
        const normalOffset = this.streamOffsets[STREAM_NORMAL] + firstVertex * 4;
        const tangentOffset = this.streamOffsets[STREAM_TANGENT] + firstVertex * 4;
        const data = [indexCount, count, 1, firstIndex * 4, 0, firstVertex * 12, -1, texCoordOffset, -1, normalOffset, tangentOffset, -1,
            material, 0, 0, 0];
        for (const word of data) {
            this.geometries.push(word);
        }
        this.firstVertices.push(firstVertex);
        if (count == 0) {
            return 0;
        }

        const position: int = firstVertex * 3;
        readFloats(file, json, positions, 3, floatsAt(this.vertices, position), count);
        for (let v = 0; v < count; v++) {
            for (let k = 0; k < 3; k++) {
                const value = loadFloat(this.vertices, position + v * 3 + k);
                bounds[k] = bounds[k] < value ? bounds[k] : value;
                bounds[3 + k] = bounds[3 + k] > value ? bounds[3 + k] : value;
            }
        }
        const texCoord: int = texCoordOffset / 4;
        readFloats(file, json, texCoords, 2, floatsAt(this.vertices, texCoord), count);
        const directions = zeroFloats(count * 3);
        if (normals >= 0) {
            readFloats(file, json, normals, 3, Ref(directions[0]), count);
            for (let v = 0; v < count; v++) {
                const packed = toSnorm8(directions[v * 3], directions[v * 3 + 1], directions[v * 3 + 2], ZERO);
                this.vertices[normalOffset / 4 + v] = packed;
            }
        }
        if (tangents >= 0) {
            const values = zeroFloats(count * 4);
            const read = readFloats(file, json, tangents, 4, Ref(values[0]), count);
            for (let v = 0; v < read; v++) {
                const packed = toSnorm8(values[v * 4], values[v * 4 + 1], values[v * 4 + 2], values[v * 4 + 3]);
                this.vertices[tangentOffset / 4 + v] = packed;
            }
        } else if (normals >= 0 && texCoords >= 0) {
            generateTangents(this.vertices, position, texCoord, directions, count, this.indices, firstIndex, indexCount, tangentOffset / 4);
        }
        return count;
    }

    // A material's texture in the slot `at`: its image's number, given at its first use, whose sRGB mode it keeps (as Donut's
    // TextureCache keys them by file); -1 for none.
    private readTexture(file: NriGltfFile, json: JsonTree, view: int, srgb: boolean, folder: string, numbers: int[], at: int) {
        const image = json.int(json.at(json.get(0, "textures"), json.int(view, "index")), "source");
        if (image < 0) {
            return;
        }
        if (numbers[image] < 0) {
            const uri = file.getImageUri(image);
            if (uri == "") {
                return;
            }
            numbers[image] = this.textures.length;
            this.textures.push(folder + uri);
            this.textureSrgb.push(srgb);
        }
        const number = numbers[image];
        this.materialTextures[at] = number;
    }

    // A material of the file: as GltfImporter imports it, and Material::FillConstantBuffer then fills its constants.
    private addMaterial(file: NriGltfFile, json: JsonTree, material: int, folder: string, numbers: int[]) {
        const at = this.addDefaultMaterial() * MATERIAL_WORDS;
        const first = this.materialTextures.length - SLOT_COUNT;
        const words = this.materials;
        const extensions = json.get(material, "extensions");
        const glossy = json.get(extensions, "KHR_materials_pbrSpecularGlossiness");
        const metallic = json.get(material, "pbrMetallicRoughness");
        const transmission = json.get(extensions, "KHR_materials_transmission");
        const normal = json.get(material, "normalTexture");
        const emissive = json.get(material, "emissiveTexture");
        const occlusion = json.get(material, "occlusionTexture");

        // The textures, in the order it asks for them.
        if (glossy >= 0) {
            this.readTexture(file, json, json.get(glossy, "diffuseTexture"), true, folder, numbers, first + SLOT_COLOR);
            this.readTexture(file, json, json.get(glossy, "specularGlossinessTexture"), true, folder, numbers, first + SLOT_SPECULAR);
        } else if (metallic >= 0) {
            this.readTexture(file, json, json.get(metallic, "baseColorTexture"), true, folder, numbers, first + SLOT_COLOR);
            this.readTexture(file, json, json.get(metallic, "metallicRoughnessTexture"), false, folder, numbers, first + SLOT_SPECULAR);
        }
        this.readTexture(file, json, json.get(transmission, "transmissionTexture"), false, folder, numbers, first + SLOT_TRANSMISSION);
        this.readTexture(file, json, emissive, true, folder, numbers, first + SLOT_EMISSIVE);
        this.readTexture(file, json, normal, false, folder, numbers, first + SLOT_NORMAL);
        this.readTexture(file, json, occlusion, false, folder, numbers, first + SLOT_OCCLUSION);

        let flags = glossy >= 0 ? FLAG_SPECULAR_GLOSS : 0;
        for (let slot = 0; slot < SLOT_COUNT; slot++) {
            const texture = this.materialTextures[first + slot];
            words[at + SLOT_WORDS[slot]] = texture;
            if (texture >= 0) {
                flags |= SLOT_FLAGS[slot];
            }
        }
        if (json.number(material, "doubleSided", 0.0) != 0.0) {
            flags |= FLAG_DOUBLE_SIDED;
            this.materialDoubleSided[this.materialDoubleSided.length - 1] = true;
        }
        words[at + MATERIAL_FLAGS] = flags;

        let opacity = ONE;
        if (glossy >= 0) {
            const factor = json.get(glossy, "diffuseFactor");
            storeColor(json, factor, words, at + MATERIAL_COLOR, ONE);
            storeColor(json, json.get(glossy, "specularFactor"), words, at + MATERIAL_SPECULAR, ONE);
            storeFloat(words, at + MATERIAL_ROUGHNESS, ONE - <f32>json.number(glossy, "glossinessFactor", 1.0));
            opacity = factor < 0 ? ONE : <f32>json.numberAt(json.at(factor, 3));
        } else if (metallic >= 0) {
            const factor = json.get(metallic, "baseColorFactor");
            storeColor(json, factor, words, at + MATERIAL_COLOR, ONE);
            storeFloat(words, at + MATERIAL_METALNESS, <f32>json.number(metallic, "metallicFactor", 1.0));
            storeFloat(words, at + MATERIAL_ROUGHNESS, <f32>json.number(metallic, "roughnessFactor", 1.0));
            opacity = factor < 0 ? ONE : <f32>json.numberAt(json.at(factor, 3));
        }
        storeFloat(words, at + MATERIAL_TRANSMISSION, <f32>json.number(transmission, "transmissionFactor", 0.0));

        // The emissive color, times its strength: KHR_materials_emissive_strength's, or else its largest component, which it's
        // divided by.
        storeColor(json, json.get(material, "emissiveFactor"), words, at + MATERIAL_EMISSIVE, ZERO);
        const strength = json.get(extensions, "KHR_materials_emissive_strength");
        const red = loadFloat(words, at + MATERIAL_EMISSIVE);
        const green = loadFloat(words, at + MATERIAL_EMISSIVE + 1);
        const blue = loadFloat(words, at + MATERIAL_EMISSIVE + 2);
        let largest = red < green ? green : red;
        largest = largest < blue ? blue : largest;
        for (let k = 0; k < 3; k++) {
            const component = loadFloat(words, at + MATERIAL_EMISSIVE + k);
            if (strength >= 0) {
                storeFloat(words, at + MATERIAL_EMISSIVE + k, component * <f32>json.number(strength, "emissiveStrength", 1.0));
            } else if (largest > ZERO) {
                storeFloat(words, at + MATERIAL_EMISSIVE + k, <f32>(component / largest) * largest);
            }
        }

        // (Without its texture, a scale of 0.)
        storeFloat(words, at + MATERIAL_NORMAL_SCALE, normal < 0 ? ZERO : <f32>json.number(normal, "scale", 1.0));
        storeFloat(words, at + MATERIAL_OCCLUSION, occlusion < 0 ? ZERO : <f32>json.number(occlusion, "strength", 1.0));
        const scale = json.get(json.get(json.get(normal, "extensions"), "KHR_texture_transform"), "scale");
        if (scale >= 0) {
            storeFloat(words, at + MATERIAL_NORMAL_TRANSFORM_SCALE, <f32>json.numberAt(json.at(scale, 0)));
            storeFloat(words, at + MATERIAL_NORMAL_TRANSFORM_SCALE + 1, <f32>json.numberAt(json.at(scale, 1)));
        }

        const mode = json.text(material, "alphaMode", "OPAQUE");
        const domain = mode == "MASK" ? DOMAIN_ALPHA_TESTED : mode == "BLEND" ? DOMAIN_ALPHA_BLENDED : 0;
        words[at + MATERIAL_DOMAIN] = transmission >= 0 ? domain + DOMAIN_TRANSMISSIVE : domain;
        if (domain == DOMAIN_ALPHA_BLENDED) {
            storeFloat(words, at + MATERIAL_OPACITY, opacity);
            storeFloat(words, at + MATERIAL_ALPHA_CUTOFF, ZERO);
        } else if (domain == DOMAIN_ALPHA_TESTED) {
            storeFloat(words, at + MATERIAL_ALPHA_CUTOFF, <f32>json.number(material, "alphaCutoff", 0.5));
        }
    }

    // Donut's default material: opaque, white, without textures. Its number.
    private addDefaultMaterial(): int {
        const at = this.materials.length;
        addZeros(this.materials, MATERIAL_WORDS);
        for (let k = 0; k < 3; k++) {
            storeFloat(this.materials, at + MATERIAL_COLOR + k, ONE);
        }
        storeFloat(this.materials, at + MATERIAL_OPACITY, ONE);
        storeFloat(this.materials, at + MATERIAL_NORMAL_SCALE, ONE);
        storeFloat(this.materials, at + MATERIAL_OCCLUSION, ONE);
        storeFloat(this.materials, at + MATERIAL_ALPHA_CUTOFF, -ONE);
        storeFloat(this.materials, at + MATERIAL_NORMAL_TRANSFORM_SCALE, ONE);
        storeFloat(this.materials, at + MATERIAL_NORMAL_TRANSFORM_SCALE + 1, ONE);
        for (let slot = 0; slot < SLOT_COUNT; slot++) {
            this.materials[at + SLOT_WORDS[slot]] = -1;
            this.materialTextures.push(-1);
        }
        this.materialDoubleSided.push(false);
        return this.getMaterialCount() - 1;
    }

    // The node tree, depth first: a mesh instance per node with a mesh, its transform the node's global one (as
    // SceneGraph::Refresh composes it).
    private addNode(json: JsonTree, index: int, parentToWorld: number[]) {
        const node = json.at(json.get(0, "nodes"), index);
        const pose = new NodePose();
        readPose(json, node, pose);
        const localToWorld = compose(pose.transform(), parentToWorld);
        this.nodeNames.push(json.text(node, "name", ""));
        for (let k = 0; k < 3; k++) {
            this.nodePositions.push(<f32>localToWorld[9 + k]);
        }
        const mesh = json.int(node, "mesh");
        if (mesh >= 0) {
            this.addInstance(this.meshFirstGeometries[mesh], this.meshGeometryCounts[mesh], localToWorld);
            this.addBounds(this.meshBounds[mesh], localToWorld);
        }
        const children = json.get(node, "children");
        for (let i = 0; i < json.size(children); i++) {
            this.addNode(json, <int>json.numberAt(json.at(children, i)), localToWorld);
        }
    }

    private addInstance(firstGeometry: int, geometryCount: int, localToWorld: number[]) {
        let firstGeometryInstance: int = 0;
        for (let i = 0; i < this.getInstanceCount(); i++) {
            firstGeometryInstance += this.getInstanceGeometryCount(i);
        }
        const at = this.instances.length;
        addZeros(this.instances, INSTANCE_WORDS);
        this.instances[at + INSTANCE_FIRST_GEOMETRY_INSTANCE] = firstGeometryInstance;
        this.instances[at + INSTANCE_FIRST_GEOMETRY] = geometryCount > 0 ? firstGeometry : -1;
        this.instances[at + INSTANCE_GEOMETRY_COUNT] = geometryCount;
        storeTransform(this.instances, at + INSTANCE_TRANSFORM, localToWorld);
        storeTransform(this.instances, at + INSTANCE_PREVIOUS_TRANSFORM, localToWorld);
    }

    // The scene's bounds with a mesh's, transformed (Donut's fast method for a box).
    private addBounds(mesh: f32[], localToWorld: number[]) {
        for (let k = 0; k < 3; k++) {
            let least = <f32>localToWorld[9 + k];
            let most = least;
            for (let i = 0; i < 3; i++) {
                const e = mesh[i] * <f32>localToWorld[i * 3 + k];
                const f = mesh[3 + i] * <f32>localToWorld[i * 3 + k];
                least += e < f ? e : f;
                most += e > f ? e : f;
            }
            this.bounds[k] = this.bounds[k] < least ? this.bounds[k] : least;
            this.bounds[3 + k] = this.bounds[3 + k] > most ? this.bounds[3 + k] : most;
        }
    }

    // One of the scene's buffers, which: 0 the vertices, 1 the indices (both ByteAddressBuffer: 4-byte structures; bindless buffers
    // 0 and 1), 2 the InstanceData, 3 the GeometryData, 4 the MaterialConstants (StructuredBuffer), uploaded on the queue; 5 the
    // indices as an index buffer (32-bit); 6 the InstanceData as a ByteAddressBuffer (D3D11's shaders read them so); 7 the vertices
    // and 8 the indices without a structure stride, for typed views (NriBuffer.createTypedView: Vulkan's texel buffers); null on
    // failure.
    createBuffer(device: NriDevice, queue: NriQueue, which: int): NriBuffer | null {
        switch (which) {
            case 0: return upload(device, queue, this.vertices, 4);
            case 1: return upload(device, queue, this.indices, 4);
            case 2: return upload(device, queue, this.instances, INSTANCE_WORDS * 4);
            case 3: return upload(device, queue, this.geometries, GEOMETRY_WORDS * 4);
            case 4: return upload(device, queue, this.materials, MATERIAL_WORDS * 4);
            case 5: return this.indices.length == 0 ? null
                : device.createUploadedBufferFromInts(queue, Ref(this.indices[0]), this.indices.length * 4, NriBufferUsage.IndexBuffer);
            case 6: return upload(device, queue, this.instances, 4);
            case 7: return upload(device, queue, this.vertices, 0);
            case 8: return upload(device, queue, this.indices, 0);
        }
        return null;
    }

    // The materials' MaterialConstants in a host constant buffer, material m's at m * 256 (a constant buffer view each); null on
    // failure.
    createMaterialBuffer(device: NriDevice): NriBuffer | null {
        const buffer = device.createHostBuffer(this.getMaterialCount() * 256, NriBufferUsage.ConstantBuffer);
        if (!buffer) {
            return null;
        }
        for (let m = 0; m < this.getMaterialCount(); m++) {
            buffer.write(m * 256, floatsAt(this.materials, m * MATERIAL_WORDS), MATERIAL_WORDS * 4);
        }
        return buffer;
    }

    // The materials: their count, each's texture in a slot (0 base or diffuse, 1 metal-rough or specular, 2 normal, 3 emissive,
    // 4 occlusion, 5 transmission, 6 opacity: the passes' t0 to t6; -1 for none), its domain (0 opaque, 1 alpha-tested,
    // 2 alpha-blended, 3 to 5 transmissive) and whether it's double-sided (drawn without culling).
    getMaterialCount(): int {
        return this.materials.length / MATERIAL_WORDS;
    }

    getMaterialTexture(material: int, slot: int): int {
        return this.materialTextures[material * SLOT_COUNT + slot];
    }

    getMaterialDomain(material: int): int {
        return this.materials[material * MATERIAL_WORDS + MATERIAL_DOMAIN];
    }

    isMaterialDoubleSided(material: int): boolean {
        return this.materialDoubleSided[material];
    }

    // A geometry (in global order) whose material isn't alpha-tested.
    isGeometryOpaque(geometry: int): boolean {
        return this.getMaterialDomain(this.geometries[geometry * GEOMETRY_WORDS + GEOMETRY_MATERIAL]) != DOMAIN_ALPHA_TESTED;
    }

    // The byte offset of a vertex stream in the vertex buffer: 0 positions (float3), 1 texture coordinates (float2), 2 normals,
    // 3 tangents (snorm8 each).
    getStreamOffset(stream: int): int {
        return this.streamOffsets[stream];
    }

    // The meshes' geometries (the GeometryData buffer's entries), in global geometry order.
    getGeometryCount(): int {
        return this.geometries.length / GEOMETRY_WORDS;
    }

    // The mesh instances (each's InstanceData index its number), their geometries, each geometry's index count: a draw each.
    getInstanceCount(): int {
        return this.instances.length / INSTANCE_WORDS;
    }

    getInstanceGeometryCount(instance: int): int {
        return this.instances[instance * INSTANCE_WORDS + INSTANCE_GEOMETRY_COUNT];
    }

    private geometryOf(instance: int, geometry: int): int {
        return this.instances[instance * INSTANCE_WORDS + INSTANCE_FIRST_GEOMETRY] + geometry;
    }

    getGeometryIndexCount(instance: int, geometry: int): int {
        return this.geometries[this.geometryOf(instance, geometry) * GEOMETRY_WORDS + GEOMETRY_INDEX_COUNT];
    }

    // A geometry's first index in the index buffer, its first vertex in the streams (its indices count from it) and its material.
    getGeometryFirstIndex(instance: int, geometry: int): int {
        return this.geometries[this.geometryOf(instance, geometry) * GEOMETRY_WORDS + GEOMETRY_INDEX_OFFSET] / 4;
    }

    getGeometryFirstVertex(instance: int, geometry: int): int {
        return this.firstVertices[this.geometryOf(instance, geometry)];
    }

    getGeometryMaterial(instance: int, geometry: int): int {
        return this.geometries[this.geometryOf(instance, geometry) * GEOMETRY_WORDS + GEOMETRY_MATERIAL];
    }

    // An instance's transform, as a TLAS takes it: 12 floats into dst from `at` on.
    copyInstanceTransform(instance: int, dst: f32[], at: int) {
        for (let k = 0; k < 12; k++) {
            dst[at + k] = loadFloat(this.instances, instance * INSTANCE_WORDS + INSTANCE_TRANSFORM + k);
        }
    }

    // The world-space position of a node (its path like "/Emitter": its last name), as Donut's Scene.getNodePosition: 3 floats into
    // dst. False if there's no such node.
    getNodePosition(path: string, dst: f32[]): boolean {
        const name = path.substring(path.lastIndexOf("/") + 1);
        for (let i = 0; i < this.nodeNames.length; i++) {
            if (this.nodeNames[i] == name) {
                for (let k = 0; k < 3; k++) {
                    dst[k] = this.nodePositions[i * 3 + k];
                }
                return true;
            }
        }
        return false;
    }

    // A dynamic mesh (Donut_CreateDynamicMesh, then Donut_AttachDynamicMesh) added to the scene: one geometry of maxVertices float3
    // positions followed by maxVertices float2 texture coordinates in bindless buffer vertexBuffer and maxIndices 32-bit indices in
    // bindless buffer indexBuffer, its material alpha-blended (Donut's default otherwise), an instance (identity transform) after
    // the scene's. Create the scene's buffers 2 to 4 after it. The instance's index.
    addDynamicMesh(maxVertices: int, maxIndices: int, vertexBuffer: int, indexBuffer: int): int {
        // (Material::FillConstantBuffer for AlphaBlended leaves the alpha cutoff -1.)
        const material = this.addDefaultMaterial();
        this.materials[material * MATERIAL_WORDS + MATERIAL_DOMAIN] = DOMAIN_ALPHA_BLENDED;
        this.materials[material * MATERIAL_WORDS + MATERIAL_ID] = material;

        // Scene::UpdateGeometry: the attributes its buffers have, -1 for the others.
        const geometry = this.getGeometryCount();
        const data = [maxIndices, maxVertices, indexBuffer, 0, vertexBuffer, 0, -1, maxVertices * 12, -1, -1, -1, -1, material, 0, 0, 0];
        for (const word of data) {
            this.geometries.push(word);
        }
        this.firstVertices.push(0);
        this.addInstance(geometry, 1, identityTransform());
        return this.getInstanceCount() - 1;
    }

    // A material's base or diffuse texture (its bindless texture index; -1: none), as Donut_SetDynamicMeshTexture sets the dynamic
    // mesh's. Create the scene's buffer 4 after it.
    setMaterialBaseTexture(material: int, texture: int) {
        const at = material * MATERIAL_WORDS;
        this.materials[at + SLOT_WORDS[SLOT_COLOR]] = texture;
        if (texture >= 0) {
            this.materials[at + MATERIAL_FLAGS] |= SLOT_FLAGS[SLOT_COLOR];
        } else {
            this.materials[at + MATERIAL_FLAGS] &= ~SLOT_FLAGS[SLOT_COLOR];
        }
        this.materialTextures[material * SLOT_COUNT + SLOT_COLOR] = texture;
    }

    // Adds a geometry's (in global order) triangles to a BLAS description: its indices, its positions from the vertices' word
    // `positions` on.
    addTriangles(desc: NriBlasDesc, geometry: int, positions: int) {
        const at = geometry * GEOMETRY_WORDS;
        const vertexCount = this.geometries[at + GEOMETRY_VERTEX_COUNT];
        const indexCount = this.geometries[at + GEOMETRY_INDEX_COUNT];
        const firstIndex: int = this.geometries[at + GEOMETRY_INDEX_OFFSET] / 4;
        desc.addTriangles(floatsAt(this.vertices, positions), vertexCount, Ref(this.indices[firstIndex]), indexCount);
    }

    // The scene's acceleration structures as Donut_BuildSceneAccelStructs builds them: a BLAS per mesh (its geometries' opaque
    // triangles), a TLAS of the mesh instances (their transforms, mask 1, no flags), built on the queue (which this waits for);
    // null on failure. The instance IDs and hit group offsets are 0, unless the shader tables have hitGroupStride entries per
    // geometry (in global geometry order): then an instance's ID is its mesh's first geometry index, its hit group offset that times
    // hitGroupStride; in shaders InstanceID() + GeometryIndex() is the hit geometry's (its GeometryData's index).
    buildAccelStructs(device: NriDevice, queue: NriQueue, hitGroupStride: int): DonutSceneAccelStructs | null {
        const accelStructs = new DonutSceneAccelStructs();
        // The BLAS of the mesh starting with each geometry (the instances of a mesh share it).
        const meshBlases: int[] = [];
        for (let g = 0; g < this.getGeometryCount(); g++) {
            meshBlases.push(-1);
        }
        for (let i = 0; i < this.getInstanceCount(); i++) {
            const count = this.getInstanceGeometryCount(i);
            const first = this.geometryOf(i, 0);
            if (count > 0 && meshBlases[first] < 0) {
                const desc = NriBlasDesc.create();
                for (let g = first; g < first + count; g++) {
                    this.addTriangles(desc, g, this.firstVertices[g] * 3);
                }
                const blas = device.buildBlasFromDesc(queue, desc, NriAccelerationStructureFlags.None);
                desc.destroy();
                if (!blas) {
                    accelStructs.destroy();
                    return null;
                }
                meshBlases[first] = accelStructs.blases.length;
                accelStructs.blases.push(blas);
            }
            accelStructs.instanceBlases.push(count > 0 ? meshBlases[first] : -1);
        }

        const tlas = device.createTopLevelAS(this.getInstanceCount(), NriAccelerationStructureFlags.None, 1);
        if (!tlas) {
            accelStructs.destroy();
            return null;
        }
        const transform = zeroFloats(12);
        for (let i = 0; i < this.getInstanceCount(); i++) {
            const blas = accelStructs.getInstanceBlas(i);
            if (blas) {
                this.copyInstanceTransform(i, transform, 0);
                const first = hitGroupStride != 0 ? this.geometryOf(i, 0) : 0;
                tlas.addInstance(blas, Ref(transform[0]), first, 1, first * hitGroupStride, 0);
            }
        }
        const built = queue.buildTopLevelAS(tlas) != 0;
        accelStructs.tlas = tlas;
        if (!built) {
            accelStructs.destroy();
            return null;
        }
        return accelStructs;
    }
}

function emptyBounds(): f32[] {
    const most = <f32>3.40282346638528859812e+38;
    return [most, most, most, -most, -most, -most];
}

// The first three of an array's numbers, or a gray without it, into words from `at` on.
function storeColor(json: JsonTree, color: int, words: int[], at: int, missing: f32) {
    for (let k = 0; k < 3; k++) {
        storeFloat(words, at + k, color < 0 ? missing : <f32>json.numberAt(json.at(color, k)));
    }
}

function upload(device: NriDevice, queue: NriQueue, words: int[], stride: int): NriBuffer | null {
    return words.length == 0 ? null : device.createUploadedStructuredBufferFromInts(queue, Ref(words[0]), words.length * 4, stride);
}

@final
export class DonutSceneAccelStructs {
    readonly blases: NriAccelerationStructure[] = [];
    // Each instance's BLAS, -1 for one without geometries.
    readonly instanceBlases: int[] = [];
    tlas: NriTopLevelAS | null = null;

    // The TLAS as shaders read it (a view of the caller's own); null on failure.
    createView(): NriDescriptor | null {
        const tlas = this.tlas;
        return tlas ? tlas.getTopLevelAccelerationStructure().createDescriptor() : null;
    }

    // An instance's BLAS (a wrapper too), for TLASes the example builds itself; null for one it has none for (no geometries, or
    // added since).
    getInstanceBlas(instance: int): NriAccelerationStructure | null {
        const blas = instance < this.instanceBlases.length ? this.instanceBlases[instance] : -1;
        return blas < 0 ? null : new NriAccelerationStructure(this.blases[blas].handle);
    }

    destroy() {
        const tlas = this.tlas;
        if (tlas) {
            tlas.destroy();
        }
        this.tlas = null;
        for (const blas of this.blases) {
            blas.destroy();
        }
        this.blases.length = 0;
    }
}
