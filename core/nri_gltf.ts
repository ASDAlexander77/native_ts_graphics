// glTF models for the NRI examples (core/gltf_model.ts), and their meshes in NRI's buffers.
//
// Imported with `import { NriGltfMesh, loadGltfModel } from "../../core/nri_gltf";` (from examples/nri/).

/// <reference path="nri/nri_interop.d.ts" />
import { GltfModel } from "./gltf_model";
import { JsonTree } from "./json_tree";
import { NriBuffer, NriDevice, NriGltfFile, NriQueue } from "./nri";

// A glTF file's model, its path relative to the library's folder; null (after printing why) on failure.
export function loadGltfModel(path: string): GltfModel | null {
    const file = NriGltfFile.open(path);
    if (!file) {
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
@final
export class NriGltfMesh {
    @keeps("vertexBuffer", "indexBuffer")
    constructor(private readonly vertexBuffer: NriBuffer, private readonly indexBuffer: NriBuffer, private readonly indexCount: int) {
    }

    // Uploaded on the queue, which this waits for, its path relative to the library's folder; null (after printing why) on failure.
    // Destroyed with destroy, its buffers with it.
    static load(device: NriDevice, queue: NriQueue, path: string): NriGltfMesh | null {
        const model = loadGltfModel(path);
        if (!model) {
            return null;
        }
        if (model.getPrimitiveCount() == 0 || model.getVertexCount(0) == 0 || model.getIndexCount(0) == 0) {
            console.log(`ERROR: ${path} has no indexed mesh`);
            return null;
        }
        const vertices = model.makeVertices(0);
        const indices = model.copyIndices(0);
        const vertexBuffer = device.createUploadedBuffer(queue, Ref(vertices[0]), vertices.length * 4, NriBufferUsage.VertexBuffer);
        const indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        if (vertexBuffer && indexBuffer) {
            return new NriGltfMesh(vertexBuffer, indexBuffer, indices.length);
        }
        console.log(`ERROR: cannot create the buffers of ${path}`);
        if (vertexBuffer) {
            vertexBuffer.destroy();
        }
        if (indexBuffer) {
            indexBuffer.destroy();
        }
        return null;
    }

    destroy() {
        this.vertexBuffer.destroy();
        this.indexBuffer.destroy();
    }

    // Valid as long as the mesh.
    @lends("this")
    getVertexBuffer(): NriBuffer {
        return this.vertexBuffer;
    }

    @lends("this")
    getIndexBuffer(): NriBuffer {
        return this.indexBuffer;
    }

    getIndexCount(): int {
        return this.indexCount;
    }
}
