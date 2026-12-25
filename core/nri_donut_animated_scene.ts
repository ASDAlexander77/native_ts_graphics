// An animated Donut scene for the NRI ports: a scene file (Donut's .scene.json: models instanced by a node graph) or a glTF file with its
// skins and animations, as Donut's engine loads and refreshes it (Scene, SceneGraph, KeyframeAnimation): the nodes' transforms, the
// instances' InstanceData, the joint matrices and the SkinningConstants of Donut's skinning shader, the acceleration structures.
// Its static data is a DonutScene (nri_donut_scene.ts). Not imported: the scene file's lights, cameras and own animations.
//
// Imported with `import { DonutAnimatedScene } from "../../core/nri_donut_animated_scene";` (from examples/nri/).

/// <reference path="nri/nri_interop.d.ts" />
import { JsonTree } from "./json_tree";
import { NriAccelerationStructure, NriBlasDesc, NriBuffer, NriBufferBlas, NriCommandBuffer, NriDescriptor, NriDevice, NriFile, NriGltfFile,
    NriQueue, NriTopLevelAS } from "./nri";
import { DonutScene, GEOMETRY_CURVE_RADIUS_OFFSET, GEOMETRY_INDEX_COUNT, GEOMETRY_INDEX_OFFSET, GEOMETRY_MATERIAL, GEOMETRY_NORMAL_OFFSET,
    GEOMETRY_POSITION_OFFSET, GEOMETRY_PREVIOUS_POSITION_OFFSET, GEOMETRY_SECOND_TEXCOORD_OFFSET, GEOMETRY_TANGENT_OFFSET,
    GEOMETRY_TEXCOORD_OFFSET, GEOMETRY_VERTEX_BUFFER, GEOMETRY_VERTEX_COUNT, GEOMETRY_WORDS, INSTANCE_FIRST_GEOMETRY,
    INSTANCE_FIRST_GEOMETRY_INSTANCE, INSTANCE_GEOMETRY_COUNT, INSTANCE_PREVIOUS_TRANSFORM, INSTANCE_TRANSFORM, INSTANCE_WORDS,
    MATERIAL_WORDS, SLOT_COUNT, SLOT_WORDS, STREAM_COUNT, STREAM_NORMAL, STREAM_POSITION, STREAM_TANGENT, STREAM_TEXCOORD, accessorCount,
    addZeros, componentCount, floatsAt, folderOf, readFloats, readPose, sceneRoots, storeTransform, zeroFloats } from "./nri_donut_scene";
import { NodePose, compose, identityTransform, invert } from "./scene_transform";

// The C library's, in single precision.
@nodrops declare function acosf(x: f32): f32;
@nodrops declare function sinf(x: f32): f32;

const ZERO = <f32>0.0;
const ONE = <f32>1.0;

// How a sampler goes from one keyframe to the next.
const STEP: int = 0;
const LINEAR: int = 1;
const SLERP: int = 2;
const HERMITE: int = 3;

// What a channel moves of its node.
const TRANSLATION: int = 0;
const ROTATION: int = 1;
const SCALING: int = 2;

// The bindless buffer the skinned vertices are in.
const SKINNED_VERTEX_BUFFER: int = 2;

// SkinningFlag_Normals, _Tangents and _TexCoord1 (GltfImporter's buffers always have them), and _FirstFrame.
const SKINNING_FLAGS: int = 0x0e;
const SKINNING_FIRST_FRAME: int = 0x01;

// glTF's component types.
const UNSIGNED_BYTE: int = 5121;
const UNSIGNED_SHORT: int = 5123;

function alignTo16(size: int): int {
    return (size + 15) & ~15;
}

// Keyframes sorted by time (animation::Sampler), evaluated with the last values extrapolated: 4 floats a key, and for HERMITE its
// tangents.
@final
class AnimationSampler {
    private readonly times: f32[] = [];
    private readonly values: f32[] = [];
    private readonly inTangents: f32[] = [];
    private readonly outTangents: f32[] = [];

    constructor(private readonly mode: int) {
    }

    // A glTF sampler's keyframes.
    read(file: NriGltfFile, json: JsonTree, sampler: int) {
        const input = json.int(sampler, "input");
        const output = json.int(sampler, "output");
        const count = accessorCount(json, input);
        const components = componentCount(json, output);
        const perKey = this.mode == HERMITE ? 3 : 1;
        if (count <= 0 || components <= 0 || components > 4) {
            return;
        }
        const times = zeroFloats(count);
        const values = zeroFloats(count * perKey * components);
        const timesRead = readFloats(file, json, input, 1, Ref(times[0]), count);
        const valuesRead: int = readFloats(file, json, output, components, Ref(values[0]), count * perKey) / perKey;
        for (let k = 0; k < timesRead && k < valuesRead; k++) {
            this.times.push(times[k]);
            for (let c = 0; c < 4; c++) {
                const at = k * perKey * components + c;
                const there = c < components;
                if (perKey == 3) {
                    this.inTangents.push(there ? values[at] : ZERO);
                    this.values.push(there ? values[at + components] : ZERO);
                    this.outTangents.push(there ? values[at + 2 * components] : ZERO);
                } else {
                    this.values.push(there ? values[at] : ZERO);
                }
            }
        }
    }

    isEmpty(): boolean {
        return this.times.length == 0;
    }

    endTime(): f32 {
        return this.times.length == 0 ? ZERO : this.times[this.times.length - 1];
    }

    private copyKey(key: int, result: f32[]) {
        for (let c = 0; c < 4; c++) {
            result[c] = this.values[key * 4 + c];
        }
    }

    // Its value at a time, 4 floats; false if it has none.
    evaluate(time: f32, result: f32[]): boolean {
        const count = this.times.length;
        if (count == 0) {
            return false;
        }
        if (time <= this.times[0]) {
            this.copyKey(0, result);
            return true;
        }
        if (count == 1 || time >= this.times[count - 1]) {
            this.copyKey(count - 1, result);
            return true;
        }
        let left: int = 0;
        let right: int = count - 2;
        while (left < right) {
            const middle: int = (left + right) / 2;
            if (time < this.times[middle]) {
                right = middle - 1;
            } else if (time >= this.times[middle + 1]) {
                left = middle + 1;
            } else {
                left = middle;
                right = middle;
            }
        }
        const start = this.times[left];
        const end = this.times[left + 1];
        // (Not a number, or keyframes out of order.)
        if (!(time >= start && time < end)) {
            return false;
        }
        const dt = end - start;
        this.interpolate(left, <f32>((time - start) / dt), dt, result);
        return true;
    }

    // From key to the next one, t of the way, dt seconds apart.
    private interpolate(key: int, t: f32, dt: f32, result: f32[]) {
        const b = key * 4;
        const c = b + 4;
        if (this.mode == LINEAR) {
            for (let k = 0; k < 4; k++) {
                const from = this.values[b + k];
                result[k] = from + (this.values[c + k] - from) * t;
            }
        } else if (this.mode == SLERP) {
            // The shorter way round.
            let dot = this.values[b + 3] * this.values[c + 3] + this.values[b] * this.values[c] + this.values[b + 1] * this.values[c + 1]
                + this.values[b + 2] * this.values[c + 2];
            let sign = ONE;
            if (dot < ZERO) {
                sign = -ONE;
                dot = -dot;
            }
            let fa = ONE - t;
            let fb = t;
            if (ONE - dot > <f32>0.001) {
                const theta = acosf(dot);
                fa = <f32>(sinf(theta * fa) / sinf(theta));
                fb = <f32>(sinf(theta * fb) / sinf(theta));
            }
            fb = sign * fb;
            for (let k = 0; k < 4; k++) {
                result[k] = fa * this.values[b + k] + fb * this.values[c + k];
            }
        } else if (this.mode == HERMITE) {
            const two = <f32>2.0;
            const three = <f32>3.0;
            const t2 = t * t;
            const t3 = t2 * t;
            const fromValue = two * t3 - three * t2 + ONE;
            const fromTangent = t3 - two * t2 + t;
            const toValue = -two * t3 + three * t2;
            const toTangent = t3 - t2;
            for (let k = 0; k < 4; k++) {
                result[k] = fromValue * this.values[b + k] + fromTangent * this.outTangents[b + k] * dt + toValue * this.values[c + k]
                    + toTangent * this.inTangents[c + k] * dt;
            }
        } else {
            this.copyKey(key, result);
        }
    }
}

// A node of a glTF file's scene: its parent (its place among them, -1: none), its pose, whether it has one, its mesh and skin (-1:
// none).
@final
class ModelNode {
    readonly pose: NodePose = new NodePose();
    readonly hasPose: boolean;
    readonly mesh: int;
    readonly skin: int;

    constructor(json: JsonTree, node: int, readonly parent: int) {
        this.hasPose = readPose(json, node, this.pose);
        this.mesh = json.int(node, "mesh");
        this.skin = json.int(node, "skin");
    }
}

// An animation of a glTF file: its samplers, and each channel's sampler, node (its place) and what it moves of it.
@final
class ModelAnimation {
    readonly samplers: AnimationSampler[] = [];
    readonly channelSamplers: int[] = [];
    readonly nodes: int[] = [];
    readonly targets: int[] = [];
    duration: f32 = ZERO;

    // `places` has each glTF node's.
    read(file: NriGltfFile, json: JsonTree, animation: int, places: int[]) {
        const samplers = json.get(animation, "samplers");
        const channels = json.get(animation, "channels");
        for (let s = 0; s < json.size(samplers); s++) {
            const interpolation = json.text(json.at(samplers, s), "interpolation", "LINEAR");
            // GltfImporter tells a sampler of rotations by the channel of the sampler's own number.
            const path = json.text(json.get(json.at(channels, s), "target"), "path", "");
            const mode = interpolation == "STEP" ? STEP : interpolation == "CUBICSPLINE" ? HERMITE : path == "rotation" ? SLERP : LINEAR;
            const sampler = new AnimationSampler(mode);
            sampler.read(file, json, json.at(samplers, s));
            this.samplers.push(sampler);
        }
        for (let c = 0; c < json.size(channels); c++) {
            const target = json.get(json.at(channels, c), "target");
            const node = json.int(target, "node");
            const sampler = json.int(json.at(channels, c), "sampler");
            const path = json.text(target, "path", "");
            const moves = path == "translation" ? TRANSLATION : path == "rotation" ? ROTATION : path == "scale" ? SCALING : -1;
            if (node < 0 || moves < 0 || sampler < 0 || this.samplers[sampler].isEmpty()) {
                continue;
            }
            this.channelSamplers.push(sampler);
            const place = places[node];
            this.nodes.push(place);
            this.targets.push(moves);
            const end = this.samplers[sampler].endTime();
            this.duration = this.duration < end ? end : this.duration;
        }
    }
}

// A model (a glTF file): its meshes, buffers and materials, its skinned vertices' joint indices and weights, its nodes, skins and
// animations.
@final
class DonutModel {
    // Read: one that couldn't be isn't instanced.
    loaded: boolean = false;
    readonly scene: DonutScene = new DonutScene();
    // Each mesh's first vertex, and its vertices.
    readonly meshFirstVertices: int[] = [];
    readonly meshVertexCounts: int[] = [];
    hasJoints: boolean = false;
    // Per vertex: the 4 joint indices as 16 bits each (2 words); the 4 weights.
    readonly jointWords: int[] = [];
    readonly weights: f32[] = [];
    // The nodes, depth first.
    readonly nodes: ModelNode[] = [];
    // Each skin's joints' nodes (their places) and inverse bind matrices, 16 floats a joint.
    readonly jointNodes: int[][] = [];
    readonly inverseBinds: f32[][] = [];
    readonly animations: ModelAnimation[] = [];
    // Where it went in the merged scene: its vertex streams, its joint indices and weights (all bytes), its first geometry.
    readonly streamBytes: int[] = [];
    jointBytes: int = 0;
    weightBytes: int = 0;
    firstGeometry: int = 0;
    // Its first instance's root node (-1: not instanced yet).
    firstRoot: int = -1;

    load(path: string) {
        const file = NriGltfFile.open(path);
        if (file) {
            const json = new JsonTree(file.getJson());
            this.loaded = this.read(file, json, path);
            file.close();
        }
    }

    private read(file: NriGltfFile, json: JsonTree, path: string): boolean {
        if (!this.scene.readMeshes(file, json, path)) {
            return false;
        }
        const meshes = json.get(0, "meshes");
        for (let m = 0; m < json.size(meshes); m++) {
            this.readJoints(file, json, json.get(json.at(meshes, m), "primitives"));
        }
        // Each glTF node's place (-1: not in the file's scene).
        const places: int[] = [];
        for (let i = 0; i < json.size(json.get(0, "nodes")); i++) {
            places.push(-1);
        }
        this.readNodes(json, sceneRoots(json), -1, places);
        const skins = json.get(0, "skins");
        for (let s = 0; s < json.size(skins); s++) {
            this.readSkin(file, json, json.at(skins, s), places);
        }
        const animations = json.get(0, "animations");
        for (let a = 0; a < json.size(animations); a++) {
            const animation = new ModelAnimation();
            animation.read(file, json, json.at(animations, a), places);
            this.animations.push(animation);
        }
        return true;
    }

    // The joint indices and weights of a mesh's vertices (zero for vertices without), as GltfImporter reads them.
    private readJoints(file: NriGltfFile, json: JsonTree, primitives: int) {
        const first: int = this.jointWords.length / 2;
        let total: int = 0;
        for (let p = 0; p < json.size(primitives); p++) {
            const attributes = json.get(json.at(primitives, p), "attributes");
            const joints = json.int(attributes, "JOINTS_0");
            const weights = json.int(attributes, "WEIGHTS_0");
            const count = accessorCount(json, json.int(attributes, "POSITION"));
            const at = first + total;
            total += count;
            addZeros(this.jointWords, count * 2);
            for (let i = 0; i < count * 4; i++) {
                this.weights.push(ZERO);
            }
            this.hasJoints = this.hasJoints || joints >= 0 || weights >= 0;
            if (joints < 0 || count == 0) {
                continue;
            }
            const indices = zeroFloats(count * 4);
            readFloats(file, json, joints, 4, Ref(indices[0]), count);
            for (let v = 0; v < count; v++) {
                const low = (<int>indices[v * 4] & 0xffff) | ((<int>indices[v * 4 + 1] & 0xffff) << 16);
                const high = (<int>indices[v * 4 + 2] & 0xffff) | ((<int>indices[v * 4 + 3] & 0xffff) << 16);
                this.jointWords[(at + v) * 2] = low;
                this.jointWords[(at + v) * 2 + 1] = high;
            }
            if (weights >= 0) {
                readFloats(file, json, weights, 4, Ref(this.weights[at * 4]), count);
                // Integers are fractions, whether or not the file says so.
                const accessor = json.at(json.get(0, "accessors"), weights);
                const type = json.int(accessor, "componentType");
                if (json.number(accessor, "normalized", 0.0) == 0.0 && (type == UNSIGNED_BYTE || type == UNSIGNED_SHORT)) {
                    const most = type == UNSIGNED_BYTE ? <f32>255.0 : <f32>65535.0;
                    for (let i = at * 4; i < (at + count) * 4; i++) {
                        const weight = this.weights[i];
                        this.weights[i] = <f32>(weight / most);
                    }
                }
            }
        }
        this.meshFirstVertices.push(first);
        this.meshVertexCounts.push(total);
    }

    private readSkin(file: NriGltfFile, json: JsonTree, skin: int, places: int[]) {
        const joints = json.get(skin, "joints");
        const count = json.size(joints);
        const nodes: int[] = [];
        for (let j = 0; j < count; j++) {
            const place = places[<int>json.numberAt(json.at(joints, j))];
            nodes.push(place);
        }
        this.jointNodes.push(nodes);
        const matrices = zeroFloats(count * 16);
        for (let j = 0; j < count; j++) {
            for (let k = 0; k < 4; k++) {
                matrices[j * 16 + k * 5] = ONE;
            }
        }
        if (count > 0) {
            readFloats(file, json, json.int(skin, "inverseBindMatrices"), 16, Ref(matrices[0]), count);
        }
        this.inverseBinds.push(matrices);
    }

    // The nodes of a list of them, and theirs.
    private readNodes(json: JsonTree, list: int, parent: int, places: int[]) {
        for (let i = 0; i < json.size(list); i++) {
            const number = <int>json.numberAt(json.at(list, i));
            const node = json.at(json.get(0, "nodes"), number);
            const place = this.nodes.length;
            places[number] = place;
            this.nodes.push(new ModelNode(json, node, parent));
            this.readNodes(json, json.get(node, "children"), place, places);
        }
    }
}

// A scene graph node: its pose, whether it has one, and its global transform.
@final
class GraphNode {
    readonly pose: NodePose = new NodePose();
    hasPose: boolean = false;
    toWorld: number[] = identityTransform();

    constructor(readonly parent: int) {
    }

    toParent(): number[] {
        return this.hasPose ? this.pose.transform() : identityTransform();
    }
}

@final
class MeshInstance {
    // Its skinned instance's number (-1: none).
    skinned: int = -1;

    constructor(readonly node: int, readonly model: int, readonly mesh: int, readonly firstGeometry: int, readonly geometryCount: int) {
    }
}

// Its model's nodes start at firstNode, after the root that a joint outside the file's scene falls back to.
@final
class SkinnedInstance {
    readonly jointMatrices: f32[];
    // Its vertices in the skinned vertex buffer, in bytes.
    readonly positions: int;
    readonly previousPositions: int;
    readonly normals: int;
    readonly tangents: int;
    readonly texCoords: int;
    readonly end: int;
    // Its constants were asked for before.
    initialized: boolean = false;

    constructor(readonly instance: int, readonly skin: int, readonly jointCount: int, readonly firstNode: int, vertexCount: int, start: int) {
        this.jointMatrices = zeroFloats(jointCount * 16);
        this.positions = start;
        this.previousPositions = start + alignTo16(vertexCount * 12);
        this.normals = start + 2 * alignTo16(vertexCount * 12);
        this.tangents = start + 2 * alignTo16(vertexCount * 12) + alignTo16(vertexCount * 4);
        this.texCoords = start + 2 * alignTo16(vertexCount * 12) + 2 * alignTo16(vertexCount * 4);
        this.end = start + 2 * alignTo16(vertexCount * 12) + 2 * alignTo16(vertexCount * 4) + alignTo16(vertexCount * 8);
    }
}

// An animation of a model's instance, whose nodes start at firstNode.
@final
class SceneAnimation {
    constructor(readonly model: int, readonly animation: int, readonly firstNode: int) {
    }
}

// A scene file's array of numbers, or one number for them all; as `missing` has them otherwise.
function readNumbers(json: JsonTree, value: int, missing: number[]): number[] {
    const result: number[] = [];
    const isArray = json.isArray(value) && json.size(value) == missing.length;
    for (let i = 0; i < missing.length; i++) {
        result.push(isArray ? json.numberAt(json.at(value, i)) : json.isNumber(value) ? json.numberAt(value) : missing[i]);
    }
    return result;
}

function readSceneFile(path: string): JsonTree | null {
    const file = NriFile.load(path);
    if (!file) {
        console.log(`ERROR: cannot open ${path}`);
        return null;
    }
    const text = file.getText();
    file.destroy();
    try {
        const json = new JsonTree(text);
        if (json.isObject(0)) {
            return json;
        }
    } catch (e) {
        // (Not JSON: as below.)
    }
    console.log(`ERROR: ${path} isn't a scene file`);
    return null;
}

@final
export class DonutAnimatedScene {
    // Its static data, for its buffers (0 the vertices, joint indices and weights: bindless buffer 0; 1 the indices: bindless
    // buffer 1; 3 the GeometryData, the skinned instances' own included; 4 the MaterialConstants) and its textures; its InstanceData
    // change with the animations (writeInstances). The skinned instances' vertices are a buffer of their own (bindless buffer 2,
    // getSkinnedVertexBufferSize() bytes: NriDevice.createAccelerationStructureInputStorageBuffer).
    readonly scene: DonutScene = new DonutScene();
    // Each geometry's first position (in the scene's vertices' words; a static one's).
    private readonly positionWords: int[] = [];
    private readonly models: DonutModel[] = [];
    private readonly nodes: GraphNode[] = [];
    private readonly instances: MeshInstance[] = [];
    private readonly skinned: SkinnedInstance[] = [];
    private readonly animations: SceneAnimation[] = [];

    // A scene file (or a glTF file: one model), path relative to the executable's folder; null (after printing why) on failure.
    static load(path: string): DonutAnimatedScene | null {
        const scene = new DonutAnimatedScene();
        if (!(path.endsWith(".gltf") || path.endsWith(".glb") ? scene.loadModel(path) : scene.loadSceneFile(path))) {
            return null;
        }
        scene.refresh();
        return scene;
    }

    private loadModel(path: string): boolean {
        if (!this.mergeModel(path)) {
            return false;
        }
        this.addModel(0, -1);
        return true;
    }

    private loadSceneFile(path: string): boolean {
        const json = readSceneFile(path);
        if (!json) {
            return false;
        }
        // The models, relative to the scene file's folder; one that can't be loaded isn't instanced (as Donut skips it).
        const models = json.get(0, "models");
        for (let m = 0; m < json.size(models); m++) {
            const model = json.at(models, m);
            if (json.isText(model)) {
                this.mergeModel(folderOf(path) + json.textAt(model));
            } else {
                this.models.push(new DonutModel());
            }
        }
        this.nodes.push(new GraphNode(-1));
        this.addGraphNodes(json, json.get(0, "graph"), 0);
        if (json.get(0, "animations") >= 0) {
            console.log("WARNING: scene files' own animations aren't supported, ignored");
        }
        return true;
    }

    // Loads the next model, its static data added to the scene's, its offsets moved past the models before it.
    private mergeModel(path: string): boolean {
        const model = new DonutModel();
        model.load(path);
        if (!model.loaded) {
            this.models.push(model);
            return false;
        }
        const scene = this.scene;
        const source = model.scene;
        const start = scene.vertices.length * 4;
        for (const word of source.vertices) {
            scene.vertices.push(word);
        }
        for (let s = 0; s < STREAM_COUNT; s++) {
            model.streamBytes.push(start + source.streamOffsets[s]);
        }
        if (model.hasJoints) {
            model.jointBytes = scene.vertices.length * 4;
            for (const word of model.jointWords) {
                scene.vertices.push(word);
            }
            const first = scene.vertices.length;
            model.weightBytes = first * 4;
            addZeros(scene.vertices, model.weights.length);
            for (let i = 0; i < model.weights.length; i++) {
                Deref(floatsAt(scene.vertices, first + i)) = model.weights[i];
            }
        }

        const firstIndex = scene.indices.length;
        for (const index of source.indices) {
            scene.indices.push(index);
        }
        const firstTexture = scene.textures.length;
        for (let t = 0; t < source.textures.length; t++) {
            scene.textures.push(source.textures[t] + "");
            scene.textureSrgb.push(source.textureSrgb[t]);
        }

        const firstMaterial = scene.getMaterialCount();
        for (const word of source.materials) {
            scene.materials.push(word);
        }
        for (let m = 0; m < source.getMaterialCount(); m++) {
            for (let slot = 0; slot < SLOT_COUNT; slot++) {
                const texture = source.getMaterialTexture(m, slot);
                const moved = texture >= 0 ? texture + firstTexture : -1;
                scene.materialTextures.push(moved);
                scene.materials[(firstMaterial + m) * MATERIAL_WORDS + SLOT_WORDS[slot]] = moved;
            }
            scene.materialDoubleSided.push(source.isMaterialDoubleSided(m));
        }

        model.firstGeometry = scene.getGeometryCount();
        for (let g = 0; g < source.getGeometryCount(); g++) {
            const at = scene.geometries.length;
            for (let k = 0; k < GEOMETRY_WORDS; k++) {
                scene.geometries.push(source.geometries[g * GEOMETRY_WORDS + k]);
            }
            scene.geometries[at + GEOMETRY_INDEX_OFFSET] += firstIndex * 4;
            scene.geometries[at + GEOMETRY_POSITION_OFFSET] += start;
            scene.geometries[at + GEOMETRY_TEXCOORD_OFFSET] += start;
            scene.geometries[at + GEOMETRY_NORMAL_OFFSET] += start;
            scene.geometries[at + GEOMETRY_TANGENT_OFFSET] += start;
            scene.geometries[at + GEOMETRY_MATERIAL] += firstMaterial;
            const firstVertex = source.firstVertices[g];
            scene.firstVertices.push(firstVertex);
            this.positionWords.push(start / 4 + firstVertex * 3);
        }
        this.models.push(model);
        return true;
    }

    private addNode(parent: int): int {
        this.nodes.push(new GraphNode(parent));
        return this.nodes.length - 1;
    }

    // The node tree of a model under parent, as GltfImporter builds it and SceneGraph::Attach copies it: the model's root (no
    // transform), the glTF scene's nodes depth first; mesh instances numbered as the scene graph registers them (depth first), then
    // the model's animations. Its root node.
    private addModel(number: int, parent: int): int {
        const root = this.addNode(parent);
        for (let i = 0; i < this.models[number].nodes.length; i++) {
            const above = this.models[number].nodes[i].parent;
            const index = this.addNode(root + 1 + above);
            this.nodes[index].pose.copyFrom(this.models[number].nodes[i].pose);
            this.nodes[index].hasPose = this.models[number].nodes[i].hasPose;
            const mesh = this.models[number].nodes[i].mesh;
            const skin = this.models[number].nodes[i].skin;
            if (mesh >= 0 && skin >= 0) {
                this.addSkinnedInstance(number, mesh, skin, index, root + 1);
            } else if (mesh >= 0) {
                const firstGeometry = this.models[number].firstGeometry + this.models[number].scene.meshFirstGeometries[mesh];
                this.instances.push(new MeshInstance(index, number, mesh, firstGeometry, this.models[number].scene.meshGeometryCounts[mesh]));
            }
        }
        for (let a = 0; a < this.models[number].animations.length; a++) {
            this.animations.push(new SceneAnimation(number, a, root + 1));
        }
        return root;
    }

    // A skinned instance of the model's mesh: Donut's SkinnedMeshInstance, its vertices in the skinned vertex buffer
    // (Scene::CreateMeshBuffers' ranges: positions, previous positions, normals, tangents, texture coordinates), its geometries
    // copied (Scene::UpdateGeometry).
    private addSkinnedInstance(number: int, mesh: int, skin: int, node: int, firstNode: int) {
        const skinned = new SkinnedInstance(this.instances.length, skin, this.models[number].jointNodes[skin].length, firstNode,
            this.models[number].meshVertexCounts[mesh], this.getSkinnedVertexBufferSize());
        const count = this.models[number].scene.meshGeometryCounts[mesh];
        const prototype = this.models[number].firstGeometry + this.models[number].scene.meshFirstGeometries[mesh];
        const instance = new MeshInstance(node, number, mesh, this.scene.getGeometryCount(), count);
        instance.skinned = this.skinned.length;
        for (let g = prototype; g < prototype + count; g++) {
            const at = this.scene.geometries.length;
            for (let k = 0; k < GEOMETRY_WORDS; k++) {
                const word = this.scene.geometries[g * GEOMETRY_WORDS + k];
                this.scene.geometries.push(word);
            }
            const vertex = this.scene.firstVertices[g] - this.models[number].meshFirstVertices[mesh];
            this.scene.geometries[at + GEOMETRY_VERTEX_BUFFER] = SKINNED_VERTEX_BUFFER;
            this.scene.geometries[at + GEOMETRY_POSITION_OFFSET] = skinned.positions + vertex * 12;
            this.scene.geometries[at + GEOMETRY_PREVIOUS_POSITION_OFFSET] = skinned.previousPositions + vertex * 12;
            this.scene.geometries[at + GEOMETRY_NORMAL_OFFSET] = skinned.normals + vertex * 4;
            this.scene.geometries[at + GEOMETRY_TANGENT_OFFSET] = skinned.tangents + vertex * 4;
            this.scene.geometries[at + GEOMETRY_TEXCOORD_OFFSET] = skinned.texCoords + vertex * 8;
            this.scene.geometries[at + GEOMETRY_SECOND_TEXCOORD_OFFSET] = -1;
            this.scene.geometries[at + GEOMETRY_CURVE_RADIUS_OFFSET] = -1;
            this.scene.firstVertices.push(vertex);
            this.positionWords.push(0);
        }
        this.instances.push(instance);
        this.skinned.push(skinned);
    }

    // The scene file's nodes (a model instanced, or a node of its own) under parent, their names ignored, their translations,
    // rotations (or Euler angles) and scalings set (Scene::LoadSceneGraph).
    private addGraphNodes(json: JsonTree, list: int, parent: int) {
        const count = json.isArray(list) ? json.size(list) : 0;
        for (let i = 0; i < count; i++) {
            const source = json.at(list, i);
            if (!json.isObject(source)) {
                continue;
            }
            if (json.get(source, "parent") >= 0) {
                console.log("WARNING: scene nodes' custom parents aren't supported, ignored");
            }
            let index: int = -1;
            if (json.isNumber(json.get(source, "model"))) {
                const number = json.int(source, "model");
                if (number < 0 || number >= this.models.length || !this.models[number].loaded) {
                    continue;
                }
                index = this.addModel(number, parent);
                // A model instanced again is SceneGraph::Attach's copy of the first instance, its root's transform included (the
                // file's then set over it).
                const first = this.models[number].firstRoot;
                if (first >= 0) {
                    this.nodes[index].pose.copyFrom(this.nodes[first].pose);
                    this.nodes[index].hasPose = this.nodes[first].hasPose;
                } else {
                    this.models[number].firstRoot = index;
                }
            } else {
                index = this.addNode(parent);
            }
            this.readGraphPose(json, source, this.nodes[index]);
            this.addGraphNodes(json, json.get(source, "children"), index);
            if (json.get(source, "type") >= 0) {
                console.log("WARNING: scene node leaves (lights, cameras...) aren't supported, ignored");
            }
        }
    }

    private readGraphPose(json: JsonTree, source: int, node: GraphNode) {
        const translation = json.get(source, "translation");
        const rotation = json.get(source, "rotation");
        const euler = json.get(source, "euler");
        const scaling = json.get(source, "scaling");
        if (translation >= 0) {
            node.pose.translation = readNumbers(json, translation, [0.0, 0.0, 0.0]);
        }
        if (rotation >= 0) {
            node.pose.rotation = readNumbers(json, rotation, [0.0, 0.0, 0.0, 1.0]);
        } else if (euler >= 0) {
            node.pose.setEuler(readNumbers(json, euler, [0.0, 0.0, 0.0]));
        }
        if (scaling >= 0) {
            node.pose.scale = readNumbers(json, scaling, [1.0, 1.0, 1.0]);
        }
        node.hasPose = node.hasPose || translation >= 0 || rotation >= 0 || euler >= 0 || scaling >= 0;
    }

    // The animations (the scene graph's order), each's duration in seconds; an animation's nodes posed at time seconds into it
    // (SceneGraphAnimation::Apply(float(time))).
    getAnimationCount(): int {
        return this.animations.length;
    }

    getAnimationDuration(index: int): number {
        return this.models[this.animations[index].model].animations[this.animations[index].animation].duration;
    }

    applyAnimation(index: int, time: number) {
        const number = this.animations[index].model;
        const animation = this.animations[index].animation;
        const value = zeroFloats(4);
        for (let c = 0; c < this.models[number].animations[animation].nodes.length; c++) {
            const place = this.models[number].animations[animation].nodes[c];
            const sampler = this.models[number].animations[animation].channelSamplers[c];
            const target = this.models[number].animations[animation].targets[c];
            if (place < 0 || !this.models[number].animations[animation].samplers[sampler].evaluate(<f32>time, value)) {
                continue;
            }
            const node = this.nodes[this.animations[index].firstNode + place];
            const x: number = value[0];
            const y: number = value[1];
            const z: number = value[2];
            const w: number = value[3];
            if (target == ROTATION) {
                const length = Math.sqrt(w * w + x * x + y * y + z * z);
                if (length == 0.0) {
                    continue;
                }
                node.pose.rotation = [x / length, y / length, z / length, w / length];
            } else if (target == SCALING) {
                node.pose.scale = [x, y, z];
            } else {
                node.pose.translation = [x, y, z];
            }
            node.hasPose = true;
        }
    }

    // After animations: the nodes' transforms (nodes come after their parents), the instances' InstanceData, the joint matrices
    // (Scene::Refresh).
    refresh() {
        for (let i = 0; i < this.nodes.length; i++) {
            const parent = this.nodes[i].parent;
            if (parent >= 0) {
                this.nodes[i].toWorld = compose(this.nodes[i].toParent(), this.nodes[parent].toWorld);
            } else {
                this.nodes[i].toWorld = this.nodes[i].toParent();
            }
        }

        const words = this.scene.instances;
        const first = words.length == 0;
        if (first) {
            addZeros(words, this.instances.length * INSTANCE_WORDS);
        }
        let firstGeometryInstance: int = 0;
        for (let i = 0; i < this.instances.length; i++) {
            const instance = this.instances[i];
            const at = i * INSTANCE_WORDS;
            for (let k = 0; k < 12; k++) {
                const previous = words[at + INSTANCE_TRANSFORM + k];
                words[at + INSTANCE_PREVIOUS_TRANSFORM + k] = previous;
            }
            storeTransform(words, at + INSTANCE_TRANSFORM, this.nodes[instance.node].toWorld);
            if (first) {
                storeTransform(words, at + INSTANCE_PREVIOUS_TRANSFORM, this.nodes[instance.node].toWorld);
            }
            words[at + INSTANCE_FIRST_GEOMETRY_INSTANCE] = firstGeometryInstance;
            words[at + INSTANCE_FIRST_GEOMETRY] = instance.geometryCount > 0 ? instance.firstGeometry : -1;
            words[at + INSTANCE_GEOMETRY_COUNT] = instance.geometryCount;
            firstGeometryInstance += instance.geometryCount;
        }

        for (let k = 0; k < this.skinned.length; k++) {
            this.refreshJoints(this.skinned[k]);
        }
    }

    // Each joint's matrix: its inverse bind matrix, then its transform relative to the instance's node.
    private refreshJoints(skinned: SkinnedInstance) {
        const number = this.instances[skinned.instance].model;
        const worldToRoot = invert(this.nodes[this.instances[skinned.instance].node].toWorld);
        const joint = zeroFloats(16);
        for (let j = 0; j < skinned.jointCount; j++) {
            const place = this.models[number].jointNodes[skinned.skin][j];
            const toRoot = compose(this.nodes[skinned.firstNode + place].toWorld, worldToRoot);
            for (let row = 0; row < 4; row++) {
                for (let column = 0; column < 3; column++) {
                    joint[row * 4 + column] = <f32>toRoot[row * 3 + column];
                }
            }
            joint[15] = ONE;
            for (let row = 0; row < 4; row++) {
                for (let column = 0; column < 4; column++) {
                    let sum = ZERO;
                    for (let k = 0; k < 4; k++) {
                        sum += this.models[number].inverseBinds[skinned.skin][j * 16 + row * 4 + k] * joint[k * 4 + column];
                    }
                    skinned.jointMatrices[j * 16 + row * 4 + column] = sum;
                }
            }
        }
    }

    // The instances' InstanceData (bindless.h's): size and stride in bytes; written into a host buffer at offset.
    getInstanceDataSize(): int {
        return this.scene.instances.length * 4;
    }

    getInstanceDataStride(): int {
        return INSTANCE_WORDS * 4;
    }

    writeInstances(buffer: NriBuffer, offset: int) {
        if (this.instances.length > 0) {
            buffer.write(offset, floatsAt(this.scene.instances, 0), this.getInstanceDataSize());
        }
    }

    // The skinned instances, each's joint count and joint matrices (float4x4 each: Donut's skinning shader's t1), written into a host
    // buffer at offset.
    getSkinnedInstanceCount(): int {
        return this.skinned.length;
    }

    getSkinnedJointCount(skinned: int): int {
        return this.skinned[skinned].jointCount;
    }

    writeSkinnedJoints(skinned: int, buffer: NriBuffer, offset: int) {
        const count = this.getSkinnedJointCount(skinned);
        if (count > 0) {
            buffer.write(offset, Ref(this.skinned[skinned].jointMatrices[0]), count * 64);
        }
    }

    // The skinned instance's vertex count (SkinningConstants::numVertices).
    getSkinnedVertexCount(skinned: int): int {
        const instance = this.instances[this.skinned[skinned].instance];
        return this.models[instance.model].meshVertexCounts[instance.mesh];
    }

    // Its SkinningConstants (skinning_cb.h: 15 uints), as Scene::UpdateSkinnedMeshes sets them: its mesh's vertices in bindless
    // buffer 0, its own in the skinned vertex buffer; SkinningFlag_FirstFrame the first time only. Dispatch getSkinnedVertexCount /
    // 256 groups, rounded up.
    getSkinningConstants(skinned: int): int[] {
        const own = this.skinned[skinned];
        const instance = this.instances[own.instance];
        const model = this.models[instance.model];
        const flags = own.initialized ? SKINNING_FLAGS : SKINNING_FLAGS | SKINNING_FIRST_FRAME;
        own.initialized = true;
        const vertex = model.meshFirstVertices[instance.mesh];
        return [
            model.meshVertexCounts[instance.mesh],
            flags,
            model.streamBytes[STREAM_POSITION] + vertex * 12,
            model.streamBytes[STREAM_NORMAL] + vertex * 4,
            model.streamBytes[STREAM_TANGENT] + vertex * 4,
            model.streamBytes[STREAM_TEXCOORD] + vertex * 8,
            vertex * 8,
            model.jointBytes + vertex * 8,
            model.weightBytes + vertex * 16,
            own.positions,
            own.previousPositions,
            own.normals,
            own.tangents,
            own.texCoords,
            0
        ];
    }

    // The skinned vertex buffer's size in bytes; 0 without skinned instances.
    getSkinnedVertexBufferSize(): int {
        return this.skinned.length == 0 ? 0 : this.skinned[this.skinned.length - 1].end;
    }

    // As Donut_CreateAnimatedSceneAccelStructs: the static meshes' BLASes built on the queue (which this waits for; alpha-tested
    // geometries non-opaque), the skinned instances' and the TLAS (its instances in one of bufferNum buffers a frame, the frames in
    // flight) created; null on failure.
    createAccelStructs(device: NriDevice, queue: NriQueue, bufferNum: int): DonutAnimatedSceneAccelStructs | null {
        const accelStructs = new DonutAnimatedSceneAccelStructs();
        for (let i = 0; i < this.instances.length; i++) {
            const instance = this.instances[i];
            if (instance.skinned >= 0) {
                const blas = this.createSkinnedBlas(device, instance);
                if (!blas) {
                    accelStructs.destroy();
                    return null;
                }
                accelStructs.instanceBlases.push(blas.getAccelerationStructure());
                accelStructs.skinnedBlases.push(blas);
                continue;
            }
            // The instances of a mesh share its.
            let shared: int = -1;
            for (let k = 0; k < i && shared < 0; k++) {
                if (this.instances[k].skinned < 0 && this.instances[k].firstGeometry == instance.firstGeometry) {
                    shared = k;
                }
            }
            if (shared >= 0) {
                accelStructs.instanceBlases.push(new NriAccelerationStructure(accelStructs.instanceBlases[shared].handle));
                continue;
            }
            const blas = this.buildStaticBlas(device, queue, instance);
            if (!blas) {
                accelStructs.destroy();
                return null;
            }
            accelStructs.instanceBlases.push(new NriAccelerationStructure(blas.handle));
            accelStructs.staticBlases.push(blas);
        }
        const tlas = device.createTopLevelAS(this.instances.length, NriAccelerationStructureFlags.None, bufferNum);
        if (!tlas) {
            accelStructs.destroy();
            return null;
        }
        accelStructs.tlas = tlas;
        return accelStructs;
    }

    private createSkinnedBlas(device: NriDevice, instance: MeshInstance): NriBufferBlas | null {
        const scene = this.scene;
        const blas = NriBufferBlas.create(NriAccelerationStructureFlags.PreferFastTrace);
        for (let g = instance.firstGeometry; g < instance.firstGeometry + instance.geometryCount; g++) {
            const at = g * GEOMETRY_WORDS;
            const firstIndex: int = scene.geometries[at + GEOMETRY_INDEX_OFFSET] / 4;
            blas.addTriangles(scene.geometries[at + GEOMETRY_POSITION_OFFSET], scene.geometries[at + GEOMETRY_VERTEX_COUNT],
                Ref(scene.indices[firstIndex]), scene.geometries[at + GEOMETRY_INDEX_COUNT], scene.isGeometryOpaque(g) ? 1 : 0);
        }
        if (device.bufferBlasCreate(blas) == 0) {
            blas.destroy();
            return null;
        }
        return blas;
    }

    private buildStaticBlas(device: NriDevice, queue: NriQueue, instance: MeshInstance): NriAccelerationStructure | null {
        const desc = NriBlasDesc.create();
        for (let g = instance.firstGeometry; g < instance.firstGeometry + instance.geometryCount; g++) {
            this.scene.addTriangles(desc, g, this.positionWords[g]);
            desc.setOpaque(this.scene.isGeometryOpaque(g) ? 1 : 0);
        }
        const blas = device.buildBlasFromDesc(queue, desc,
            NriAccelerationStructureFlags.PreferFastTrace | NriAccelerationStructureFlags.AllowCompaction);
        desc.destroy();
        return blas;
    }

    // As Donut_UpdateSceneAccelStructs, into the command buffer: with rebuildSkinned the skinned BLASes built from skinnedVertices
    // (skinned this frame, in NriBufferState.AccelerationStructureInput), then the TLAS from the current transforms (instance IDs the
    // instance indices, mask 1, hit group offset 0), its instances in buffer bufferIndex.
    buildAccelStructs(commandBuffer: NriCommandBuffer, accelStructs: DonutAnimatedSceneAccelStructs, skinnedVertices: NriBuffer | null,
        bufferIndex: int, rebuildSkinned: boolean) {
        const tlas = accelStructs.tlas;
        if (!tlas) {
            return;
        }
        if (rebuildSkinned && skinnedVertices) {
            for (const blas of accelStructs.skinnedBlases) {
                commandBuffer.buildBufferBlas(blas, skinnedVertices);
            }
        }
        tlas.clearInstances();
        for (let i = 0; i < this.instances.length; i++) {
            tlas.addInstance(accelStructs.instanceBlases[i], floatsAt(this.scene.instances, i * INSTANCE_WORDS + INSTANCE_TRANSFORM), i, 1,
                0, 0);
        }
        commandBuffer.buildTopLevelAS(tlas, bufferIndex, 0);
    }
}

@final
export class DonutAnimatedSceneAccelStructs {
    readonly staticBlases: NriAccelerationStructure[] = [];
    readonly skinnedBlases: NriBufferBlas[] = [];
    // Each instance's (wrappers of the ones above).
    readonly instanceBlases: NriAccelerationStructure[] = [];
    tlas: NriTopLevelAS | null = null;

    // The TLAS as shaders read it (a view of the caller's own); null on failure.
    createView(): NriDescriptor | null {
        const tlas = this.tlas;
        return tlas ? tlas.getTopLevelAccelerationStructure().createDescriptor() : null;
    }

    destroy() {
        const tlas = this.tlas;
        if (tlas) {
            tlas.destroy();
        }
        this.tlas = null;
        for (const blas of this.skinnedBlases) {
            blas.destroy();
        }
        this.skinnedBlases.length = 0;
        for (const blas of this.staticBlases) {
            blas.destroy();
        }
        this.staticBlases.length = 0;
    }
}
