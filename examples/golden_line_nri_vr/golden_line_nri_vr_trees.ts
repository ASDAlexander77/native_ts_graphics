// The Golden Line's trees on NRI: what golden_line_vegetation.ts draws with Donut, from the same shaders
// (shaders/golden_line_trees.hlsl) and the same shared core (examples/golden_line/golden_line_treecore.ts:
// the prototypes, planting and the culling's inputs). The impostors are photographed at start-up, the
// trees culled on the GPU into indirect draws each frame, then drawn: bark and leaves near, merged
// cards in the middle distance, impostors beyond; and their shadow casters drawn into the sun's cascades.
//
// Imported with `import { NriTrees } from "./golden_line_nri_vr_trees";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { World, TerrainMesh } from "../golden_line/golden_line_world";
import { addSceneShader } from "./golden_line_nri_vr_multiview";
import { TreeChunk } from "../golden_line/golden_line_trees";
import { PROTO_COUNT } from "../golden_line/golden_line_treegen";
import { LsFarmSite } from "../golden_line/golden_line_lineside";
import { MipLevel, barkChain, foliageChain } from "../golden_line/golden_line_textures";
import {
    TreeCore, VEG_SLOTS, VEG_SLOT_CAP, VEG_BUCKETS, VEG_DRAWS, VEG_VERTEX_FLOATS, VEG_GLOBAL_FLOATS, VEG_VIEWS,
    VEG_CAPTURE_W, VEG_CAPTURE_H, VEG_D_SHADOW, MODE_BARK, MODE_NEAR, MODE_MID,
} from "../golden_line/golden_line_treecore";

const TREE_GLOBALS_STRIDE = 256;
const SLOT_TABLE_SIZE = VEG_SLOTS * 16;

// What a queued frame owns: its copies of TreeGlobals and the slot table, and the sets reading them.
@final
class TreeFrame {
    // the draw sets: one per copy of the scene's Globals (the frame's own, the mirror's)
    drawSets: NriDescriptorSet[] = [];

    constructor(public globalsView: NriDescriptor, public slotView: NriDescriptor, public slotBuffer: NriBuffer,
        public cullSet: NriDescriptorSet) {
    }
}

@final
export class NriTrees {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): the near draws' pipelines in their multiview form too. */
    multiview = false;

    private core: TreeCore;
    private device: NriDevice | null = null;
    private queue: NriQueue | null = null;

    private vertexBuffer: NriBuffer | null = null;
    private indexBuffer: NriBuffer | null = null;
    private treeBuffer: NriBuffer | null = null;
    private protoBuffer: NriBuffer | null = null;
    private visibleBuffer: NriBuffer | null = null;
    private counterBuffer: NriBuffer | null = null;
    private argsBuffer: NriBuffer | null = null;
    private globalsBuffer: NriBuffer | null = null;
    private foliage: NriTexture | null = null;
    private bark: NriTexture | null = null;
    private impostorAlbedo: NriTexture | null = null;
    private impostorNormal: NriTexture | null = null;
    private wrap: NriDescriptor | null = null;
    private clamp: NriDescriptor | null = null;

    private pool: NriDescriptorPool | null = null;
    private cullLayout: NriPipelineLayout | null = null;
    private drawLayout: NriPipelineLayout | null = null;
    private cullPipeline: NriPipeline | null = null;
    private finalizePipeline: NriPipeline | null = null;
    private barkPipeline: NriPipeline | null = null;
    private leafPipeline: NriPipeline | null = null;
    private impostorPipeline: NriPipeline | null = null;
    // the cards and the photographs into the water's mirror image (single sampled, three's reflector), when the
    // scene is multisampled
    private leafMirrorPipeline: NriPipeline | null = null;
    private impostorMirrorPipeline: NriPipeline | null = null;
    // (multiview: the scene pass's, both eyes)
    private barkMvPipeline: NriPipeline | null = null;
    private leafMvPipeline: NriPipeline | null = null;
    private impostorMvPipeline: NriPipeline | null = null;
    // the casters drawn into the sun's cascades: wind-swayed crowns, and the far cascade's flat silhouettes
    private shadowPipeline: NriPipeline | null = null;
    private farShadowPipeline: NriPipeline | null = null;

    private frames: TreeFrame[] = [];
    // the sun's shadow sets (set 1 of the draws), one to a queued frame, from this pool
    private shadowSets: NriDescriptorSet[] = [];
    // views the sets read, owned here once the sets are written
    private views: NriDescriptor[] = [];
    // TreeDraw (uint4) as root constants
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];
    // the visible list: in Storage until the first cull, then VertexShaderResource between frames
    private culled = false;

    constructor(world: Shared<World>) {
        this.core = new TreeCore(world);
    }

    // The trees the culling sees.
    treeCount(): int {
        return this.core.treeCount;
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a copy every
    // globalsStride bytes, `copies` of them to a queued frame: the trees can be drawn with any of a frame's
    // copies, say the water's mirror's or a shadow cascade's), the noise, slopes and sky harmonics views, and
    // the views of the sun's shadow constants (one to a queued frame), its four maps and its comparison
    // sampler (set 1 of the draws, made from this module's pool), the formats of the HDR target and depth the
    // trees are drawn into and of the shadow maps. False (after printing why) on failure.
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, queuedFrameNum: int,
        noiseView: NriDescriptor, slopesView: NriDescriptor, shView: NriDescriptor, shadowConstants: NriDescriptor[],
        shadowMaps: NriDescriptor[], shadowSampler: NriDescriptor, colorFormat: NriFormat, depthFormat: NriFormat,
        shadowFormat: NriFormat): boolean {
        // (wrappers of their own of the caller's handles: the caller keeps theirs)
        this.device = new NriDevice(device.handle);
        this.queue = new NriQueue(queue.handle);
        const meshes = this.core.buildMeshes();
        const vertices = meshes.vertices;
        const indices = meshes.indices;

        // The meshes (and raw copies for the capture, which pulls its vertices), the prototypes, the
        // draws' arguments (which the culling completes), the textures.
        this.vertexBuffer = device.createUploadedBuffer(queue, Ref(vertices[0]), vertices.length * 4, NriBufferUsage.VertexBuffer);
        this.indexBuffer = device.createUploadedBufferFromInts(queue, Ref(indices[0]), indices.length * 4, NriBufferUsage.IndexBuffer);
        const rawVertices = device.createStorageBuffer(queue, Ref(vertices[0]), vertices.length * 4, 4);
        const rawIndices = device.createStorageBufferFromInts(queue, Ref(indices[0]), indices.length * 4, 4, NriBufferState.Storage);
        this.protoBuffer = device.createUploadedStructuredBuffer(queue, Ref(meshes.protoInfo[0]), meshes.protoInfo.length * 4, 16);
        const parts = device.createUploadedStructuredBufferFromInts(queue, Ref(meshes.parts[0]), meshes.parts.length * 4, 16);
        this.argsBuffer = device.createStorageBufferFromInts(queue, Ref(meshes.args[0]), meshes.args.length * 4, 4,
            NriBufferState.IndirectArgument);
        this.foliage = NriTrees.upload(device, queue, foliageChain());
        this.bark = NriTrees.upload(device, queue, barkChain());
        this.wrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 4);
        this.clamp = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.ClampToEdge, 4);
        const foliage = this.foliage;
        const bark = this.bark;
        const protoBuffer = this.protoBuffer;
        const wrap = this.wrap;
        const clamp = this.clamp;
        if (!this.vertexBuffer || !this.indexBuffer || !rawVertices || !rawIndices || !protoBuffer || !parts || !this.argsBuffer
            || !foliage || !bark || !wrap || !clamp) {
            console.log("Cannot create the trees' buffers and textures");
            return false;
        }
        const foliageView = foliage.createView(NriFormat.RGBA8_UNORM);
        const barkView = bark.createView(NriFormat.RGBA8_UNORM);
        const protoView = protoBuffer.createStructuredView(0);
        if (!protoView) {
            return false;
        }

        // The impostor photographs.
        const captured = this.capture(device, queue, shaders, foliageView, barkView, protoView, rawVertices, rawIndices, parts,
            meshes.leafTotal, meshes.woodTotal);
        rawVertices.destroy();
        rawIndices.destroy();
        parts.destroy();
        const impostorAlbedo = this.impostorAlbedo;
        const impostorNormal = this.impostorNormal;
        if (!captured || !impostorAlbedo || !impostorNormal) {
            console.log("Cannot photograph the trees' impostors");
            return false;
        }

        // Every tree (written by the CPU as chunks are planted), the lists the culling fills.
        this.treeBuffer = device.createHostBufferWithStride(VEG_SLOTS * VEG_SLOT_CAP * 32, NriBufferUsage.StructuredBuffer, 16);
        this.visibleBuffer = device.createUninitializedStorageBuffer(queue, TreeCore.visibleTotal() * 4, 4, NriBufferState.Storage);
        this.counterBuffer = device.createUninitializedStorageBuffer(queue, VEG_BUCKETS * 4, 4, NriBufferState.Storage);
        this.globalsBuffer = device.createHostBuffer(queuedFrameNum * TREE_GLOBALS_STRIDE, NriBufferUsage.ConstantBuffer);
        const treeBuffer = this.treeBuffer;
        const visibleBuffer = this.visibleBuffer;
        const counterBuffer = this.counterBuffer;
        const globalsBuffer = this.globalsBuffer;
        const argsBuffer = this.argsBuffer;
        if (!treeBuffer || !visibleBuffer || !counterBuffer || !globalsBuffer) {
            return false;
        }

        // The culling: TreeGlobals (b2), trees, slots, prototypes (t3, t4, t10), visible, counters, args (u0-u2).
        const cullDesc = NriPipelineLayoutDesc.create();
        cullDesc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.Compute, NriRangeFlags.None);
        cullDesc.addRange(0, 3, 2, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        cullDesc.addRange(0, 10, 1, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        cullDesc.addRange(0, 0, 3, NriDescriptorType.StorageStructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        this.cullLayout = device.createPipelineLayoutFromDesc(cullDesc);
        cullDesc.destroy();

        // The draws: Globals and TreeGlobals (b0, b2), the noise and slopes (t0, t1), the harmonics,
        // trees, slots and visible list (t2-t5), the foliage, bark and impostors (t6-t9), the prototypes
        // (t10), wrap and clamp sampling (s0, s1); TreeDraw as root constants (b1); set 1 the shadows.
        const drawDesc = NriPipelineLayoutDesc.create();
        drawDesc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 2, 4, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 6, 4, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 10, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        drawDesc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
        NriTrees.addShadowRanges(drawDesc);
        drawDesc.addRootConstants(1, 16, NriStage.VertexPixel);
        this.drawLayout = device.createPipelineLayoutFromDesc(drawDesc);
        drawDesc.destroy();
        const cullLayout = this.cullLayout;
        const drawLayout = this.drawLayout;
        if (!cullLayout || !drawLayout) {
            return false;
        }

        this.cullPipeline = device.createComputePipeline(cullLayout, `${shaders}trees_cull_cs.bin`, "cull_cs");
        this.finalizePipeline = device.createComputePipeline(cullLayout, `${shaders}trees_finalize_cs.bin`, "finalize_cs");
        const samples = this.sampleCount;
        this.barkPipeline = this.treePipeline(device, drawLayout, shaders, "tree_vs", "bark_ps", false, colorFormat, depthFormat, samples, false);
        this.leafPipeline = this.treePipeline(device, drawLayout, shaders, "tree_vs", "leaf_ps", false, colorFormat, depthFormat, samples, false);
        this.impostorPipeline = this.treePipeline(device, drawLayout, shaders, "impostor_vs", "impostor_ps", true, colorFormat, depthFormat,
            samples, false);
        if (this.multiview) {
            this.barkMvPipeline = this.treePipeline(device, drawLayout, shaders, "tree_vs", "bark_ps", false, colorFormat, depthFormat, samples,
                true);
            this.leafMvPipeline = this.treePipeline(device, drawLayout, shaders, "tree_vs", "leaf_ps", false, colorFormat, depthFormat, samples,
                true);
            this.impostorMvPipeline = this.treePipeline(device, drawLayout, shaders, "impostor_vs", "impostor_ps", true, colorFormat,
                depthFormat, samples, true);
            if (!this.barkMvPipeline || !this.leafMvPipeline || !this.impostorMvPipeline) {
                console.log("Cannot create the trees' multiview pipelines");
                return false;
            }
        }
        if (samples > 1) {
            this.leafMirrorPipeline = this.treePipeline(device, drawLayout, shaders, "tree_vs", "leaf_ps", false, colorFormat, depthFormat, 1, false);
            this.impostorMirrorPipeline = this.treePipeline(device, drawLayout, shaders, "impostor_vs", "impostor_ps", true, colorFormat,
                depthFormat, 1, false);
            if (!this.leafMirrorPipeline || !this.impostorMirrorPipeline) {
                console.log("Cannot create the trees' mirror pipelines");
                return false;
            }
        }
        this.shadowPipeline = NriTrees.casterPipeline(device, drawLayout, shaders, "tree_shadow_vs", true, shadowFormat);
        this.farShadowPipeline = NriTrees.casterPipeline(device, drawLayout, shaders, "tree_far_shadow_vs", false, shadowFormat);
        if (!this.cullPipeline || !this.finalizePipeline || !this.barkPipeline || !this.leafPipeline || !this.impostorPipeline
            || !this.shadowPipeline || !this.farShadowPipeline) {
            console.log("Cannot create the trees' pipelines");
            return false;
        }

        const q = queuedFrameNum;
        const c = copies;
        const pool = device.createDescriptorPoolWithBuffers((2 + c) * q, (2 * c + 1) * q, (2 + 2 * c) * q, (6 * c + 4) * q, 0,
            (3 + 5 * c) * q, 3 * q, 0);
        this.pool = pool;
        const treeView = treeBuffer.createStructuredView(0);
        const visibleView = visibleBuffer.createStructuredView(0);
        const visibleStorage = visibleBuffer.createStructuredView(1);
        const counterStorage = counterBuffer.createStructuredView(1);
        const argsStorage = argsBuffer.createStructuredView(1);
        const albedoView = impostorAlbedo.createView(NriFormat.RGBA8_UNORM);
        const normalView = impostorNormal.createView(NriFormat.RGBA8_UNORM);
        if (!pool || !treeView || !visibleView || !visibleStorage || !counterStorage || !argsStorage) {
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
            if (!slotBuffer) {
                return false;
            }
            const slotView = slotBuffer.createStructuredView(0);
            const treeGlobals = globalsBuffer.createConstantView(i * TREE_GLOBALS_STRIDE, TREE_GLOBALS_STRIDE);
            const cullSet = pool.allocateDescriptorSet(cullLayout, 0, 0);
            if (!slotView || !treeGlobals || !cullSet) {
                return false;
            }
            cullSet.updateDescriptor(0, 0, treeGlobals);
            cullSet.updateDescriptor(1, 0, treeView);
            cullSet.updateDescriptor(1, 1, slotView);
            cullSet.updateDescriptor(2, 0, protoView);
            cullSet.updateDescriptor(3, 0, visibleStorage);
            cullSet.updateDescriptor(3, 1, counterStorage);
            cullSet.updateDescriptor(3, 2, argsStorage);
            const frame = new TreeFrame(treeGlobals, slotView, slotBuffer, cullSet);
            for (let k = 0; k < copies; k++) {
                const sceneGlobals = globals.createConstantView((i * copies + k) * globalsStride, globalsStride);
                const drawSet = pool.allocateDescriptorSet(drawLayout, 0, 0);
                if (!sceneGlobals || !drawSet) {
                    return false;
                }
                drawSet.updateDescriptor(0, 0, sceneGlobals);
                drawSet.updateDescriptor(1, 0, treeGlobals);
                drawSet.updateDescriptor(2, 0, noiseView);
                drawSet.updateDescriptor(2, 1, slopesView);
                drawSet.updateDescriptor(3, 0, shView);
                drawSet.updateDescriptor(3, 1, treeView);
                drawSet.updateDescriptor(3, 2, slotView);
                drawSet.updateDescriptor(3, 3, visibleView);
                drawSet.updateDescriptor(4, 0, foliageView);
                drawSet.updateDescriptor(4, 1, barkView);
                drawSet.updateDescriptor(4, 2, albedoView);
                drawSet.updateDescriptor(4, 3, normalView);
                drawSet.updateDescriptor(5, 0, protoView);
                drawSet.updateDescriptor(6, 0, wrap);
                drawSet.updateDescriptor(6, 1, clamp);
                // (the scene's Globals view is the frame's own: owned with the shared ones)
                this.views.push(sceneGlobals);
                frame.drawSets.push(drawSet);
            }
            this.frames.push(frame);
        }
        this.views.push(foliageView, barkView, protoView, treeView, visibleView, visibleStorage, counterStorage, argsStorage,
            albedoView, normalView);
        return true;
    }

    // The sun's shadow set (set 1, register space 1: golden_line_shadow.hlsli's b0, t0-t3, s0), as the
    // ground's layout declares it.
    static addShadowRanges(desc: NriPipelineLayoutDesc) {
        desc.addRange(1, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(1, 0, 4, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(1, 0, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
        desc.setRegisterSpace(1, 1);
    }

    private treePipeline(device: NriDevice, layout: NriPipelineLayout, shaders: string, vs: string, ps: string, impostor: boolean,
        colorFormat: NriFormat, depthFormat: NriFormat, samples: int, multiview: boolean): NriPipeline | null {
        const desc = NriPipelineDesc.create();
        let loaded = addSceneShader(desc, NriShaderStage.Vertex, `${shaders}trees_`, vs, "", multiview);
        loaded = loaded && addSceneShader(desc, NriShaderStage.Pixel, `${shaders}trees_`, ps, "", multiview);
        if (impostor) {
            desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 24);
        } else {
            desc.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
            desc.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
            desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 24);
            desc.addVertexAttribute("DATA", NriFormat.RGBA32_SFLOAT, 32);
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 48);
        }
        desc.setColor(colorFormat, NriColorWrite.RGBA);
        desc.setDepth(depthFormat, NriCompareOp.Greater, 1, 0);
        desc.setCullMode(NriCullMode.None);
        desc.setSampleCount(samples);
        // (the leaves and the photographs by alpha to coverage, multisampled: three's)
        desc.setAlphaToCoverage(samples > 1 && ps != "bark_ps" ? 1 : 0);
        const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
        desc.destroy();
        return pipeline;
    }

    // A depth-only pipeline drawing casters into a shadow map (forward depth, cleared to 1; double sided, not
    // clipped at the near and far planes, as Donut's): with the wind data (`swaying`) or positions only.
    private static casterPipeline(device: NriDevice, layout: NriPipelineLayout, shaders: string, vs: string, swaying: boolean,
        shadowFormat: NriFormat): NriPipeline | null {
        const desc = NriPipelineDesc.create();
        const loaded = desc.addShader(NriShaderStage.Vertex, `${shaders}trees_${vs}.bin`, vs) != 0;
        desc.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
        if (swaying) {
            desc.addVertexAttribute("DATA", NriFormat.RGBA32_SFLOAT, 32);
        }
        desc.setDepth(shadowFormat, NriCompareOp.Less, 1, 0);
        desc.setDepthClip(0);
        desc.setCullMode(NriCullMode.None);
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

    // Photographs every near prototype from eight headings (impostor.js) into two RGBA8 targets, reads
    // them back and makes the impostor textures of them (TreeCore.impostorLevels).
    private capture(device: NriDevice, queue: NriQueue, shaders: string, foliageView: NriDescriptor, barkView: NriDescriptor,
        protoView: NriDescriptor, rawVertices: NriBuffer, rawIndices: NriBuffer, parts: NriBuffer, leafTotal: int,
        woodTotal: int): boolean {
        const W: int = VEG_CAPTURE_W;
        const H: int = VEG_CAPTURE_H;
        const wrap = this.wrap;
        const clamp = this.clamp;
        if (!wrap || !clamp) {
            return false;
        }
        // foliage, bark (t6, t7), prototypes (t10), vertices and indices (t11, t12, raw), parts (t13); s0, s1
        const layoutDesc = NriPipelineLayoutDesc.create();
        layoutDesc.addRange(0, 6, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        layoutDesc.addRange(0, 10, 4, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        layoutDesc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
        const layout = device.createPipelineLayoutFromDesc(layoutDesc);
        layoutDesc.destroy();
        if (!layout) {
            return false;
        }
        const pipelines: NriPipeline[] = [];
        for (let k = 0; k < 2; k++) {
            const vs = k == 0 ? "capture_leaf_vs" : "capture_wood_vs";
            const ps = k == 0 ? "capture_leaf_ps" : "capture_wood_ps";
            const desc = NriPipelineDesc.create();
            let loaded = desc.addShader(NriShaderStage.Vertex, `${shaders}trees_${vs}.bin`, vs) != 0;
            loaded = loaded && desc.addShader(NriShaderStage.Pixel, `${shaders}trees_${ps}.bin`, ps) != 0;
            desc.setColor(NriFormat.RGBA8_UNORM, NriColorWrite.RGBA);
            desc.addColor(NriFormat.RGBA8_UNORM, NriColorWrite.RGBA);
            desc.setDepth(NriFormat.D32_SFLOAT, NriCompareOp.Greater, 1, 0);
            desc.setCullMode(NriCullMode.None);
            const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
            desc.destroy();
            if (!pipeline) {
                layout.destroy();
                return false;
            }
            pipelines.push(pipeline);
        }

        const albedoTarget = device.createRenderTargetTexture(queue, W, H, NriFormat.RGBA8_UNORM);
        const normalTarget = device.createRenderTargetTexture(queue, W, H, NriFormat.RGBA8_UNORM);
        const depth = device.createDepthTexture(queue, W, H, NriFormat.D32_SFLOAT);
        const pool = device.createDescriptorPoolWithBuffers(1, 2, 0, 2, 0, 4, 0, 0);
        const alignment = device.getUploadBufferTextureRowAlignment();
        const rowPitch: int = Math.floor((W * 4 + alignment - 1) / alignment) * alignment;
        const albedoReadback = device.createReadbackBuffer(rowPitch * H);
        const normalReadback = device.createReadbackBuffer(rowPitch * H);
        let ok = false;
        if (albedoTarget && normalTarget && depth && pool && albedoReadback && normalReadback) {
            const set = pool.allocateDescriptorSet(layout, 0, 0);
            const albedoAttachment = albedoTarget.createColorAttachmentView(NriFormat.RGBA8_UNORM);
            const normalAttachment = normalTarget.createColorAttachmentView(NriFormat.RGBA8_UNORM);
            const depthAttachment = depth.createDepthAttachmentView(NriFormat.D32_SFLOAT);
            const vertexView = rawVertices.createStructuredView(0);
            const indexView = rawIndices.createStructuredView(0);
            const partView = parts.createStructuredView(0);
            if (set && vertexView && indexView && partView) {
                set.updateDescriptor(0, 0, foliageView);
                set.updateDescriptor(0, 1, barkView);
                set.updateDescriptor(1, 0, protoView);
                set.updateDescriptor(1, 1, vertexView);
                set.updateDescriptor(1, 2, indexView);
                set.updateDescriptor(1, 3, partView);
                set.updateDescriptor(2, 0, wrap);
                set.updateDescriptor(2, 1, clamp);

                const allocator = queue.createCommandAllocator();
                const commandBuffer = allocator.createCommandBuffer();
                commandBuffer.begin();
                commandBuffer.setDescriptorPool(pool);
                commandBuffer.textureBarrier(albedoTarget, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                commandBuffer.textureBarrier(normalTarget, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                commandBuffer.beginRenderingWithTwoColorsAndDepth(albedoAttachment, normalAttachment, depthAttachment);
                commandBuffer.clearColorAttachment(0, 0.0, 0.0, 0.0, 0.0);
                commandBuffer.clearColorAttachment(1, 0.0, 0.0, 0.0, 0.0);
                commandBuffer.clearDepth(0.0);
                commandBuffer.setViewport(0.0, 0.0, W, H);
                commandBuffer.setScissor(0, 0, W, H);
                commandBuffer.setPipelineLayout(layout);
                commandBuffer.setDescriptorSet(0, set);
                commandBuffer.setPipeline(pipelines[0]);
                commandBuffer.draw(leafTotal * VEG_VIEWS, 1, 0, 0);
                commandBuffer.setPipeline(pipelines[1]);
                commandBuffer.draw(woodTotal * VEG_VIEWS, 1, 0, 0);
                commandBuffer.endRendering();
                commandBuffer.textureBarrier(albedoTarget, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                commandBuffer.textureBarrier(normalTarget, NriTextureState.ColorAttachment, NriTextureState.CopySource);
                commandBuffer.readbackTextureToBuffer(albedoReadback, rowPitch, albedoTarget, W, H);
                commandBuffer.readbackTextureToBuffer(normalReadback, rowPitch, normalTarget, W, H);
                commandBuffer.end();
                queue.submitCommandBuffer(commandBuffer);
                device.waitIdle();
                commandBuffer.destroy();
                allocator.destroy();

                const albedoBig = NriTrees.readBytes(albedoReadback, rowPitch, W, H);
                const normalBig = NriTrees.readBytes(normalReadback, rowPitch, W, H);
                if (albedoBig.length > 0 && normalBig.length > 0) {
                    const levels = TreeCore.impostorLevels(albedoBig, normalBig);
                    this.impostorAlbedo = NriTrees.upload(device, queue, levels.albedo);
                    this.impostorNormal = NriTrees.upload(device, queue, levels.normal);
                    ok = true;
                }
            }
            albedoAttachment.destroy();
            normalAttachment.destroy();
            depthAttachment.destroy();
            if (vertexView) {
                vertexView.destroy();
            }
            if (indexView) {
                indexView.destroy();
            }
            if (partView) {
                partView.destroy();
            }
        }
        for (const pipeline of pipelines) {
            pipeline.destroy();
        }
        layout.destroy();
        for (const texture of [albedoTarget, normalTarget, depth]) {
            if (texture) {
                texture.destroy();
            }
        }
        for (const buffer of [albedoReadback, normalReadback]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        if (pool) {
            pool.destroy();
        }
        return ok;
    }

    // An RGBA8 texture read back (rows rowPitch bytes apart) as bytes, RGBA; empty on failure.
    private static readBytes(buffer: NriBuffer, rowPitch: int, width: int, height: int): u8[] {
        const pixels: int[] = [];
        for (let i = 0; i < width * height; i++) {
            pixels.push(0);
        }
        if (buffer.readRGBA8(rowPitch, width, height, NriFormat.RGBA8_UNORM, Ref(pixels[0]), pixels.length) == 0) {
            return [];
        }
        let bytes: u8[] = [];
        for (const p of pixels) {
            bytes.push(<u8>(p & 0xFF));
            bytes.push(<u8>((p >> 8) & 0xFF));
            bytes.push(<u8>((p >> 16) & 0xFF));
            bytes.push(<u8>((p >> 24) & 0xFF));
        }
        return bytes;
    }

    /** The farm the lineside plans its fields round (TreeCore.farmSite). */
    farmSite(): LsFarmSite {
        return this.core.farmSite();
    }

    // Plants chunk `index`'s trees (TreeCore.plant) into its slot of the trees buffer.
    addChunk(index: int, mesh: TerrainMesh) {
        const planted = this.core.plant(index, mesh);
        const treeBuffer = this.treeBuffer;
        if (planted && planted.count > 0 && treeBuffer) {
            treeBuffer.write(planted.slot * VEG_SLOT_CAP * 32, Ref(planted.data[0]), planted.count * 32);
        }
    }

    // addChunk's, with the chunk's trees already worked out (TreeBuilder, a piece at a time).
    addChunkBuilt(index: int, mesh: TerrainMesh, trees: TreeChunk) {
        const planted = this.core.plantBuilt(index, mesh, trees);
        const treeBuffer = this.treeBuffer;
        if (planted && planted.count > 0 && treeBuffer) {
            treeBuffer.write(planted.slot * VEG_SLOT_CAP * 32, Ref(planted.data[0]), planted.count * 32);
        }
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    // TreeCore.keepViewOpen.
    keepViewOpen(rule: int, cut: int, jumped: boolean, eyeX: number, eyeY: number, eyeZ: number, forwardY: number,
        fovDeg: number, originZ: number, camX: number, camZ: number) {
        this.core.keepViewOpen(rule, cut, jumped, eyeX, eyeY, eyeZ, forwardY, fovDeg, originZ, camX, camZ);
    }

    // Sorts the trees into the frame's draw lists (outside a rendering pass). worldToClip is
    // golden_line.hlsl's Globals (by rows, render space); camera in render space; fovY in radians.
    cull(commandBuffer: NriCommandBuffer, frameSlot: int, originZ: number, worldToClip: f32[], cx: number, cy: number, cz: number,
        fovY: number, time: number) {
        const core = this.core;
        const frame = this.frames[frameSlot];
        const globalsBuffer = this.globalsBuffer;
        const counterBuffer = this.counterBuffer;
        const argsBuffer = this.argsBuffer;
        const visibleBuffer = this.visibleBuffer;
        const pool = this.pool;
        const cullLayout = this.cullLayout;
        const cullPipeline = this.cullPipeline;
        const finalizePipeline = this.finalizePipeline;
        if (!globalsBuffer || !counterBuffer || !argsBuffer || !visibleBuffer || !pool || !cullLayout || !cullPipeline
            || !finalizePipeline) {
            return;
        }
        core.prepareCull(originZ, worldToClip, cx, cy, cz, fovY, time);
        frame.slotBuffer.write(0, Ref(core.slotInfo[0]), SLOT_TABLE_SIZE);
        globalsBuffer.write(frameSlot * TREE_GLOBALS_STRIDE, Ref(core.globals[0]), VEG_GLOBAL_FLOATS * 4);

        // the counters zeroed; the visible list and the args written by compute
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.Storage, NriBufferState.CopyDestination);
        commandBuffer.zeroBuffer(counterBuffer);
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.CopyDestination, NriBufferState.Storage);
        commandBuffer.bufferBarrier(argsBuffer, NriBufferState.IndirectArgument, NriBufferState.Storage);
        if (this.culled) {
            commandBuffer.bufferBarrier(visibleBuffer, NriBufferState.VertexShaderResource, NriBufferState.Storage);
        }
        this.culled = true;
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(cullLayout);
        commandBuffer.setComputeDescriptorSet(0, frame.cullSet);
        commandBuffer.setPipeline(cullPipeline);
        commandBuffer.dispatch((VEG_SLOTS * VEG_SLOT_CAP) / 64, 1, 1);
        // (the finalize pass reads the counters the cull wrote)
        commandBuffer.bufferBarrier(counterBuffer, NriBufferState.Storage, NriBufferState.Storage);
        commandBuffer.setPipeline(finalizePipeline);
        commandBuffer.dispatch(Math.floor((VEG_DRAWS + 63) / 64), 1, 1);
        commandBuffer.bufferBarrier(argsBuffer, NriBufferState.Storage, NriBufferState.IndirectArgument);
        commandBuffer.bufferBarrier(visibleBuffer, NriBufferState.Storage, NriBufferState.VertexShaderResource);
    }

    // The frame's trees (inside the scene's rendering pass): bark and leaves near (unless `near` is
    // false: the water's mirror leaves them out), merged cards in the middle distance, impostors beyond.
    // The pass's descriptor pool and layout are left set to this module's.
    // copy: which of the frame's copies of the scene's Globals to draw with.
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, near: boolean) {
        const pool = this.pool;
        const layout = this.drawLayout;
        // (the mirror's own pair when the scene is multisampled; the scene pass's both eyes with multiview)
        const mv = near && this.multiview;
        const bark = mv ? this.barkMvPipeline : this.barkPipeline;
        const leaf = mv ? this.leafMvPipeline : !near && this.leafMirrorPipeline ? this.leafMirrorPipeline : this.leafPipeline;
        const impostor = mv ? this.impostorMvPipeline : !near && this.impostorMirrorPipeline ? this.impostorMirrorPipeline
            : this.impostorPipeline;
        const vertexBuffer = this.vertexBuffer;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !bark || !leaf || !impostor || !vertexBuffer || !indexBuffer) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, this.frames[frameSlot].drawSets[copy]);
        commandBuffer.setDescriptorSet(1, this.shadowSets[frameSlot]);
        commandBuffer.setVertexBuffer(0, vertexBuffer, 0, VEG_VERTEX_FLOATS * 4);
        commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
        if (near) {
            commandBuffer.setPipeline(bark);
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(commandBuffer, p * 4, MODE_BARK);
            }
        }
        commandBuffer.setPipeline(leaf);
        if (near) {
            for (let p = 0; p < PROTO_COUNT; p++) {
                this.drawOne(commandBuffer, p * 4 + 1, MODE_NEAR);
            }
        }
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(commandBuffer, p * 4 + 2, MODE_MID);
            this.drawOne(commandBuffer, p * 4 + 3, MODE_MID);
        }
        commandBuffer.setPipeline(impostor);
        for (let band = 0; band < 3; band++) {
            this.drawOne(commandBuffer, 4 * PROTO_COUNT + band, MODE_MID);
        }
    }

    // The trees that cast into cascade `cascade` (cull's caster lists; inside the cascade's depth-only pass),
    // with the frame's copy `copy` of the scene's Globals (the cascade's camera). The pass's descriptor pool
    // and layout are left set to this module's.
    drawShadows(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, cascade: int) {
        const pool = this.pool;
        const layout = this.drawLayout;
        const pipeline = cascade == 3 ? this.farShadowPipeline : this.shadowPipeline;
        const vertexBuffer = this.vertexBuffer;
        const indexBuffer = this.indexBuffer;
        if (!pool || !layout || !pipeline || !vertexBuffer || !indexBuffer) {
            return;
        }
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        // (not set 1: the casters read no shadows, and the cascade drawn is a depth target now)
        commandBuffer.setDescriptorSet(0, this.frames[frameSlot].drawSets[copy]);
        commandBuffer.setVertexBuffer(0, vertexBuffer, 0, VEG_VERTEX_FLOATS * 4);
        commandBuffer.setIndexBuffer(indexBuffer, 0, NriIndexType.UInt32);
        commandBuffer.setPipeline(pipeline);
        for (let p = 0; p < PROTO_COUNT; p++) {
            this.drawOne(commandBuffer, VEG_D_SHADOW + cascade * PROTO_COUNT + p, MODE_NEAR);
        }
    }

    private drawOne(commandBuffer: NriCommandBuffer, d: int, mode: int) {
        const argsBuffer = this.argsBuffer;
        if (!argsBuffer) {
            return;
        }
        this.core.setPush(d, mode);
        // (TreeDraw is uint4: the ints stored in floats' bits)
        Nri.storeInt32(Ref(this.push[0]), this.core.push[0]);
        Nri.storeInt32(Ref(this.push[1]), this.core.push[1]);
        commandBuffer.setRootConstants(0, Ref(this.push[0]), 16);
        commandBuffer.drawIndexedIndirect(argsBuffer, d * 20, 1, 20, null, 0);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.globalsView.destroy();
            frame.slotView.destroy();
            frame.slotBuffer.destroy();
        }
        for (const view of this.views) {
            view.destroy();
        }
        for (const pipeline of [this.cullPipeline, this.finalizePipeline, this.barkPipeline, this.leafPipeline, this.impostorPipeline,
            this.leafMirrorPipeline, this.impostorMirrorPipeline, this.shadowPipeline, this.farShadowPipeline, this.barkMvPipeline,
            this.leafMvPipeline, this.impostorMvPipeline]) {
            if (pipeline) {
                pipeline.destroy();
            }
        }
        for (const layout of [this.cullLayout, this.drawLayout]) {
            if (layout) {
                layout.destroy();
            }
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (const buffer of [this.vertexBuffer, this.indexBuffer, this.treeBuffer, this.protoBuffer, this.visibleBuffer,
            this.counterBuffer, this.argsBuffer, this.globalsBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        for (const texture of [this.foliage, this.bark, this.impostorAlbedo, this.impostorNormal]) {
            if (texture) {
                texture.destroy();
            }
        }
        for (const sampler of [this.wrap, this.clamp]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
