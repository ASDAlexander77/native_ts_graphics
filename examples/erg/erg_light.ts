/// <reference path="../../core/nri/nri_interop.d.ts" />
// The sun, and the dunes' shadows: how high the shadow stands at each place around the camera, on the GPU
// (shaders/erg_shadow.hlsl), so that anything there can tell from its own height whether it sees the sun.

import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriTexture
} from "../../core/nri";
import { halfToFloat } from "../../core/nri_hdr_test_image";

/** The layers, SHADOW_SIZE x SHADOW_SIZE texels each, and a texel's size in metres (erg_ground.hlsli's). */
export const SHADOW_LAYERS: int = 3;
export const SHADOW_SIZE: int = 512;
export const SHADOW_SPACING: number[] = [0.5, 2.0, 8.0];

const FORMAT = NriFormat.RG16_SFLOAT;
const PITCH: int = SHADOW_SIZE * 4;

/** Towards a sun `up` degrees over the horizon, `heading` degrees to the right of -z. */
export function sunTowards(up: number, heading: number): number[] {
    const u = up * Math.PI / 180.0;
    const h = heading * Math.PI / 180.0;
    return [Math.sin(h) * Math.cos(u), Math.sin(u), -Math.cos(h) * Math.cos(u)];
}

@final
export class ErgLight {
    private layout: NriPipelineLayout | null = null;
    private pipeline: NriPipeline | null = null;
    private pool: NriDescriptorPool | null = null;
    private readonly sets: NriDescriptorSet[] = [];
    private texture: NriTexture | null = null;
    private storage: NriDescriptor | null = null;
    private shaded: NriDescriptor | null = null;
    // whether the scene may read it now (else it is written)
    private readable: boolean = false;
    // for the tests: the copies, and the layer read
    private readonly readbacks: NriBuffer[] = [];
    private readonly halves: int[] = [];

    /** Everything but the frames' descriptor sets (addFrame, for each of `queuedFrameNum`); false if something is missing. */
    init(device: NriDevice, queue: NriQueue, folder: string, queuedFrameNum: int): boolean {
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 2, 1, NriDescriptorType.Texture, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.Sampler, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.StorageTexture, NriStage.Compute, NriRangeFlags.None);
        const layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        this.layout = layout;
        const q = queuedFrameNum;
        this.pool = device.createDescriptorPoolWithBuffers(q, q, q, q, q, q, 0, 0);
        const texture = device.createStorageTextureArray(queue, SHADOW_SIZE, SHADOW_SIZE, SHADOW_LAYERS, FORMAT);
        this.texture = texture;
        if (!layout || !this.pool || !texture) {
            return false;
        }
        this.pipeline = device.createComputePipeline(layout, `shaders/erg/${folder}/erg_shadow_shadow_cs.bin`, "shadow_cs");
        this.storage = texture.createStorageArrayView(FORMAT);
        this.shaded = texture.createArrayView(FORMAT);
        return this.pipeline != null && this.storage != null && this.shaded != null;
    }

    /** The next frame slot's: the scene's constants, the ground's heights, the moved sand and its sampler. */
    addFrame(constants: NriDescriptor, heights: NriDescriptor, moved: NriDescriptor, sampler: NriDescriptor): boolean {
        const pool = this.pool;
        const layout = this.layout;
        const storage = this.storage;
        const set = pool && layout ? pool.allocateDescriptorSet(layout, 0, 0) : null;
        if (!set || !storage) {
            return false;
        }
        set.updateDescriptor(0, 0, constants);
        set.updateDescriptor(1, 0, heights);
        set.updateDescriptor(2, 0, moved);
        set.updateDescriptor(3, 0, sampler);
        set.updateDescriptor(4, 0, storage);
        this.sets.push(set);
        return true;
    }

    /** The shadows as the frame slot's constants say, once its ground and its sand are there. */
    shade(commandBuffer: NriCommandBuffer, slot: int) {
        const texture = this.texture;
        const pool = this.pool;
        const layout = this.layout;
        const pipeline = this.pipeline;
        if (!texture || !pool || !layout || !pipeline) {
            return;
        }
        if (this.readable) {
            commandBuffer.textureBarrier(texture, NriTextureState.VertexShaderResource, NriTextureState.Storage);
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(layout);
        commandBuffer.setPipeline(pipeline);
        commandBuffer.setComputeDescriptorSet(0, this.sets[slot]);
        commandBuffer.dispatch(SHADOW_SIZE / 8, SHADOW_SIZE / 8, SHADOW_LAYERS);
        commandBuffer.textureBarrier(texture, NriTextureState.Storage, NriTextureState.VertexShaderResource);
        this.readable = true;
    }

    /** What shade() wrote. */
    @lends("this")
    view(): NriDescriptor | null {
        return this.shaded;
    }

    /** Tests: what shade() wrote, copied for read(). */
    readback(device: NriDevice, commandBuffer: NriCommandBuffer) {
        const texture = this.texture;
        if (!texture) {
            return;
        }
        commandBuffer.textureBarrier(texture, NriTextureState.VertexShaderResource, NriTextureState.CopySource);
        for (let i = 0; i < SHADOW_LAYERS; i++) {
            if (this.readbacks.length <= i) {
                const readback = device.createReadbackBuffer(PITCH * SHADOW_SIZE);
                if (!readback) {
                    throw new Error("No room to read the shadows back");
                }
                this.readbacks.push(readback);
            }
            commandBuffer.readbackTextureLayerToBuffer(this.readbacks[i], PITCH, texture, SHADOW_SIZE, SHADOW_SIZE, i);
        }
        commandBuffer.textureBarrier(texture, NriTextureState.CopySource, NriTextureState.VertexShaderResource);
    }

    /** Tests: layer `i` as readback() copied it, once the GPU is idle, for shadowAt(). */
    read(i: int): boolean {
        while (this.halves.length < SHADOW_SIZE * SHADOW_SIZE) {
            this.halves.push(0);
        }
        return i < this.readbacks.length && this.readbacks[i].readInts(Ref(this.halves[0]), SHADOW_SIZE * SHADOW_SIZE) != 0;
    }

    /** Tests: the texel (i, k) of the world, in the layer read: the height under which there is no sun (0), or all of it (1). */
    shadowAt(i: int, k: int, what: int): number {
        const at = (k & (SHADOW_SIZE - 1)) * SHADOW_SIZE + (i & (SHADOW_SIZE - 1));
        return halfToFloat((this.halves[at] >>> (16 * what)) & 0xFFFF);
    }

    destroy() {
        for (const view of [this.storage, this.shaded]) {
            if (view) {
                view.destroy();
            }
        }
        const texture = this.texture;
        if (texture) {
            texture.destroy();
        }
        for (const buffer of this.readbacks) {
            buffer.destroy();
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        const pipeline = this.pipeline;
        if (pipeline) {
            pipeline.destroy();
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
    }
}
