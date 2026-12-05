// The Golden Line's steam on screen: a port of golden-line's src/effects/index.js (the steam's part),
// field.js, lighting.js, smoke-material.js and ground-shadow.js (github.com/StarKnightt/golden-line, MIT
// License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// golden_line_plume.ts moves the puffs and lights them as a body; this draws them (shaders/
// golden_line_steam.hlsl): one instanced draw of eight-sided cards, back to front, over everything else
// (never in the water's mirror), with the low-resolution field of how much plume lies along each sight
// line, splatted on the CPU every frame; and before them the plume's soft shadow on the land, a box
// multiplying the finished colour, looked up in the plume's map toward the sun.
//
// As the engine breaks out of a bore the tunnel take opens the eye wide (SteamLight.dazzle, its extra
// exposure): the steam then takes back about half of it, so that it glows and still shows its billows.
//
// Imported with `import { Steam, SteamLight } from "./golden_line_steam";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { World, smoothstep, lerp, LINE_TUNNEL } from "./golden_line_world";
import { SteamTextures } from "./golden_line_puffs";
import { skExp } from "./golden_line_structkit";
import { Plume, PlumeFrame, PLUME_CAPACITY, PLUME_FLOATS, PLUME_DRAW_STRIDE, PLUME_GRID } from "./golden_line_plume";

const SM_FIELD_W: int = 128;
const SM_FIELD_H: int = 72;
const SM_FIELD_RANGE = 6.0;           // optical depth stored as 1.0
const SM_UNLIT = 0.7;                 // light assumed beside the plume, so filtered edges stay neutral
const SM_HEIGHT_SPAN = 64.0;          // occluder heights are stored as (h + FLOOR) / SPAN
const SM_HEIGHT_FLOOR = 24.0;
const SM_FLOAT4S: int = 23;           // SteamConstants

// SteamConstants' float4s
const SC_CAM_RIGHT: int = 0;
const SC_CAM_UP: int = 4;
const SC_SUN: int = 8;
const SC_RIM: int = 12;
const SC_CORE: int = 16;
const SC_BELLY: int = 20;
const SC_PORTAL: int = 24;
const SC_AHEAD: int = 28;
const SC_SKY: int = 32;
const SC_SIDE: int = 36;
const SC_GROUND: int = 40;
const SC_GLOW: int = 44;
const SC_SUN_SCREEN: int = 48;
const SC_DRIFT: int = 52;
const SC_DRIFT_BROAD: int = 56;
const SC_VIEWPORT: int = 60;
const SC_REF: int = 64;
const SC_E1: int = 68;
const SC_E2: int = 72;
const SC_WIN: int = 76;
const SC_TINT: int = 80;
const SC_BOX_CENTRE: int = 84;
const SC_BOX_SIZE: int = 88;

/** The hour's numbers the steam's light is made from (timeofday.js's params; colours linear). */
export class SteamLight {
    t = 0.0;
    sunElevation = 0.0;               // degrees
    sunIntensity = 1.0;
    glow = 1.0;
    lamps = 0.0;
    sunColor: number[] = [1.0, 1.0, 1.0];
    skyZenith: number[] = [0.0, 0.0, 0.0];
    skyMid: number[] = [0.0, 0.0, 0.0];
    skyHorizonSun: number[] = [0.0, 0.0, 0.0];
    skyHorizonAway: number[] = [0.0, 0.0, 0.0];
    skyGlow: number[] = [0.0, 0.0, 0.0];
    hemiGround: number[] = [0.0, 0.0, 0.0];
    fogSun: number[] = [0.0, 0.0, 0.0];
    // the key light's direction (never below 1.8 degrees)
    lightX = 0.0;
    lightY = 1.0;
    lightZ = 0.0;
    // the tunnel take's extra exposure (main.js's frame.dazzle), 0 elsewhere
    dazzle = 0.0;
}

function smWrap(v: number): number {
    return v - Math.floor(v);
}

function smLerp3(out: number[], a: number[], b: number[], k: number) {
    for (let c = 0; c < 3; c++) {
        out[c] = a[c] + (b[c] - a[c]) * k;
    }
}

function smDesaturate(c: number[], k: number) {
    const l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    for (let i = 0; i < 3; i++) {
        c[i] = lerp(c[i], l, k);
    }
}

/** The engine's plume, drawn. */
@final
export class Steam {
    private app: App;
    private world: Shared<World>;
    readonly textures = new SteamTextures();
    readonly plume: Plume;
    /** Filled by the app each frame before update(). */
    readonly frame = new PlumeFrame();
    /** The camera's view: the half-angles' tangents (field.js's tanX, tanY). */
    tanX = 1.0;
    tanY = 1.0;
    /** The engine's forward (the way a tunnel mouth ahead lies), set by the app. */
    ahead: number[] = [0.0, 0.0, 1.0];
    /** The engine's true z (whether it is in a bore), set by the app. */
    engineZ = 0.0;
    /** Whether the engine is in a bore (frame.trainInTunnel), set by update(). */
    private trainInTunnel = false;

    private snap = true;
    private drawnCount: int = 0;
    private shadowOn = false;
    private puffData: f32[] = [];
    private constants: f32[] = [];

    // the field (field.js)
    private thick: f32[] = [];
    private lit: f32[] = [];
    private belly: f32[] = [];
    private fieldBytes: u8[] = [];
    private wasEmpty = false;
    private fieldDirty = true;
    // the ground shadow's map (ground-shadow.js)
    private coverBytes: u8[] = [];

    private puffBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private fieldTexture: TextureHandle | null = null;
    private coverTexture: TextureHandle | null = null;
    private airSampler: SamplerHandle | null = null;
    private clampSampler: SamplerHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private steamVS: ShaderHandle | null = null;
    private steamPS: ShaderHandle | null = null;
    private shadowVS: ShaderHandle | null = null;
    private shadowPS: ShaderHandle | null = null;
    private framebuffer: FramebufferHandle | null = null;
    private steamPipeline: GraphicsPipelineHandle | null = null;
    private shadowPipeline: GraphicsPipelineHandle | null = null;

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        this.plume = new Plume(world);
        for (let i = 0; i < SM_FLOAT4S * 4; i++) {
            this.constants.push(<f32>0.0);
        }
        for (let i = 0; i < PLUME_CAPACITY * PLUME_FLOATS; i++) {
            this.puffData.push(<f32>0.0);
        }
        for (let i = 0; i < SM_FIELD_W * SM_FIELD_H; i++) {
            this.thick.push(<f32>0.0);
            this.lit.push(<f32>0.0);
            this.belly.push(<f32>0.0);
            this.fieldBytes.push(<u8>0);
            this.fieldBytes.push(<u8>178);
            this.fieldBytes.push(<u8>200);
            this.fieldBytes.push(<u8>255);
        }
        for (let i = 0; i < PLUME_GRID * PLUME_GRID * 4; i++) {
            this.coverBytes.push(<u8>0);
        }
    }

    /** Bakes the textures and makes the buffers, the shaders and the binding layout. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        this.textures.create(app, commandList, "golden_line_puffs.hlsl");
        this.puffBuffer = app.createStructuredBuffer(16, PLUME_CAPACITY * 5, "SteamPuffs");
        this.constantBuffer = app.createVolatileConstantBuffer(SM_FLOAT4S * 16, "SteamConstants");
        // an eight-sided card: the centre, then the ring (golden_line_steam.hlsl's octagonCorner)
        const indices: int[] = [];
        for (let i = 0; i < 8; i++) {
            indices.push(0);
            indices.push(1 + i);
            indices.push(1 + ((i + 1) % 8));
        }
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "SteamCard");
        this.fieldTexture = app.createTextureWithLevels(SM_FIELD_W, SM_FIELD_H, 1, Format.RGBA8_UNORM, "SteamField");
        commandList.writeTextureLevel(this.fieldTexture, 0, Ref(this.fieldBytes[0]), SM_FIELD_W * 4);
        this.coverTexture = app.createTextureWithLevels(PLUME_GRID, PLUME_GRID, 1, Format.RGBA8_UNORM, "SteamShadow");
        commandList.writeTextureLevel(this.coverTexture, 0, Ref(this.coverBytes[0]), PLUME_GRID * 4);
        this.airSampler = app.createSamplerWithDesc(1, 1, 0, SamplerAddressMode.Wrap, 0.0, 0.0, 0.0, 1.0);
        this.clampSampler = app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 1.0);
        this.steamVS = app.createShader(shaderFile, "steam_vs", ShaderType.Vertex);
        this.steamPS = app.createShader(shaderFile, "steam_ps", ShaderType.Pixel);
        this.shadowVS = app.createShader(shaderFile, "shadow_vs", ShaderType.Vertex);
        this.shadowPS = app.createShader(shaderFile, "shadow_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        for (let t = 4; t <= 9; t++) {
            layoutDesc.layoutTextureSRV(t);
        }
        layoutDesc.layoutSampler(1);
        layoutDesc.layoutSampler(2);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        this.sceneGlobals = sceneGlobals;
    }

    private sceneGlobals: BufferHandle | null = null;

    /** The pipelines and the binding set for this size of frame: colour only, the depth is read. */
    createPipelines(hdr: TextureHandle, depth: TextureHandle) {
        const app = this.app;
        const framebuffer = app.createFramebuffer(hdr, null);
        this.framebuffer = framebuffer;
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.puffBuffer);
        setDesc.bindTextureSRV(4, this.textures.noise);
        setDesc.bindTextureSRV(5, this.textures.atlasA);
        setDesc.bindTextureSRV(6, this.textures.atlasB);
        setDesc.bindTextureSRV(7, this.fieldTexture);
        setDesc.bindTextureSRV(8, depth);
        setDesc.bindTextureSRV(9, this.coverTexture);
        setDesc.bindSampler(1, this.airSampler);
        setDesc.bindSampler(2, this.clampSampler);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
        // the steam: normal alpha blending over everything, no depth (it softens against the depth itself)
        const steam = GraphicsPipelineDesc.create(this.steamVS, this.steamPS);
        steam.addBindingLayout(this.layout);
        steam.setDepthState(0, 0, ComparisonFunc.Always);
        steam.setRasterState(CullMode.None, FillMode.Solid, 0);
        steam.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        this.steamPipeline = app.createGraphicsPipelineFromDesc(steam, framebuffer);
        // its shadow multiplies what is there
        const shadow = GraphicsPipelineDesc.create(this.shadowVS, this.shadowPS);
        shadow.addBindingLayout(this.layout);
        shadow.setDepthState(0, 0, ComparisonFunc.Always);
        shadow.setRasterState(CullMode.None, FillMode.Solid, 0);
        shadow.setBlendState(true, BlendFactor.Zero, BlendFactor.SrcColor, BlendOp.Add, BlendFactor.Zero, BlendFactor.One, BlendOp.Add);
        this.shadowPipeline = app.createGraphicsPipelineFromDesc(shadow, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.steamPipeline, this.shadowPipeline, this.framebuffer, this.set.handle]);
        this.steamPipeline = null;
        this.shadowPipeline = null;
        this.framebuffer = null;
        this.set = new BindingSet(null);
    }

    /** After a cut: update() first rebuilds the plume as if the engine had been running steadily up to now (index.js's onJump). */
    jump() {
        this.jumped = true;
        this.snap = true;
    }

    private jumped = false;

    /**
     * Moves the plume on by the frame's dt and gets everything it draws ready (index.js's update and drawSmoke):
     * the puffs, the field, the shadow's map, the constants. `frame` (and tanX, tanY, ahead) must be set first.
     */
    update(commandList: CommandList, light: SteamLight, width: int, height: int) {
        const frame = this.frame;
        const plume = this.plume;
        const world = this.world.value;
        if (this.jumped) {
            plume.reset(frame);
            this.jumped = false;
        }
        plume.advance(frame);
        this.trainInTunnel = world.terrain.lineStateAt(this.engineZ) == LINE_TUNNEL;

        const c = this.constants;
        this.set4(SC_CAM_RIGHT, frame.rightX, frame.rightY, frame.rightZ, 0.0);
        this.set4(SC_CAM_UP, frame.upX, frame.upY, frame.upZ, 0.0);
        // The tearing noise is fixed to the air: it drifts with the breeze and rises with the steam.
        const t = frame.time;
        this.set4(SC_DRIFT, smWrap(-t * 0.045), smWrap(-t * 0.062), smWrap(t * 0.036), this.depthA);
        this.set4(SC_DRIFT_BROAD, smWrap(-t * 0.0255), smWrap(-t * 0.034), smWrap(t * 0.021), this.depthB);
        this.lightSmoke(light);
        // Steam is the brightest thing in a dazzled frame and would burn out to a flat white shape.
        if (light.dazzle != 0.0) {
            const held = 1.0 / (1.0 + light.dazzle * 0.55);
            const slots: int[] = [SC_SUN, SC_SKY, SC_SIDE, SC_GROUND, SC_RIM];
            for (const slot of slots) {
                for (let k = 0; k < 3; k++) {
                    c[slot + k] = <f32>(c[slot + k] * held);
                }
            }
        }
        this.placeSun(light, width, height);
        const mouth = frame.tunnelFactor * (1.0 - 0.8 * light.lamps);
        this.set4(SC_PORTAL, 1.0 * 0.6 * mouth, 0.82 * 0.6 * mouth, 0.58 * 0.6 * mouth, 0.0);
        // no sun reaches round the plume in the bore
        for (let k = 0; k < 3; k++) {
            c[SC_RIM + k] = <f32>(c[SC_RIM + k] * (1.0 - 0.85 * frame.tunnelFactor));
        }
        this.set4(SC_AHEAD, this.ahead[0], this.ahead[1], this.ahead[2], 0.0);

        plume.probeSun(frame, light.lightX, light.lightY, light.lightZ, frame.dt > 0.0 ? 1.0 - skExp(-frame.dt * 3.0) : this.snap ? 1.0 : 0.0);
        this.snap = false;
        plume.evaluate(frame, light.lamps);
        c[SC_SUN_SCREEN + 3] = <f32>plume.aerial;
        plume.shade(light.lightX, light.lightY, light.lightZ);
        const drawn = plume.write(frame, this.puffData);
        this.drawnCount = drawn;
        this.splat(frame);
        this.updateShadow(frame, light);
        this.set4(SC_VIEWPORT, 1.0 / width, 1.0 / height, 0.0, 0.0);

        if (drawn > 0) {
            commandList.writeBuffer(this.puffBuffer, Ref(this.puffData[0]), drawn * PLUME_FLOATS * 4);
        }
        if (this.fieldDirty) {
            commandList.writeTextureLevel(this.fieldTexture, 0, Ref(this.fieldBytes[0]), SM_FIELD_W * 4);
            this.fieldDirty = false;
        }
        if (this.shadowOn) {
            commandList.writeTextureLevel(this.coverTexture, 0, Ref(this.coverBytes[0]), PLUME_GRID * 4);
        }
    }

    /** The reversed depth's constants: a pixel's distance along the view is b / (depth + a). */
    setDepthRange(a: number, b: number) {
        this.depthA = a;
        this.depthB = b;
    }

    private depthA = 0.0;
    private depthB = 1.0;

    /** The shadow, then the steam, over the finished frame (after the water: three draws them last). */
    draw(commandList: CommandList, frame: Frame) {
        const steam = this.steamPipeline;
        const shadow = this.shadowPipeline;
        const framebuffer = this.framebuffer;
        const set = this.set;
        if (!steam || !shadow || !framebuffer || set.isNull()) {
            return;
        }
        if (!this.shadowOn && this.drawnCount == 0) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), SM_FLOAT4S * 16);
        if (this.shadowOn) {
            frame.beginDrawToFramebuffer(shadow, framebuffer);
            frame.drawAddBindingSet(set);
            frame.drawVertices(36);
        }
        if (this.drawnCount > 0) {
            frame.beginDrawToFramebuffer(steam, framebuffer);
            frame.drawAddBindingSet(set);
            frame.drawSetIndexBuffer(this.indexBuffer);
            frame.drawIndexedInstanced(24, this.drawnCount);
        }
    }

    private set4(offset: int, x: number, y: number, z: number, w: number) {
        const c = this.constants;
        c[offset] = <f32>x;
        c[offset + 1] = <f32>y;
        c[offset + 2] = <f32>z;
        c[offset + 3] = <f32>w;
    }

    private set3(offset: int, v: number[], scale: number) {
        const c = this.constants;
        for (let k = 0; k < 3; k++) {
            c[offset + k] = <f32>(v[k] * scale);
        }
    }

    // ---------------------------------------------------------------- lighting.js
    // How the hour colours the steam. Steam hangs above the ground, so it catches the sun a little longer
    // than the land does, and at dusk it takes the colour of the sky around it.
    private lightSmoke(p: SteamLight) {
        const t = p.t;
        const sunUp = smoothstep(-2.4, 2.2, p.sunElevation);
        const evening = smoothstep(0.16, 0.46, t);
        const dusk = smoothstep(0.5, 0.74, t);
        const v: number[] = [0.0, 0.0, 0.0];
        const white: number[] = [0.0, 0.0, 0.0];

        // Key light: the low sun, whitened a little because dense steam scatters many times.
        const sc = p.sunColor;
        const peak = Math.max(sc[0], Math.max(sc[1], sc[2]));
        white[0] = peak * 0.96;
        white[1] = peak * 0.87;
        white[2] = peak * 0.74;
        smLerp3(v, sc, white, lerp(0.4, 0.07, evening));
        this.set3(SC_SUN, v, p.sunIntensity * lerp(0.23, 0.33, evening) * sunUp);

        // Fill from above: the blue of the sky.
        smLerp3(v, p.skyMid, p.skyZenith, 0.35);
        smDesaturate(v, lerp(0.24, 0.24, dusk));
        this.set3(SC_SKY, v, lerp(lerp(0.64, 0.5, evening), 1.16, dusk));

        // Fill from the horizon: warm grey all round.
        smLerp3(v, p.skyHorizonAway, p.skyHorizonSun, 0.38);
        smDesaturate(v, 0.22);
        this.set3(SC_SIDE, v, lerp(lerp(0.36, 0.27, evening), 0.48, dusk));

        // Bounce from the golden land below.
        for (let k = 0; k < 3; k++) {
            v[k] = p.hemiGround[k] * 0.72 + p.fogSun[k] * 0.07;
        }
        this.set3(SC_GROUND, v, 1.0);

        // Forward-scattered light through the thin silhouette: peach-gold, deepening to orange at sunset.
        white[0] = 1.0;
        white[1] = 0.7;
        white[2] = 0.42;
        smLerp3(v, p.skyGlow, white, lerp(0.5, 0.2, evening));
        this.set3(SC_RIM, v, (p.sunIntensity * 0.34 * sunUp + p.glow * 0.38) * lerp(1.0, 0.4, dusk));

        // Looking into the sun, the thick of the plume stands darker than the sky, a warm brown-grey.
        this.set4(SC_CORE, lerp(lerp(0.79, 0.66, evening), 0.92, dusk), lerp(lerp(0.755, 0.52, evening), 0.88, dusk),
            lerp(lerp(0.74, 0.5, evening), 0.9, dusk), 0.0);
        // The underside is a warm grey by day; after sundown a cool, soft grey like the rest.
        this.set4(SC_BELLY, lerp(lerp(0.635, 0.64, evening), 0.84, dusk), lerp(lerp(0.595, 0.56, evening), 0.85, dusk),
            lerp(lerp(0.55, 0.54, evening), 0.9, dusk), 0.0);
        this.set4(SC_GLOW, 1.0 * 0.55, 0.38 * 0.55, 0.08 * 0.55, 0.0);
    }

    // Where the sun falls on screen, for the shader's march toward it. When it is behind the camera the
    // forward-scatter terms are zero anyway, so any stable direction (straight up) will do.
    private placeSun(p: SteamLight, width: int, height: int) {
        const f = this.frame;
        const aspect = width / height;
        const ahead = f.forwardX * p.lightX + f.forwardY * p.lightY + f.forwardZ * p.lightZ;
        if (ahead > 0.15) {
            const x = (f.rightX * p.lightX + f.rightY * p.lightY + f.rightZ * p.lightZ) / ahead / this.tanX;
            const y = (f.upX * p.lightX + f.upY * p.lightY + f.upZ * p.lightZ) / ahead / this.tanY;
            this.set4(SC_SUN_SCREEN, x * 0.5 + 0.5, 0.5 - y * 0.5, aspect, this.constants[SC_SUN_SCREEN + 3]);
        } else {
            this.set4(SC_SUN_SCREEN, 0.5, -4.0, aspect, this.constants[SC_SUN_SCREEN + 3]);
        }
    }

    // ---------------------------------------------------------------- field.js
    // What the whole plume looks like from the camera, at low resolution: how much steam lies along each
    // sight line, and the sunlight on the steam you can actually see there. Splatted on the CPU on purpose:
    // a few hundred soft discs on a 128 x 72 grid.
    private splat(frame: PlumeFrame) {
        const count = this.drawnCount;
        if (count == 0 && this.wasEmpty) return;
        this.wasEmpty = count == 0;
        const W = SM_FIELD_W, H = SM_FIELD_H;
        const thick = this.thick, lit = this.lit, belly = this.belly;
        for (let k = 0; k < W * H; k++) {
            thick[k] = <f32>0.0;
            lit[k] = <f32>SM_UNLIT;
            belly[k] = <f32>0.78;
        }
        const rx = frame.rightX, ry = frame.rightY, rz = frame.rightZ;
        const ux = frame.upX, uy = frame.upY, uz = frame.upZ;
        const fx = frame.forwardX, fy = frame.forwardY, fz = frame.forwardZ;
        const tanX = this.tanX, tanY = this.tanY;
        const list = this.plume.drawList;
        for (let n = 0; n < count; n++) {
            const o = n * PLUME_DRAW_STRIDE;
            const px = list[o], py = list[o + 1], pz = list[o + 2], r = list[o + 3];
            const mass = list[o + 4], drawEro = list[o + 5], brk = list[o + 6], sun = list[o + 7], low = list[o + 8];
            const dx = px - frame.camX, dy = py - frame.camY, dz = pz - frame.camZ;
            const z = dx * fx + dy * fy + dz * fz;
            if (z < r * 0.3 + 0.4) continue;
            const gx = (((dx * rx + dy * ry + dz * rz) / z / tanX) * 0.5 + 0.5) * W - 0.5;
            const gy = (0.5 - ((dx * ux + dy * uy + dz * uz) / z / tanY) * 0.5) * H - 0.5;
            let rad = ((r * 0.94) / z / tanY) * H * 0.5;
            if (gx + rad < 0.0 || gx - rad > W - 1 || gy + rad < 0.0 || gy - rad > H - 1) continue;
            // A puff smaller than a cell keeps its total cover, spread over that cell.
            let energy = 1.0;
            if (rad < 1.1) {
                energy = (rad * rad) / 1.21;
                rad = 1.1;
            }
            rad = Math.min(rad, 36.0);
            // Torn steam is mostly holes, so it counts for much less than its card suggests.
            const depth = mass * (1.0 - 0.55 * drawEro) * (1.0 - 0.62 * brk) * 0.8 * energy;
            const x0: int = Math.max(0.0, Math.ceil(gx - rad)), x1: int = Math.min(W - 1, Math.floor(gx + rad));
            const y0: int = Math.max(0.0, Math.ceil(gy - rad)), y1: int = Math.min(H - 1, Math.floor(gy + rad));
            const inv = 1.0 / (rad * rad);
            for (let y = y0; y <= y1; y++) {
                const qy = (y - gy) * (y - gy) * inv;
                const row = y * W;
                for (let x = x0; x <= x1; x++) {
                    const q = (x - gx) * (x - gx) * inv + qy;
                    if (q >= 1.0) continue;
                    const t = depth * (1.0 - q);
                    const k = row + x;
                    thick[k] = <f32>(thick[k] + t);
                    // Back-to-front "over", so the front of the plume decides what light is seen.
                    const over = t / (1.0 + t);
                    const l: number = lit[k];
                    lit[k] = <f32>(l + (sun - l) * over);
                    const b: number = belly[k];
                    belly[k] = <f32>(b + (low - b) * over);
                }
            }
        }
        const scale = 255.0 / SM_FIELD_RANGE;
        const bytes = this.fieldBytes;
        for (let k = 0; k < W * H; k++) {
            const t = thick[k] * scale;
            bytes[k * 4] = <u8>(t > 255.0 ? 255 : toByte(t));
            bytes[k * 4 + 1] = <u8>toByte(lit[k] * 255.0);
            bytes[k * 4 + 2] = <u8>toByte(belly[k] * 255.0);
        }
        this.fieldDirty = true;
    }

    // ---------------------------------------------------------------- ground-shadow.js
    // The plume's soft shadow on the land: the map that gives the steam its self-shadow already holds, for
    // every ray toward the sun, how much steam stands on it, so the ground only has to look itself up.
    private updateShadow(frame: PlumeFrame, p: SteamLight) {
        // A sun on the horizon smears the shadow out to nothing, and in a tunnel there is no sun at all.
        const strength = smoothstep(2.2, 7.5, p.sunElevation) * (1.0 - frame.tunnelFactor);
        const map = this.plume.sunMap;
        const count = this.drawnCount;
        this.shadowOn = map.valid && strength > 0.01 && !this.trainInTunnel && count > 8;
        if (!this.shadowOn) return;
        const originZ = frame.originZ;
        this.set4(SC_TINT, 0.46, 0.5, 0.63, frame.interior ? 6.0 : -8.0);
        this.set4(SC_REF, map.ref[0], map.ref[1], map.ref[2] - originZ, 0.0);
        this.set4(SC_E1, map.e1[0], map.e1[1], map.e1[2], 0.0);
        this.set4(SC_E2, map.e2[0], map.e2[1], map.e2[2], 0.0);
        this.set4(SC_WIN, map.umin, map.vmin, 1.0 / map.cell, 0.92 * strength);

        const N = PLUME_GRID;
        const grid = map.data, height = map.height;
        const bytes = this.coverBytes;
        for (let k = 0; k < N * N; k++) {
            const t: number = grid[k];
            const a = t * (255.0 / 3.0);
            bytes[k * 4] = <u8>(a > 255.0 ? 255 : toByte(a));
            const h = t > 1e-4 ? height[k] / t : 0.0;
            const b = ((h + SM_HEIGHT_FLOOR) / SM_HEIGHT_SPAN) * 255.0;
            bytes[k * 4 + 1] = <u8>(b < 0.0 ? 0 : b > 255.0 ? 255 : toByte(b));
        }

        // A box around the ground the shadow can land on: where each puff's ray from the sun passes from a
        // little above the rails to a little below them.
        const track = this.world.value.track;
        const list = this.plume.drawList;
        const rise = Math.max(p.lightY, 0.05);
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
        for (let i = 0; i < count; i += 3) {
            const o = i * PLUME_DRAW_STRIDE;
            const px = list[o], py = list[o + 1], pz = list[o + 2], r = list[o + 3];
            const rail = track.Y(pz);
            const low = rail - 7.0, high = Math.max(low + 1.0, Math.min(rail + 3.5, py - 1.2));
            const m = r + 3.0;
            for (let end = 0; end < 2; end++) {
                const y = end == 1 ? high : low;
                const fall = Math.min(Math.max(0.0, py - y) / rise, 140.0);
                const gx = px - p.lightX * fall, gz = pz - p.lightZ * fall;
                if (gx - m < x0) x0 = gx - m;
                if (gx + m > x1) x1 = gx + m;
                if (gz - m < z0) z0 = gz - m;
                if (gz + m > z1) z1 = gz + m;
            }
            if (low < y0) y0 = low;
            if (high > y1) y1 = high;
        }
        this.set4(SC_BOX_CENTRE, (x0 + x1) / 2.0, (y0 + y1) / 2.0, (z0 + z1) / 2.0 - originZ, 0.0);
        this.set4(SC_BOX_SIZE, x1 - x0, y1 - y0, z1 - z0, 0.0);
    }
}

// A Uint8Array's store of a value in 0 .. 255: the integer part.
function toByte(v: number): int {
    const i: int = Math.floor(v);
    return i;
}
