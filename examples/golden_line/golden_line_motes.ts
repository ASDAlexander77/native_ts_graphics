// The Golden Line's dust in the sunbeams: a port of golden-line's src/effects/motes.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// Dust hanging in the air of the camera coach. A mote only lights up where a shaft of low sun actually
// reaches it: for each one the shader (shaders/golden_line_motes.hlsl) looks back toward the sun and checks
// that the ray leaves through a window opening on that side, so the specks trace the same slanted shafts as
// the sun on the seats. Seen only from the window seat (frame.interior), additive, after the steam.
//
// Imported with `import { Motes, MoteView } from "./golden_line_motes";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { smoothstep, lerp, hypot3 } from "./golden_line_world";
import { COACH_INNER_HALF, COACH_FLOOR_Y, COACH_CANTRAIL_Y, COACH_WINDOW_CENTRES } from "./golden_line_wheels";

const MT_COUNT: int = 2200;
const MT_SEAT_OFFSET_Z = 0.76;        // seats sit this far either side of each window centre (consist.js's COACH)
const MT_SEAT_CENTRE_X = 0.86;        // armchairs either side of the aisle
const MT_FLOATS: int = 28;            // MoteConstants (shaders/golden_line_motes.hlsl)

// mulberry32, as core/rng.js gives it
@final
class MtRand {
    private s: int;
    constructor(seed: int) {
        this.s = seed;
    }
    next(): number {
        this.s = this.s + 0x6d2b79f5;
        let t: int = this.s;
        t = Math.imul(t ^ mtUshr(t, 15), t | 1);
        t = t ^ (t + Math.imul(t ^ mtUshr(t, 7), t | 61));
        const d: number = t ^ mtUshr(t, 14);
        return (d < 0.0 ? d + 4294967296.0 : d) / 4294967296.0;
    }
}

function mtUshr(x: int, n: int): int {
    return (x >> n) & ((1 << (32 - n)) - 1);
}

/** The frame the motes are lit and drawn for: set by the app before update(). */
@final
export class MoteView {
    interior = false;                  // the camera rides in the coach (the window seat)
    tunnelFactor = 0.0;
    originZ = 0.0;
    // the camera, true world, and which way it looks (unit)
    camX = 0.0;
    camY = 0.0;
    camZ = 0.0;
    forwardX = 0.0;
    forwardY = 0.0;
    forwardZ = 1.0;
    tanY = 0.4;
    height: int = 720;
    // the camera coach's pose (TrainRenderer.vehicleMatrix): 3 x 4 by rows, true world
    coach: number[] = [];
    // the key light's direction
    lightX = 0.0;
    lightY = 1.0;
    lightZ = 0.0;
    // the hour (timeofday.js's params)
    t = 0.0;
    sunElevation = 0.0;
    sunIntensity = 1.0;
    sunColor: number[] = [1.0, 1.0, 1.0];
}

/** The motes and their one instanced draw. */
@final
export class Motes {
    private app: App;
    readonly view = new MoteView();
    private visible = false;
    private constants: f32[] = [];

    private moteBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private pipeline: GraphicsPipelineHandle | null = null;

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < MT_FLOATS; i++) {
            this.constants.push(<f32>0.0);
        }
    }

    /** The motes' homes (drawn once, as the original's Float32Array), the shaders and the binding set. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        const rand = new MtRand(99);
        const data: f32[] = [];
        for (let i = 0; i < MT_COUNT; i++) {
            data.push(<f32>((rand.next() * 2.0 - 1.0) * (COACH_INNER_HALF - 0.05)));
            data.push(<f32>(COACH_FLOOR_Y + 0.25 + rand.next() * (COACH_CANTRAIL_Y - COACH_FLOOR_Y - 0.3)));
            data.push(<f32>((rand.next() * 2.0 - 1.0) * 5.2));
            data.push(<f32>(rand.next() * 1000.0));
        }
        this.moteBuffer = app.createStaticShaderBuffer(commandList, Ref(data[0]), data.length * 4, 16, "Motes");
        const indices: int[] = [0, 1, 2, 0, 2, 3];
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "MoteQuad");
        this.constantBuffer = app.createVolatileConstantBuffer(MT_FLOATS * 4, "MoteConstants");
        this.vs = app.createShader(shaderFile, "mote_vs", ShaderType.Vertex);
        this.ps = app.createShader(shaderFile, "mote_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.moteBuffer);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
    }

    /** The pipeline, for the frame's HDR framebuffer: additive, depth tested, not written. */
    createPipelines(framebuffer: FramebufferHandle) {
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.addBindingLayout(this.layout);
        desc.setDepthState(1, 0, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.One, BlendOp.Add, BlendFactor.SrcAlpha, BlendFactor.One, BlendOp.Add);
        this.pipeline = this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
    }

    // A world direction in the coach's own frame (its rotation's transpose).
    private toLocal(x: number, y: number, z: number, out: number[], offset: int) {
        const m = this.view.coach;
        out[offset] = m[0] * x + m[4] * y + m[8] * z;
        out[offset + 1] = m[1] * x + m[5] * y + m[9] * z;
        out[offset + 2] = m[2] * x + m[6] * y + m[10] * z;
    }

    /** Lights the motes for this frame (motes.js's update). */
    update() {
        const v = this.view;
        const sunUp = smoothstep(-0.5, 2.5, v.sunElevation);
        this.visible = v.interior && sunUp > 0.01 && v.tunnelFactor < 0.9;
        if (!this.visible) return;
        const m = v.coach;
        const c = this.constants;
        const local = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        // toward the sun, the camera and where it looks, all in the coach's own frame
        this.toLocal(v.lightX, v.lightY, v.lightZ, local, 0);
        this.toLocal(v.camX - m[3], v.camY - m[7], v.camZ - m[11], local, 3);
        this.toLocal(v.forwardX, v.forwardY, v.forwardZ, local, 6);
        for (let k = 0; k < 3; k++) {
            c[k] = <f32>local[k];
            c[8 + k] = <f32>local[3 + k];
        }
        const glow = v.sunIntensity * lerp(0.2, 0.28, smoothstep(0.2, 0.46, v.t)) * sunUp * (1.0 - v.tunnelFactor);
        for (let k = 0; k < 3; k++) {
            c[4 + k] = <f32>(v.sunColor[k] * glow);
        }
        // the armchair whose back the lens looks at most directly
        const shield = this.aimShield(local[3], local[4], local[5], local[6], local[7], local[8]);
        c[12] = <f32>shield[0];
        c[13] = <f32>shield[1];
        // the size of one pixel at one metre
        c[14] = <f32>((2.0 * v.tanY) / Math.max(1, v.height));
        // the coach's pose by rows: rotation in xyz, position (render coordinates) in w
        for (let r = 0; r < 3; r++) {
            for (let k = 0; k < 4; k++) {
                c[16 + r * 4 + k] = <f32>m[r * 4 + k];
            }
        }
        c[27] = <f32>(m[11] - v.originZ);
    }

    /** Picks the armchair whose back the lens looks at most directly (both framings, any bay). */
    private aimShield(ex: number, ey: number, ez: number, lx: number, ly: number, lz: number): number[] {
        let best = 0.8;                                       // cosine: nothing further off the axis counts
        let sx = 0.0, sz = -1e3;
        for (let side = -1; side <= 1; side += 2) {
            for (let i = 0; i < COACH_WINDOW_CENTRES.length; i++) {
                for (let end = -1; end <= 1; end += 2) {
                    // chairs stand either side of each table, their backs on the far side from it
                    const x = side * MT_SEAT_CENTRE_X, back = COACH_WINDOW_CENTRES[i] + end * (MT_SEAT_OFFSET_Z + 0.2);
                    if ((ez - back) * end > 0.0) continue;        // we would be looking at its rear
                    const dx = x - ex, dy = COACH_FLOOR_Y + 0.8 - ey, dz = back - ez;
                    const dist = hypot3(dx, dy, dz);
                    if (dist < 1.0 || dist > 3.8) continue;
                    const cos = (dx * lx + dy * ly + dz * lz) / dist;
                    if (cos > best) {
                        best = cos;
                        sx = x;
                        sz = back;
                    }
                }
            }
        }
        return [sx, sz];
    }

    /** The motes, into the HDR framebuffer (after the steam). */
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle) {
        const pipeline = this.pipeline;
        if (!pipeline || !this.visible) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), MT_FLOATS * 4);
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.set);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawIndexedInstanced(6, MT_COUNT);
    }
}
