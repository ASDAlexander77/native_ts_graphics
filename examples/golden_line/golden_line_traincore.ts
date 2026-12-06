// The Golden Line's train, without the GPU: a port of golden-line's src/train/index.js, consist.js (motion),
// ground.js and spill.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)). The vehicles placed along the line, their meshes (golden_line_{loco,tender,coach,cab,saloon}.ts)
// packed into five vertex/index arrays, the contact shadow's profile, the per-frame objects (placements, lamps,
// the fire) and the contact rows, and the draw lists a renderer replays: golden_line_train.ts with Donut,
// examples/golden_line_nri/golden_line_nri_train.ts with NRI.
//
// Imported with `import { TrainCore } from "./golden_line_traincore";` (from examples/golden_line/).

import { World, Track, TerrainMesh, terrainColumns, SEG_TUNNEL, SEG_VIADUCT, SEG_RIVER } from "./golden_line_world";
import { Bucket, CH_COLOR, CH_SURF, CH_PANEL, CH_UV, CH_GL } from "./golden_line_traingeo";
import {
    CONSIST, VEHICLE_SPECS, VT_LOCO, VT_TENDER, VT_COACH, TRAIN_GAP, DRIVER_RADIUS, BOGIE_WHEEL_RADIUS, TENDER_WHEEL_RADIUS,
    COACH_WHEEL_RADIUS, ANCHOR_HEADLAMP, NAME_ROW_V, occludeBody, occludeBoiler, occludeWheels, occludeBogie,
} from "./golden_line_wheels";
import { buildLoco, LocoMeshes, AY, CRANK, MAIN_ROD, DRIVERS, MAIN_AXLE, BOGIE, CONNECTING_X } from "./golden_line_loco";
import { buildTender, TenderMeshes, TENDER_AXLES } from "./golden_line_tender";
import { buildCoach, CoachMeshes, buildCoachShadow, COACH_SHADOW_SOLID, COACH_SHADOW_OPEN, COACH_SHADOW_SEATED } from "./golden_line_coach";
import { buildCab, CAB_FIREMAN_PIVOT } from "./golden_line_cab";
import { SAL_buildSaloon, SAL_Mesh, SAL_CRYSTAL, buildSaloonShadow } from "./golden_line_saloon";

export const TRN_VEHICLES: int = 7;
export const TRN_OBJ_FLOATS: int = 24;           // 6 float4 per object (see TrainObject in the shader)
export const TRN_PAINT_FLOATS: int = 19;          // position, normal, color, surf, panel, uv
export const TRN_LAMP_FLOATS: int = 9;            // position, normal, color
export const TRN_GLASS_FLOATS: int = 10;          // position, normal, window (centre z, kind, id)
export const TRN_CAB_FLOATS: int = 15;            // position, normal, color, cm, uv
export const TRN_SALOON_FLOATS: int = 17;         // position, normal, color, bake, uv, sr
// The coach the window seat is in, and how near (metres) the camera comes before its furnished saloon is
// swapped in for the windows' painted one (index.js's LOD_NEAR).
export const TRN_CAMERA_COACH: int = 3;
export const TRN_LOD_NEAR: number = 34.0;
// The saloon's finishes, as the interior shader numbers them (draw.mode), by SAL_ bucket.
export const TRN_FINISH: int[] = [0, 1, 2, 3, 3, 4, 5, 6, 7, 8];
export const TRN_CONTACT_STEP: number = 0.8;
export const TRN_CONTACT_LEAD: number = 3.5;
export const TRN_CONTACT_TEXELS: int = 2048;
export const TRN_CONTACT_COLS: int = 22;
export const TRN_SPILL_VERTS: int = 2 * 48 * 8 * 6;

// The meshes (the vertex/index arrays a renderer makes buffers of; TM_NONE: no vertices).
export const TM_PAINT: int = 0;
export const TM_LAMP: int = 1;
export const TM_GLASS: int = 2;
export const TM_CAB: int = 3;
export const TM_SALOON: int = 4;
export const TM_COUNT: int = 5;
export const TM_NONE: int = -1;
// The pipelines, in the order the renderers make them; from TP_CAB_SHADOW on, depth only into the sun's
// cascades (without the shadow set).
export const TP_CAB: int = 0;
export const TP_CAB_MIRROR: int = 1;
export const TP_PAINT: int = 2;
export const TP_PAINT_MIRROR: int = 3;
export const TP_SALOON: int = 4;
export const TP_SALOON_TWO: int = 5;
export const TP_GLASS: int = 6;
export const TP_LENS: int = 7;
export const TP_CONTACT: int = 8;
export const TP_CLEAR: int = 9;
export const TP_CRYSTAL: int = 10;
export const TP_HALO: int = 11;
export const TP_SPILL: int = 12;
export const TP_CAB_SHADOW: int = 13;
export const TP_PAINT_SHADOW: int = 14;
export const TP_PROXY_SHADOW: int = 15;
export const TP_COUNT: int = 16;

/** A point on the line (track.js's frameAt). */
export class TrackFrame {
    x = 0.0; y = 0.0; z = 0.0;
    tx = 0.0; ty = 0.0; tz = 1.0;
    sx = 1.0; sz = 0.0;
    curvature = 0.0;
}

export function trackFrameAt(track: Track, s: number, out: TrackFrame): void {
    const z = track.zOfS(s);
    const dx = track.slopeX(z), dy = track.slopeY(z);
    const len = Math.sqrt(dx * dx + dy * dy + 1.0);
    out.x = track.X(z); out.y = track.Y(z); out.z = z;
    out.tx = dx / len; out.ty = dy / len; out.tz = 1.0 / len;
    const hl = Math.sqrt(dx * dx + 1.0);
    out.sx = 1.0 / hl; out.sz = -dx / hl;
    const k = (track.slopeX(z + 6.0) - track.slopeX(z - 6.0)) / 12.0;
    out.curvature = k / Math.pow(1.0 + dx * dx, 1.5);
}

function trnSmooth(e0: number, e1: number, x: number): number {
    const t = Math.max(0.0, Math.min(1.0, (x - e0) / (e1 - e0)));
    return t * t * (3.0 - 2.0 * t);
}

// 3x4 row-major affine matrices.
function trnMul(a: number[], b: number[]): number[] {
    const r: number[] = [];
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 4; j++) {
            let v = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j];
            if (j == 3) v += a[i * 4 + 3];
            r.push(v);
        }
    }
    return r;
}
function trnTranslate(x: number, y: number, z: number): number[] {
    return [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z];
}
function trnRotX(a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    return [1.0, 0.0, 0.0, 0.0, 0.0, c, -s, 0.0, 0.0, s, c, 0.0];
}
function trnRotY(a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0];
}
function trnPoint(m: number[], x: number, y: number, z: number): number[] {
    return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}

/** A range of a vertex/index buffer pair. */
@value
class TrnRange {
    constructor(public readonly firstIndex: int, public readonly indexCount: int) {
    }
}

/** One draw: a mesh range with an object (its placement and state). */
class TrnDraw {
    constructor(public range: TrnRange, public object: int) {
    }
}

class TrnVehicle {
    type: int = 0;
    front = 0.0;
    length = 0.0;
    pivotFront = 0.0;
    pivotRear = 0.0;
    matrix: number[] = [];          // true world (no floating-origin shift)
    forward: number[] = [0.0, 0.0, 1.0];
    curvature = 0.0;
    lamps = 0.0;
    skyOpen = 1.0;
    horizon = -1.0;
    onBridge = false;
}

class TrnGeometry {
    vertices: f32[] = [];
    indices: int[] = [];
    floats: int;
    constructor(floats: int) {
        this.floats = floats;
    }
    add(b: Bucket, channels: int[]): TrnRange {
        const base: int = this.vertices.length / this.floats;
        const n = b.count();
        const data: number[][] = [];
        for (let c = 0; c < channels.length; c++) {
            const src = b.data(channels[c]);
            const copy: number[] = [];
            for (let k = 0; k < src.length; k++) copy.push(src[k]);
            data.push(copy);
        }
        for (let v = 0; v < n; v++) {
            for (let k = 0; k < 3; k++) this.vertices.push(<f32>b.pos[v * 3 + k]);
            for (let k = 0; k < 3; k++) this.vertices.push(<f32>b.nor[v * 3 + k]);
            for (let c = 0; c < channels.length; c++) {
                const ch = channels[c];
                const size: int = ch == CH_COLOR ? 3 : ch == CH_UV ? 2 : 4;
                const d = data[c];
                // (a bucket without the channel, as the shadow stand-ins: zeros)
                for (let k = 0; k < size; k++) this.vertices.push(d.length > 0 ? <f32>d[v * size + k] : <f32>0.0);
            }
        }
        const first = this.indices.length;
        for (let k = 0; k < b.idx.length; k++) this.indices.push(base + b.idx[k]);
        return new TrnRange(first, b.idx.length);
    }
}


/**
 * A draw list: per entry, its pipeline (TP_*), mesh (TM_*), first index and index count (TM_NONE: the
 * vertex count, no indices) and the first two of its four push constants (object, finish).
 */
@final
export class TrnDrawList {
    pipelines: int[] = [];
    meshes: int[] = [];
    firsts: int[] = [];
    counts: int[] = [];
    objects: int[] = [];
    finishes: int[] = [];

    clear(): void {
        this.pipelines = [];
        this.meshes = [];
        this.firsts = [];
        this.counts = [];
        this.objects = [];
        this.finishes = [];
    }

    get length(): int {
        return this.pipelines.length;
    }

    add(pipeline: int, mesh: int, first: int, count: int, object: int, finish: int): void {
        this.pipelines.push(pipeline);
        this.meshes.push(mesh);
        this.firsts.push(first);
        this.counts.push(count);
        this.objects.push(object);
        this.finishes.push(finish);
    }
}

@final
export class TrainCore {
    private world: Shared<World>;
    private vehicles: TrnVehicle[] = [];
    readonly length: number;

    // the meshes (TM_*): interleaved vertices and indices
    paintGeo = new TrnGeometry(TRN_PAINT_FLOATS);
    lampGeo = new TrnGeometry(TRN_LAMP_FLOATS);
    glassGeo = new TrnGeometry(TRN_GLASS_FLOATS);
    cabGeo = new TrnGeometry(TRN_CAB_FLOATS);
    saloonVertices: f32[] = [];
    saloonIndices: int[] = [];
    /** The contact shadow's profile along the train: TRN_CONTACT_TEXELS x 1 RGBA8 texels. */
    profile: int[] = [];
    /** The draw list drawMain, drawLights or drawShadows made last. */
    list = new TrnDrawList();

    private paintDraws: TrnDraw[] = [];
    // the paint draws that cast into the sun's cascades (index.js: not the coach bodies, which their shadow
    // stand-ins replace, nor the coaches' bogies and wheelsets)
    private castDraws: TrnDraw[] = [];
    // the shadow stand-ins (index.js; drawn into the cascades only, double sided): a solid shell for every
    // coach but the camera's, whose shell has its windows open (only the sills and the seat backs' line
    // while the camera sits inside), and the saloon furniture's while it is near
    private proxyDraws: TrnDraw[] = [];
    private openProxy: TrnRange = new TrnRange(0, 0);
    private seatedProxy: TrnRange = new TrnRange(0, 0);
    private furnitureProxy: TrnRange = new TrnRange(0, 0);
    private interior = false;
    private lampDraws: TrnDraw[] = [];
    private glassDraws: TrnDraw[] = [];
    private cabDraws: TrnDraw[] = [];
    private cabObject: int = 0;
    private firemanObject: int = 0;
    // the saloon: its draws (range, finish), the camera coach's painted windows and real panes
    private saloonRanges: TrnRange[] = [];
    private saloonFinishes: int[] = [];
    private crystalRange: TrnRange = new TrnRange(0, 0);
    private cameraGlassDraw: int = -1;
    private clearRange: TrnRange = new TrnRange(0, 0);
    nearInterior = false;
    private halos: int[] = [];          // objects
    private spills: int[] = [];         // objects
    private contactObject: int = 0;
    objectCount: int = 0;
    objects: f32[] = [];

    // the per-frame placements
    private driverObjects: int[] = [];
    private bogieWheelObjects: int[] = [];
    private rodObjects: int[] = [];      // per side: coupling, connecting, crosshead
    private rodSides: number[] = [];
    private rodPhases: number[] = [];
    private tenderWheelObjects: int[] = [];
    private coachBogieObjects: int[] = [];
    private coachWheelObjects: int[] = [];
    private haloSpecs: number[][] = [];  // vehicle, x, y, z, size, r, g, b, strength, facing
    private tailObject: int = 0;
    private tailLensObject: int = 0;
    private bogieObjectState = new TrnVehicle();

    private contactSpan = 0.0;
    contactRows: int = 0;
    private contactFirst: int = -2147483647;
    private contactAnchor = 0.0;
    rowData: f32[] = [];
    private chunks: Shared<TerrainMesh>[] = [];
    private chunkIndices: int[] = [];
    private snap = true;
    spillVisible = false;

    constructor(world: Shared<World>) {
        this.world = world;
        let offset = 0.0;
        for (let k = 0; k < CONSIST.length; k++) {
            const v = new TrnVehicle();
            v.type = CONSIST[k];
            const spec = VEHICLE_SPECS[v.type];
            v.front = offset;
            v.length = spec[0];
            v.pivotFront = spec[1];
            v.pivotRear = spec[2];
            v.matrix = trnTranslate(0.0, 0.0, 0.0);
            this.vehicles.push(v);
            offset += spec[0] + TRAIN_GAP;
        }
        this.length = offset - TRAIN_GAP;
    }

    /** A paint draw that also casts into the sun's cascades. */
    private castPaint(d: TrnDraw): void {
        this.castDraws.push(new TrnDraw(d.range, d.object));
        this.paintDraws.push(d);
    }

    private newObject(): int {
        const k = this.objectCount;
        this.objectCount++;
        for (let i = 0; i < TRN_OBJ_FLOATS; i++) this.objects.push(<f32>0.0);
        return k;
    }

    // The meshes, baked occlusion and all (index.js), the objects that place them, and the contact shadow's
    // profile.
    build(): void {
        const loco = buildLoco();
        occludeBody(loco.body, 1.6, 6.5);
        occludeBoiler(loco.body);
        occludeWheels(loco.driver, DRIVER_RADIUS);
        occludeWheels(loco.driverMain, DRIVER_RADIUS);
        occludeWheels(loco.bogie, BOGIE_WHEEL_RADIUS);
        const tender = buildTender();
        occludeBody(tender.body, 1.42, 3.65);
        occludeWheels(tender.wheel, TENDER_WHEEL_RADIUS);
        const coach = buildCoach();
        occludeBody(coach.body, 1.2, 10.1);
        occludeBogie(coach.bogie);
        occludeWheels(coach.wheelset, COACH_WHEEL_RADIUS);

        const paintCh: int[] = [CH_COLOR, CH_SURF, CH_PANEL, CH_UV];
        const lampCh: int[] = [CH_COLOR];
        const P = new TrnGeometry(TRN_PAINT_FLOATS);
        const Lm = new TrnGeometry(TRN_LAMP_FLOATS);
        const Gl = new TrnGeometry(TRN_GLASS_FLOATS);

        // vehicles 0..6 are objects 0..6
        for (let k = 0; k < TRN_VEHICLES; k++) this.newObject();
        // engine
        this.castPaint(new TrnDraw(P.add(loco.body, paintCh), 0));
        if (loco.lamps.count() > 0) this.lampDraws.push(new TrnDraw(Lm.add(loco.lamps, lampCh), 0));
        const driverRange = P.add(loco.driver, paintCh);
        const driverMainRange = P.add(loco.driverMain, paintCh);
        for (let k = 0; k < DRIVERS.length; k++) {
            const o = this.newObject();
            this.driverObjects.push(o);
            this.castPaint(new TrnDraw(DRIVERS[k] == MAIN_AXLE ? driverMainRange : driverRange, o));
        }
        const bogieRange = P.add(loco.bogie, paintCh);
        for (let k = 0; k < BOGIE.length; k++) {
            const o = this.newObject();
            this.bogieWheelObjects.push(o);
            this.castPaint(new TrnDraw(bogieRange, o));
        }
        for (let k = 0; k < loco.rods.length; k++) {
            const r = loco.rods[k];
            this.rodSides.push(r.s);
            this.rodPhases.push(r.phase);
            const pieces: Bucket[] = [r.coupling, r.connecting, r.crosshead];
            for (let q = 0; q < 3; q++) {
                const o = this.newObject();
                this.rodObjects.push(o);
                this.castPaint(new TrnDraw(P.add(pieces[q], paintCh), o));
            }
        }
        // tender
        this.castPaint(new TrnDraw(P.add(tender.body, paintCh), 1));
        const tenderLamps = tender.lamps;
        if (tenderLamps) this.lampDraws.push(new TrnDraw(Lm.add(tenderLamps as Bucket, lampCh), 1));
        const tenderWheelRange = P.add(tender.wheel, paintCh);
        for (let k = 0; k < TENDER_AXLES.length; k++) {
            const o = this.newObject();
            this.tenderWheelObjects.push(o);
            this.castPaint(new TrnDraw(tenderWheelRange, o));
        }
        // coaches: bodies and glass, bogies and wheelsets on the rails
        const coachRange = P.add(coach.body, paintCh);
        const glassRange = Gl.add(coach.saloonGlass, [CH_GL]);
        const endGlassRange = Gl.add(coach.endGlass, [CH_GL]);
        this.clearRange = glassRange;
        const coachBogieRange = P.add(coach.bogie, paintCh);
        const coachWheelRange = P.add(coach.wheelset, paintCh);
        let last = 0;
        for (let k = 0; k < TRN_VEHICLES; k++) {
            if (this.vehicles[k].type != VT_COACH) continue;
            last = k;
            this.paintDraws.push(new TrnDraw(coachRange, k));
            // (the camera coach's windows give way to its real panes and saloon when the camera is near)
            if (k == TRN_CAMERA_COACH) this.cameraGlassDraw = this.glassDraws.length;
            this.glassDraws.push(new TrnDraw(glassRange, k));
            this.glassDraws.push(new TrnDraw(endGlassRange, k));
            for (let b = 0; b < 2; b++) {
                const o = this.newObject();
                this.coachBogieObjects.push(o);
                this.paintDraws.push(new TrnDraw(coachBogieRange, o));
                for (let w = 0; w < 2; w++) {
                    const ow = this.newObject();
                    this.coachWheelObjects.push(ow);
                    this.paintDraws.push(new TrnDraw(coachWheelRange, ow));
                }
            }
            const spill = this.newObject();
            this.spills.push(spill);
        }
        // the shadow stand-ins
        const solidProxy = P.add(buildCoachShadow(COACH_SHADOW_SOLID), paintCh);
        for (let k = 0; k < TRN_VEHICLES; k++) {
            if (this.vehicles[k].type == VT_COACH && k != TRN_CAMERA_COACH) this.proxyDraws.push(new TrnDraw(solidProxy, k));
        }
        this.openProxy = P.add(buildCoachShadow(COACH_SHADOW_OPEN), paintCh);
        this.seatedProxy = P.add(buildCoachShadow(COACH_SHADOW_SEATED), paintCh);
        this.furnitureProxy = P.add(buildSaloonShadow(), paintCh);
        this.tailObject = this.newObject();
        this.castPaint(new TrnDraw(P.add(coach.tail.body, paintCh), this.tailObject));
        this.tailLensObject = this.newObject();
        this.lampDraws.push(new TrnDraw(Lm.add(coach.tail.lens, lampCh), this.tailLensObject));
        // halos: vehicle, position, size, colour, strength, facing
        this.haloSpecs.push([0.0, ANCHOR_HEADLAMP[0], ANCHOR_HEADLAMP[1], ANCHOR_HEADLAMP[2] + 0.07, 1.7, 1.0, 0.56, 0.18, 2.1, 1.0]);
        this.haloSpecs.push([0.0, 1.02, 1.455, 6.56, 0.55, 1.0, 0.5, 0.14, 0.9, 1.0]);
        this.haloSpecs.push([0.0, -1.02, 1.455, 6.56, 0.55, 1.0, 0.5, 0.14, 0.9, 1.0]);
        this.haloSpecs.push([<number>last, coach.tail.position[0], coach.tail.position[1], coach.tail.position[2], 0.62, 1.0, 0.05, 0.02, 1.3, -1.0]);
        for (let k = 0; k < this.haloSpecs.length; k++) this.halos.push(this.newObject());
        this.contactObject = this.newObject();
        // the footplate and its crew; the top half of the fireman is its own mesh, so that he can work
        const cab = buildCab();
        const Cb = new TrnGeometry(TRN_CAB_FLOATS);
        const cabCh: int[] = [CH_COLOR, CH_SURF, CH_UV];
        this.cabObject = this.newObject();
        this.firemanObject = this.newObject();
        this.cabDraws.push(new TrnDraw(Cb.add(cab.body, cabCh), this.cabObject));
        this.cabDraws.push(new TrnDraw(Cb.add(cab.fireman, cabCh), this.firemanObject));
        // the camera coach's furnished saloon: mahogany and marquetry, velvet armchairs, lamps and glass
        const saloon = SAL_buildSaloon();
        const salV: f32[] = [];
        const salI: int[] = [];
        for (let b = 0; b < saloon.meshes.length; b++) {
            const m = saloon.meshes[b];
            const range = TrainCore.addSaloon(m, salV, salI);
            if (b == SAL_CRYSTAL) {
                this.crystalRange = range;
            } else {
                this.saloonRanges.push(range);
                this.saloonFinishes.push(TRN_FINISH[b]);
            }
        }

        // ---- the contact shadow's profile along the train (ground.js's bakeProfile)
        const span = this.length + TRN_CONTACT_LEAD * 2.0;
        this.contactSpan = span;
        this.contactRows = Math.ceil(span / TRN_CONTACT_STEP) + 2;
        this.profile = this.bakeProfile(span);
        for (let k = 0; k < this.contactRows * 8; k++) this.rowData.push(<f32>0.0);
        this.paintGeo = P;
        this.lampGeo = Lm;
        this.glassGeo = Gl;
        this.cabGeo = Cb;
        this.saloonVertices = salV;
        this.saloonIndices = salI;
    }

    private static addSaloon(m: SAL_Mesh, vertices: f32[], indices: int[]): TrnRange {
        const base: int = vertices.length / TRN_SALOON_FLOATS;
        const n = m.count();
        for (let v = 0; v < n; v++) {
            for (let k = 0; k < 3; k++) vertices.push(<f32>m.pos[v * 3 + k]);
            for (let k = 0; k < 3; k++) vertices.push(<f32>m.nor[v * 3 + k]);
            for (let k = 0; k < 3; k++) vertices.push(<f32>m.color[v * 3 + k]);
            for (let k = 0; k < 4; k++) vertices.push(<f32>m.bake[v * 4 + k]);
            for (let k = 0; k < 2; k++) vertices.push(<f32>m.uv[v * 2 + k]);
            for (let k = 0; k < 2; k++) vertices.push(<f32>m.sr[v * 2 + k]);
        }
        const first = indices.length;
        for (let k = 0; k < m.idx.length; k++) indices.push(base + <int>m.idx[k]);
        return new TrnRange(first, m.idx.length);
    }

    /** Occlusion along the train: r = bodies, g = wheels, from LEAD metres ahead of the front buffer. */
    private bakeProfile(span: number): int[] {
        const axles: number[] = [];   // pairs: metres behind the front buffer, wheel radius
        for (let k = 0; k < this.vehicles.length; k++) {
            const v = this.vehicles[k];
            const middle = v.front + v.length / 2.0;
            if (v.type == VT_LOCO) {
                for (let a = 0; a < DRIVERS.length; a++) { axles.push(middle - DRIVERS[a]); axles.push(DRIVER_RADIUS); }
                axles.push(middle - 4.92); axles.push(BOGIE_WHEEL_RADIUS);
                axles.push(middle - 2.88); axles.push(BOGIE_WHEEL_RADIUS);
            } else if (v.type == VT_TENDER) {
                for (let a = 0; a < TENDER_AXLES.length; a++) { axles.push(middle - TENDER_AXLES[a]); axles.push(TENDER_WHEEL_RADIUS); }
            } else {
                const pivots: number[] = [v.pivotFront, v.pivotRear];
                for (let p = 0; p < 2; p++) {
                    axles.push(v.front + pivots[p] - 1.2); axles.push(COACH_WHEEL_RADIUS);
                    axles.push(v.front + pivots[p] + 1.2); axles.push(COACH_WHEEL_RADIUS);
                }
            }
        }
        const data: int[] = [];
        for (let i = 0; i < TRN_CONTACT_TEXELS; i++) {
            const u = (i / <number>(TRN_CONTACT_TEXELS - 1)) * span - TRN_CONTACT_LEAD;
            let body = 0.0;
            for (let k = 0; k < this.vehicles.length; k++) {
                const v = this.vehicles[k];
                // the engine's frames and the bogies sit lowest; the middle of a coach is slung high
                const whole = TrainCore.cover(u, v.front + 0.25, v.front + v.length - 0.25, 0.75);
                let low = 0.0;
                if (v.type == VT_LOCO) low = TrainCore.cover(u, v.front + 0.9, v.front + v.length - 0.9, 0.9);
                else if (v.type == VT_TENDER) low = TrainCore.cover(u, v.front + 0.6, v.front + v.length - 0.6, 0.7);
                else {
                    low = Math.max(low, TrainCore.cover(u, v.front + v.pivotFront - 2.2, v.front + v.pivotFront + 2.2, 0.9));
                    low = Math.max(low, TrainCore.cover(u, v.front + v.pivotRear - 2.2, v.front + v.pivotRear + 2.2, 0.9));
                }
                body = Math.max(body, whole * (0.74 + 0.26 * low));
            }
            // the couplings between vehicles are still well covered overhead
            for (let k = 1; k < this.vehicles.length; k++) {
                const at = this.vehicles[k].front;
                body = Math.max(body, 0.7 * TrainCore.cover(u, at - 1.1, at + 0.6, 0.5));
            }
            let wheel = 0.0;
            for (let a = 0; a < axles.length; a += 2) {
                const reach = 0.2 + axles[a + 1] * 0.34;
                const q = (u - axles[a]) / reach;
                wheel += Math.exp(-(q * q));
            }
            const r: int = Math.round(Math.min(1.0, body) * 255.0);
            const gr: int = Math.round(Math.min(1.0, wheel) * 255.0);
            data.push(r | (gr << 8) | (255 << 24));
        }
        return data;
    }

    private static cover(u: number, from: number, to: number, spread: number): number {
        return trnSmooth(from - spread, from + spread, u) * (1.0 - trnSmooth(to - spread, to + spread, u));
    }

    // The terrain chunks, for the baked hill shadow along the line.
    addChunk(index: int, mesh: Shared<TerrainMesh>) {
        this.removeChunk(index);
        this.chunks.push(mesh);
        this.chunkIndices.push(index);
    }
    removeChunk(index: int) {
        const kept: Shared<TerrainMesh>[] = [];
        const keptIndices: int[] = [];
        for (let k = 0; k < this.chunks.length; k++) {
            if (this.chunkIndices[k] != index) {
                kept.push(this.chunks[k]);
                keptIndices.push(this.chunkIndices[k]);
            }
        }
        this.chunks = kept;
        this.chunkIndices = keptIndices;
    }

    /** The baked skyline tangent toward the sun on the line at z (or -1 where no chunk has it). */
    private horizonAt(z: number): number {
        const cols = terrainColumns();
        let centre = 0;
        for (let c = 0; c < cols.length; c++) {
            if (Math.abs(cols[c]) < Math.abs(cols[centre])) centre = c;
        }
        const nc = cols.length;
        for (let k = 0; k < this.chunks.length; k++) {
            const m = this.chunks[k].value;
            const nr: int = m.vertexCount / nc;
            const zl = z - m.z0;
            const first: number = m.position[centre * 3 + 2];
            const lastZ: number = m.position[((nr - 1) * nc + centre) * 3 + 2];
            if (zl < first || zl > lastZ) continue;
            for (let j = 0; j < nr - 1; j++) {
                const za: number = m.position[(j * nc + centre) * 3 + 2];
                const zb: number = m.position[((j + 1) * nc + centre) * 3 + 2];
                if (zl >= za && zl <= zb) {
                    const t = zb > za ? (zl - za) / (zb - za) : 0.0;
                    const ha: number = m.extra[(j * nc + centre) * 4 + 3];
                    const hb: number = m.extra[((j + 1) * nc + centre) * 4 + 3];
                    return Math.max(-1.0, Math.min(4.0, ha + (hb - ha) * t));
                }
            }
        }
        return -1.0;
    }

    /** How deep in a tunnel z is (0 outside), and whether it is on a bridge. */
    private tunnelDepth(z: number): number {
        const terrain = this.world.value.terrain;
        for (const segIndex of terrain.near(z)) {
            const seg = terrain.layout.segments[segIndex];
            if (seg.type == SEG_TUNNEL) {
                const f = terrain.tunnelSpan(seg);
                if (z > f.spanA && z < f.spanB) {
                    return trnSmooth(-4.0, 16.0, Math.min(z - f.spanA, f.spanB - z));
                }
            }
        }
        return 0.0;
    }
    private onBridge(z: number): boolean {
        const terrain = this.world.value.terrain;
        for (const segIndex of terrain.near(z)) {
            const seg = terrain.layout.segments[segIndex];
            if (seg.type == SEG_VIADUCT || seg.type == SEG_RIVER) {
                const f = terrain.bridgeSpan(seg);
                if (z > f.spanA && z < f.spanB) return true;
            }
        }
        return false;
    }

    private setObject(k: int, m: number[], originZ: number, v: TrnVehicle) {
        const o = k * TRN_OBJ_FLOATS;
        const out = this.objects;
        for (let i = 0; i < 12; i++) out[o + i] = <f32>m[i];
        out[o + 11] = <f32>(m[11] - originZ);
        out[o + 12] = <f32>v.lamps;
        out[o + 13] = <f32>v.skyOpen;
        out[o + 14] = <f32>v.horizon;
    }

    /**
     * The engine's headlight for a train placed by place() with its front buffer at sFront (train/index.js's
     * lights): [lamp x, y, z, aim x, y, z (true world), intensity in candela]. It shines on a point of the line
     * 15 m ahead, a little below the rail, and comes up with the engine's lamps.
     */
    headlight(sFront: number): number[] {
        const p = this.vehiclePoint(0, 0.0, ANCHOR_HEADLAMP[1], ANCHOR_HEADLAMP[2] + 0.12);
        const f = new TrackFrame();
        trackFrameAt(this.world.value.track, sFront + 15.0, f);
        const lit = trnSmooth(0.08, 0.75, this.vehicles[0].lamps);
        return [p[0], p[1], p[2], f.x, f.y - 0.35, f.z, 185.0 * lit];
    }

    /** A new view (train/index.js's onCut): the next update settles at once instead of easing. */
    cut() {
        this.snap = true;
    }

    /**
     * Places every vehicle for a train whose front buffer is at arc length sFront (consist.js's update):
     * before the camera, which may ride in it.
     */
    place(sFront: number, time: number, speed: number, dt: number, baseLamps: number, jumped: boolean) {
        if (jumped) this.snap = true;
        const track = this.world.value.track;
        const a = new TrackFrame(), b = new TrackFrame();
        const life = Math.min(1.0, speed / 14.0);
        for (let k = 0; k < this.vehicles.length; k++) {
            const v = this.vehicles[k];
            trackFrameAt(track, sFront - v.front - v.pivotFront, a);
            trackFrameAt(track, sFront - v.front - v.pivotRear, b);
            const t = (v.length / 2.0 - v.pivotFront) / (v.pivotRear - v.pivotFront);
            let px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
            const pz = a.z + (b.z - a.z) * t;
            let zx = a.x - b.x, zy = a.y - b.y, zz = a.z - b.z;
            const zl = Math.sqrt(zx * zx + zy * zy + zz * zz);
            zx /= zl; zy /= zl; zz /= zl;
            // x = up x z, y = z x x
            let xx = zz, xz = -zx;
            const xl = Math.sqrt(xx * xx + xz * xz);
            xx /= xl; xz /= xl;
            const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;
            v.curvature = (a.curvature + b.curvature) / 2.0;
            const phase = k * 2.37;
            const roll = life * (0.0042 * Math.sin(time * 2.1 + phase) + 0.0017 * Math.sin(time * 7.3 + phase * 3.0))
                - v.curvature * Math.min(speed * speed, 600.0) * 0.012;
            py += life * (0.007 * Math.sin(time * 9.4 + phase) + 0.004 * Math.sin(time * 15.7 + phase * 5.0));
            // basis columns x, y, z, then the roll about the local z
            const c = Math.cos(roll), s = Math.sin(roll);
            const rx0 = xx * c + yx * s, rx1 = yy * s, rx2 = xz * c + yz * s;
            const ry0 = -xx * s + yx * c, ry1 = yy * c, ry2 = -xz * s + yz * c;
            v.matrix = [rx0, ry0, zx, px, rx1, ry1, zy, py, rx2, ry2, zz, pz];
            v.forward = [zx, zy, zz];

            // lamps, the tunnel's dark and the hills' shadow
            const depth = this.tunnelDepth(pz);
            v.onBridge = this.onBridge(pz);
            v.lamps = Math.max(baseLamps, depth * 0.9);
            v.skyOpen = 1.0 - 0.93 * depth;
            const h = v.onBridge ? -1.0 : this.horizonAt(pz);
            v.horizon = this.snap ? h : v.horizon + (h - v.horizon) * (1.0 - Math.exp(-dt * 6.0));
        }
    }

    /** A point given in a vehicle's own frame, in true world metres (consist.js's localToWorld). */
    vehiclePoint(k: int, x: number, y: number, z: number): number[] {
        return trnPoint(this.vehicles[k].matrix, x, y, z);
    }

    /** How many vehicles the train has. */
    vehicleCount(): int {
        return this.vehicles.length;
    }

    /** A vehicle's length (metres). */
    vehicleLength(k: int): number {
        return this.vehicles[k].length;
    }

    /** A vehicle's forward (consist.js's v.forward: along the line, before its roll). */
    vehicleForward(k: int): number[] {
        const f = this.vehicles[k].forward;
        return [f[0], f[1], f[2]];
    }

    /** A vehicle's pose, true world: 3 x 4, by rows (columns: its x, y and z axes, then its position). */
    vehicleMatrix(k: int): number[] {
        const m = this.vehicles[k].matrix;
        const out: number[] = [];
        for (let i = 0; i < 12; i++) {
            out.push(m[i]);
        }
        return out;
    }

    /** A vehicle's up. */
    vehicleUp(k: int): number[] {
        const m = this.vehicles[k].matrix;
        return [m[1], m[5], m[9]];
    }

    /**
     * For the train placed by place(): drives the wheels and rods, and runs the lamps and the fire
     * (index.js's per-frame work): the objects and the contact rows, for the renderer to
     * copy in. The eye is in render space (relative to the floating origin);
     * `interior` says it sits in the camera coach.
     */
    update(sFront: number, time: number, speed: number, dt: number, originZ: number,
        baseLamps: number, eyeX: number, eyeY: number, eyeZ: number, interior: boolean) {
        const track = this.world.value.track;
        for (let k = 0; k < this.vehicles.length; k++) {
            const v = this.vehicles[k];
            this.setObject(k, v.matrix, originZ, v);
            // which coach name to letter, and the windows' seed
            if (v.type == VT_COACH) this.objects[k * TRN_OBJ_FLOATS + 15] = <f32>(((k - 2) % 5) * NAME_ROW_V);
            this.objects[k * TRN_OBJ_FLOATS + 18] = <f32>(k * 1.37);
        }
        // the furnished saloon is swapped in near the camera coach, or while the camera sits in it
        const seat = this.vehicles[TRN_CAMERA_COACH].matrix;
        const dx = eyeX - seat[3], dy = eyeY - seat[7], dz = eyeZ + originZ - seat[11];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        this.nearInterior = interior || d < (this.nearInterior ? TRN_LOD_NEAR + 3.0 : TRN_LOD_NEAR - 3.0);
        this.interior = interior;
        const engine = this.vehicles[0];
        const flicker = 0.82 + 0.11 * Math.sin(time * 7.3) * Math.sin(time * 3.1 + 1.7) + 0.07 * Math.sin(time * 17.9 + 0.6) * Math.sin(time * 11.3);
        const fire = flicker * (0.55 + 0.45 * engine.lamps);
        for (let k = 0; k < TRN_VEHICLES; k++) this.objects[k * TRN_OBJ_FLOATS + 16] = <f32>fire;
        // the fire breathes on the exhaust beat too: a quick shiver on top of the slow wander
        const hearth = flicker + 0.07 * Math.sin(time * 31.7) * Math.sin(time * 8.9 + 2.1);
        this.setObject(this.cabObject, engine.matrix, originZ, engine);
        this.objects[this.cabObject * TRN_OBJ_FLOATS + 18] = <f32>hearth;
        // the fireman: a stroke of the shovel toward the hole every few seconds, otherwise only breathing
        const stroke = time % 4.6;
        const sw = stroke < 1.7 ? Math.sin((stroke / 1.7) * Math.PI) : 0.0;
        const swing = sw * sw;
        // three's Euler XYZ about the hips (R = Rx Ry), the mesh placed so that the hips stay put
        const turn = trnMul(trnRotX(0.11 * swing + 0.008 * Math.sin(time * 1.9)), trnRotY(-0.09 * swing));
        const hx = CAB_FIREMAN_PIVOT[0], hy = CAB_FIREMAN_PIVOT[1], hz = CAB_FIREMAN_PIVOT[2];
        const moved = trnPoint(turn, hx, hy, hz);
        const at = trnTranslate(hx - moved[0], hy - moved[1], hz - moved[2]);
        this.setObject(this.firemanObject, trnMul(engine.matrix, trnMul(at, turn)), originZ, engine);
        this.objects[this.firemanObject * TRN_OBJ_FLOATS + 18] = <f32>hearth;

        // engine: wheels turn at ground speed, rods follow the exact crank geometry
        const angle = sFront / DRIVER_RADIUS;
        for (let k = 0; k < DRIVERS.length; k++) {
            const m = trnMul(engine.matrix, trnMul(trnTranslate(0.0, AY, DRIVERS[k]), trnRotX(angle % (Math.PI * 2.0))));
            this.setObject(this.driverObjects[k], m, originZ, engine);
            this.objects[this.driverObjects[k] * TRN_OBJ_FLOATS + 16] = <f32>fire;
        }
        const bogieAngle = (sFront / BOGIE_WHEEL_RADIUS) % (Math.PI * 2.0);
        for (let k = 0; k < BOGIE.length; k++) {
            const m = trnMul(engine.matrix, trnMul(trnTranslate(0.0, BOGIE_WHEEL_RADIUS, BOGIE[k]), trnRotX(bogieAngle)));
            this.setObject(this.bogieWheelObjects[k], m, originZ, engine);
        }
        for (let r = 0; r < this.rodSides.length; r++) {
            const ang = angle + this.rodPhases[r];
            const py = -CRANK * Math.sin(ang), pz = CRANK * Math.cos(ang);
            const reach = Math.sqrt(MAIN_ROD * MAIN_ROD - py * py);
            const coupling = trnMul(engine.matrix, trnTranslate(0.0, py, pz));
            const connecting = trnMul(engine.matrix, trnMul(trnTranslate(this.rodSides[r] * CONNECTING_X, AY + py, MAIN_AXLE + pz), trnRotX(Math.asin(py / MAIN_ROD))));
            const crosshead = trnMul(engine.matrix, trnTranslate(0.0, AY, MAIN_AXLE + pz + reach));
            this.setObject(this.rodObjects[r * 3], coupling, originZ, engine);
            this.setObject(this.rodObjects[r * 3 + 1], connecting, originZ, engine);
            this.setObject(this.rodObjects[r * 3 + 2], crosshead, originZ, engine);
        }
        // tender
        const tenderV = this.vehicles[1];
        const tenderAngle = (sFront / TENDER_WHEEL_RADIUS) % (Math.PI * 2.0);
        for (let k = 0; k < TENDER_AXLES.length; k++) {
            const m = trnMul(tenderV.matrix, trnMul(trnTranslate(0.0, TENDER_WHEEL_RADIUS, TENDER_AXLES[k]), trnRotX(tenderAngle + k * 1.9)));
            this.setObject(this.tenderWheelObjects[k], m, originZ, tenderV);
        }
        // coach bogies on the rails (they do not roll with the bodies)
        const coachAngle = (sFront / COACH_WHEEL_RADIUS) % (Math.PI * 2.0);
        const bs = this.bogieObjectState;
        bs.lamps = 0.0; bs.skyOpen = 0.0; bs.horizon = 0.0;
        let coaches = 0;
        for (let k = 0; k < TRN_VEHICLES; k++) {
            const v = this.vehicles[k];
            if (v.type != VT_COACH) continue;
            bs.lamps += v.lamps; bs.skyOpen += v.skyOpen; bs.horizon += v.horizon;
            coaches++;
        }
        bs.lamps /= coaches; bs.skyOpen /= coaches; bs.horizon /= coaches;
        let bogie = 0, wheel = 0, spill = 0;
        const f = new TrackFrame();
        let lastCoach = 0;
        let spillSum = 0.0;
        for (let k = 0; k < TRN_VEHICLES; k++) {
            const v = this.vehicles[k];
            if (v.type != VT_COACH) continue;
            lastCoach = k;
            const pivots: number[] = [v.pivotFront, v.pivotRear];
            for (let p = 0; p < 2; p++) {
                trackFrameAt(track, sFront - v.front - pivots[p], f);
                // basis: z the tangent, x the horizontal side, y = z x x
                const bx = f.sx, bz = f.sz;
                let yx = f.ty * bz, yy = f.tz * bx - f.tx * bz, yz = -f.ty * bx;
                const yl = Math.sqrt(yx * yx + yy * yy + yz * yz);
                yx /= yl; yy /= yl; yz /= yl;
                const m = [bx, yx, f.tx, f.x, 0.0, yy, f.ty, f.y, bz, yz, f.tz, f.z];
                this.setObject(this.coachBogieObjects[bogie], m, originZ, bs);
                bogie++;
                const dzs: number[] = [1.2, -1.2];
                for (let w = 0; w < 2; w++) {
                    const mw = trnMul(m, trnMul(trnTranslate(0.0, COACH_WHEEL_RADIUS, dzs[w]), trnRotX(coachAngle + wheel * 0.83)));
                    this.setObject(this.coachWheelObjects[wheel], mw, originZ, bs);
                    wheel++;
                }
            }
            // the window light on the ballast: nothing to light on a viaduct
            const so = this.spills[spill];
            this.setObject(so, v.matrix, originZ, v);
            if (v.onBridge) {
                for (let i = 0; i < 12; i++) this.objects[so * TRN_OBJ_FLOATS + i] = <f32>0.0;
            }
            spill++;
            spillSum += v.lamps;
        }
        const spillLevel = Math.max(0.0, Math.min(1.0, (spillSum / coaches - 0.35) / 0.6));
        this.spillVisible = spillLevel > 0.004 && baseLamps > 0.35;
        for (let k = 0; k < this.spills.length; k++) this.objects[this.spills[k] * TRN_OBJ_FLOATS + 17] = <f32>spillLevel;

        // the tail lamp burns day and night
        const tail = this.vehicles[lastCoach];
        this.setObject(this.tailObject, tail.matrix, originZ, tail);
        this.setObject(this.tailLensObject, tail.matrix, originZ, tail);
        this.objects[this.tailLensObject * TRN_OBJ_FLOATS + 12] = <f32>Math.max(0.35, tail.lamps);

        // halos
        for (let h = 0; h < this.haloSpecs.length; h++) {
            const spec = this.haloSpecs[h];
            const v = this.vehicles[<int>spec[0]];
            const p = trnPoint(v.matrix, spec[1], spec[2], spec[3]);
            // (the eye is relative to the floating origin, the vehicles are not)
            let cx = eyeX - p[0], cy = eyeY - p[1], cz = eyeZ + originZ - p[2];
            const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
            cx /= cl; cy /= cl; cz /= cl;
            const facingK = spec[9];
            const facing = trnSmooth(-0.1, 0.8, (cx * v.forward[0] + cy * v.forward[1] + cz * v.forward[2]) * facingK);
            const level = facingK < 0.0 ? Math.max(0.12, v.lamps) : trnSmooth(0.1, 0.9, v.lamps);
            const o = this.halos[h];
            this.setObject(o, trnTranslate(p[0], p[1], p[2]), originZ, v);
            const out = this.objects;
            out[o * TRN_OBJ_FLOATS + 17] = <f32>(spec[8] * level * facing);
            out[o * TRN_OBJ_FLOATS + 20] = <f32>spec[5];
            out[o * TRN_OBJ_FLOATS + 21] = <f32>spec[6];
            out[o * TRN_OBJ_FLOATS + 22] = <f32>spec[7];
            out[o * TRN_OBJ_FLOATS + 23] = <f32>spec[4];
        }

        // the contact shadow: rows on a grid fixed to the line
        const row0: int = Math.floor((sFront - this.length - TRN_CONTACT_LEAD) / TRN_CONTACT_STEP);
        if (row0 != this.contactFirst) {
            this.contactFirst = row0;
            this.rebuildRows(row0);
        }
        const co = this.contactObject * TRN_OBJ_FLOATS;
        for (let i = 0; i < 12; i++) this.objects[co + i] = <f32>0.0;
        this.objects[co + 18] = <f32>(sFront - row0 * TRN_CONTACT_STEP);
        this.objects[co + 19] = <f32>this.contactSpan;
        // the rows are relative to the floating origin
        const rd = this.rowData;
        for (let j = 0; j < this.contactRows; j++) {
            rd[j * 8 + 2] = <f32>(this.rowTrueZ[j] - originZ);
        }
        this.snap = false;
    }

    private rowTrueZ: number[] = [];

    private rebuildRows(row0: int) {
        const f = new TrackFrame();
        const track = this.world.value.track;
        const rd = this.rowData;
        this.rowTrueZ = [];
        for (let j = 0; j < this.contactRows; j++) {
            trackFrameAt(track, (row0 + j) * TRN_CONTACT_STEP, f);
            rd[j * 8] = <f32>f.x;
            rd[j * 8 + 1] = <f32>f.y;
            rd[j * 8 + 3] = <f32>f.sx;
            rd[j * 8 + 4] = <f32>f.sz;
            this.rowTrueZ.push(f.z);
        }
    }

    // ---------------------------------------------------------------- the draw lists

    /** The train's solid parts, its glass and lenses, and the contact shadow under it. */
    drawMain(mirror: boolean): void {
        const list = this.list;
        list.clear();
        for (let k = 0; k < this.cabDraws.length; k++) {
            const d = this.cabDraws[k];
            list.add(mirror ? TP_CAB_MIRROR : TP_CAB, TM_CAB, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        for (let k = 0; k < this.paintDraws.length; k++) {
            const d = this.paintDraws[k];
            list.add(mirror ? TP_PAINT_MIRROR : TP_PAINT, TM_PAINT, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        const furnished = this.nearInterior && !mirror;
        if (furnished) {
            // matte sheets, prints and lace, and the shades are seen from both sides: after the rest
            for (let pass = 0; pass < 2; pass++) {
                for (let k = 0; k < this.saloonRanges.length; k++) {
                    const finish = this.saloonFinishes[k];
                    const two = finish == 5 || finish == 6 || finish == 7;
                    if (two != (pass == 1)) continue;
                    const r = this.saloonRanges[k];
                    list.add(pass == 0 ? TP_SALOON : TP_SALOON_TWO, TM_SALOON, r.firstIndex, r.indexCount, TRN_CAMERA_COACH, finish);
                }
            }
        }
        for (let k = 0; k < this.glassDraws.length; k++) {
            if (furnished && k == this.cameraGlassDraw) continue;
            const d = this.glassDraws[k];
            list.add(TP_GLASS, TM_GLASS, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        for (let k = 0; k < this.lampDraws.length; k++) {
            const d = this.lampDraws[k];
            list.add(TP_LENS, TM_LAMP, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        if (!mirror) {
            list.add(TP_CONTACT, TM_NONE, 0, (this.contactRows - 1) * (TRN_CONTACT_COLS - 1) * 6, this.contactObject, 0);
        }
    }

    /** The lamps' halos and, after dark, the window light on the ballast: additive, after the sky. */
    drawLights(mirror: boolean): void {
        const list = this.list;
        list.clear();
        // the camera coach's real panes, then the glassware on the tables (index.js's render orders 2, 3)
        if (this.nearInterior && !mirror) {
            list.add(TP_CLEAR, TM_GLASS, this.clearRange.firstIndex, this.clearRange.indexCount, TRN_CAMERA_COACH, 0);
            list.add(TP_CRYSTAL, TM_SALOON, this.crystalRange.firstIndex, this.crystalRange.indexCount, TRN_CAMERA_COACH, 0);
        }
        for (let k = 0; k < this.halos.length; k++) {
            list.add(TP_HALO, TM_NONE, 0, 6, this.halos[k], 0);
        }
        if (this.spillVisible && !mirror) {
            for (let k = 0; k < this.spills.length; k++) {
                list.add(TP_SPILL, TM_NONE, 0, TRN_SPILL_VERTS, this.spills[k], 0);
            }
        }
    }

    /** The train into a sun cascade: the engine, tender and tail lamp as drawn, the footplate and its crew. */
    drawShadows(): void {
        const list = this.list;
        list.clear();
        for (let k = 0; k < this.cabDraws.length; k++) {
            const d = this.cabDraws[k];
            list.add(TP_CAB_SHADOW, TM_CAB, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        for (let k = 0; k < this.castDraws.length; k++) {
            const d = this.castDraws[k];
            list.add(TP_PAINT_SHADOW, TM_PAINT, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        for (let k = 0; k < this.proxyDraws.length; k++) {
            const d = this.proxyDraws[k];
            list.add(TP_PROXY_SHADOW, TM_PAINT, d.range.firstIndex, d.range.indexCount, d.object, 0);
        }
        const shell = this.interior ? this.seatedProxy : this.openProxy;
        list.add(TP_PROXY_SHADOW, TM_PAINT, shell.firstIndex, shell.indexCount, TRN_CAMERA_COACH, 0);
        if (this.nearInterior && !this.interior) {
            list.add(TP_PROXY_SHADOW, TM_PAINT, this.furnitureProxy.firstIndex, this.furnitureProxy.indexCount, TRN_CAMERA_COACH, 0);
        }
    }
}
