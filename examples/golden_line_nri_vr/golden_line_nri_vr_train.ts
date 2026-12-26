// The Golden Line's train on NRI: what golden_line_train.ts draws with Donut, from the same shaders
// (shaders/golden_line_train.hlsl outside, golden_line_interior.hlsl inside) and the same shared core
// (examples/golden_line/golden_line_traincore.ts: the vehicles placed on the line, their meshes, the wheels, rods,
// lamps and fire, the contact shadow and the draw lists). This makes the buffers and textures, copies the core's
// objects and contact rows into a queued frame's own buffers, and replays its draw lists: into the scene and the
// water's mirror, into the sun's cascades, and after the sky its halos, the window light and the saloon's glass.
//
// Imported with `import { NriTrain } from "./golden_line_nri_vr_train";` (from examples/golden_line_nri_vr/).

/// <reference path="../../core/nri/nri_interop.d.ts" />
import {
    Nri, NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineDesc,
    NriPipelineLayout, NriPipelineLayoutDesc, NriQueue, NriTexture, NriTextureLevels,
} from "../../core/nri";
import { loadImageWithMipChain } from "../../core/nri_mip_chain";
import { DonutBlit } from "../../core/nri_donut_blit";
import { World, TerrainMesh } from "../golden_line/golden_line_world";
import {
    TrainCore, TRN_PAINT_FLOATS, TRN_LAMP_FLOATS, TRN_GLASS_FLOATS, TRN_CAB_FLOATS, TRN_SALOON_FLOATS, TRN_CONTACT_TEXELS,
    TRN_OBJ_FLOATS, TM_PAINT, TM_LAMP, TM_GLASS, TM_CAB, TM_SALOON, TM_COUNT, TP_CAB, TP_CAB_MIRROR, TP_PAINT, TP_PAINT_MIRROR,
    TP_SALOON, TP_SALOON_TWO, TP_GLASS, TP_LENS, TP_CONTACT, TP_CLEAR, TP_CRYSTAL, TP_HALO, TP_SPILL, TP_CAB_SHADOW,
    TP_PAINT_SHADOW, TP_PROXY_SHADOW, TP_COUNT,
} from "../golden_line/golden_line_traincore";
import { addSceneShader } from "./golden_line_nri_vr_multiview";

// The vertex formats (the attributes each pipeline reads).
const VF_NONE: int = 0;       // no vertices (the contact ribbon, halos, window light)
const VF_PAINT: int = 1;      // position, normal, colour, surf, panel, uv
const VF_LAMP: int = 2;       // position, normal, colour
const VF_GLASS: int = 3;      // position, normal, window
const VF_CAB: int = 4;        // position, normal, colour, surf, uv
const VF_SALOON: int = 5;     // position, normal, colour, bake, uv, sr
const VF_CLEAR: int = 6;      // position, normal (of the glass's vertices)

// The media the train reads: the lettering, the saloon's wood, marquetry, carpet and prints.
const TRAIN_MEDIA: string[] = ["train_decals.png", "train_wood.jpg", "train_inlay.jpg", "train_carpet.jpg", "train_art.png"];

// What a queued frame owns: its objects and contact rows, and a draw set per copy of the scene's Globals.
@final
class TrainFrame {
    drawSets: NriDescriptorSet[] = [];
    sceneViews: NriDescriptor[] = [];

    constructor(public objectBuffer: NriBuffer, public objectView: NriDescriptor, public rowBuffer: NriBuffer,
        public rowView: NriDescriptor, public shadowSet: NriDescriptorSet) {
    }
}

@final
export class NriTrain {
    /** The scene's samples per pixel (before init): the pipelines that draw into it, multisampled. */
    sampleCount: int = 1;
    /** Both eyes in one pass (before init): a set of the scene's kinds in their multiview form, after the others. */
    multiview = false;
    // where that set starts in pipelines (multiview)
    private mvBase: int = 0;

    private core: TrainCore;
    private vertexBuffers: NriBuffer[] = [];
    private indexBuffers: NriBuffer[] = [];
    private strides: int[] = [];
    private textures: NriTexture[] = [];
    private views: NriDescriptor[] = [];
    private wrap: NriDescriptor | null = null;
    private clamp: NriDescriptor | null = null;
    private pool: NriDescriptorPool | null = null;
    private layout: NriPipelineLayout | null = null;
    // per pipeline kind (TP_*)
    private pipelines: NriPipeline[] = [];
    private frames: TrainFrame[] = [];
    // the draw's push constants (golden_line_train.hlsli's TrainDraw: object, mode), as uints
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];

    // (the meshes built here: in init, rebuilding the core's fields would end the caller's borrows of its own)
    constructor(world: Shared<World>) {
        this.core = new TrainCore(world);
        this.core.build();
    }

    /** The train's length, front buffer to tail (metres). */
    get length(): number {
        return this.core.length;
    }

    // Everything: shaders (shaders/golden_line/<folder>/golden_line_), the scene's Globals (a copy every
    // globalsStride bytes, `copies` of them to a queued frame), the noise and sky harmonics views, the sun's
    // shadow constants (one to a queued frame), maps and sampler (set 1), the formats of the HDR target, its
    // depth and the shadow maps; the media folder (with its slash).
    init(device: NriDevice, queue: NriQueue, shaders: string, globals: NriBuffer, globalsStride: int, copies: int, queuedFrameNum: int,
        noiseView: NriDescriptor, shView: NriDescriptor, shadowConstants: NriDescriptor[], shadowMaps: NriDescriptor[],
        shadowSampler: NriDescriptor, colorFormat: NriFormat, depthFormat: NriFormat, shadowFormat: NriFormat, mediaDir: string): boolean {
        const core = this.core;
        // the meshes (TM_*)
        for (let m = 0; m < TM_COUNT; m++) {
            let vb: NriBuffer | null = null;
            let ib: NriBuffer | null = null;
            if (m == TM_PAINT) {
                vb = device.createUploadedBuffer(queue, Ref(core.paintGeo.vertices[0]), core.paintGeo.vertices.length * 4, NriBufferUsage.VertexBuffer);
                ib = device.createUploadedBufferFromInts(queue, Ref(core.paintGeo.indices[0]), core.paintGeo.indices.length * 4, NriBufferUsage.IndexBuffer);
                this.strides.push(TRN_PAINT_FLOATS * 4);
            } else if (m == TM_LAMP) {
                vb = device.createUploadedBuffer(queue, Ref(core.lampGeo.vertices[0]), core.lampGeo.vertices.length * 4, NriBufferUsage.VertexBuffer);
                ib = device.createUploadedBufferFromInts(queue, Ref(core.lampGeo.indices[0]), core.lampGeo.indices.length * 4, NriBufferUsage.IndexBuffer);
                this.strides.push(TRN_LAMP_FLOATS * 4);
            } else if (m == TM_GLASS) {
                vb = device.createUploadedBuffer(queue, Ref(core.glassGeo.vertices[0]), core.glassGeo.vertices.length * 4, NriBufferUsage.VertexBuffer);
                ib = device.createUploadedBufferFromInts(queue, Ref(core.glassGeo.indices[0]), core.glassGeo.indices.length * 4, NriBufferUsage.IndexBuffer);
                this.strides.push(TRN_GLASS_FLOATS * 4);
            } else if (m == TM_CAB) {
                vb = device.createUploadedBuffer(queue, Ref(core.cabGeo.vertices[0]), core.cabGeo.vertices.length * 4, NriBufferUsage.VertexBuffer);
                ib = device.createUploadedBufferFromInts(queue, Ref(core.cabGeo.indices[0]), core.cabGeo.indices.length * 4, NriBufferUsage.IndexBuffer);
                this.strides.push(TRN_CAB_FLOATS * 4);
            } else {
                vb = device.createUploadedBuffer(queue, Ref(core.saloonVertices[0]), core.saloonVertices.length * 4, NriBufferUsage.VertexBuffer);
                ib = device.createUploadedBufferFromInts(queue, Ref(core.saloonIndices[0]), core.saloonIndices.length * 4, NriBufferUsage.IndexBuffer);
                this.strides.push(TRN_SALOON_FLOATS * 4);
            }
            if (!vb || !ib) {
                console.log("Cannot create the train's meshes");
                return false;
            }
            this.vertexBuffers.push(vb);
            this.indexBuffers.push(ib);
        }
        // the contact shadow's profile, then the media: as Donut's TextureCache loads them (sRGB, the mip chain
        // blitted level by level with Donut's blit)
        const contactLevels = NriTextureLevels.create(TRN_CONTACT_TEXELS, 1, 1, NriFormat.RGBA8_UNORM);
        contactLevels.setTextureLevel(0, <Opaque>Ref(core.profile[0]), TRN_CONTACT_TEXELS * 4);
        const contact = device.createTextureFromLevels(queue, contactLevels);
        contactLevels.destroy();
        if (!contact) {
            return false;
        }
        const contactView = contact.createView(NriFormat.RGBA8_UNORM);
        this.textures.push(contact);
        const mediaViews: NriDescriptor[] = [];
        for (const name of TRAIN_MEDIA) {
            const texture = loadImageWithMipChain(device, queue, mediaDir + name, true);
            if (!texture) {
                console.log(`Cannot load ${mediaDir}${name}`);
                return false;
            }
            const view = texture.createView(NriFormat.RGBA8_SRGB);
            this.textures.push(texture);
            if (!view) {
                return false;
            }
            mediaViews.push(view);
        }
        // (shaders/golden_line/<folder>/golden_line_: Donut's blit is shaders/framework/<folder>)
        const folder = shaders.indexOf("/dxil/") >= 0 ? "dxil" : shaders.indexOf("/dxbc/") >= 0 ? "dxbc" : "spirv";
        if (!this.blitMips(device, queue, folder)) {
            return false;
        }
        this.wrap = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.Repeat, 4);
        this.clamp = device.createSamplerWithMipFilter(NriFilter.Linear, NriFilter.Linear, NriAddressMode.ClampToEdge, 4);
        const wrap = this.wrap;
        const clamp = this.clamp;
        if (!contactView || !wrap || !clamp) {
            return false;
        }

        // set 0: Globals (b0), the noise (t0), the harmonics and objects (t2, t3), the lettering and contact
        // profile (t4, t5), the contact rows (t6), the saloon's textures (t7-t10), wrap and clamp sampling (s0,
        // s1); set 1 the shadows; the draw's push constants (b1).
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 2, 2, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 4, 2, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 6, 1, NriDescriptorType.StructuredBuffer, NriStage.AllGraphics, NriRangeFlags.None);
        desc.addRange(0, 7, 4, NriDescriptorType.Texture, NriStage.AllGraphics, NriRangeFlags.None);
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
            console.log("Cannot create the train's pipelines");
            return false;
        }

        const q = queuedFrameNum;
        const c = copies;
        // per frame: a draw set per copy and the shadow set
        const pool = device.createDescriptorPoolWithBuffers((c + 1) * q, (2 * c + 1) * q, (c + 1) * q, (7 * c + 4) * q, 0, 3 * c * q,
            0, 0);
        this.pool = pool;
        if (!pool) {
            return false;
        }
        const objectSize = core.objectCount * TRN_OBJ_FLOATS * 4;
        const rowSize = core.contactRows * 8 * 4;
        for (let i = 0; i < q; i++) {
            const objectBuffer = device.createHostBufferWithStride(objectSize, NriBufferUsage.StructuredBuffer, 16);
            const rowBuffer = device.createHostBufferWithStride(rowSize, NriBufferUsage.StructuredBuffer, 16);
            if (!objectBuffer || !rowBuffer) {
                return false;
            }
            const objectView = objectBuffer.createStructuredView(0);
            const rowView = rowBuffer.createStructuredView(0);
            const shadowSet = pool.allocateDescriptorSet(layout, 1, 0);
            if (!objectView || !rowView || !shadowSet) {
                return false;
            }
            shadowSet.updateDescriptor(0, 0, shadowConstants[i]);
            for (let k = 0; k < 4; k++) {
                shadowSet.updateDescriptor(1, k, shadowMaps[k]);
            }
            shadowSet.updateDescriptor(2, 0, shadowSampler);
            const frame = new TrainFrame(objectBuffer, objectView, rowBuffer, rowView, shadowSet);
            for (let k = 0; k < copies; k++) {
                const sceneGlobals = globals.createConstantView((i * copies + k) * globalsStride, globalsStride);
                const drawSet = pool.allocateDescriptorSet(layout, 0, 0);
                if (!sceneGlobals || !drawSet) {
                    return false;
                }
                drawSet.updateDescriptor(0, 0, sceneGlobals);
                drawSet.updateDescriptor(1, 0, noiseView);
                drawSet.updateDescriptor(2, 0, shView);
                drawSet.updateDescriptor(2, 1, frame.objectView);
                drawSet.updateDescriptor(3, 0, mediaViews[0]);
                drawSet.updateDescriptor(3, 1, contactView);
                drawSet.updateDescriptor(4, 0, frame.rowView);
                for (let t = 0; t < 4; t++) {
                    drawSet.updateDescriptor(5, t, mediaViews[1 + t]);
                }
                drawSet.updateDescriptor(6, 0, wrap);
                drawSet.updateDescriptor(6, 1, clamp);
                frame.sceneViews.push(sceneGlobals);
                frame.drawSets.push(drawSet);
            }
            this.frames.push(frame);
        }
        this.views.push(contactView);
        for (const view of mediaViews) {
            this.views.push(new NriDescriptor(view.handle));
        }
        return true;
    }

    // The media's mip chains (Donut's TextureCache: each level blitted from the one above, through an sRGB
    // view), once, on a command buffer of their own.
    private blitMips(device: NriDevice, queue: NriQueue, folder: string): boolean {
        const blit = new DonutBlit();
        if (!blit.init(device, folder, NriFormat.RGBA8_SRGB)) {
            return false;
        }
        let blits = 0;
        // (texture 0 is the contact profile, one level)
        for (let t = 1; t < this.textures.length; t++) {
            blits += this.textures[t].getMipNum() - 1;
        }
        const pool = device.createDescriptorPoolWithBuffers(blits, blits, 0, blits, 0, 0, 0, 0);
        if (!pool) {
            blit.destroy();
            return false;
        }
        const allocator = queue.createCommandAllocator();
        const commandBuffer = allocator.createCommandBuffer();
        const views: NriDescriptor[] = [];
        commandBuffer.begin();
        commandBuffer.setDescriptorPool(pool);
        let ok = true;
        for (let t = 1; t < this.textures.length && ok; t++) {
            const texture = this.textures[t];
            const width = texture.getWidth();
            const height = texture.getHeight();
            for (let mip = 1; mip < texture.getMipNum(); mip++) {
                const source = texture.createMipView(NriFormat.RGBA8_SRGB, mip - 1);
                const target = texture.createColorAttachmentMipView(NriFormat.RGBA8_SRGB, mip);
                const set = blit.createSet(pool, source);
                if (set) {
                    commandBuffer.textureMipBarrier(texture, mip, NriTextureState.ShaderResource, NriTextureState.ColorAttachment);
                    commandBuffer.beginRendering(target);
                    blit.record(commandBuffer, set, Math.max(width >> mip, 1), Math.max(height >> mip, 1));
                    commandBuffer.endRendering();
                    commandBuffer.textureMipBarrier(texture, mip, NriTextureState.ColorAttachment, NriTextureState.ShaderResource);
                }
                // (destroyed once the blits are done)
                views.push(source, target);
                if (!set) {
                    ok = false;
                    break;
                }
            }
        }
        commandBuffer.end();
        queue.submitCommandBuffer(commandBuffer);
        device.waitIdle();
        commandBuffer.destroy();
        allocator.destroy();
        for (const view of views) {
            view.destroy();
        }
        pool.destroy();
        blit.destroy();
        return ok;
    }

    // The pipelines of every kind (TP_*), as golden_line_train.ts makes them for Donut: reversed depth in the
    // scene (not clipped at the near and far planes, as Donut's), forward depth into the cascades. A
    // multisampled scene gets a second set after them for the water's mirror image, single sampled as three's
    // reflector: at TP_COUNT + kind, the kinds before the shadows'.
    private createPipelines(device: NriDevice, layout: NriPipelineLayout, shaders: string, colorFormat: NriFormat, depthFormat: NriFormat,
        shadowFormat: NriFormat): boolean {
        const base = this.sampleCount > 1 ? TP_COUNT + TP_CAB_SHADOW : TP_COUNT;
        this.mvBase = base;
        const total = this.multiview ? base + TP_CAB_SHADOW : base;
        for (let index = 0; index < total; index++) {
            const mv = index >= base;
            const kind = mv ? index - base : index < TP_COUNT ? index : index - TP_COUNT;
            let file = "train_";
            let vs = "paint_vs";
            let ps = "paint_ps";
            let vf = VF_PAINT;
            let cull = NriCullMode.Back;
            let ccw = 1;
            let write = 1;
            // 0 opaque, 1 alpha over, 2 additive, 3 multiply
            let blend = 0;
            const shadow = kind >= TP_CAB_SHADOW;
            if (kind == TP_CAB || kind == TP_CAB_MIRROR || kind == TP_CAB_SHADOW) {
                file = "interior_";
                vs = "cab_vs";
                ps = "cab_ps";
                vf = VF_CAB;
                ccw = kind == TP_CAB_MIRROR ? 0 : 1;
                cull = kind == TP_CAB_SHADOW ? NriCullMode.Front : NriCullMode.Back;
            } else if (kind == TP_PAINT_MIRROR) {
                ccw = 0;
            } else if (kind == TP_PAINT_SHADOW) {
                cull = NriCullMode.Front;
            } else if (kind == TP_PROXY_SHADOW) {
                cull = NriCullMode.None;
            } else if (kind == TP_SALOON || kind == TP_SALOON_TWO || kind == TP_CRYSTAL) {
                file = "interior_";
                vs = "saloon_vs";
                ps = kind == TP_CRYSTAL ? "crystal_ps" : "saloon_ps";
                vf = VF_SALOON;
                cull = kind == TP_SALOON_TWO ? NriCullMode.None : NriCullMode.Back;
                if (kind == TP_CRYSTAL) {
                    write = 0;
                    blend = 1;
                }
            } else if (kind == TP_GLASS) {
                vs = "glass_vs";
                ps = "glass_ps";
                vf = VF_GLASS;
                cull = NriCullMode.None;
            } else if (kind == TP_LENS) {
                vs = "lens_vs";
                ps = "lens_ps";
                vf = VF_LAMP;
                cull = NriCullMode.None;
            } else if (kind == TP_CONTACT) {
                vs = "contact_vs";
                ps = "contact_ps";
                vf = VF_NONE;
                cull = NriCullMode.None;
                write = 0;
                blend = 3;
            } else if (kind == TP_CLEAR) {
                file = "interior_";
                vs = "clear_vs";
                ps = "clear_ps";
                vf = VF_CLEAR;
                cull = NriCullMode.None;
                write = 0;
                blend = 1;
            } else if (kind == TP_HALO || kind == TP_SPILL) {
                vs = kind == TP_HALO ? "halo_vs" : "spill_vs";
                ps = kind == TP_HALO ? "halo_ps" : "spill_ps";
                vf = VF_NONE;
                cull = NriCullMode.None;
                write = 0;
                blend = 2;
            }
            const s = shaders + file;
            const desc = NriPipelineDesc.create();
            let loaded = addSceneShader(desc, NriShaderStage.Vertex, s, vs, "", mv);
            if (!shadow) {
                loaded = loaded && addSceneShader(desc, NriShaderStage.Pixel, s, ps, "", mv);
            }
            NriTrain.addAttributes(desc, vf);
            if (shadow) {
                desc.setDepth(shadowFormat, NriCompareOp.Less, 1, 0);
            } else {
                desc.setColor(colorFormat, NriColorWrite.RGBA);
                desc.setSampleCount(mv || index < TP_COUNT ? this.sampleCount : 1);
                if (blend == 1) {
                    desc.setBlend(NriBlendFactor.SrcAlpha, NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add, NriBlendFactor.One,
                        NriBlendFactor.OneMinusSrcAlpha, NriBlendOp.Add);
                } else if (blend == 2) {
                    desc.setBlend(NriBlendFactor.One, NriBlendFactor.One, NriBlendOp.Add, NriBlendFactor.Zero, NriBlendFactor.One, NriBlendOp.Add);
                } else if (blend == 3) {
                    desc.setBlend(NriBlendFactor.Zero, NriBlendFactor.SrcColor, NriBlendOp.Add, NriBlendFactor.Zero, NriBlendFactor.One,
                        NriBlendOp.Add);
                }
                desc.setDepth(depthFormat, NriCompareOp.Greater, write, 0);
            }
            desc.setDepthClip(0);
            desc.setCullMode(cull);
            desc.setFrontCounterClockwise(ccw);
            const pipeline = loaded ? device.createPipelineFromDesc(layout, desc) : null;
            desc.destroy();
            if (!pipeline) {
                console.log(`Cannot create the train's pipeline ${kind} (${file}${vs}, ${ps})`);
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
        desc.addVertexAttribute("NORMAL", NriFormat.RGB32_SFLOAT, 12);
        if (vf == VF_PAINT) {
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
            desc.addVertexAttribute("SURF", NriFormat.RGBA32_SFLOAT, 36);
            desc.addVertexAttribute("PANEL", NriFormat.RGBA32_SFLOAT, 52);
            desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 68);
        } else if (vf == VF_LAMP) {
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
        } else if (vf == VF_GLASS) {
            desc.addVertexAttribute("GL", NriFormat.RGBA32_SFLOAT, 24);
        } else if (vf == VF_CAB) {
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
            desc.addVertexAttribute("SURF", NriFormat.RGBA32_SFLOAT, 36);
            desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 52);
        } else if (vf == VF_SALOON) {
            desc.addVertexAttribute("COLOR", NriFormat.RGB32_SFLOAT, 24);
            desc.addVertexAttribute("SURF", NriFormat.RGBA32_SFLOAT, 36);
            desc.addVertexAttribute("TEXCOORD", NriFormat.RG32_SFLOAT, 52);
            desc.addVertexAttribute("SR", NriFormat.RG32_SFLOAT, 60);
        }
    }

    // ---------------------------------------------------------------- the core's motion and state

    /** The terrain chunks, for the baked hill shadow along the line. */
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.core.addChunk(index, mesh);
    }

    removeChunk(index: int) {
        this.core.removeChunk(index);
    }

    /** Places every vehicle for a train whose front buffer is at arc length sFront (TrainCore.place). */
    place(sFront: number, time: number, speed: number, dt: number, baseLamps: number, jumped: boolean) {
        this.core.place(sFront, time, speed, dt, baseLamps, jumped);
    }

    /** A point given in a vehicle's own frame, in true world metres. */
    vehiclePoint(k: int, x: number, y: number, z: number): number[] {
        return this.core.vehiclePoint(k, x, y, z);
    }

    /** Vehicle k's up (TrainCore.vehicleUp). */
    vehicleUp(k: int): number[] {
        return this.core.vehicleUp(k);
    }

    /** A new take: the train settles at once (TrainCore.cut). */
    cut() {
        this.core.cut();
    }

    /** How many vehicles the train has. */
    vehicleCount(): int {
        return this.core.vehicleCount();
    }

    /** A vehicle's length (metres). */
    vehicleLength(k: int): number {
        return this.core.vehicleLength(k);
    }

    /** A vehicle's forward (along the line, before its roll). */
    vehicleForward(k: int): number[] {
        return this.core.vehicleForward(k);
    }

    /** A vehicle's pose, true world: 3 x 4, by rows. */
    vehicleMatrix(k: int): number[] {
        return this.core.vehicleMatrix(k);
    }

    /** The engine's headlight (TrainCore.headlight). */
    headlight(sFront: number): number[] {
        return this.core.headlight(sFront);
    }

    /**
     * The wheels, rods, lamps and fire for the train placed (TrainCore.update), written into queued frame
     * frameSlot's objects and contact rows. The eye is relative to the floating origin.
     */
    update(frameSlot: int, sFront: number, time: number, speed: number, dt: number, originZ: number, baseLamps: number, eyeX: number,
        eyeY: number, eyeZ: number, interior: boolean) {
        const core = this.core;
        core.update(sFront, time, speed, dt, originZ, baseLamps, eyeX, eyeY, eyeZ, interior);
        const frame = this.frames[frameSlot];
        frame.objectBuffer.write(0, Ref(core.objects[0]), core.objects.length * 4);
        frame.rowBuffer.write(0, Ref(core.rowData[0]), core.rowData.length * 4);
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
        if (list.pipelines[0] < TP_CAB_SHADOW) {
            commandBuffer.setDescriptorSet(1, frame.shadowSet);
        }
        let kind = -1;
        let mesh = -2;
        for (let d = 0; d < list.length; d++) {
            if (list.pipelines[d] != kind) {
                kind = list.pipelines[d];
                // (the scene pass's both eyes with multiview: scenePass, the frame's own pass, not the mirror's or a cascade's)
                commandBuffer.setPipeline(this.pipelines[mirrorSet && kind < TP_CAB_SHADOW ? TP_COUNT + kind
                    : scenePass && this.multiview && kind < TP_CAB_SHADOW ? this.mvBase + kind : kind]);
            }
            if (list.meshes[d] != mesh) {
                mesh = list.meshes[d];
                if (mesh >= 0) {
                    commandBuffer.setVertexBuffer(0, this.vertexBuffers[mesh], 0, this.strides[mesh]);
                    commandBuffer.setIndexBuffer(this.indexBuffers[mesh], 0, NriIndexType.UInt32);
                }
            }
            Nri.storeInt32(Ref(this.push[0]), list.objects[d]);
            Nri.storeInt32(Ref(this.push[1]), list.finishes[d]);
            commandBuffer.setRootConstants(0, Ref(this.push[0]), 16);
            if (mesh >= 0) {
                commandBuffer.drawIndexed(list.counts[d], 1, list.firsts[d], 0, 0);
            } else {
                commandBuffer.draw(list.counts[d], 1, 0, 0);
            }
        }
    }

    /** The train's solid parts, its glass and lenses, and the contact shadow under it. */
    draw(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, mirror: boolean) {
        this.core.drawMain(mirror);
        this.replay(commandBuffer, frameSlot, copy, mirror, !mirror);
    }

    /** The lamps' halos and, after dark, the window light on the ballast: additive, after the sky. */
    drawLights(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int, mirror: boolean) {
        this.core.drawLights(mirror);
        this.replay(commandBuffer, frameSlot, copy, mirror, !mirror);
    }

    /** The train into a sun cascade (depth only), with the cascade's copy of the Globals. */
    drawShadows(commandBuffer: NriCommandBuffer, frameSlot: int, copy: int) {
        this.core.drawShadows();
        this.replay(commandBuffer, frameSlot, copy, false, false);
    }

    destroy() {
        for (const frame of this.frames) {
            frame.objectView.destroy();
            frame.objectBuffer.destroy();
            frame.rowView.destroy();
            frame.rowBuffer.destroy();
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
        for (const buffer of this.vertexBuffers) {
            buffer.destroy();
        }
        for (const buffer of this.indexBuffers) {
            buffer.destroy();
        }
        for (const texture of this.textures) {
            texture.destroy();
        }
        for (const sampler of [this.wrap, this.clamp]) {
            if (sampler) {
                sampler.destroy();
            }
        }
    }
}
