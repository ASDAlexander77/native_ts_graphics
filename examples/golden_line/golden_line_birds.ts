// The Golden Line's birds: a port of golden-line's src/effects/birds.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)).
//
// A few flocks in the middle distance: rooks straggling in a loose crowd, a skein of geese in a ragged V,
// a knot of woodpigeons. Each bird is a small silhouette with a jointed wing that beats from the shoulder,
// the outer half lagging behind, and now and then it glides. At a few pixels across it must still read as
// two wings, never as a black fleck on the lens: each wing keeps a stroke about a pixel wide however
// edge-on it is seen, the haze of the air takes the colour toward the sky with distance, birds too small to
// show a shape fade out, and none is drawn across the train. The flocks fly on the CPU (in the original's
// order of random draws, with its fdlibm trigonometry); shaders/golden_line_birds.hlsl beats the wings.
//
// Imported with `import { Birds } from "./golden_line_birds";` (from examples/).

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList, Frame, GraphicsPipelineDesc } from "../../core/donut";
import { World, smoothstep, lerp, hypot2 } from "./golden_line_world";
import { skSin, skCos, skAtan, skAtan2, skAsin, skTan } from "./golden_line_structkit";

const BD_MAX: int = 48;
const BD_SHOULDER = 0.045;
const BD_ELBOW = 0.21;
const BD_FLOATS: int = 12;            // per bird: pos (xyz, wingspan), dir (yaw, pitch, bank, tint), wing
const BD_CONSTANTS: int = 16;         // BirdConstants: tone, skyTone, camUp, pixel

// mulberry32, as core/rng.js gives it
@final
class BdRand {
    private s: int;
    constructor(seed: int) {
        this.s = seed;
    }
    next(): number {
        this.s = this.s + 0x6d2b79f5;
        let t: int = this.s;
        t = Math.imul(t ^ bdUshr(t, 15), t | 1);
        t = t ^ (t + Math.imul(t ^ bdUshr(t, 7), t | 61));
        const d: number = t ^ bdUshr(t, 14);
        return (d < 0.0 ? d + 4294967296.0 : d) / 4294967296.0;
    }
    range(a: number, b: number): number {
        return a + (b - a) * this.next();
    }
}

function bdUshr(x: int, n: int): int {
    return (x >> n) & ((1 << (32 - n)) - 1);
}

function bdClamp(v: number, a: number, b: number): number {
    return Math.max(a, Math.min(b, v));
}

// ---------------------------------------------------------------- the silhouette

// Unit wingspan, +Z toward the beak: x, y, z and the rim (+1 a wing's leading edge, -1 its trailing edge).
function bdTri(out: f32[], a: number[], b: number[], c: number[]) {
    for (const v of [a, b, c]) {
        out.push(<f32>v[0]);
        out.push(<f32>v[1]);
        out.push(<f32>v[2]);
        out.push(<f32>(v.length > 3 ? v[3] : 0.0));
    }
}

/** The bird's triangles, four floats a corner (birds.js's silhouette()). */
export function birdSilhouette(): f32[] {
    const p: f32[] = [];
    // The body is kept slim: from far off it is the wings that must be seen.
    const nose = [0.0, 0.004, 0.2], crown = [0.0, 0.022, 0.135], neckL = [0.017, 0.0, 0.13], neckR = [-0.017, 0.0, 0.13];
    const back = [0.0, 0.028, 0.01], belly = [0.0, -0.027, 0.015], sideL = [0.034, 0.0, 0.01], sideR = [-0.034, 0.0, 0.01];
    const rump = [0.0, 0.004, -0.15];
    bdTri(p, nose, neckL, crown);
    bdTri(p, nose, crown, neckR);
    bdTri(p, crown, neckL, back);
    bdTri(p, crown, back, neckR);
    bdTri(p, neckL, sideL, back);
    bdTri(p, neckR, back, sideR);
    bdTri(p, back, sideL, rump);
    bdTri(p, back, rump, sideR);
    bdTri(p, nose, belly, neckL);
    bdTri(p, nose, neckR, belly);
    bdTri(p, neckL, belly, sideL);
    bdTri(p, neckR, sideR, belly);
    bdTri(p, belly, rump, sideL);
    bdTri(p, belly, sideR, rump);
    // fanned tail
    bdTri(p, rump, [0.044, 0.0, -0.272], [0.016, 0.0, -0.295]);
    bdTri(p, rump, [0.016, 0.0, -0.295], [-0.016, 0.0, -0.295]);
    bdTri(p, rump, [-0.016, 0.0, -0.295], [-0.044, 0.0, -0.272]);
    for (let k = 0; k < 2; k++) {
        const s = k == 0 ? 1.0 : -1.0;
        const A = [BD_SHOULDER * s, 0.004, 0.082, 1.0], B = [BD_SHOULDER * s, 0.004, -0.082, -1.0];
        const C = [BD_ELBOW * s, 0.004, 0.104, 1.0], D = [BD_ELBOW * s, 0.004, -0.092, -1.0];
        const E = [0.35 * s, 0.004, 0.064, 1.0], F = [0.34 * s, 0.004, -0.074, -1.0], G = [0.5 * s, 0.004, -0.034, 0.0];
        const H = [0.43 * s, 0.004, -0.086, -0.6], I = [0.475 * s, 0.004, -0.074, -0.4];
        bdQuad(p, s, A, B, C, D);
        bdQuad(p, s, C, D, E, F);
        bdQuad(p, s, E, F, G, I);
        bdTri(p, F, I, H);
    }
    return p;
}

function bdQuad(p: f32[], s: number, a: number[], b: number[], c: number[], d: number[]) {
    if (s > 0.0) {
        bdTri(p, a, c, b);
        bdTri(p, b, c, d);
    } else {
        bdTri(p, a, b, c);
        bdTri(p, b, d, c);
    }
}

// ---------------------------------------------------------------- the flocks

@final
class BdKind {
    constructor(public count: int, public span: number, public speed: number, public beat: number, public glide: number,
        public spreadX: number, public spreadY: number, public spreadZ: number, public vee: boolean) {
    }
}

@final
class BdBird {
    ox = 0.0;
    oy = 0.0;
    oz = 0.0;
    phase = 0.0;
    rate = 1.0;
    span = 1.0;
    sway = 0.0;
    glidePhase = 0.0;
    tint = 1.0;
    flap = 0.0;
    amp = 1.0;
}

@final
class BdFlock {
    kind: int = 0;
    active = false;
    x = 0.0;
    y = 0.0;
    z = 0.0;
    heading = 0.0;
    turn = 0.0;
    age = 0.0;
    wander = 0.0;
    birds: BdBird[] = [];
}

// count, wingspan, speed, wingbeats per second, glide share, spread, V formation: rooks, geese, pigeons
function bdKinds(): BdKind[] {
    return [
        new BdKind(13, 1.2, 11.5, 3.1, 0.34, 19.0, 6.0, 34.0, false),
        new BdKind(9, 1.75, 15.5, 2.35, 0.07, 1.4, 0.5, 1.2, true),
        new BdKind(8, 0.86, 14.0, 4.6, 0.24, 9.0, 3.5, 16.0, false),
    ];
}

/** How many flocks are about at the hour t. */
function bdWanted(t: number): int {
    return t > 0.86 ? 0 : t > 0.6 ? 1 : t > 0.44 ? 2 : 3;
}

/** The view the birds are placed for and drawn in: set by the app before scatter() and update(). */
@final
export class BirdView {
    // the camera, true world (z not origin-shifted), and its unit axes
    camX = 0.0;
    camY = 0.0;
    camZ = 0.0;
    rightX = 1.0;
    rightY = 0.0;
    rightZ = 0.0;
    upX = 0.0;
    upY = 1.0;
    upZ = 0.0;
    forwardX = 0.0;
    forwardY = 0.0;
    forwardZ = 1.0;
    tanY = 0.4;                        // tan of half the vertical field of view
    aspect = 1.0;
    height: int = 720;                 // the frame's height in pixels
    originZ = 0.0;
    dt = 0.0;
    t = 0.0;                           // the hour
    skyMid: number[] = [0.0, 0.0, 0.0];
    // the train, per vehicle: position x, y, z (true world), forward x, y, z, length
    vehicles: number[] = [];
}

/** The flocks, and their one instanced draw. */
@final
export class Birds {
    private app: App;
    private world: Shared<World>;
    private rand = new BdRand(2718);
    private kinds = bdKinds();
    private flocks: BdFlock[] = [];
    readonly view = new BirdView();
    private data: f32[] = [];
    private count: int = 0;
    private constants: f32[] = [];
    // the train across the screen (consist ends and vehicle centres)
    private lineX: f32[] = [];
    private lineY: f32[] = [];
    private girth: f32[] = [];
    private inFront: boolean[] = [];

    private shapeBuffer: BufferHandle | null = null;
    private indexBuffer: BufferHandle | null = null;
    private birdBuffer: BufferHandle | null = null;
    private constantBuffer: BufferHandle | null = null;
    private layout: BindingLayoutHandle | null = null;
    private set: BindingSet = new BindingSet(null);
    private vs: ShaderHandle | null = null;
    private ps: ShaderHandle | null = null;
    private pipeline: GraphicsPipelineHandle | null = null;
    private vertexCount: int = 0;

    constructor(app: App, world: Shared<World>) {
        this.app = app;
        this.world = world;
        for (let i = 0; i < BD_MAX * BD_FLOATS; i++) {
            this.data.push(<f32>0.0);
        }
        for (let i = 0; i < BD_CONSTANTS; i++) {
            this.constants.push(<f32>0.0);
        }
        // (the flocks and their birds draw from the stream in the original's order)
        for (let f = 0; f < this.kinds.length; f++) {
            const kind = this.kinds[f];
            const flock = new BdFlock();
            flock.kind = f;
            flock.wander = this.rand.range(0.0, 100.0);
            for (let i = 0; i < kind.count; i++) {
                const bird = new BdBird();
                if (kind.vee) {
                    const rank: int = Math.ceil(i / 2.0);
                    const arm = i % 2 == 0 ? 1.0 : -1.0;
                    const a = this.rand.range(0.85, 1.15);
                    bird.ox = arm * rank * 2.1 * a + this.rand.range(-0.4, 0.4);
                    const b = this.rand.range(0.85, 1.2);
                    bird.oz = -rank * 1.9 * b + this.rand.range(-0.5, 0.5);
                    bird.oy = this.rand.range(-0.45, 0.45) - rank * 0.08;
                    // one arm of the skein always trails
                    if (arm < 0.0 && rank > 3) {
                        bird.ox *= 0.93;
                        bird.oz -= 1.5;
                    }
                } else {
                    bird.ox = this.rand.range(-1.0, 1.0) * kind.spreadX;
                    bird.oy = this.rand.range(-1.0, 1.0) * kind.spreadY;
                    bird.oz = this.rand.range(-1.0, 1.0) * kind.spreadZ;
                }
                bird.phase = this.rand.range(0.0, 6.28);
                bird.rate = this.rand.range(0.9, 1.12);
                bird.span = kind.span * this.rand.range(0.72, 1.2);
                bird.sway = this.rand.range(0.0, 100.0);
                bird.glidePhase = this.rand.range(0.0, 100.0);
                bird.tint = this.rand.range(0.7, 1.35);
                bird.flap = this.rand.range(0.0, 6.28);
                flock.birds.push(bird);
            }
            this.flocks.push(flock);
        }
    }

    /** The shape and instance buffers, the shaders and the binding set. */
    init(commandList: CommandList, sceneGlobals: BufferHandle, shaderFile: string) {
        const app = this.app;
        const shape = birdSilhouette();
        this.vertexCount = shape.length / 4;
        const indices: int[] = [];
        for (let i = 0; i < this.vertexCount; i++) {
            indices.push(i);
        }
        this.shapeBuffer = app.createStaticShaderBuffer(commandList, Ref(shape[0]), shape.length * 4, 16, "BirdShape");
        this.indexBuffer = app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "BirdIndices");
        this.birdBuffer = app.createStructuredBuffer(16, BD_MAX * 3, "Birds");
        this.constantBuffer = app.createVolatileConstantBuffer(BD_CONSTANTS * 4, "BirdConstants");
        this.vs = app.createShader(shaderFile, "bird_vs", ShaderType.Vertex);
        this.ps = app.createShader(shaderFile, "bird_ps", ShaderType.Pixel);
        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutVolatileConstantBuffer(0);
        layoutDesc.layoutVolatileConstantBuffer(1);
        layoutDesc.layoutStructuredBufferSRV(3);
        layoutDesc.layoutStructuredBufferSRV(4);
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, sceneGlobals);
        setDesc.bindEntireConstantBuffer(1, this.constantBuffer);
        setDesc.bindStructuredBufferSRV(3, this.shapeBuffer);
        setDesc.bindStructuredBufferSRV(4, this.birdBuffer);
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
    }

    /** The pipeline, for the frame's HDR framebuffer (depth tested, not written; both faces). */
    createPipelines(framebuffer: FramebufferHandle) {
        const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
        desc.addBindingLayout(this.layout);
        desc.setDepthState(1, 0, ComparisonFunc.Greater);
        desc.setRasterState(CullMode.None, FillMode.Solid, 0);
        desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add, BlendFactor.One, BlendFactor.InvSrcAlpha, BlendOp.Add);
        this.pipeline = this.app.createGraphicsPipelineFromDesc(desc, framebuffer);
    }

    releasePipelines() {
        this.app.releaseResources([this.pipeline]);
        this.pipeline = null;
    }

    // The view's forward, flattened.
    private flatForward(): number[] {
        const v = this.view;
        let n = hypot2(v.forwardX, v.forwardZ);
        if (n == 0.0) n = 1.0;
        return [v.forwardX / n, v.forwardZ / n];
    }

    /** After a cut: the flocks put where this view can see them (birds.js's scatter). */
    scatter() {
        const f = this.flatForward();
        const count = bdWanted(this.view.t);
        const slotD = [92.0, 132.0, 112.0];
        const slotA = [0.17, -0.13, -0.3];
        for (let i = 0; i < this.flocks.length; i++) {
            const flock = this.flocks[i];
            flock.active = false;
            if (i >= count) continue;
            const d = slotD[i] * this.rand.range(0.85, 1.2);
            const a = slotA[i] * this.rand.range(0.8, 1.3);
            this.place(flock, f[0], f[1], d, a);
        }
    }

    /** Put a flock somewhere the camera can see it: out to one side of the view, up in its sky. */
    private place(flock: BdFlock, forwardX: number, forwardZ: number, distance: number, angle: number) {
        const v = this.view;
        const ca = skCos(angle), sa = skSin(angle);
        const dx = forwardX * ca + forwardZ * sa, dz = forwardZ * ca - forwardX * sa;
        flock.x = v.camX + dx * distance;
        flock.z = v.camZ + dz * distance;
        const ground = this.world.value.terrain.height(flock.x, flock.z, false);
        // Aimed at the upper part of the frame (the train lives in the middle and below), well above the
        // land, and never so steeply overhead that a level or climbing camera loses them.
        const pitch = skAsin(bdClamp(v.forwardY, -1.0, 1.0)), half = v.tanY;
        const aim = pitch + skAtan(this.rand.range(0.3, 0.7) * half);
        const wished = Math.max(ground + this.rand.range(18.0, 30.0), v.camY + distance * skTan(bdClamp(aim, 0.05, 0.28)));
        // ... but never out of the top of the frame, unless the land itself leaves no choice.
        const roof = v.camY + distance * skTan(Math.max(0.05, pitch + skAtan(0.76 * half)));
        flock.y = Math.max(ground + 13.0, Math.min(wished, roof));
        // Fly on a slant across the view and away into it, drifting back toward its middle.
        const across = angle > 0.0 ? -1.0 : 1.0, away = this.rand.range(0.8, 1.5);
        const hy = across * forwardZ + away * forwardX + this.rand.range(-0.25, 0.25);
        const hx = -across * forwardX + away * forwardZ + this.rand.range(-0.25, 0.25);
        flock.heading = skAtan2(hy, hx);
        flock.turn = this.rand.range(-0.02, 0.02);
        flock.active = true;
        flock.age = 0.0;
    }

    // A point (render coordinates: z less the origin) on screen: false behind the camera, else x (times the
    // aspect) and y in units of half the screen's height; out[2] its distance along the view.
    private project(x: number, y: number, z: number, out: number[]): boolean {
        const v = this.view;
        const dx = x - v.camX, dy = y - v.camY, dz = z - (v.camZ - v.originZ);
        const depth = dx * v.forwardX + dy * v.forwardY + dz * v.forwardZ;
        out[2] = depth;
        if (depth <= 0.0) return false;
        out[0] = (dx * v.rightX + dy * v.rightY + dz * v.rightZ) / depth / v.tanY;
        out[1] = (dx * v.upX + dy * v.upY + dz * v.upZ) / depth / v.tanY;
        return true;
    }

    // The train as a line across the screen, with the height it takes up on either side of it.
    private surveyTrain() {
        const v = this.view;
        const n: int = v.vehicles.length / 7;
        const spots = n + 2;
        while (this.lineX.length < spots) {
            this.lineX.push(<f32>0.0);
            this.lineY.push(<f32>0.0);
            this.girth.push(<f32>0.0);
            this.inFront.push(false);
        }
        const p = [0.0, 0.0, 0.0];
        for (let i = 0; i < spots; i++) {
            const k: int = Math.min(Math.max(i - 1, 0), n - 1) * 7;
            const len = v.vehicles[k + 6];
            const reach = i == 0 ? len / 2.0 : i == spots - 1 ? -len / 2.0 : 0.0;     // the two ends
            const x = v.vehicles[k] + v.vehicles[k + 3] * reach;
            const y = v.vehicles[k + 1] + v.vehicles[k + 4] * reach + 2.4;
            const z = v.vehicles[k + 2] + v.vehicles[k + 5] * reach - v.originZ;
            this.project(x, y, z, p);
            this.inFront[i] = p[2] > 2.0;
            if (!this.inFront[i]) continue;
            this.girth[i] = <f32>(2.7 / (p[2] * v.tanY));
            this.lineX[i] = <f32>(p[0]);
            this.lineY[i] = <f32>(p[1]);
        }
    }

    /** 0 where the bird would sit on the train .. 1 well clear of it. */
    private clearance(x: number, y: number): number {
        let open = 1.0;
        const spots: int = this.view.vehicles.length / 7 + 2;
        for (let i = 0; i < spots - 1; i++) {
            if (!this.inFront[i] || !this.inFront[i + 1]) continue;
            const ax: number = this.lineX[i], ay: number = this.lineY[i];
            const bx = this.lineX[i + 1] - ax, by = this.lineY[i + 1] - ay;
            let l = bx * bx + by * by;
            if (l == 0.0) l = 1.0;
            const t = bdClamp(((x - ax) * bx + (y - ay) * by) / l, 0.0, 1.0);
            const d = hypot2(x - ax - bx * t, y - ay - by * t);
            const keep = lerp(this.girth[i], this.girth[i + 1], t) + 0.05;     // inverse depth runs straight on screen
            open = Math.min(open, smoothstep(keep, keep + 0.09, d));
        }
        return open;
    }

    /** Flies the flocks on by the view's dt and uploads them (birds.js's update). */
    update(commandList: CommandList) {
        const v = this.view;
        const dt = v.dt;
        const f = this.flatForward();
        const fx = f[0], fz = f[1];
        this.surveyTrain();
        const count = bdWanted(v.t);
        const d = this.data;
        const p = [0.0, 0.0, 0.0];
        let n: int = 0;
        for (let fi = 0; fi < this.flocks.length; fi++) {
            const flock = this.flocks[fi];
            const kind = this.kinds[flock.kind];
            const dx = flock.x - v.camX, dz = flock.z - v.camZ;
            const dist = hypot2(dx, dz);
            const ahead = dx * fx + dz * fz;
            if (!flock.active || dist > 720.0 || (ahead < -90.0 && dist > 220.0)) {
                flock.active = false;
                // Bring a new one in from just outside the frame, well away.
                if (fi < count && dt > 0.0) {
                    const distance = this.rand.range(150.0, 250.0);
                    const sign = this.rand.next() < 0.5 ? -1.0 : 1.0;
                    this.place(flock, fx, fz, distance, sign * this.rand.range(0.48, 0.75));
                }
                if (!flock.active) continue;
            }
            flock.age += dt;
            flock.heading += (flock.turn + 0.035 * skSin(flock.age * 0.21 + flock.wander)) * dt;
            const hx = skSin(flock.heading), hz = skCos(flock.heading);
            flock.x += hx * kind.speed * dt;
            flock.z += hz * kind.speed * dt;
            flock.y += skSin(flock.age * 0.37 + flock.wander) * 0.35 * dt;
            const t = flock.age + flock.wander;
            const loose = kind.vee ? 0.28 : 2.4;
            for (const bird of flock.birds) {
                if (n >= BD_MAX) break;
                const ox = bird.ox + loose * skSin(t * 0.43 + bird.sway);
                const oy = bird.oy + loose * 0.45 * skSin(t * 0.77 + bird.sway * 1.7);
                const oz = bird.oz + loose * skSin(t * 0.31 + bird.sway * 2.9);
                // Stretches of beating, then a short glide on set wings.
                const cycle = skSin(t * 0.9 * bird.rate + bird.glidePhase) * 0.5 + skSin(t * 0.37 + bird.glidePhase * 3.1) * 0.5;
                const gliding = smoothstep(1.0 - kind.glide * 2.1, 1.12 - kind.glide * 2.1, cycle);
                bird.amp += ((1.0 - gliding) - bird.amp) * Math.min(1.0, dt * 7.0);
                bird.flap += dt * kind.beat * bird.rate * 6.2832 * (0.4 + 0.6 * bird.amp);
                const shoulder = lerp(0.16, 0.1 + 0.66 * skSin(bird.flap), bird.amp);
                const elbow = lerp(-0.1, 0.46 * skSin(bird.flap - 1.15), bird.amp);
                const sweep = lerp(0.16, Math.max(0.0, skCos(bird.flap)) * 0.34, bird.amp);
                const o = n * BD_FLOATS;
                d[o] = <f32>(flock.x + hx * oz + hz * ox);
                // The body heaves against the wingbeat.
                d[o + 1] = <f32>(flock.y + oy - skSin(bird.flap) * 0.055 * bird.amp);
                d[o + 2] = <f32>(flock.z + hz * oz - hx * ox - v.originZ);
                d[o + 3] = <f32>bird.span;
                d[o + 4] = <f32>(flock.heading + 0.09 * skSin(t * 0.61 + bird.sway));
                d[o + 5] = <f32>(0.05 * skSin(t * 0.77 + bird.sway * 1.7) - gliding * 0.05);
                d[o + 6] = <f32>bdClamp(0.28 * skSin(t * 0.43 + bird.sway + 1.2) * (kind.vee ? 0.25 : 1.0), -0.5, 0.5);
                d[o + 7] = <f32>bird.tint;
                d[o + 8] = <f32>shoulder;
                d[o + 9] = <f32>elbow;
                d[o + 10] = <f32>sweep;
                // (where it is drawn: the stored, single-precision position)
                let open = 1.0;
                if (this.project(d[o], d[o + 1], d[o + 2], p)) {
                    open = this.clearance(p[0], p[1]);
                }
                d[o + 11] = <f32>open;
                n++;
            }
        }
        this.count = n;
        if (n > 0) {
            commandList.writeBuffer(this.birdBuffer, Ref(d[0]), n * BD_FLOATS * 4);
        }
        // the plumage, and the breath of sky on it, darken into the night
        const night = smoothstep(0.45, 0.8, v.t);
        const c = this.constants;
        const dark = lerp(1.0, 0.45, night);
        c[0] = <f32>(0.036 * dark);
        c[1] = <f32>(0.03 * dark);
        c[2] = <f32>(0.027 * dark);
        const sky = lerp(0.09, 0.07, night);
        for (let k = 0; k < 3; k++) {
            c[4 + k] = <f32>(v.skyMid[k] * sky);
        }
        c[8] = <f32>v.upX;
        c[9] = <f32>v.upY;
        c[10] = <f32>v.upZ;
        // the size of one pixel at one metre
        c[12] = <f32>((2.0 * v.tanY) / Math.max(1, v.height));
    }

    /** The flocks, into the HDR framebuffer (after the water, before the steam). */
    draw(commandList: CommandList, frame: Frame, framebuffer: FramebufferHandle) {
        const pipeline = this.pipeline;
        if (!pipeline || this.count == 0) {
            return;
        }
        commandList.writeBuffer(this.constantBuffer, Ref(this.constants[0]), BD_CONSTANTS * 4);
        frame.beginDrawToFramebuffer(pipeline, framebuffer);
        frame.drawAddBindingSet(this.set);
        frame.drawSetIndexBuffer(this.indexBuffer);
        frame.drawIndexedInstanced(this.vertexCount, this.count);
    }
}
