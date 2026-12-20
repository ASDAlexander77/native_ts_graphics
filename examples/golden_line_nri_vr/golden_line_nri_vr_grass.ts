// The Golden Line's grass, wheat, wildflowers and reeds on NRI: what golden_line_grass.ts draws with Donut,
// from the same shaders (shaders/golden_line_grass.hlsl) and the same shared core
// (examples/golden_line/golden_line_grasscore.ts: the clumps, the chunks' ground strips, the reed beds).
// Each frame a compute pass walks three rings of candidate cells around the camera, reads the crop masks
// of the ground strips under them and appends the survivors to indirect draw lists; then the stems, the
// alpha-tested heads and cards, and the reeds by the water are drawn. Never in the water's mirror.
//
// Imported with `import { NriGrass } from "./golden_line_nri_vr_grass";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { World, TerrainMesh } from "../golden_line/golden_line_world";
import { MipLevel } from "../golden_line/golden_line_textures";
import { WaterSource } from "../golden_line/golden_line_watercore";
import { GroundStripBuilder } from "../golden_line/golden_line_grasscore";
import {
    GrassCore, GroundStrip, GRASS_WINDOW, GRASS_ROWS, GRASS_TEXELS, GRASS_BUCKETS, GRASS_CANDIDATES, GRASS_DRAWS, GRASS_DRAW_ALPHA,
    REED_DRAW, REED_CAPACITY, GRASS_VERTEX_FLOATS, GRASS_GLOBAL_FLOATS,
} from "../golden_line/golden_line_grasscore";
import { addSceneShader } from "./golden_line_nri_vr_multiview";

const GRASS_GLOBALS_STRIDE = 256;
const SLOT_TABLE_SIZE = GRASS_WINDOW * 16;
const STRIP_SIZE = GRASS_TEXELS * 16;
const ROWS_SIZE = GRASS_ROWS * 4;
// a queued frame's staging: room for every ground strip of the window (the first frame uploads them all)
const STAGING_SIZE = GRASS_WINDOW * (2 * STRIP_SIZE + ROWS_SIZE);

// What a queued frame owns: its GrassGlobals view, slot table, reeds and staging, and the sets reading them.
@final
class GrassFrame {
    constructor(public globalsView: NriDescriptor, public slotBuffer: NriBuffer, public slotView: NriDescriptor,
        public reedBuffer: NriBuffer, public reedView: NriDescriptor, public staging: NriBuffer, public sceneGlobals: NriDescriptor,
        public placeSet: NriDescriptorSet, public drawSet: NriDescriptorSet) {
    }
}

@final
export class NriGrass {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): the grass is drawn in the scene pass alone, so its pipelines are multiview. */
    multiview = false;

    private core: GrassCore;

    private vertexBuffer: NriBuffer | null = null;
    private indexBuffer: NriBuffer | null = null;
    private argsBuffer: NriBuffer | null = null;
    private groundA: NriBuffer | null = null;
    private groundB: NriBuffer | null = null;
    private rowBuffer: NriBuffer | null = null;
    private recordBuffer: NriBuffer | null = null;
    private counterBuffer: NriBuffer | null = null;
    private globalsBuffer: NriBuffer | null = null;
    private atlas: NriTexture | null = null;
    private wrap: NriDescriptor | null = null;
    private clamp: NriDescriptor | null = null;

    private pool: NriDescriptorPool | null = null;
    private placeLayout: NriPipelineLayout | null = null;
    private drawLayout: NriPipelineLayout | null = null;
    private placePipeline: NriPipeline | null = null;
    private finalizePipeline: NriPipeline | null = null;
    private stemPipeline: NriPipeline | null = null;
    private alphaPipeline: NriPipeline | null = null;
    private reedPipeline: NriPipeline | null = null;

    private frames: GrassFrame[] = [];
    // the sun's shadow sets (set 1 of the draws), one to a queued frame, from this pool
    private shadowSets: NriDescriptorSet[] = [];
    // views the sets read, owned here once the sets are written
    private views: NriDescriptor[] = [];
    // GrassDraw (uint4) as root constants
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];
    // the records: in Storage until the first placement, then VertexShaderResource between frames
    private placed = false;

    constructor(world: Shared<World>) {
        this.core = new GrassCore(world);
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a copy every
    // globalsStride bytes, `copies` of them to a queued frame, the grass drawn with the first), the noise,
    // slopes and sky harmonics views, and the views of the sun's shadow constants (one to a queued frame), its
    // four maps and its comparison sampler (set 1 of the draws, made from this module's pool), and the formats of the HDR
    // target and depth the grass is drawn into. False (after printing why) on failure.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, queuedFrameNum: int,
        noiseView: NriDescriptor, slopesView: NriDescriptor, shView: NriDescriptor, shadowConstants: NriDescriptor[],
        shadowMaps: NriDescriptor[], shadowSampler: NriDescriptor, colorFormat: NriFormat, depthFormat: NriFormat): boolean {
        const meshes = this.core.buildMeshes();
        const vertices = meshes.vertices;
        const indices = meshes.indices;
        this.vertexBuffer = device.createUploadedBuffer(queue, Ref(vertices[0]), vertices.length * 4, NriBufferUsage.VertexBuffer);
        this.indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        this.argsBuffer = device.createStorageBufferFromInts(queue, Ref(meshes.args[0]), meshes.args.length * 4, 4,
            NriBufferState.IndirectArgument);
        this.atlas = NriGrass.upload(device, queue, meshes.atlas);
        this.wrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 4);
        this.clamp = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.ClampToEdge, 4);
        // The window of ground strips (copied in from the staging), the draw lists the placement fills.
        this.groundA = device.createUninitializedStorageBuffer(queue, GRASS_WINDOW * STRIP_SIZE, 16, NriBufferState.ComputeShaderResource);
        this.groundB = device.createUninitializedStorageBuffer(queue, GRASS_WINDOW * STRIP_SIZE, 16, NriBufferState.ComputeShaderResource);
        this.rowBuffer = device.createUninitializedStorageBuffer(queue, GRASS_WINDOW * ROWS_SIZE, 4, NriBufferState.ComputeShaderResource);
        this.recordBuffer = device.createUninitializedStorageBuffer(queue, GrassCore.recordTotal() * 4 * 16, 16, NriBufferState.Storage);
        this.counterBuffer = device.createUninitializedStorageBuffer(queue, GRASS_BUCKETS * 4, 4, NriBufferState.Storage);
        this.globalsBuffer = device.createHostBuffer(queuedFrameNum * GRASS_GLOBALS_STRIDE, NriBufferUsage.ConstantBuffer);
        const atlas = this.atlas;
        const wrap = this.wrap;
        const clamp = this.clamp;
        const argsBuffer = this.argsBuffer;
        const groundA = this.groundA;
        const groundB = this.groundB;
        const rowBuffer = this.rowBuffer;
        const recordBuffer = this.recordBuffer;
        const counterBuffer = this.counterBuffer;
        const globalsBuffer = this.globalsBuffer;
        if (!this.vertexBuffer || !this.indexBuffer || !argsBuffer || !atlas || !wrap || !clamp || !groundA || !groundB || !rowBuffer
            || !recordBuffer || !counterBuffer || !globalsBuffer) {
            console.log("Cannot create the grass's buffers and textures");
            return false;
        }

        // The placement: GrassGlobals (b2), the noise (t0), ground A and B, rows, slots (t3-t6), records,
        // counters, args (u0-u2), wrap sampling (s0).
        const placeDesc = NriPipelineLayoutDesc.create();
        placeDesc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.Compute, NriRangeFlags.None);
        placeDesc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.Compute, NriRangeFlags.None);
        placeDesc.addRange(0, 3, 4, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        placeDesc.addRange(0, 0, 3, NriDescriptorType.StorageStructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        placeDesc.addRange(0, 0, 1, NriDescriptorType.Sampler, NriStage.Compute, NriRangeFlags.None);
        this.placeLayout = device.createPipelineLayoutFromDesc(placeDesc);
        placeDesc.destroy();

        // The draws: Globals and GrassGlobals (b0, b2), the noise and slopes (t0, t1), the harmonics (t2),
        // the records (t7), the atlas (t8), the reeds (t9), wrap and clamp sampling (s0, s1); GrassDraw as
        // root constants (b1); set 1 the shadows.
        const drawDesc = NriPipelineLayoutDesc.create();
        drawDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 2, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 7, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 8, 1, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 9, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(1, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
        drawDesc.addRange(1, 0, 4, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        drawDesc.addRange(1, 0, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
        drawDesc.setRegisterSpace(1, 1);
        drawDesc.addRootConstants(1, 16, NriStage.VertexPixel);
        this.drawLayout = device.createPipelineLayoutFromDesc(drawDesc);
        drawDesc.destroy();
        const placeLayout = this.placeLayout;
        const drawLayout = this.drawLayout;
        if (!placeLayout || !drawLayout) {
            return false;
        }

        this.placePipeline = device.createComputePipeline(placeLayout, `${shaders}grass_place_cs.bin`, "place_cs");
        this.finalizePipeline = device.createComputePipeline(placeLayout, `${shaders}grass_finalize_cs.bin`, "finalize_cs");
        const samples = this.sampleCount;
        this.stemPipeline = NriGrass.drawPipeline(device, drawLayout, shaders, "grass_vs", "grass_ps", colorFormat, depthFormat, samples, 0,
            this.multiview);
        // (the cut-out grass and the reeds by alpha to coverage, multisampled: three's)
        const coverage = samples > 1 ? 1 : 0;
        this.alphaPipeline = NriGrass.drawPipeline(device, drawLayout, shaders, "grass_vs", "grass_alpha_ps", colorFormat, depthFormat, samples,
            coverage, this.multiview);
        this.reedPipeline = NriGrass.drawPipeline(device, drawLayout, shaders, "reed_vs", "reed_ps", colorFormat, depthFormat, samples, coverage,
            this.multiview);
        if (!this.placePipeline || !this.finalizePipeline || !this.stemPipeline || !this.alphaPipeline || !this.reedPipeline) {
            console.log("Cannot create the grass's pipelines");
            return false;
        }

        const q = queuedFrameNum;
        // per frame: sets, a placement, a draw and a shadow set; samplers 3 + 1; constant buffers 3 + 1;
        // textures 4 + 4; structured 7; storage 3
        const pool = device.createDescriptorPoolWithBuffers(3 * q, 4 * q, 4 * q, 8 * q, 0, 7 * q, 3 * q, 0);
        this.pool = pool;
        const atlasView = atlas.createView(NriFormat.RGBA8_UNORM);
        const groundAView = groundA.createStructuredView(0);
        const groundBView = groundB.createStructuredView(0);
        const rowView = rowBuffer.createStructuredView(0);
        const recordStorage = recordBuffer.createStructuredView(1);
        const recordView = recordBuffer.createStructuredView(0);
        const counterStorage = counterBuffer.createStructuredView(1);
        const argsStorage = argsBuffer.createStructuredView(1);
        if (!pool || !groundAView || !groundBView || !rowView || !recordStorage || !recordView || !counterStorage || !argsStorage) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const shadowSet = pool.allocateDescriptorSet(drawLayout, 1, 0);
            if (!shadowSet) {
                return false;
            }
            shadowSet.updateDescriptor(0, 0, shadowConstants[i]);
            for (let k = 0; k < 4; k++) {
                shadowSet.updateDescriptor(1, k, shadowMaps[k]);
            }
            shadowSet.updateDescriptor(2, 0, shadowSampler);
            this.shadowSets.push(shadowSet);
            const slotBuffer = device.createHostBufferWithStride(SLOT_TABLE_SIZE, NriBufferUsage.StructuredBuffer, 16);
            const reedBuffer = device.createHostBufferWithStride(REED_CAPACITY * 32, NriBufferUsage.StructuredBuffer, 16);
            const staging = device.createHostBufferWithStride(STAGING_SIZE, NriBufferUsage.StructuredBuffer, 16);
            if (!slotBuffer || !reedBuffer || !staging) {
                return false;
            }
            const slotView = slotBuffer.createStructuredView(0);
            const reedView = reedBuffer.createStructuredView(0);
            const grassGlobals = globalsBuffer.createConstantView(i * GRASS_GLOBALS_STRIDE, GRASS_GLOBALS_STRIDE);
            const sceneGlobals = globals.createConstantView(i * copies * globalsStride, globalsStride);
            const placeSet = pool.allocateDescriptorSet(placeLayout, 0, 0);
            const drawSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
            if (!slotView || !reedView || !grassGlobals || !sceneGlobals || !placeSet || !drawSet) {
                return false;
            }
            placeSet.updateDescriptor(0, 0, grassGlobals);
            placeSet.updateDescriptor(1, 0, noiseView);
            placeSet.updateDescriptor(2, 0, groundAView);
            placeSet.updateDescriptor(2, 1, groundBView);
            placeSet.updateDescriptor(2, 2, rowView);
            placeSet.updateDescriptor(2, 3, slotView);
            placeSet.updateDescriptor(3, 0, recordStorage);
            placeSet.updateDescriptor(3, 1, counterStorage);
            placeSet.updateDescriptor(3, 2, argsStorage);
            placeSet.updateDescriptor(4, 0, wrap);
            drawSet.updateDescriptor(0, 0, sceneGlobals);
            drawSet.updateDescriptor(1, 0, grassGlobals);
            drawSet.updateDescriptor(2, 0, noiseView);
            drawSet.updateDescriptor(2, 1, slopesView);
            drawSet.updateDescriptor(3, 0, shView);
            drawSet.updateDescriptor(4, 0, recordView);
            drawSet.updateDescriptor(5, 0, atlasView);
            drawSet.updateDescriptor(6, 0, reedView);
            drawSet.updateDescriptor(7, 0, wrap);
            drawSet.updateDescriptor(7, 1, clamp);
            this.frames.push(new GrassFrame(grassGlobals, slotBuffer, slotView, reedBuffer, reedView, staging, sceneGlobals, placeSet,
                drawSet));
        }
        this.views.push(atlasView, groundAView, groundBView, rowView, recordStorage, recordView, counterStorage, argsStorage);
        return true;
    }

    private static drawPipeline(device: NriDevice, layout: NriPipelineLayout, shaders: string, vs: string, ps: string,
        colorFormat: NriFormat, depthFormat: NriFormat, samples: int, coverage: int, multiview: boolean): NriPipeline | null {
        const desc = NriPipelineDesc.create();
        let loaded = addSceneShader(desc, NriShaderStage.Vertex, `${shaders}grass_`, vs, "", multiview);
        loaded = loaded && addSceneShader(desc, NriShaderStage.Pixel, `${shaders}grass_`, ps, "", multiview);
        desc.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
        if (vs == "grass_vs") {
            desc.addVertexAttribute("TANGENT", NriFormat.RGB32_SFLOAT, 12);
        }
        desc.addVertexAttribute("BLADE", NriFormat.RGBA32_SFLOAT, 24);
        desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 40);
        desc.setColor(colorFormat, NriColorWrite.RGBA);
        desc.setDepth(depthFormat, NriCompareOp.Greater, 1, 0);
        desc.setCullMode(NriCullMode.None);
        desc.setSampleCount(samples);
        desc.setAlphaToCoverage(coverage);
        const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
        desc.destroy();
        return pipeline;
    }

    // A texture of every level given (RGBA8, linear), uploaded.
    private static upload(device: NriDevice, queue: NriQueue, levels: MipLevel[]): NriTexture | null {
        const desc = NriTextureLevels.create(levels[0].width, levels[0].height, levels.length, NriFormat.RGBA8_UNORM);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            desc.setTextureLevel(level, <Opaque>Ref(lv.data[0]), lv.width * 4);
        }
        const texture = device.createTextureFromLevels(queue, desc);
        desc.destroy();
        return texture;
    }

    // A chunk's terrain mesh: its ground strip is built when it first enters the window.
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.core.addChunk(index, mesh);
    }

    // A chunk's terrain mesh with its ground strip already built: taken from its finished builder.
    addChunkFrom(index: int, mesh: Shared<TerrainMesh>, builder: GroundStripBuilder) {
        this.core.addChunkFrom(index, mesh, builder);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    // A water body's source grid: its reed beds (reeds.js's addSegment).
    addWater(src: WaterSource) {
        this.core.addWater(src);
    }

    dropWater(segIndex: int) {
        this.core.dropWater(segIndex);
    }

    // The reeds near the camera (after the last place).
    reedCount(): int {
        return this.core.reedCount;
    }

    // Places the frame's grass, wheat and flowers and refreshes the reeds (outside a rendering pass).
    // worldToClip is golden_line.hlsl's (by rows, render space); the camera in render space, its true z
    // cz + originZ; time in seconds; `all` uploads every missing ground strip at once (tests).
    place(commandBuffer: NriCommandBuffer, frameSlot: int, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number,
        time: number, all: boolean) {
        const core = this.core;
        const frame = this.frames[frameSlot];
        const globalsBuffer = this.globalsBuffer;
        const groundA = this.groundA;
        const groundB = this.groundB;
        const rowBuffer = this.rowBuffer;
        const recordBuffer = this.recordBuffer;
        const counterBuffer = this.counterBuffer;
        const argsBuffer = this.argsBuffer;
        const pool = this.pool;
        const placeLayout = this.placeLayout;
        const placePipeline = this.placePipeline;
        const finalizePipeline = this.finalizePipeline;
        if (!globalsBuffer || !groundA || !groundB || !rowBuffer || !recordBuffer || !counterBuffer || !argsBuffer || !pool
            || !placeLayout || !placePipeline || !finalizePipeline) {
            return;
        }
        core.prepare(originZ, worldToClip, cx, cy, cz, time, all);

        // The strips entering the window: through this frame's staging, in queue order after the frames
        // before that read the slots (grass.js's slide)
        if (core.uploads.length > 0) {
            commandBuffer.bufferBarrier(groundA, NriBufferState.ComputeShaderResource, NriBufferState.CopyDestination);
            commandBuffer.bufferBarrier(groundB, NriBufferState.ComputeShaderResource, NriBufferState.CopyDestination);
            commandBuffer.bufferBarrier(rowBuffer, NriBufferState.ComputeShaderResource, NriBufferState.CopyDestination);
            let offset = 0;
            for (let u = 0; u + 1 < core.uploads.length; u += 2) {
                const slot = core.uploads[u];
                const c = core.chunks[core.uploads[u + 1]];
                const strip = c.strip as GroundStrip;
                frame.staging.write(offset, Ref(strip.a[0]), STRIP_SIZE);
                commandBuffer.copyBufferRegion(groundA, slot * STRIP_SIZE, frame.staging, offset, STRIP_SIZE);
                offset += STRIP_SIZE;
                frame.staging.write(offset, Ref(strip.b[0]), STRIP_SIZE);
                commandBuffer.copyBufferRegion(groundB, slot * STRIP_SIZE, frame.staging, offset, STRIP_SIZE);
                offset += STRIP_SIZE;
                frame.staging.write(offset, Ref(strip.rows[0]), ROWS_SIZE);
                commandBuffer.copyBufferRegion(rowBuffer, slot * ROWS_SIZE, frame.staging, offset, ROWS_SIZE);
                offset += ROWS_SIZE;
            }
            commandBuffer.bufferBarrier(groundA, NriBufferState.CopyDestination, NriBufferState.ComputeShaderResource);
            commandBuffer.bufferBarrier(groundB, NriBufferState.CopyDestination, NriBufferState.ComputeShaderResource);
            commandBuffer.bufferBarrier(rowBuffer, NriBufferState.CopyDestination, NriBufferState.ComputeShaderResource);
        }
        // The reeds near the camera: every frame into this frame's copy (drawn with a count from here)
        if (core.reedCount > 0) {
            frame.reedBuffer.write(0, Ref(core.reedInstances[0]), core.reedCount * 32);
        }
        frame.slotBuffer.write(0, Ref(core.slotInfo[0]), SLOT_TABLE_SIZE);
        globalsBuffer.write(frameSlot * GRASS_GLOBALS_STRIDE, Ref(core.globals[0]), GRASS_GLOBAL_FLOATS * 4);

        // the counters zeroed; the records and the args written by compute
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.Storage, NriBufferState.CopyDestination);
        commandBuffer.zeroBuffer(counterBuffer);
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.CopyDestination, NriBufferState.Storage);
        commandBuffer.bufferBarrier(argsBuffer, NriBufferState.IndirectArgument, NriBufferState.Storage);
        if (this.placed) {
            commandBuffer.bufferBarrier(recordBuffer, NriBufferState.VertexShaderResource, NriBufferState.Storage);
        }
        this.placed = true;
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(placeLayout);
        commandBuffer.setComputeDescriptorSet(0, frame.placeSet);
        commandBuffer.setPipeline(placePipeline);
        commandBuffer.dispatch(Math.floor((GRASS_CANDIDATES + 63) / 64), 1, 1);
        // (the finalize pass reads the counters the placement wrote)
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.Storage, NriBufferState.Storage);
        commandBuffer.setPipeline(finalizePipeline);
        commandBuffer.dispatch(1, 1, 1);
        commandBuffer.bufferBarrier(argsBuffer, NriBufferState.Storage, NriBufferState.IndirectArgument);
        commandBuffer.bufferBarrier(recordBuffer, NriBufferState.Storage, NriBufferState.VertexShaderResource);
    }

    // The frame's grass and reeds (inside the scene's rendering pass, after place): grass.js's render
    // orders, near stems, near heads, the middle ring, the far ring; then the reeds. The pass's descriptor
    // pool and layout are left set to this module's.
    draw(commandBuffer: NriCommandBuffer, frameSlot: int) {
        const pool = this.pool;
        const layout = this.drawLayout;
        const stem = this.stemPipeline;
        const alpha = this.alphaPipeline;
        const reed = this.reedPipeline;
        const vertexBuffer = this.vertexBuffer;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !stem || !alpha || !reed || !vertexBuffer || !indexBuffer) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, this.frames[frameSlot].drawSet);
        commandBuffer.setDescriptorSet(1, this.shadowSets[frameSlot]);
        commandBuffer.setVertexBuffer(0, vertexBuffer, 0, GRASS_VERTEX_FLOATS * 4);
        commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
        commandBuffer.setPipeline(stem);
        this.drawOne(commandBuffer, 0);
        this.drawOne(commandBuffer, 2);
        commandBuffer.setPipeline(alpha);
        for (let d = 0; d < GRASS_DRAWS; d++) {
            if (GRASS_DRAW_ALPHA[d] != 0) {
                this.drawOne(commandBuffer, d);
            }
        }
        const reedCount = this.core.reedCount;
        if (reedCount > 0) {
            commandBuffer.setPipeline(reed);
            this.setPush(commandBuffer, REED_DRAW);
            const range = this.core.reedRange;
            commandBuffer.drawIndexed(range.indexCount, reedCount, range.firstIndex, 0, 0);
        }
    }

    private setPush(commandBuffer: NriCommandBuffer, d: int) {
        const core = this.core;
        core.setPush(d);
        // (GrassDraw is uint4: the ints stored in floats' bits)
        for (let i = 0; i < 4; i++) {
            Nri.storeInt32(Ref(this.push[i]), core.push[i]);
        }
        commandBuffer.setRootConstants(0, Ref(this.push[0]), 16);
    }

    private drawOne(commandBuffer: NriCommandBuffer, d: int) {
        const argsBuffer = this.argsBuffer;
        if (!argsBuffer) {
            return;
        }
        this.setPush(commandBuffer, d);
        commandBuffer.drawIndexedIndirect(argsBuffer, d * 20, 1, 20, null, 0);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.globalsView.destroy();
            frame.slotView.destroy();
            frame.slotBuffer.destroy();
            frame.reedView.destroy();
            frame.reedBuffer.destroy();
            frame.staging.destroy();
            frame.sceneGlobals.destroy();
        }
        for (const view of this.views) {
            view.destroy();
        }
        for (const pipeline of [this.placePipeline, this.finalizePipeline, this.stemPipeline, this.alphaPipeline, this.reedPipeline]) {
            if (pipeline) {
                pipeline.destroy();
            }
        }
        for (const layout of [this.placeLayout, this.drawLayout]) {
            if (layout) {
                layout.destroy();
            }
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (const buffer of [this.vertexBuffer, this.indexBuffer, this.argsBuffer, this.groundA, this.groundB, this.rowBuffer,
            this.recordBuffer, this.counterBuffer, this.globalsBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        const atlas = this.atlas;
        if (atlas) {
            atlas.destroy();
        }
        for (const sampler of [this.wrap, this.clamp]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
