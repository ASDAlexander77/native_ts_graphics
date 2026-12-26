// A glTF file's mesh primitives, materials, textures and nodes, as the Vulkan-Samples framework's scene loader reads them, for
// Donut's examples (core/donut_gltf.ts loads them) and NRI's (core/nri_gltf.ts), so both draw the same vertices. cgltf reads the
// file and its accessors' numbers, which the loaders put into the model; what they mean is worked out here, from its JSON.

import { JsonTree } from "./json_tree";

const ZERO = <f32>0.0;
const ONE = <f32>1.0;
const TWO = <f32>2.0;

// A vertex: float3 position, float3 normal, float2 texture coordinates.
const VERTEX_FLOATS: int = 8;

// A material's alpha mode.
export enum AlphaMode {
    Opaque = 0,
    Mask = 1,
    Blend = 2
}

// The textures of a material that GltfModel gives.
export enum GltfTexture {
    BaseColor = 0,
    Normal = 1,
    MetallicRoughness = 2
}

function componentCount(type: string): int {
    return type == "SCALAR" ? 1 : type == "VEC2" ? 2 : type == "VEC3" ? 3 : type == "VEC4" || type == "MAT2" ? 4
        : type == "MAT3" ? 9 : type == "MAT4" ? 16 : 0;
}

// Some of a node's numbers, or those it has when it leaves them out.
function floatsOf(json: JsonTree, node: int, name: string, missing: f32[]): f32[] {
    const member = json.get(node, name);
    const values: f32[] = [];
    for (let i = 0; i < missing.length; i++) {
        values.push(member < 0 ? missing[i] : <f32>json.numberAt(json.at(member, i)));
    }
    return values;
}

// A node's own transform, column-major, computed in float32 step by step as cgltf does (cgltf_node_transform_local).
function localTransform(json: JsonTree, node: int): f32[] {
    if (json.get(node, "matrix") >= 0) {
        return floatsOf(json, node, "matrix", [ONE, ZERO, ZERO, ZERO, ZERO, ONE, ZERO, ZERO, ZERO, ZERO, ONE, ZERO, ZERO, ZERO, ZERO, ONE]);
    }
    const t = floatsOf(json, node, "translation", [ZERO, ZERO, ZERO]);
    const q = floatsOf(json, node, "rotation", [ZERO, ZERO, ZERO, ONE]);
    const s = floatsOf(json, node, "scale", [ONE, ONE, ONE]);
    const x = q[0];
    const y = q[1];
    const z = q[2];
    const w = q[3];
    return [
        (ONE - TWO * y * y - TWO * z * z) * s[0], (TWO * x * y + TWO * z * w) * s[0], (TWO * x * z - TWO * y * w) * s[0], ZERO,
        (TWO * x * y - TWO * z * w) * s[1], (ONE - TWO * x * x - TWO * z * z) * s[1], (TWO * y * z + TWO * x * w) * s[1], ZERO,
        (TWO * x * z + TWO * y * w) * s[2], (TWO * y * z - TWO * x * w) * s[2], (ONE - TWO * x * x - TWO * y * y) * s[2], ZERO,
        t[0], t[1], t[2], ONE
    ];
}

// m seen from its parent's space, in place (cgltf_node_transform_world's step).
function applyParent(m: f32[], parent: f32[]) {
    for (let i = 0; i < 4; i++) {
        const a = m[i * 4];
        const b = m[i * 4 + 1];
        const c = m[i * 4 + 2];
        for (let k = 0; k < 3; k++) {
            m[i * 4 + k] = a * parent[k] + b * parent[4 + k] + c * parent[8 + k];
        }
    }
    for (let k = 0; k < 3; k++) {
        m[12 + k] = m[12 + k] + parent[12 + k];
    }
}

@final
export class GltfModel {
    // The JSON of every primitive, in mesh and primitive order, and its mesh's index.
    private readonly primitives: int[] = [];
    private readonly primitiveMeshes: int[] = [];
    // The nodes that instantiate meshes, in node order: their mesh, and their world transforms.
    private readonly nodeMeshes: int[] = [];
    private readonly nodeTransforms: f32[] = [];

    // The accessors the primitives use, for a loader to read: their attributes', as floats, and their indices'.
    readonly floatAccessors: int[] = [];
    readonly indexAccessors: int[] = [];
    // What it has read, by accessor (nothing for the others).
    private readonly floats: f32[][] = [];
    private readonly indices: int[][] = [];

    @keeps("json")
    constructor(private readonly json: JsonTree) {
    }

    // Finds its primitives, their accessors and its nodes, before anything else; false if a primitive has no positions.
    read(): boolean {
        const json = this.json;
        const meshes = json.get(0, "meshes");
        for (let m = 0; m < json.size(meshes); m++) {
            const primitives = json.get(json.at(meshes, m), "primitives");
            for (let p = 0; p < json.size(primitives); p++) {
                this.primitives.push(json.at(primitives, p));
                this.primitiveMeshes.push(m);
                if (this.attribute(this.primitives.length - 1, "POSITION") < 0) {
                    return false;
                }
                this.addAccessors(json.at(primitives, p));
            }
        }
        this.addNodes();
        return true;
    }

    private addAccessors(primitive: int) {
        const json = this.json;
        const attributes = json.get(primitive, "attributes");
        for (let a = 0; a < json.size(attributes); a++) {
            const accessor = <int>json.numberAt(json.at(attributes, a));
            if (this.floatAccessors.indexOf(accessor) < 0) {
                this.floatAccessors.push(accessor);
            }
        }
        const indices = json.int(primitive, "indices");
        if (indices >= 0 && this.indexAccessors.indexOf(indices) < 0) {
            this.indexAccessors.push(indices);
        }
    }

    private addNodes() {
        const json = this.json;
        const nodes = json.get(0, "nodes");
        const parents: int[] = [];
        for (let n = 0; n < json.size(nodes); n++) {
            parents.push(-1);
        }
        for (let n = 0; n < json.size(nodes); n++) {
            const children = json.get(json.at(nodes, n), "children");
            for (let c = 0; c < json.size(children); c++) {
                const child = <int>json.numberAt(json.at(children, c));
                parents[child] = n;
            }
        }
        for (let n = 0; n < json.size(nodes); n++) {
            const mesh = json.int(json.at(nodes, n), "mesh");
            if (mesh < 0) {
                continue;
            }
            const transform = localTransform(json, json.at(nodes, n));
            for (let parent = parents[n]; parent >= 0; parent = parents[parent]) {
                applyParent(transform, localTransform(json, json.at(nodes, parent)));
            }
            this.nodeMeshes.push(mesh);
            for (const value of transform) {
                this.nodeTransforms.push(value);
            }
        }
    }

    // How many numbers an accessor has, its elements' components one after the other, and them, read: floats (a normalized
    // integer's from 0 or -1 to 1), or indices.
    getNumberCount(accessor: int): int {
        return this.elementCount(accessor) * this.components(accessor);
    }

    @keeps("values")
    setFloats(accessor: int, values: f32[]) {
        while (this.floats.length <= accessor) {
            this.floats.push([]);
        }
        this.floats[accessor] = values;
    }

    @keeps("values")
    setIndices(accessor: int, values: int[]) {
        while (this.indices.length <= accessor) {
            this.indices.push([]);
        }
        this.indices[accessor] = values;
    }

    getPrimitiveCount(): int {
        return this.primitives.length;
    }

    // The index of a primitive's mesh, and its name ("" if none).
    getPrimitiveMesh(primitive: int): int {
        return this.primitiveMeshes[primitive];
    }

    getMeshName(primitive: int): string {
        return this.json.text(this.json.at(this.json.get(0, "meshes"), this.primitiveMeshes[primitive]), "name", "");
    }

    getVertexCount(primitive: int): int {
        return this.getAttributeCount(primitive, "POSITION");
    }

    // 0 if it isn't indexed.
    getIndexCount(primitive: int): int {
        return this.elementCount(this.json.int(this.primitives[primitive], "indices"));
    }

    // Its vertices, 8 floats each, in its mesh's space: float3 position, float3 normal, float2 texture coordinates, zeros for what
    // it lacks.
    makeVertices(primitive: int): f32[] {
        const count = this.getVertexCount(primitive);
        const vertices: f32[] = [];
        for (let i = 0; i < count * VERTEX_FLOATS; i++) {
            vertices.push(ZERO);
        }
        this.interleave(primitive, "POSITION", 3, 0, vertices, count);
        this.interleave(primitive, "NORMAL", 3, 3, vertices, count);
        this.interleave(primitive, "TEXCOORD_0", 2, 6, vertices, count);
        return vertices;
    }

    // Its indices, an array of the caller's own (empty if it isn't indexed).
    copyIndices(primitive: int): int[] {
        const accessor = this.json.int(this.primitives[primitive], "indices");
        const copy: int[] = [];
        if (accessor >= 0) {
            for (const index of this.indices[accessor]) {
                copy.push(index);
            }
        }
        return copy;
    }

    // A primitive's vertex attribute by its name in the file ("COLOR_0", "KHR_gaussian_splatting:ROTATION"...): its elements (0 if it
    // has none), the numbers of each, and a copy of them all, one element after the other.
    getAttributeCount(primitive: int, name: string): int {
        return this.elementCount(this.attribute(primitive, name));
    }

    getAttributeComponents(primitive: int, name: string): int {
        return this.components(this.attribute(primitive, name));
    }

    copyAttribute(primitive: int, name: string): f32[] {
        const accessor = this.attribute(primitive, name);
        const copy: f32[] = [];
        if (accessor >= 0) {
            for (const value of this.floats[accessor]) {
                copy.push(value);
            }
        }
        return copy;
    }

    // A primitive's material: its alpha mode, its base color factor (RGBA), its metallic and roughness factors.
    getAlphaMode(primitive: int): AlphaMode {
        const mode = this.json.text(this.material(primitive), "alphaMode", "");
        return mode == "MASK" ? AlphaMode.Mask : mode == "BLEND" ? AlphaMode.Blend : AlphaMode.Opaque;
    }

    getBaseColorFactor(primitive: int): f32[] {
        return floatsOf(this.json, this.metallicRoughness(primitive), "baseColorFactor", [ONE, ONE, ONE, ONE]);
    }

    getMetallicFactor(primitive: int): number {
        return <f32>this.json.number(this.metallicRoughness(primitive), "metallicFactor", 1.0);
    }

    getRoughnessFactor(primitive: int): number {
        return <f32>this.json.number(this.metallicRoughness(primitive), "roughnessFactor", 1.0);
    }

    // Its texture as an index into the file's (-1 if it has none), and its base color's image ("" if it has none).
    getMaterialTexture(primitive: int, which: GltfTexture): int {
        const texture = which == GltfTexture.Normal ? this.json.get(this.material(primitive), "normalTexture")
            : this.json.get(this.metallicRoughness(primitive), which == GltfTexture.BaseColor ? "baseColorTexture" : "metallicRoughnessTexture");
        return this.json.int(texture, "index");
    }

    getBaseColorImage(primitive: int): string {
        return this.getTextureImage(this.getMaterialTexture(primitive, GltfTexture.BaseColor));
    }

    // The file's textures, and one's image as the file names it ("" if it isn't a file).
    getTextureCount(): int {
        return this.json.size(this.json.get(0, "textures"));
    }

    getTextureImage(texture: int): string {
        const image = this.json.int(this.json.at(this.json.get(0, "textures"), texture), "source");
        return this.json.text(this.json.at(this.json.get(0, "images"), image), "uri", "");
    }

    // The nodes that instantiate meshes, in node order: their mesh, and their world transform (16 floats, column-major).
    getNodeCount(): int {
        return this.nodeMeshes.length;
    }

    getNodeMesh(node: int): int {
        return this.nodeMeshes[node];
    }

    getNodeTransform(node: int): f32[] {
        const transform: f32[] = [];
        for (let i = 0; i < 16; i++) {
            transform.push(this.nodeTransforms[node * 16 + i]);
        }
        return transform;
    }

    private attribute(primitive: int, name: string): int {
        return this.json.int(this.json.get(this.primitives[primitive], "attributes"), name);
    }

    private material(primitive: int): int {
        return this.json.at(this.json.get(0, "materials"), this.json.int(this.primitives[primitive], "material"));
    }

    private metallicRoughness(primitive: int): int {
        return this.json.get(this.material(primitive), "pbrMetallicRoughness");
    }

    private accessor(accessor: int): int {
        return this.json.at(this.json.get(0, "accessors"), accessor);
    }

    private elementCount(accessor: int): int {
        return accessor < 0 ? 0 : <int>this.json.number(this.accessor(accessor), "count", 0.0);
    }

    private components(accessor: int): int {
        return componentCount(this.json.text(this.accessor(accessor), "type", ""));
    }

    // An attribute of `components` numbers into each vertex from its float `at` on.
    private interleave(primitive: int, name: string, components: int, at: int, vertices: f32[], count: int) {
        const accessor = this.attribute(primitive, name);
        if (accessor < 0 || this.components(accessor) != components) {
            return;
        }
        const elements = Math.min(count, this.elementCount(accessor));
        for (let v = 0; v < elements; v++) {
            for (let k = 0; k < components; k++) {
                vertices[v * VERTEX_FLOATS + at + k] = this.floats[accessor][v * components + k];
            }
        }
    }
}
