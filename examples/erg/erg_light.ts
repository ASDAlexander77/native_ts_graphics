/// <reference path="../../core/nri/nri_interop.d.ts" />
// The sun, and the shadows. The creature's: a map of its boxes as the sun sees them. The dunes': how high the shadow stands at each place around the camera, on the GPU
// (shaders/erg_shadow.hlsl), so that anything there can tell from its own height whether it sees the sun.

import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineLayout,
    NriPipelineDesc, NriPipelineLayoutDesc, NriQueue, NriTexture
} from "../../core/nri";
import { halfToFloat } from "../../core/nri_hdr_test_image";

/** The layers, SHADOW_SIZE x SHADOW_SIZE texels each, and a texel's size in metres (erg_ground.hlsli's). */
export const SHADOW_LAYERS: int = 3;
export const SHADOW_SIZE: int = 512;
export const SHADOW_SPACING: number[] = [0.5, 2.0, 8.0];

// The creature's map: its texels, half of its side in metres (the body is 90 m long), and as far towards the sun.
const MAP_SIZE: int = 2048;
const MAP_REACH = 52.0;
const MAP_DEEP = 80.0;
const MAP_FORMAT = NriFormat.D32_SFLOAT;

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
    private mapLayout: NriPipelineLayout | null = null;
    private mapPipeline: NriPipeline | null = null;
    private readonly mapSets: NriDescriptorSet[] = [];
    private map: NriTexture | null = null;
    private mapAttachment: NriDescriptor | null = null;
    private mapShaded: NriDescriptor | null = null;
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
        const mapDesc = NriPipelineLayoutDesc.create();
        mapDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Vertex, NriRangeFlags.None);
        mapDesc.addRange(0, 1, 1, NriDescriptorType.StructuredBuffer, NriStage.Vertex, NriRangeFlags.None);
        const mapLayout = device.createPipelineLayoutFromDesc(mapDesc);
        mapDesc.destroy();
        this.mapLayout = mapLayout;
        const map = device.createSampledDepthTexture(queue, MAP_SIZE, MAP_SIZE, MAP_FORMAT);
        this.map = map;
        this.pool = device.createDescriptorPoolWithBuffers(2 * q, q, 2 * q, q, q, 2 * q, 0, 0);
        const texture = device.createStorageTextureArray(queue, SHADOW_SIZE, SHADOW_SIZE, SHADOW_LAYERS, FORMAT);
        this.texture = texture;
        if (!layout || !this.pool || !texture || !mapLayout || !map) {
            return false;
        }
        this.pipeline = device.createComputePipeline(layout, `shaders/erg/${folder}/erg_shadow_shadow_cs.bin`, "shadow_cs");
        this.storage = texture.createStorageArrayView(FORMAT);
        this.shaded = texture.createArrayView(FORMAT);
        this.mapAttachment = map.createDepthAttachmentView(MAP_FORMAT);
        this.mapShaded = map.createView(MAP_FORMAT);
        const pipeline = NriPipelineDesc.create();
        if (pipeline.addShader(NriShaderStage.Vertex, `shaders/erg/${folder}/erg_creature_vs.bin`, "creature_vs") != 0) {
            // (nearer to the sun is more)
            pipeline.setDepth(MAP_FORMAT, NriCompareOp.GreaterEqual, 1, 0);
            this.mapPipeline = device.createPipelineFromDesc(mapLayout, pipeline);
        }
        pipeline.destroy();
        return this.pipeline != null && this.storage != null && this.shaded != null && this.mapPipeline != null && this.mapAttachment != null
            && this.mapShaded != null;
    }

    /** The next frame slot's: the scene's constants, the boxes, the ground's heights, the moved sand and its sampler. */
    addFrame(constants: NriDescriptor, boxes: NriDescriptor, heights: NriDescriptor, moved: NriDescriptor, sampler: NriDescriptor): boolean {
        const pool = this.pool;
        const layout = this.layout;
        const storage = this.storage;
        const set = pool && layout ? pool.allocateDescriptorSet(layout, 0, 0) : null;
        const mapLayout = this.mapLayout;
        const mapSet = pool && mapLayout ? pool.allocateDescriptorSet(mapLayout, 0, 0) : null;
        if (!set || !storage || !mapSet) {
            return false;
        }
        mapSet.updateDescriptor(0, 0, constants);
        mapSet.updateDescriptor(1, 0, boxes);
        this.mapSets.push(mapSet);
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

    /**
     * Into `c` from `at`: the rows of the creature's map (erg_common.hlsli's g_light) for `sun`, around (x, y, z), the middle
     * of the body. Its texels hold still on the deck, which is at (deckX, deckY, deckZ): nothing nearer to the eyes moves.
     */
    placeMap(c: f32[], at: int, sun: number[], x: number, y: number, z: number, deckX: number, deckY: number, deckZ: number) {
        const level = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2]);
        // to the right and up as the sun is looked at from below
        const axes: number[] = [sun[2] / level, 0.0, -sun[0] / level, -sun[0] * sun[1] / level, level, -sun[2] * sun[1] / level];
        const texel = 2.0 * MAP_REACH / MAP_SIZE;
        for (let r = 0; r < 2; r++) {
            const a = axes[3 * r];
            const b = axes[3 * r + 1];
            const d = axes[3 * r + 2];
            const deck = a * deckX + b * deckY + d * deckZ;
            const middle = deck + texel * Math.floor((a * x + b * y + d * z - deck) / texel + 0.5);
            c[at + 4 * r] = <f32>(a / MAP_REACH);
            c[at + 4 * r + 1] = <f32>(b / MAP_REACH);
            c[at + 4 * r + 2] = <f32>(d / MAP_REACH);
            c[at + 4 * r + 3] = <f32>(-middle / MAP_REACH);
        }
        for (let k = 0; k < 3; k++) {
            c[at + 8 + k] = <f32>(0.5 * sun[k] / MAP_DEEP);
        }
        c[at + 11] = <f32>(0.5 - 0.5 * (sun[0] * x + sun[1] * y + sun[2] * z) / MAP_DEEP);
    }

    /** The creature's map: the first `count` boxes of the frame slot (none: no shadow). */
    drawMap(commandBuffer: NriCommandBuffer, slot: int, count: int) {
        const map = this.map;
        const attachment = this.mapAttachment;
        const pool = this.pool;
        const layout = this.mapLayout;
        const pipeline = this.mapPipeline;
        if (!map || !attachment || !pool || !layout || !pipeline) {
            return;
        }
        commandBuffer.textureBarrier(map, NriTextureState.ShaderResource, NriTextureState.DepthAttachment);
        commandBuffer.beginRenderingDepthOnly(attachment);
        commandBuffer.clearDepth(0.0);
        if (count > 0) {
            commandBuffer.setViewport(0.0, 0.0, MAP_SIZE, MAP_SIZE);
            commandBuffer.setScissor(0, 0, MAP_SIZE, MAP_SIZE);
            commandBuffer.setDescriptorPool(pool);
            commandBuffer.setPipelineLayout(layout);
            commandBuffer.setPipeline(pipeline);
            commandBuffer.setDescriptorSet(0, this.mapSets[slot]);
            commandBuffer.draw(36, count, 0, 0);
        }
        commandBuffer.endRendering();
        commandBuffer.textureBarrier(map, NriTextureState.DepthAttachment, NriTextureState.ShaderResource);
    }

    /** What drawMap() drew. */
    @lends("this")
    mapView(): NriDescriptor | null {
        return this.mapShaded;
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
        for (const view of [this.storage, this.shaded, this.mapAttachment, this.mapShaded]) {
            if (view) {
                view.destroy();
            }
        }
        const texture = this.texture;
        if (texture) {
            texture.destroy();
        }
        const map = this.map;
        if (map) {
            map.destroy();
        }
        const mapPipeline = this.mapPipeline;
        if (mapPipeline) {
            mapPipeline.destroy();
        }
        const mapLayout = this.mapLayout;
        if (mapLayout) {
            mapLayout.destroy();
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
