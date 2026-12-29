// The Humanoit viewer with DLSS 5 (DLSS 3D-Guided Neural Rendering, -dlss5): NVIDIA's network enhances the finished image
// before the settings window is drawn over it, as in golden_line and the rtxcr examples (builds with DONUT_WITH_DLSS and
// DONUT_WITH_DLSS_NR, on an RTX GPU with a recent driver).
//
// It's guided by how deep what a pixel shows is, and where that was in the frame before. The character is bent by its
// bones, its expressions and its cloth, and the hair swings, so neither follows from the camera alone: what's drawn is drawn once
// more, not multisampled, with what the last frame moved it by next to this one's (shaders/humanoit_viewer_guides.hlsli). For that this
// keeps a copy of every buffer that moves vertices (keep, remember), and of the matrices.
//
// Imported with `import { Dlss5 } from "./character_dlss5";` and listed in humanoit_viewer's sources.

import {
    App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Dlss, DlssNeuralRendering, Frame, GraphicsPipelineDesc,
    InputLayoutDesc
} from "../../core/donut";
import { VERTEX_FLOATS } from "./drawn_surface";
import { HAIR_VERTEX_FLOATS } from "./hair_locks";

// What the guides are drawn of, each with a pipeline of its own.
export enum GuidePart {
    Backdrop = 0,
    // The character and the sofa: culling back faces, then double sided.
    Character = 1,
    DoubleSided = 2,
    Locks = 3,
    Strands = 4,
    // The drawn head's skin, then its eyes.
    DrawnSkin = 5,
    DrawnEyes = 6,
    // The locks' contour, and the drawn head's lashes, brows and mouth.
    LockContour = 7,
    DrawnInk = 8
}

// The buffers that move vertices.
export enum MovedBy {
    Palette = 0,
    Morphs = 1,
    Seat = 2,
    Locks = 3,
    Cards = 4,
    DrawnHead = 5
}
const MOVERS: int = 6;

// The guides' constants (humanoit_viewer_guides.hlsli's c_Guides), in floats.
const GUIDE_FLOATS = 56;
const GUIDE_HAIR_TO_WORLD = 16;
const GUIDE_HEAD_TO_WORLD = 32;
const GUIDE_FOCUS = 48;
const GUIDE_SIZE = 52;

/** DLSS 5 over the finished image: the network, its guides, and the last frame they point back to. */
@final
export class Dlss5 {
    private app: App;
    private dlss: Dlss = new Dlss(null);
    private neuralRendering: DlssNeuralRendering = new DlssNeuralRendering(null);
    // Whether it runs (the settings window's), and the network's knobs, with feature_demo's defaults: intensity, tone and
    // structure strengths, the model (A, B, C), and the automatic mask (without any mask it changes nothing) with the strength on skin.
    enabled = true;
    intensity = 1.0;
    toneStrength = 0.3;
    structureStrength = 0.7;
    model: int = 0;
    useAutoMask = true;
    skinStrength = 0.5;
    // -test's: the frames it ran in, and those of them without a frame before.
    evaluations: int = 0;
    resets: int = 0;

    // The moving buffers and their copies, by MovedBy; 0 bytes: the character has none.
    private now: (BufferHandle | null)[] = [];
    private before: (BufferHandle | null)[] = [];
    private bytes: int[] = [];
    private isMoving: boolean[] = [];
    private isVertices: boolean[] = [];
    // The copies are of the last frame drawn, which looked like this one.
    private hasBefore = false;
    private look = "";

    private vertexShaders: ShaderHandle[] = [];
    private pixelShaders: ShaderHandle[] = [];
    private inputLayouts: InputLayoutHandle[] = [];
    // The guides' own bindings, next to those of what's drawn.
    private layout: BindingLayoutHandle;
    private constantBuffer: BufferHandle;
    private constants: f32[] = [];

    // Frame-sized.
    private image: TextureHandle;
    private depth: TextureHandle;
    private motion: TextureHandle;
    private depthBuffer: TextureHandle;
    // What the finished image is drawn into.
    imageFramebuffer: FramebufferHandle;
    private framebuffer: FramebufferHandle;
    private pipelines: GraphicsPipelineHandle[] = [];
    private sets: BindingSet[] = [];
    private setOf: int[] = [];

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < MOVERS; i++) {
            this.bytes.push(0);
            this.now.push(null);
            this.before.push(null);
            this.isMoving.push(false);
            this.isVertices.push(false);
            this.setOf.push(0);
        }
        for (let i = 0; i < GUIDE_FLOATS; i++) {
            this.constants.push(0.0);
        }
    }

    /**
     * The network and the guides' shaders; the character's vertices and what its expressions add have these sizes. Throws where
     * DLSS 5 isn't to be had: in a build without it, on another vendor's GPU, with an old driver.
     */
    init(vertexShader: ShaderHandle, vertexSize: int, morphSize: int) {
        const app = this.app;
        this.dlss = app.createDlss();
        if (this.dlss.isNull()) {
            throw new Error("-dlss5: DLSS isn't available (it needs a build with DONUT_WITH_DLSS and DONUT_WITH_DLSS_NR, and an NVIDIA RTX GPU)");
        }
        this.neuralRendering = app.createDlssNeuralRendering(this.dlss);
        if (this.neuralRendering.isNull()) {
            throw new Error("-dlss5: DLSS 5 isn't available (it needs a build with DONUT_WITH_DLSS_NR, an NVIDIA RTX GPU and driver 616.92 or newer)");
        }

        const guides = "humanoit_viewer_guides.hlsl";
        const hair = "humanoit_viewer_hair.hlsl";
        const strands = "humanoit_viewer_strands.hlsl";
        const drawn = "humanoit_viewer_drawn.hlsl";
        const characterVS = app.createShader(guides, "character_guides_vs", ShaderType.Vertex);
        const characterPS = app.createShader(guides, "character_guides_ps", ShaderType.Pixel);
        const drawnVS = app.createShader(drawn, "drawn_guides_vs", ShaderType.Vertex);
        const drawnPS = app.createShader(drawn, "drawn_guides_ps", ShaderType.Pixel);
        // By GuidePart.
        this.vertexShaders = [vertexShader, characterVS, characterVS, app.createShader(hair, "hair_guides_vs", ShaderType.Vertex),
            app.createShader(strands, "strand_guides_vs", ShaderType.Vertex), drawnVS, drawnVS,
            app.createShader(hair, "hair_ink_guides_vs", ShaderType.Vertex), app.createShader(drawn, "drawn_ink_guides_vs", ShaderType.Vertex)];
        const hairPS = app.createShader(hair, "hair_guides_ps", ShaderType.Pixel);
        this.pixelShaders = [app.createShader(guides, "backdrop_guides_ps", ShaderType.Pixel), characterPS, characterPS,
            hairPS, app.createShader(strands, "strand_guides_ps", ShaderType.Pixel),
            drawnPS, drawnPS, hairPS, app.createShader(drawn, "drawn_ink_guides_ps", ShaderType.Pixel)];
        for (let i = 0; i < this.vertexShaders.length; i++) {
            if (!this.vertexShaders[i] || !this.pixelShaders[i]) {
                throw new Error("-dlss5: the guides' shaders are missing");
            }
        }

        const character = InputLayoutDesc.create();
        character.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, vertexSize);
        character.addVertexAttribute("TEXCOORD", Format.RG32_FLOAT, 40, 0, vertexSize);
        character.addVertexAttribute("COLOR", Format.RGBA32_FLOAT, 48, 0, vertexSize);
        character.addVertexAttribute("JOINTS", Format.RGBA16_UINT, 64, 0, vertexSize);
        character.addVertexAttribute("WEIGHTS", Format.RGBA32_FLOAT, 72, 0, vertexSize);
        character.addVertexAttribute("MORPHPOSITION", Format.RGB32_FLOAT, 0, 1, morphSize);
        character.addVertexAttribute("PREVIOUSMORPH", Format.RGB32_FLOAT, 0, 2, morphSize);
        this.inputLayouts.push(app.createInputLayout(character, characterVS));
        const locks = InputLayoutDesc.create();
        locks.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, HAIR_VERTEX_FLOATS * 4);
        locks.addVertexAttribute("VALUES", Format.RGBA32_FLOAT, 48, 0, HAIR_VERTEX_FLOATS * 4);
        this.inputLayouts.push(app.createInputLayout(locks, this.vertexShaders[GuidePart.Locks]));
        const head = InputLayoutDesc.create();
        head.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, VERTEX_FLOATS * 4);
        head.addVertexAttribute("PREVIOUSPOSITION", Format.RGB32_FLOAT, 0, 1, VERTEX_FLOATS * 4);
        this.inputLayouts.push(app.createInputLayout(head, drawnVS));
        const contour = InputLayoutDesc.create();
        contour.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, HAIR_VERTEX_FLOATS * 4);
        contour.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, HAIR_VERTEX_FLOATS * 4);
        contour.addVertexAttribute("VALUES", Format.RGBA32_FLOAT, 48, 0, HAIR_VERTEX_FLOATS * 4);
        this.inputLayouts.push(app.createInputLayout(contour, this.vertexShaders[GuidePart.LockContour]));
        const ink = InputLayoutDesc.create();
        ink.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, VERTEX_FLOATS * 4);
        ink.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, VERTEX_FLOATS * 4);
        ink.addVertexAttribute("VALUES", Format.RGBA32_FLOAT, 24, 0, VERTEX_FLOATS * 4);
        ink.addVertexAttribute("PREVIOUSPOSITION", Format.RGB32_FLOAT, 0, 1, VERTEX_FLOATS * 4);
        this.inputLayouts.push(app.createInputLayout(ink, this.vertexShaders[GuidePart.DrawnInk]));

        const layout = BindingLayoutDesc.create();
        layout.layoutVolatileConstantBuffer(3);
        layout.layoutStructuredBufferSRV(12);
        layout.layoutTextureSRV(13);
        this.layout = app.createBindingLayout(layout, ShaderType.All);
        this.constantBuffer = app.createVolatileConstantBuffer(GUIDE_FLOATS * 4, "Guide Constants");
    }

    /** A buffer of bytes bytes that moves vertices: of float4s, or a vertex buffer. */
    keep(mover: MovedBy, buffer: BufferHandle, bytes: int, vertices: boolean) {
        this.now[mover] = buffer;
        this.before[mover] = vertices ? this.app.createDynamicVertexBuffer(bytes, "Last Frame's Vertices")
            : this.app.createStructuredBuffer(16, bytes / 16, "Last Frame's Movement");
        this.bytes[mover] = bytes;
        this.isMoving[mover] = true;
        this.isVertices[mover] = vertices;
    }

    /** Before the frame writes any of the buffers: they still have the last one's movement. */
    remember(commandList: CommandList) {
        if (!this.enabled) {
            this.hasBefore = false;
            return;
        }
        for (let i = 0; i < MOVERS; i++) {
            if (this.isMoving[i]) {
                commandList.copyBuffer(this.before[i] as BufferHandle, 0, this.now[i] as BufferHandle, 0, this.bytes[i]);
            }
        }
    }

    /**
     * The targets and pipelines for frames of this size. The layouts are those of what's drawn: the character (as in the shadow
     * pass), the backdrop, the locks, the strands and the drawn head; strandCover, the fine strands as drawn. The network is made for the size: throws if it can't be.
     */
    createTargets(width: int, height: int, characterLayout: BindingLayoutHandle, backdropLayout: BindingLayoutHandle,
        lockLayout: BindingLayoutHandle, strandLayout: BindingLayoutHandle, headLayout: BindingLayoutHandle, strandCover: TextureHandle) {
        const app = this.app;
        this.image = app.createRenderTargetTexture(width, height, Format.SRGBA8_UNORM, "Finished Image");
        this.depth = app.createRenderTargetTexture(width, height, Format.R32_FLOAT, "Guide Depth");
        this.motion = app.createRenderTargetTexture(width, height, Format.RG16_FLOAT, "Guide Motion");
        this.depthBuffer = app.createMultisampledTexture(width, height, Format.D32, 1, 0.0, "Guide Depth Buffer");
        this.imageFramebuffer = app.createFramebuffer(this.image, null);
        this.framebuffer = app.createFramebufferWithTwoTargets(this.depth, this.motion, this.depthBuffer);

        const layouts = [backdropLayout, characterLayout, characterLayout, lockLayout, strandLayout, headLayout, headLayout,
            lockLayout, headLayout];
        for (let part = 0; part < layouts.length; part++) {
            const desc = GraphicsPipelineDesc.create(this.vertexShaders[part], this.pixelShaders[part]);
            if (part == GuidePart.Character || part == GuidePart.DoubleSided) {
                desc.setInputLayout(this.inputLayouts[0]);
            } else if (part == GuidePart.Locks) {
                desc.setInputLayout(this.inputLayouts[1]);
            } else if (part == GuidePart.DrawnSkin || part == GuidePart.DrawnEyes) {
                desc.setInputLayout(this.inputLayouts[2]);
            } else if (part == GuidePart.LockContour) {
                desc.setInputLayout(this.inputLayouts[3]);
            } else if (part == GuidePart.DrawnInk) {
                desc.setInputLayout(this.inputLayouts[4]);
            }
            desc.addBindingLayout(layouts[part]);
            desc.addBindingLayout(this.layout);
            if (part == GuidePart.Backdrop) {
                desc.setDepthState(0, 0, ComparisonFunc.Always);
            } else {
                // (The lines are drawn over each other, as in the image.)
                desc.setDepthState(1, part == GuidePart.DrawnInk ? 0 : 1, ComparisonFunc.Greater);
                desc.setDepthClip(true);
            }
            const oneSided = part == GuidePart.Character || part == GuidePart.Locks || part == GuidePart.DrawnSkin;
            desc.setRasterState(oneSided ? CullMode.Back : part == GuidePart.LockContour ? CullMode.Front : CullMode.None, FillMode.Solid, 0);
            this.pipelines.push(app.createGraphicsPipelineFromDesc(desc, this.framebuffer));
        }

        for (let i = 0; i < MOVERS; i++) {
            // What needs no matrices or offsets takes the palette's set.
            this.setOf[i] = 0;
            if (this.isMoving[i] && !this.isVertices[i]) {
                const desc = BindingSetDesc.create();
                desc.bindEntireConstantBuffer(3, this.constantBuffer);
                desc.bindStructuredBufferSRV(12, this.before[i] as BufferHandle);
                desc.bindTextureSRV(13, strandCover);
                this.setOf[i] = this.sets.length;
                this.sets.push(app.createBindingSetForLayout(desc, this.layout));
            }
        }
        this.hasBefore = false;
        if (this.neuralRendering.init(width, height) == 0) {
            throw new Error(`-dlss5: DLSS 5 can't be made for ${width}x${height}`);
        }
    }

    releaseTargets() {
        if (this.pipelines.length == 0) {
            return;
        }
        const app = this.app;
        app.releaseBindingSets(this.sets);
        for (const pipeline of this.pipelines) {
            app.releaseResource(pipeline);
        }
        app.releaseResources([this.imageFramebuffer, this.framebuffer, this.image, this.depth, this.motion, this.depthBuffer]);
        this.sets = [];
        this.pipelines = [];
    }

    /**
     * Starts the guides of a frame. frame: the viewer's constants, with the view's, the hair's and the head's matrices and the
     * middle of the floor's light at these places; look: what the frame shows, by name: with another than the last frame's, there's nothing to go by.
     */
    begin(commandList: CommandList, frame: f32[], viewProj: int, hairToWorld: int, headToWorld: int, focus: int, look: string,
        width: int, height: int) {
        const c = this.constants;
        this.hasBefore = this.hasBefore && look == this.look;
        this.look = look;
        c[GUIDE_FOCUS + 3] = this.hasBefore ? 1.0 : 0.0;
        c[GUIDE_SIZE] = width;
        c[GUIDE_SIZE + 1] = height;
        commandList.writeBuffer(this.constantBuffer, Ref(c[0]), GUIDE_FLOATS * 4);
        commandList.clearDepth(this.depthBuffer, 0.0);
        // For the next frame.
        for (let i = 0; i < 16; i++) {
            c[i] = frame[viewProj + i];
            c[GUIDE_HAIR_TO_WORLD + i] = frame[hairToWorld + i];
            c[GUIDE_HEAD_TO_WORLD + i] = frame[headToWorld + i];
        }
        for (let i = 0; i < 3; i++) {
            c[GUIDE_FOCUS + i] = frame[focus + i];
        }
    }

    /** Starts a draw of the guides of a part, with its own bindings, that this moves. */
    beginDraw(frame: Frame, part: GuidePart, bindings: BindingSet, mover: MovedBy) {
        frame.beginDrawToFramebuffer(this.pipelines[part], this.framebuffer);
        frame.drawAddBindingSet(bindings);
        frame.drawAddBindingSet(this.sets[this.setOf[mover]]);
    }

    /** Where the last frame had the vertices, as a vertex buffer. */
    addVerticesBefore(frame: Frame, mover: MovedBy, slot: int) {
        frame.drawAddVertexBuffer(this.before[mover] as BufferHandle, slot, 0);
    }

    /** Enhances the finished image by its guides, and shows it. */
    finish(commandList: CommandList, frame: Frame) {
        commandList.evaluateDlssNeuralRenderingTextures(this.neuralRendering, this.image, this.depth, this.motion, 0.0, 0.0, 1,
            this.intensity, this.toneStrength, this.structureStrength, this.model, this.useAutoMask ? 1 : 0, this.skinStrength,
            this.hasBefore ? 0 : 1);
        if (this.neuralRendering.isInitialized()) {
            this.evaluations++;
            if (!this.hasBefore) {
                this.resets++;
            }
        }
        this.hasBefore = true;
        this.app.blitTexture(frame, this.image);
    }
}
