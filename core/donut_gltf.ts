// glTF models for Donut's examples (core/gltf_model.ts), and their meshes in NVRHI's buffers.
//
// Imported with `import { GltfMesh, loadGltfModel } from "../core/donut_gltf";` (from examples/) and listed in the example's sources
// with core/gltf_model.ts and core/json_tree.ts.

/// <reference path="donut_interop.d.ts" />
import { App, CommandList, GltfFile } from "./donut";
import { GltfModel } from "./gltf_model";
import { JsonTree } from "./json_tree";

// A glTF file's model, its path relative to the executable's folder; null (after logging why) on failure.
export function loadGltfModel(path: string): GltfModel | null {
    const file = GltfFile.open(path);
    if (file.isNull()) {
        return null;
    }
    const json = new JsonTree(file.getJson());
    const model = new GltfModel(json);
    if (!model.read()) {
        console.log(`ERROR: ${path} has a primitive without positions`);
        file.close();
        return null;
    }
    for (const accessor of model.floatAccessors) {
        const count = model.getNumberCount(accessor);
        const values: f32[] = [];
        for (let i = 0; i < count; i++) {
            values.push(0.0);
        }
        if (count > 0) {
            file.readFloats(accessor, Ref(values[0]), count);
        }
        model.setFloats(accessor, values);
    }
    for (const accessor of model.indexAccessors) {
        const count = model.getNumberCount(accessor);
        const values: int[] = [];
        for (let i = 0; i < count; i++) {
            values.push(0);
        }
        if (count > 0) {
            file.readIndices(accessor, Ref(values[0]), count);
        }
        model.setIndices(accessor, values);
    }
    file.close();
    return model;
}

// The first primitive of a glTF file's first mesh: GltfModel's vertices (32 bytes each) and 32-bit indices, the nodes' transforms
// ignored.
@value
export class GltfMesh {
    private readonly vertexBuffer: BufferHandle;
    private readonly indexBuffer: BufferHandle;
    private readonly indexCount: int;

    constructor(vertexBuffer: BufferHandle | null, indexBuffer: BufferHandle | null, indexCount: int) {
        this.vertexBuffer = vertexBuffer as BufferHandle;
        this.indexBuffer = indexBuffer as BufferHandle;
        this.indexCount = indexCount;
    }

    // Uploaded by an open command list, its path relative to the executable's folder. isNull (after logging why) on failure.
    static load(app: App, commandList: CommandList, path: string): GltfMesh {
        const model = loadGltfModel(path);
        if (!model) {
            return new GltfMesh(null, null, 0);
        }
        if (model.getPrimitiveCount() == 0 || model.getVertexCount(0) == 0 || model.getIndexCount(0) == 0) {
            console.log(`ERROR: ${path} has no indexed mesh`);
            return new GltfMesh(null, null, 0);
        }
        const vertices = model.makeVertices(0);
        const indices = model.copyIndices(0);
        return new GltfMesh(app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, path + " vertices"),
            app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, path + " indices"), indices.length);
    }

    isNull(): boolean {
        return !this.vertexBuffer || !this.indexBuffer;
    }

    getVertexBuffer(): BufferHandle {
        return this.vertexBuffer;
    }

    getIndexBuffer(): BufferHandle {
        return this.indexBuffer;
    }

    getIndexCount(): int {
        return this.indexCount;
    }
}
