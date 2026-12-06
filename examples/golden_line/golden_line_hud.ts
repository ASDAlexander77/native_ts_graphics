// The Golden Line's HUD and photo mode: a port of golden-line's src/ui/hud.js and the label of
// src/ui/controls.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)), laid out as the page's style sheet lays them out.
//
// In manual mode the corners of the screen carry the hour and the weather, the next station and how far it
// is, and the speed on a gauge; bottom left, the photo and sound buttons and the way into the driver's cab;
// at the foot, the camera's name for a moment (and the keys, when asked for). Photo mode (H, or the camera
// button) clears all of it from the screen; a click, H or Esc brings it back. Director mode shows none of it.
//
// The words go through ImGui in the page's own faces (Palatino Linotype and Segoe UI, read from the
// system's fonts at run time; Open Sans where they aren't there), each placed on the baseline the page's
// line boxes give it. Everything else (the soft shades behind the corners, the rules, the gauge, the
// buttons and their icons) is a list of shapes the HUD pass (shaders/golden_line_hud.hlsl) lays over the
// finished frame in its sRGB-encoded values, as the page blends them, taking the blit's place. (The back
// buffer is SRGBA8, so ImGui's words get their colours linearized: they are stored as the page's.)
//
// The HUD itself (its state, layout and shapes) is golden_line_hudcore.ts's HudCore, shared with the NRI
// example; this is its Donut side: the faces and words through Donut's ImGui pass, and the HUD pass.
//
// Imported with `import { Hud } from "./golden_line_hud";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc, ImGui, ImGuiFont, ImGuiPass } from "../../core/donut";
import { HudCore, HUD_MAX_SHAPES, HP_FLOATS } from "./golden_line_hudcore";

/** The HUD with Donut: its words drawn in the ImGui pass, its shapes by the HUD pass. */
@final
export class Hud extends HudCore {
    private app: App;
    // the faces' fonts (loadFont's slots), and the ImGui pass while they are loaded
    private fonts: ImGuiFont[] = [];
    private imgui: ImGuiPass | null = null;

    // the HUD pass
    private constantBuffer: BufferHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private pipeline: GraphicsPipelineHandle | null = null;
    private framebuffers: FramebufferHandle[] = [];

    constructor(app: App, trainLength: number) {
        super(trainLength);
        this.app = app;
    }

    /** The faces, right after the ImGui pass is added (Palatino Linotype and Segoe UI, else Open Sans). */
    initFonts(imgui: ImGuiPass) {
        this.imgui = imgui;
        this.loadFaces();
        this.imgui = null;
    }

    loadFont(path: string, size: number): int {
        const imgui = this.imgui;
        if (!imgui) {
            return -1;
        }
        const font = imgui.createFont(path, size);
        if (font.isNull()) {
            return -1;
        }
        this.fonts.push(font);
        return this.fonts.length - 1;
    }

    pushFont(slot: int) {
        this.fonts[slot].push();
    }

    popFont() {
        ImGui.popFont();
    }

    textWidth(text: string): number {
        return ImGui.calcTextWidth(text);
    }

    fontSize(): number {
        return ImGui.getFontSize();
    }

    drawText(x: number, y: number, text: string, r: number, g: number, b: number, a: number, alignRight: int) {
        ImGui.drawText(x, y, text, r, g, b, a, alignRight);
    }

    drawRect(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number, a: number) {
        ImGui.drawRect(x0, y0, x1, y1, r, g, b, a);
    }

    // ------------------------------------------------------------ the HUD pass

    /** The shapes' constants, shaders and binding set. */
    init(shaderFile: string) {
        const app = this.app;
        this.constantBuffer = app.createVolatileConstantBuffer((4 + HUD_MAX_SHAPES * HP_FLOATS) * 4, "HudShapes");
        this.vs = app.createShader(shaderFile, "hud_vs", ShaderType.Vertex);
        this.ps = app.createShader(shaderFile, "hud_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutTextureSRV(0);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
    }

    /** The binding set for the frame's LDR target, the pipeline and a framebuffer for each back buffer. */
    createPipelines(frameTexture: TextureHandle) {
        const app = this.app;
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.constantBuffer);
        setDesc.bindTextureSRV(0, frameTexture);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        const count = app.getBackBufferCount();
        for (let i = 0; i < count; i++) {
            this.framebuffers.push(app.createFramebuffer(app.getBackBuffer(i), null));
        }
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.addBindingLayout(this.layout);
        desc.setDepthState(0, 0, ComparisonFunc.Always);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        this.pipeline = app.createGraphicsPipelineFromDesc(desc, this.framebuffers[0]);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
        for (const f of this.framebuffers) {
            this.app.releaseResources([f]);
        }
        this.framebuffers = [];
    }

    /** The frame with the shapes over it into the back buffer, in the blit's place (false: none to draw). */
    draw(commandList: CommandList, frame: Frame): boolean {
        const pipeline = this.pipeline;
        if (!pipeline || this.shapeCount == 0 || this.framebuffers.length == 0) {
            return false;
        }
        this.shapes[0] = <f32>this.shapeCount;
        commandList.writeBuffer(this.constantBuffer, Ref(this.shapes[0]), (4 + this.shapeCount * HP_FLOATS) * 4);
        frame.beginDrawToFramebuffer(pipeline, this.framebuffers[this.app.getCurrentBackBufferIndex()]);
        frame.drawAddBindingSet(this.set);
        frame.drawVertices(3);
        return true;
    }
}
