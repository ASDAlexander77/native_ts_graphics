// The Golden Line's structures on NRI: what golden_line_structures.ts draws with Donut, from the same shaders
// (shaders/golden_line_structures.hlsl) and the same shared core (examples/golden_line/golden_line_structurecore.ts:
// the track, the sleepers, the stones, the lineside pools and wires, the bridges, the tunnels and the towns,
// streamed and packed about the camera). This makes the meshes the core asks for (freeing the dropped ones once
// no queued frame draws them), copies its instance writes in through a queued frame's staging, and replays its
// draw lists: into the scene and the water's mirror, into the sun's cascades, and after the sky the wires and
// the towns' pools of lamp light.
//
// Imported with `import { NriStructures } from "./golden_line_nri_vr_structures";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { World, TerrainMesh } from "../golden_line/golden_line_world";
import { MipLevel } from "../golden_line/golden_line_textures";
import { TN_STRIDE } from "../golden_line/golden_line_tunnel";
import { SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS, SG_FLOATS } from "../golden_line/golden_line_signs";
import { surfaceLayer, surfaceChain, SURF_LAYERS } from "../golden_line/golden_line_surfaces";
import { LsFarmSite } from "../golden_line/golden_line_lineside";
import { SkGround } from "../golden_line/golden_line_structkit";
import {
    StructureCore, ST_BUILT_FLOATS, ST_TRACK_FLOATS, ST_WIRE_CAP, ST_LEAF_FLOATS, ST_BANK_FLOATS, ST_IVY_SIZE, ST_IVY_LEVELS,
    ST_PLAIN_FLOATS, ST_TOWN_SLOTS, ST_GLOBAL_FLOATS, SP_TRACK, SP_TRACK_MIRROR, SP_BUILT, SP_BUILT_MIRROR, SP_TWO, SP_MASONRY,
    SP_MASONRY_MIRROR, SP_MERGED, SP_MERGED_MIRROR, SP_LINING, SP_IVY, SP_TURF, SP_STRAW, SP_SIGN, SP_GLOW, SP_WIRE,
    SP_BUILT_SHADOW, SP_TWO_SHADOW, SP_TRACK_SHADOW, SP_MERGED_SHADOW, SP_LINING_SHADOW, SP_IVY_SHADOW, SP_COUNT,
    SW_INSTANCES, SW_WIRES,
} from "../golden_line/golden_line_structurecore";
import { addSceneShader } from "./golden_line_nri_vr_multiview";

const STRUCTURE_GLOBALS_STRIDE = 256;
const WIRE_SIZE = ST_WIRE_CAP * 32;
const SIGN_SIZE = ST_TOWN_SLOTS * SG_FLOATS * 4;

// The vertex formats (the attributes each pipeline reads).
const VF_BUILT: int = 0;      // position, normal, uv, colour, info
const VF_TRACK: int = 1;      // position, normal, uv, track, side
const VF_POSITION: int = 2;   // position alone (the track into the cascades)
const VF_LINING: int = 3;     // position, normal, uv, line, part
const VF_PLAIN: int = 4;      // position, normal, uv
const VF_LEAF: int = 5;       // position, normal, uv, two extras
const VF_BANK: int = 6;       // position, normal, uv, four extras
const VF_NONE: int = 7;       // no vertices (the wires)

// What a queued frame owns: its StructureGlobals view, wires, signs and staging, and a draw set per copy of the
// scene's Globals.
@final
class StructureFrame {
    drawSets: NriDescriptorSet[] = [];
    // the scene's Globals views (one per copy)
    sceneViews: NriDescriptor[] = [];

    constructor(public globalsView: NriDescriptor, public wireBuffer: NriBuffer, public wireView: NriDescriptor,
        public signBuffer: NriBuffer, public signView: NriDescriptor, public staging: NriBuffer, public shadowSet: NriDescriptorSet) {
    }
}

@final
export class NriStructures {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): a set of the scene's kinds in their multiview form, after the others. */
    multiview = false;
    // where that set starts in pipelines (multiview)
    private mvBase: int = 0;

    private core: StructureCore;
    private device: NriDevice | null = null;
    private queue: NriQueue | null = null;

    private instanceBuffer: NriBuffer | null = null;
    private globalsBuffer: NriBuffer | null = null;
    private textures: NriTexture[] = [];
    private ivy: NriTexture | null = null;
    private glyphs: NriTexture | null = null;
    private linearWrap: NriDescriptor | null = null;
    private anisotropicWrap: NriDescriptor | null = null;

    private pool: NriDescriptorPool | null = null;
    private layout: NriPipelineLayout | null = null;
    // per pipeline kind (SP_*)
    private pipelines: NriPipeline[] = [];

    private frames: StructureFrame[] = [];
    private views: NriDescriptor[] = [];
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];

    // the core's meshes, by id: their buffers (null: none, or freed), vertex size in bytes, frame dropped
    private meshVB: (NriBuffer | null)[] = [];
    private meshIB: (NriBuffer | null)[] = [];
    private meshStride: int[] = [];
    // meshes dropped, waiting for the queued frames that may still draw them
    private retiring: int[] = [];
    private retiredAt: int[] = [];
    private queuedFrameNum: int = 2;

    // the instance pool as the CPU wrote it, and the range written since it was last copied in
    private instances: f32[] = [];
    private dirtyFrom: int = 0;
    private dirtyTo: int = 0;
    // the wires and the signs, rewritten into each queued frame's copies
    private wires: f32[] = [];
    private wiresUsed: int = 0;
    private signs: f32[] = [];
    // the instance pool: in VertexShaderResource between frames
    private instancesPlaced = false;

    constructor(world: Shared<World>) {
        this.core = new StructureCore(world);
    }

    /** How dark the viewer's surroundings are for the eye, 0..1: set by tunnelFactor. */
    get eyeDark(): number {
        return this.core.eyeDark;
    }

    /** The tunnel take's extra exposure (main.js's frame.dazzle): the dark of a mouth stays dark under it. */
    set dazzle(value: number) {
        this.core.dazzle = value;
    }

    /** A stretch of the pole line a camera take leaves out (empty: none). */
    setClearPoles(range: number[]) {
        this.core.setClearPoles(range);
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a copy every
    // globalsStride bytes, `copies` of them to a queued frame: drawn with any one of them), the noise, slopes
    // and sky harmonics views, the sun's shadow constants (one to a queued frame), maps and sampler (set 1),
    // the formats of the HDR target, its depth and the shadow maps; the media folder (with its slash).
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, queuedFrameNum: int,
        noiseView: NriDescriptor, slopesView: NriDescriptor, shView: NriDescriptor, shadowConstants: NriDescriptor[],
        shadowMaps: NriDescriptor[], shadowSampler: NriDescriptor, colorFormat: NriFormat, depthFormat: NriFormat,
        shadowFormat: NriFormat, mediaDir: string): boolean {
        this.device = new NriDevice(device.handle);
        this.queue = new NriQueue(queue.handle);
        this.queuedFrameNum = queuedFrameNum;
        const instanceBytes = this.core.instanceTotal * 64;
        for (let i = 0; i < this.core.instanceTotal * 16; i++) {
            this.instances.push(<f32>0.0);
        }
        for (let i = 0; i < ST_WIRE_CAP * 8; i++) {
            this.wires.push(<f32>0.0);
        }
        for (let i = 0; i < ST_TOWN_SLOTS * SG_FLOATS; i++) {
            this.signs.push(<f32>0.0);
        }
        this.dirtyFrom = instanceBytes;
        this.dirtyTo = 0;

        // the prefabs and the wires' strip
        this.drain(0);
        // the surface layers: albedo then normal, each with its mips
        for (let layer = 0; layer < SURF_LAYERS; layer++) {
            const albedo: u8[] = [];
            const normalBytes: u8[] = [];
            surfaceLayer(layer, albedo, normalBytes);
            const albedoTexture = NriStructures.upload(device, queue, surfaceChain(albedo), NriFormat.RGBA8_UNORM);
            const normalTexture = NriStructures.upload(device, queue, surfaceChain(normalBytes), NriFormat.RGBA8_UNORM);
            if (!albedoTexture || !normalTexture) {
                return false;
            }
            this.textures.push(albedoTexture);
            this.textures.push(normalTexture);
        }
        // (the albedo layers first, then the normal ones, as t3 .. t18 read them)
        const ordered: NriTexture[] = [];
        for (let k = 0; k < 2; k++) {
            for (let layer = 0; layer < SURF_LAYERS; layer++) {
                ordered.push(new NriTexture(this.textures[layer * 2 + k].handle));
            }
        }
        // The portals' ivy (its mips laid out beside the full level: the full level, then the rest stacked to its
        // right) and the name boards' lettering (its mips laid out under the full level), read back and cut apart.
        this.ivy = this.atlasTexture(device, queue, mediaDir + "ivy.png", ST_IVY_SIZE, ST_IVY_SIZE, ST_IVY_LEVELS, true, NriFormat.RGBA8_SRGB);
        this.glyphs = this.atlasTexture(device, queue, mediaDir + "sign_glyphs.png", SG_ATLAS_W, SG_ATLAS_H, SG_ATLAS_LEVELS, false,
            NriFormat.RGBA8_UNORM);
        const ivy = this.ivy;
        const glyphs = this.glyphs;
        this.instanceBuffer = device.createUninitializedStorageBuffer(queue, instanceBytes, 16, NriBufferState.VertexShaderResource);
        this.globalsBuffer = device.createHostBuffer(queuedFrameNum * STRUCTURE_GLOBALS_STRIDE, NriBufferUsage.ConstantBuffer);
        this.linearWrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 1);
        this.anisotropicWrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 16);
        const instanceBuffer = this.instanceBuffer;
        const globalsBuffer = this.globalsBuffer;
        const linearWrap = this.linearWrap;
        const anisotropicWrap = this.anisotropicWrap;
        if (!ivy || !glyphs || !instanceBuffer || !globalsBuffer || !linearWrap || !anisotropicWrap) {
            console.log("Cannot create the structures' textures and buffers (is media/golden_line there?)");
            return false;
        }

        // set 0: Globals (b0), StructureGlobals (b2), the noise and slopes (t0, t1), the harmonics (t2), the
        // surfaces (t3-t18), the instances and wires (t19, t20), the ivy (t21), the signs (t22), the glyphs (t23),
        // linear and anisotropic sampling (s0, s1); set 1 the shadows; the draw's push constants (b1).
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 2, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 0, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 2, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 3, 16, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 19, 2, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 21, 1, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 22, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 23, 1, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 0, 2, NriDescriptorType.Sampler, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(1, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(1, 0, 4, NriDescriptorType.Texture, NriStage.Pixel, NriRangeFlags.None);
        desc.addRange(1, 0, 1, NriDescriptorType.Sampler, NriStage.Pixel, NriRangeFlags.None);
        desc.setRegisterSpace(1, 1);
        desc.addRootConstants(1, 16, NriStage.VertexPixel);
        this.layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        const layout = this.layout;
        if (!layout || !this.createPipelines(device, layout, shaders, colorFormat, depthFormat, shadowFormat)) {
            console.log("Cannot create the structures' pipelines");
            return false;
        }

        const q = queuedFrameNum;
        const c = copies;
        // per frame: a draw set per copy and the shadow set
        const pool = device.createDescriptorPoolWithBuffers((c + 1) * q, (2 * c + 1) * q, (2 * c + 1) * q, (21 * c + 4) * q, 0, 4 * c * q,
            0, 0);
        this.pool = pool;
        if (!pool) {
            return false;
        }
        const surfaceViews: NriDescriptor[] = [];
        for (const texture of ordered) {
            const view = texture.createView(NriFormat.RGBA8_UNORM);
            if (!view) {
                return false;
            }
            surfaceViews.push(view);
        }
        const ivyView = ivy.createView(NriFormat.RGBA8_SRGB);
        const glyphView = glyphs.createView(NriFormat.RGBA8_UNORM);
        const instanceView = instanceBuffer.createStructuredView(0);
        if (!ivyView || !glyphView || !instanceView) {
            return false;
        }
        for (let i = 0; i < q; i++) {
            const wireBuffer = device.createHostBufferWithStride(WIRE_SIZE, NriBufferUsage.StructuredBuffer, 16);
            const signBuffer = device.createHostBufferWithStride(SIGN_SIZE, NriBufferUsage.StructuredBuffer, 16);
            const staging = device.createHostBufferWithStride(instanceBytes, NriBufferUsage.StructuredBuffer, 16);
            if (!wireBuffer || !signBuffer || !staging) {
                return false;
            }
            const wireView = wireBuffer.createStructuredView(0);
            const signView = signBuffer.createStructuredView(0);
            const structureGlobals = globalsBuffer.createConstantView(i * STRUCTURE_GLOBALS_STRIDE, STRUCTURE_GLOBALS_STRIDE);
            const shadowSet = pool.allocateDescriptorSet(layout, 1, 0);
            if (!wireView || !signView || !structureGlobals || !shadowSet) {
                return false;
            }
            shadowSet.updateDescriptor(0, 0, shadowConstants[i]);
            for (let k = 0; k < 4; k++) {
                shadowSet.updateDescriptor(1, k, shadowMaps[k]);
            }
            shadowSet.updateDescriptor(2, 0, shadowSampler);
            const frame = new StructureFrame(structureGlobals, wireBuffer, wireView, signBuffer, signView, staging, shadowSet);
            for (let k = 0; k < copies; k++) {
                const sceneGlobals = globals.createConstantView((i * copies + k) * globalsStride, globalsStride);
                const drawSet = pool.allocateDescriptorSet(layout, 0, 0);
                if (!sceneGlobals || !drawSet) {
                    return false;
                }
                drawSet.updateDescriptor(0, 0, sceneGlobals);
                drawSet.updateDescriptor(1, 0, frame.globalsView);
                drawSet.updateDescriptor(2, 0, noiseView);
                drawSet.updateDescriptor(2, 1, slopesView);
                drawSet.updateDescriptor(3, 0, shView);
                for (let t = 0; t < 16; t++) {
                    drawSet.updateDescriptor(4, t, surfaceViews[t]);
                }
                drawSet.updateDescriptor(5, 0, instanceView);
                drawSet.updateDescriptor(5, 1, frame.wireView);
                drawSet.updateDescriptor(6, 0, ivyView);
                drawSet.updateDescriptor(7, 0, frame.signView);
                drawSet.updateDescriptor(8, 0, glyphView);
                drawSet.updateDescriptor(9, 0, linearWrap);
                drawSet.updateDescriptor(9, 1, anisotropicWrap);
                frame.sceneViews.push(sceneGlobals);
                frame.drawSets.push(drawSet);
            }
            this.frames.push(frame);
        }
        for (const view of surfaceViews) {
            this.views.push(new NriDescriptor(view.handle));
        }
        this.views.push(ivyView, glyphView, instanceView);
        this.textures = ordered;
        return true;
    }

    // A texture of every level given (RGBA8), uploaded in `format`.
    private static upload(device: NriDevice, queue: NriQueue, levels: MipLevel[], format: NriFormat): NriTexture | null {
        const desc = NriTextureLevels.create(levels[0].width, levels[0].height, levels.length, format);
        for (let level = 0; level < levels.length; level++) {
            const lv = levels[level];
            desc.setTextureLevel(level, <Opaque>Ref(lv.data[0]), lv.width * 4);
        }
        const texture = device.createTextureFromLevels(queue, desc);
        desc.destroy();
        return texture;
    }

    // An image laid out as an atlas of its mips (the full level width x height at the top left; the rest stacked
    // to its right when `beside`, else in a row under it) as a texture of `levels` levels in `format`.
    private atlasTexture(device: NriDevice, queue: NriQueue, path: string, width: int, height: int, levels: int, beside: boolean,
        format: NriFormat): NriTexture | null {
        const image = device.loadImageTexture(queue, path, 0);
        if (!image) {
            return null;
        }
        const w = image.getWidth();
        const h = image.getHeight();
        const pixels = NriStructures.readBack(device, queue, image, w, h);
        image.destroy();
        if (pixels.length == 0) {
            return null;
        }
        const chain: MipLevel[] = [];
        let x = beside ? width : 0;
        let y = beside ? 0 : height;
        for (let level = 0; level < levels; level++) {
            const lw: int = Math.max(1, width >> level);
            const lh: int = Math.max(1, height >> level);
            const ox = level == 0 ? 0 : x;
            const oy = level == 0 ? 0 : y;
            const data: u8[] = [];
            for (let row = 0; row < lh; row++) {
                for (let col = 0; col < lw; col++) {
                    const p = pixels[(oy + row) * w + ox + col];
                    data.push(<u8>(p & 0xFF));
                    data.push(<u8>((p >> 8) & 0xFF));
                    data.push(<u8>((p >> 16) & 0xFF));
                    data.push(<u8>((p >> 24) & 0xFF));
                }
            }
            chain.push(new MipLevel(data, lw, lh));
            if (level > 0) {
                if (beside) {
                    y += lh;
                } else {
                    x += lw;
                }
            }
        }
        return NriStructures.upload(device, queue, chain, format);
    }

    // A texture (RGBA8, in ShaderResource) read back: its pixels, RGBA packed into ints; empty on failure.
    private static readBack(device: NriDevice, queue: NriQueue, texture: NriTexture, width: int, height: int): int[] {
        const alignment = device.getUploadBufferTextureRowAlignment();
        const rowPitch: int = Math.floor((width * 4 + alignment - 1) / alignment) * alignment;
        const readback = device.createReadbackBuffer(rowPitch * height);
        if (!readback) {
            return [];
        }
        const allocator = queue.createCommandAllocator();
        const commandBuffer = allocator.createCommandBuffer();
        commandBuffer.begin();
        commandBuffer.textureBarrier(texture, NriTextureState.ShaderResource, NriTextureState.CopySource);
        commandBuffer.readbackTextureToBuffer(readback, rowPitch, texture, width, height);
        commandBuffer.end();
        queue.submitCommandBuffer(commandBuffer);
        device.waitIdle();
        commandBuffer.destroy();
        allocator.destroy();
        const pixels: int[] = [];
        for (let i = 0; i < width * height; i++) {
            pixels.push(0);
        }
        const ok = readback.readRGBA8(rowPitch, width, height, NriFormat.RGBA8_UNORM, Ref(pixels[0]), pixels.length) != 0;
        readback.destroy();
        return ok ? pixels : [];
    }

    // The pipelines of every kind (SP_*), as golden_line_structures.ts makes them for Donut: reversed depth in
    // the scene (not clipped at the near and far planes, as Donut's), forward depth into the cascades. A
    // multisampled scene gets a second set after them for the water's mirror image, single sampled as three's
    // reflector: at SP_COUNT + kind, the kinds before the shadows'.
    private createPipelines(device: NriDevice, layout: NriPipelineLayout, shaders: string, colorFormat: NriFormat, depthFormat: NriFormat,
        shadowFormat: NriFormat): boolean {
        const s = shaders + "structures_";
        const base = this.sampleCount > 1 ? SP_COUNT + SP_BUILT_SHADOW : SP_COUNT;
        this.mvBase = base;
        const total = this.multiview ? base + SP_BUILT_SHADOW : base;
        // kind: vs, ps ("" none), vertex format, cull, counter-clockwise front, depth write, bias (constant, slope), blend
        for (let index = 0; index < total; index++) {
            const mv = index >= base;
            const kind = mv ? index - base : index < SP_COUNT ? index : index - SP_COUNT;
            const samples = mv || index < SP_COUNT ? this.sampleCount : 1;
            let vs = "built_vs";
            let ps = "built_ps";
            let vf = VF_BUILT;
            let cull = NriCullMode.Back;
            let ccw = 1;
            let write = 1;
            let biasConstant = 0.0;
            let biasSlope = 0.0;
            let blend = 0;
            let shadow = kind >= SP_BUILT_SHADOW;
            if (kind == SP_TRACK || kind == SP_TRACK_MIRROR) {
                vs = "track_vs";
                ps = "track_ps";
                vf = VF_TRACK;
                ccw = kind == SP_TRACK ? 1 : 0;
            } else if (kind == SP_BUILT || kind == SP_BUILT_MIRROR) {
                ccw = kind == SP_BUILT ? 1 : 0;
            } else if (kind == SP_TWO) {
                cull = NriCullMode.None;
            } else if (kind == SP_MASONRY || kind == SP_MASONRY_MIRROR) {
                vs = "merged_vs";
                ps = "masonry_ps";
                ccw = kind == SP_MASONRY ? 1 : 0;
            } else if (kind == SP_MERGED || kind == SP_MERGED_MIRROR) {
                vs = "merged_vs";
                ccw = kind == SP_MERGED ? 1 : 0;
            } else if (kind == SP_LINING) {
                vs = "lining_vs";
                ps = "lining_ps";
                vf = VF_LINING;
            } else if (kind == SP_IVY) {
                vs = "leaf_vs";
                ps = "ivy_ps";
                vf = VF_LEAF;
                cull = NriCullMode.None;
            } else if (kind == SP_TURF) {
                vs = "leaf_vs";
                ps = "turf_ps";
                vf = VF_LEAF;
                biasConstant = 2.0;
                biasSlope = 1.0;
            } else if (kind == SP_STRAW) {
                vs = "bank_vs";
                ps = "strawbank_ps";
                vf = VF_BANK;
                cull = NriCullMode.None;
            } else if (kind == SP_SIGN) {
                vs = "plain_vs";
                ps = "sign_ps";
                vf = VF_PLAIN;
                cull = NriCullMode.None;
            } else if (kind == SP_GLOW) {
                vs = "plain_vs";
                ps = "glow_ps";
                vf = VF_PLAIN;
                cull = NriCullMode.None;
                write = 0;
                biasConstant = 4.0;
                biasSlope = 2.0;
                blend = 1;
            } else if (kind == SP_WIRE) {
                vs = "wire_vs";
                ps = "wire_ps";
                vf = VF_NONE;
                cull = NriCullMode.None;
                write = 0;
                blend = 2;
            } else if (kind == SP_BUILT_SHADOW) {
                ps = "";
                cull = NriCullMode.Front;
            } else if (kind == SP_TWO_SHADOW) {
                ps = "";
                cull = NriCullMode.None;
            } else if (kind == SP_TRACK_SHADOW) {
                vs = "track_shadow_vs";
                ps = "";
                vf = VF_POSITION;
                cull = NriCullMode.Front;
            } else if (kind == SP_MERGED_SHADOW) {
                vs = "merged_vs";
                ps = "";
                cull = NriCullMode.Front;
            } else if (kind == SP_LINING_SHADOW) {
                vs = "lining_vs";
                ps = "";
                vf = VF_LINING;
                cull = NriCullMode.None;
            } else if (kind == SP_IVY_SHADOW) {
                vs = "leaf_vs";
                ps = "ivy_shadow_ps";
                vf = VF_LEAF;
                cull = NriCullMode.None;
            }
            const desc = NriPipelineDesc.create();
            let loaded = addSceneShader(desc, NriShaderStage.Vertex, s, vs, "", mv);
            if (kind == SP_WIRE) {
                // (multisampled: opaque, its coverage the share of the samples)
                loaded = loaded && addSceneShader(desc, NriShaderStage.Pixel, s, ps, samples > 1 ? "WIRE_COVERAGE=1" : "WIRE_COVERAGE=0", mv);
            } else if (ps != "") {
                loaded = loaded && addSceneShader(desc, NriShaderStage.Pixel, s, ps, "", mv);
            }
            NriStructures.addAttributes(desc, vf);
            if (shadow) {
                desc.setDepth(shadowFormat, NriCompareOp.Less, 1, 0);
            } else {
                desc.setColor(colorFormat, NriColorWrite.RGBA);
                desc.setSampleCount(samples);
                if (samples > 1 && (kind == SP_WIRE || kind == SP_IVY)) {
                    // (the ivy and the wires by alpha to coverage: three's)
                    desc.setAlphaToCoverage(1);
                    blend = 0;
                }
                if (blend == 1) {
                    desc.setBlend(NriBlendFactor.One, NriBlendFactor.One, NriBlendOp.Add, NriBlendFactor.Zero, NriBlendFactor.One, NriBlendOp.Add);
                } else if (blend == 2) {
                    desc.setBlend(NriBlendFactor.One, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One,
                        NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add);
                }
                desc.setDepth(depthFormat, NriCompareOp.Greater, write, 0);
                if (biasConstant != 0.0 || biasSlope != 0.0) {
                    desc.setDepthBias(biasConstant, 0.0, biasSlope);
                }
            }
            desc.setDepthClip(0);
            desc.setCullMode(cull);
            desc.setFrontCounterClockwise(ccw);
            const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
            desc.destroy();
            if (!pipeline) {
                console.log(`Cannot create the structures' pipeline ${kind} (${vs}, ${ps})`);
                return false;
            }
            this.pipelines.push(pipeline);
        }
        return true;
    }

    private static addAttributes(desc: NriPipelineDesc, vf: int) {
        if (vf == VF_NONE) {
            return;
        }
        desc.addVertexAttribute("POSITION", NriFormat.RGB32_SFLOAT, 0);
        if (vf == VF_POSITION) {
            return;
        }
        desc.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
        desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 24);
        if (vf == VF_BUILT) {
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 32);
            desc.addVertexAttribute("INFO", NriFormat.RGBA32_SFLOAT, 44);
        } else if (vf == VF_TRACK) {
            desc.addVertexAttribute("TRACK", NriFormat.RGBA32_SFLOAT, 32);
            desc.addVertexAttribute("SIDE", NriFormat.RG32_SFLOAT, 48);
        } else if (vf == VF_LINING) {
            desc.addVertexAttribute("LINE", NriFormat.RGBA32_SFLOAT, 32);
            desc.addVertexAttribute("PART", NriFormat.R32_SFLOAT, 48);
        } else if (vf == VF_LEAF) {
            desc.addVertexAttribute("EXTRA", NriFormat.RG32_SFLOAT, 32);
        } else if (vf == VF_BANK) {
            desc.addVertexAttribute("EXTRA", NriFormat.RGBA32_SFLOAT, 32);
        }
    }

    // ---------------------------------------------------------------- the core's queues

    // Makes the meshes the core asks for, retires the ones it dropped (freed once frameIndex has moved on by the
    // queued frames) and applies its writes to the CPU copies.
    private drain(frameIndex: int): void {
        const device = this.device;
        const queue = this.queue;
        if (!device || !queue) {
            return;
        }
        for (const m of this.core.takeMeshes()) {
            while (this.meshVB.length <= m.id) {
                this.meshVB.push(null);
                this.meshIB.push(null);
                this.meshStride.push(0);
            }
            if (m.vertices.length > 0) {
                this.meshVB[m.id] = device.createUploadedBuffer(queue, Ref(m.vertices[0]), m.vertices.length * 4, NriBufferUsage.VertexBuffer);
            }
            this.meshIB[m.id] = device.createUploadedBufferFromInts(queue, Ref(m.indices[0]), m.indices.length * 4, NriBufferUsage.IndexBuffer);
            this.meshStride[m.id] = m.floats * 4;
        }
        for (const id of this.core.takeFreed()) {
            this.retiring.push(id);
            this.retiredAt.push(frameIndex);
        }
        // (the meshes dropped queuedFrameNum frames ago: no queued frame draws them now)
        let kept = 0;
        for (let k = 0; k < this.retiring.length; k++) {
            const id = this.retiring[k];
            if (frameIndex - this.retiredAt[k] >= this.queuedFrameNum) {
                const vb = this.meshVB[id];
                const ib = this.meshIB[id];
                if (vb) {
                    vb.destroy();
                }
                if (ib) {
                    ib.destroy();
                }
                this.meshVB[id] = null;
                this.meshIB[id] = null;
            } else {
                this.retiring[kept] = id;
                this.retiredAt[kept] = this.retiredAt[k];
                kept++;
            }
        }
        while (this.retiring.length > kept) {
            this.retiring.pop();
            this.retiredAt.pop();
        }
        for (const w of this.core.takeWrites()) {
            const first: int = w.offset / 4;
            if (w.target == SW_INSTANCES) {
                for (let i = 0; i < w.data.length; i++) {
                    this.instances[first + i] = w.data[i];
                }
                this.dirtyFrom = Math.min(this.dirtyFrom, w.offset);
                this.dirtyTo = Math.max(this.dirtyTo, w.offset + w.data.length * 4);
            } else if (w.target == SW_WIRES) {
                for (let i = 0; i < w.data.length; i++) {
                    this.wires[first + i] = w.data[i];
                }
                this.wiresUsed = Math.max(this.wiresUsed, w.data.length);
            } else {
                for (let i = 0; i < w.data.length; i++) {
                    this.signs[first + i] = w.data[i];
                }
            }
        }
    }

    // ---------------------------------------------------------------- streaming

    /** Build a streamed chunk's track, sleepers and lineside plan (index.js's addChunk). */
    addChunk(index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite) {
        this.core.addChunk(index, shared, farm);
    }

    /** addChunk's, with the chunk's ground (skBuildGround) already worked out. */
    addChunkGround(index: int, shared: Shared<TerrainMesh>, farm: LsFarmSite, ground: SkGround) {
        this.core.addChunkGround(index, shared, farm, ground);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    /**
     * Where the director is about to send the train (true z; NaN: nowhere), whose structures are built ahead
     * too, and when the frame's time for a build step runs out (Date.now()'s; NaN: never): StructureCore's.
     */
    setElsewhere(z: number, deadline: number): void {
        this.core.elsewhereZ = z;
        this.core.streamDeadline = deadline;
    }

    /** How far a camera (true world position) is inside a bore, 0..1 (StructureCore.tunnelFactor). */
    tunnelFactor(camX: number, camY: number, camZ: number): number {
        return this.core.tunnelFactor(camX, camY, camZ);
    }

    /**
     * The frame's work (outside a rendering pass): the engine's lights (its cab, its headlamp, true world) and
     * the lamps (StructureCore.setEngine),
     * the tunnel state, the segments streamed in, the stones and the lineside pools re-packed; their meshes
     * made, the instance pool's changes copied in through this frame's staging, the frame's StructureGlobals,
     * wires and signs written. Camera in true world coordinates; forwardZ: the sign of its view along +z.
     */
    update(commandBuffer: NriCommandBuffer, frameIndex: int, frameSlot: int, originZ: number, camX: number, camY: number, camZ: number,
        forwardZ: number, cab: number[], head: number[], locoZ: number, lamps: number, interior: boolean, all: boolean) {
        const core = this.core;
        const instanceBuffer = this.instanceBuffer;
        const globalsBuffer = this.globalsBuffer;
        if (!instanceBuffer || !globalsBuffer) {
            return;
        }
        // (its engine lights the bore it runs through: index.js's LOCO_ANCHORS)
        core.setEngine(cab, head, locoZ, lamps);
        core.update(originZ, camX, camY, camZ, forwardZ, interior, all);
        this.drain(frameIndex);
        const frame = this.frames[frameSlot];
        globalsBuffer.write(frameSlot * STRUCTURE_GLOBALS_STRIDE, Ref(core.globals[0]), ST_GLOBAL_FLOATS * 4);
        if (this.wiresUsed > 0) {
            frame.wireBuffer.write(0, Ref(this.wires[0]), this.wiresUsed * 4);
        }
        frame.signBuffer.write(0, Ref(this.signs[0]), SIGN_SIZE);
        // the instance pool's changes since the last copy (queue order puts it after the frames that read it)
        if (this.dirtyTo > this.dirtyFrom) {
            const from = this.dirtyFrom;
            const size = this.dirtyTo - from;
            frame.staging.write(from, Ref(this.instances[from / 4]), size);
            commandBuffer.bufferBarrier(instanceBuffer, NriBufferState.VertexShaderResource, NriBufferState.CopyDestination);
            commandBuffer.copyBufferRegion(instanceBuffer, from, frame.staging, from, size);
            commandBuffer.bufferBarrier(instanceBuffer, NriBufferState.CopyDestination, NriBufferState.VertexShaderResource);
            this.dirtyFrom = this.core.instanceTotal * 64;
            this.dirtyTo = 0;
        }
    }

    // ---------------------------------------------------------------- drawing

    // Replays the core's list with the frame's copy `copy` of the scene's Globals (the shadow set too, except
    // into the cascades; mirror: into the water's mirror image). The pass's descriptor pool and layout are left
    // set to this module's.
    private replay(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, mirror: boolean, scenePass: boolean): void {
        // (the mirror's own set, when the scene is multisampled)
        const mirrorSet = mirror && this.sampleCount > 1;
        const list = this.core.list;
        const pool = this.pool;
        const layout = this.layout;
        if (!pool || !layout || list.length == 0) {
            return;
        }
        const frame = this.frames[frameSlot];
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setPipelineLayout(layout);
        commandBuffer.setDescriptorSet(0, frame.drawSets[copy]);
        if (list.pipelines[0] < SP_BUILT_SHADOW) {
            commandBuffer.setDescriptorSet(1, frame.shadowSet);
        }
        let current = -1;
        for (let d = 0; d < list.length; d++) {
            const kind = list.pipelines[d];
            const mesh = list.meshes[d];
            const ib = this.meshIB[mesh];
            if (!ib) {
                continue;
            }
            if (kind != current) {
                // (the scene pass's both eyes with multiview: scenePass, the frame's own pass, not the mirror's or a cascade's)
                commandBuffer.setPipeline(this.pipelines[mirrorSet && kind < SP_BUILT_SHADOW ? SP_COUNT + kind
                    : scenePass && this.multiview && kind < SP_BUILT_SHADOW ? this.mvBase + kind : kind]);
                current = kind;
            }
            const vb = this.meshVB[mesh];
            if (vb) {
                commandBuffer.setVertexBuffer(0, vb, 0, this.meshStride[mesh]);
            }
            commandBuffer.setIndexBuffer(ib, 0, NriIndexType.UInt32);
            for (let k = 0; k < 4; k++) {
                this.push[k] = list.push[d * 4 + k];
            }
            commandBuffer.setRootConstants(0, Ref(this.push[0]), 16);
            commandBuffer.drawIndexed(list.indexCounts[d], list.instances[d], 0, 0, 0);
        }
    }

    /** The track, the sleepers, the bridges, the towns, the tunnels, the stones and the lineside items (opaque). */
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, mirror: boolean, originZ: number) {
        this.core.drawMain(mirror, originZ);
        this.replay(commandBuffer, frameSlot, copy, mirror, !mirror);
    }

    /** What casts into a sun cascade (depth only), with the cascade's copy of the Globals. */
    drawShadows(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, originZ: number) {
        this.core.drawShadows(originZ);
        this.replay(commandBuffer, frameSlot, copy, false, false);
    }

    /** The pools of lamp light the towns' lamps throw after dark (additive, after the sky). */
    drawGlow(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, originZ: number) {
        this.core.drawGlow(originZ);
        this.replay(commandBuffer, frameSlot, copy, false, true);
    }

    /** The telegraph wires, blended after the sky. mirror: into the water's mirror image. */
    drawWires(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, originZ: number, mirror: boolean) {
        this.core.drawWires(originZ);
        this.replay(commandBuffer, frameSlot, copy, mirror, !mirror);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.globalsView.destroy();
            frame.wireView.destroy();
            frame.wireBuffer.destroy();
            frame.signView.destroy();
            frame.signBuffer.destroy();
            frame.staging.destroy();
            for (const view of frame.sceneViews) {
                view.destroy();
            }
        }
        for (const view of this.views) {
            view.destroy();
        }
        for (const pipeline of this.pipelines) {
            pipeline.destroy();
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (let id = 0; id < this.meshIB.length; id++) {
            const vb = this.meshVB[id];
            const ib = this.meshIB[id];
            if (vb) {
                vb.destroy();
            }
            if (ib) {
                ib.destroy();
            }
        }
        for (const buffer of [this.instanceBuffer, this.globalsBuffer]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        for (const texture of this.textures) {
            texture.destroy();
        }
        for (const texture of [this.ivy, this.glyphs]) {
            if (texture) {
                texture.destroy();
            }
        }
        for (const sampler of [this.linearWrap, this.anisotropicWrap]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
