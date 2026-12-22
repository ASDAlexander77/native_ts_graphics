// The Golden Line's camera shots: a port of golden-line's src/camera/shots.js and the manual half of
// src/camera/cameraman.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)).
//
// Six rigs: the drone chase (and the composed opening take), the camera beside the rails by a telegraph
// pole, the viaduct seen small in its valley, the way out of a tunnel, the window seat and the driver's
// cab. Each one knows when the world suits it (fits), where to send the train if it doesn't (place), and
// how to move while it is on screen (update, writing a ShotPose). All positions are true world
// coordinates; the window seat and the cab answer in their vehicle's own frame (ShotPose.vehicle), which
// the app turns into the world with the train. The Cameraman holds the running rig and composes shots as
// the original's capture tools do (compose: the same random draws, then the shot played `at` seconds in,
// frame by frame at 60 Hz, as the original's composeNow steps it). The director (cutting between shots on
// its own, sending the train down the line) is not ported yet.
//
// Imported with `import { Cameraman, ShotOptions, ShotPose, SHOT_DRONE, ... } from "./golden_line_shots";`.

import {
    World, Track, Terrain, Rng, Biome, Feature, hashFloat, hypot2, hypot3, lerp, smoothstep, saturate,
    SEG_TUNNEL, SEG_VIADUCT, LINE_GROUND, LINE_TUNNEL, NO_WATER,
} from "./golden_line_world";
import { skSin, skCos, skTan, skAtan, skAtan2, skExp } from "./golden_line_structkit";
import { CONSIST, VEHICLE_SPECS, TRAIN_GAP, COACH_WINDOW_CENTRES } from "./golden_line_wheels";
import { LS_MILE_QUARTER, LS_POLE_SPACING } from "./golden_line_lineside";

export const SHOT_DRONE: int = 0;
export const SHOT_TRACKSIDE: int = 1;
export const SHOT_BRIDGE: int = 2;
export const SHOT_INTERIOR: int = 3;
export const SHOT_TUNNEL: int = 4;
export const SHOT_CAB: int = 5;
export const SHOT_NAMES: string[] = ["drone", "trackside", "bridge", "interior", "tunnel", "cab"];
// [minTime, maxTime]: how long a shot runs (the director's cut; drawn on every shot all the same)
const SH_TIMES: number[] = [7.0, 10.0, 7.2, 9.0, 7.5, 10.0, 6.5, 9.5, 8.2, 9.6, 8.0, 10.0];
// [yaw, pitch]: how far the mouse may turn the lens off the shot (radians each way)
const SH_LOOK: number[] = [3.141592653589793, 0.9, 3.141592653589793, 0.7, 3.141592653589793, 0.7, 2.3, 0.75,
    3.141592653589793, 0.6, 2.4, 0.7];
// The director's running order (cameraman.js's ROTATION).
const SH_ROTATION: int[] = [SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_DRONE, SHOT_TRACKSIDE, SHOT_INTERIOR];
// seconds to wait for the place the train is sent to to stream in before cutting anyway
const SH_MAX_WAIT = 7.0;

const SH_PI = 3.141592653589793;
export const SH_CAMERA_COACH: int = 3;           // consist.js's CAMERA_COACH
const SH_RAIL_JOINT = 18.3;               // consist.js's RAIL_JOINT
export const SH_COACH_FLOOR_Y = 1.28;            // consist.js's COACH.floorY
const SH_CHASE_ANCHOR = 5.0;              // metres behind the front buffer: the point the chase holds on the third
const SH_POLE_AHEAD = 17.0;               // the trackside camera sets up this far beyond a telegraph pole
const SH_CAB_EYE: number[] = [1.74, 3.18, -4.92];
const SH_CAB_AIM: number[] = [0.9, 2.05, 6.0];
// somebody standing beside the line (metres): the eye above the ground, and how far up the line they look
const SH_STANDING_EYE = 1.65;
const SH_STANDING_LOOK = 45.0;

/** The train's length (consist.js's TRAIN_LENGTH). */
export function shTrainLength(): number {
    let sum = -TRAIN_GAP;
    for (let i = 0; i < CONSIST.length; i++) {
        sum += VEHICLE_SPECS[CONSIST[i]][0] + TRAIN_GAP;
    }
    return sum;
}

function shClamp(v: number, a: number, b: number): number {
    return v < a ? a : v > b ? b : v;
}

function smootherstep(e0: number, e1: number, v: number): number {
    const t = saturate((v - e0) / (e1 - e0));
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// JS's Math.round (halves toward +infinity)
function shRound(v: number): number {
    return Math.floor(v + 0.5);
}

function shSet(v: number): boolean {
    return v == v;
}

// log(1 + x) (only for the tunnel take's soft floor)
function shLog1p(x: number): number {
    return Math.log(1.0 + x);
}

/** What a rig is asked for (the original's opts); NaN or an empty list: not given, so drawn or defaulted. */
@final
export class ShotOptions {
    seed = NaN;
    side = NaN;
    variant = NaN;
    bay = NaN;
    back = NaN;
    lat0 = NaN;
    lat1 = NaN;
    up0 = NaN;
    up1 = NaN;
    along0 = NaN;
    along1 = NaN;
    yaw0 = NaN;
    yaw1 = NaN;
    dist0 = NaN;
    dist1 = NaN;
    rise = NaN;
    markX = NaN;
    markY = NaN;
    fov = NaN;
    clear = NaN;
    crop = NaN;
    sight = NaN;
    place: number[] = [];                 // the composed take: [engine x, horizon y] at the start and end
    clearPoles: number[] = [];            // a stretch of the pole line [z0, z1] to leave out
    clearPolesSet = false;                // clearPoles given (an empty list given means none)

    /** A copy (kept by a jump that waits for its place to stream in). */
    copy(): ShotOptions {
        const o = new ShotOptions();
        o.seed = this.seed;
        o.side = this.side;
        o.variant = this.variant;
        o.bay = this.bay;
        o.back = this.back;
        o.lat0 = this.lat0;
        o.lat1 = this.lat1;
        o.up0 = this.up0;
        o.up1 = this.up1;
        o.along0 = this.along0;
        o.along1 = this.along1;
        o.yaw0 = this.yaw0;
        o.yaw1 = this.yaw1;
        o.dist0 = this.dist0;
        o.dist1 = this.dist1;
        o.rise = this.rise;
        o.markX = this.markX;
        o.markY = this.markY;
        o.fov = this.fov;
        o.clear = this.clear;
        o.crop = this.crop;
        o.sight = this.sight;
        for (let i = 0; i < this.place.length; i++) o.place.push(this.place[i]);
        for (let i = 0; i < this.clearPoles.length; i++) o.clearPoles.push(this.clearPoles[i]);
        o.clearPolesSet = this.clearPolesSet;
        return o;
    }
}

/** Where the camera is this frame. */
@final
export class ShotPose {
    // eye and target: true world, or (vehicle >= 0) in that vehicle's own frame
    px = 0.0;
    py = 0.0;
    pz = 0.0;
    tx = 0.0;
    ty = 0.0;
    tz = 1.0;
    vehicle: int = -1;                    // -1: world; else the up is that vehicle's
    fov = 40.0;
    near = 0.5;
    roll = 0.0;                           // radians about the line of sight (three's rotateZ after lookAt)
    // the mouse's look off the shot: about the up (world), then about the lens's own x (three's rotateOnWorldAxis, rotateX)
    lookYaw = 0.0;
    lookPitch = 0.0;
}

/** The ride as the rigs see it: the engine's front buffer (arc length) and its speed. */
@final
export class ShotContext {
    sFront = 0.0;
    speed = 18.0;
}

// --- Shared queries (shots.js's helpers) --------------------------------------------------------------

/** A point on the line (track.js's frameAt; as golden_line_train.ts's, kept here so the rigs need no GPU module). */
@final
class ShFrame {
    x = 0.0; y = 0.0; z = 0.0;
    tx = 0.0; ty = 0.0; tz = 1.0;
    sx = 1.0; sz = 0.0;
}

function shFrameAt(track: Track, s: number, out: ShFrame): void {
    const z = track.zOfS(s);
    const dx = track.slopeX(z), dy = track.slopeY(z);
    const len = hypot3(dx, dy, 1.0);
    out.x = track.X(z); out.y = track.Y(z); out.z = z;
    out.tx = dx / len; out.ty = dy / len; out.tz = 1.0 / len;
    const hl = hypot2(dx, 1.0);
    out.sx = 1.0 / hl; out.sz = -dx / hl;
}

/** A point beside the line: `back` metres behind arc length s, `lateral` toward +x, `height` above the rail (consist.js's pointAlong). */
function shPointAlong(track: Track, f: ShFrame, s: number, back: number, lateral: number, height: number, out: number[]) {
    shFrameAt(track, s - back, f);
    out[0] = f.x + f.sx * lateral;
    out[1] = f.y + height;
    out[2] = f.z + f.sz * lateral;
}

function shInTunnelBetween(terrain: Terrain, s0: number, s1: number): boolean {
    const track = terrain.track;
    for (let s = s0; s <= s1; s += 24.0) {
        if (terrain.lineStateAt(track.zOfS(s)) == LINE_TUNNEL) {
            return true;
        }
    }
    return terrain.lineStateAt(track.zOfS(s1)) == LINE_TUNNEL;
}

/** True when no ground rises into the sight line. */
function shLineClear(terrain: Terrain, fx: number, fy: number, fz: number, tx: number, ty: number, tz: number, margin: number, samples: int): boolean {
    for (let i = 1; i < samples; i++) {
        const t = i / samples;
        const x = lerp(fx, tx, t), y = lerp(fy, ty, t), z = lerp(fz, tz, t);
        if (terrain.height(x, z, false) > y - margin * (1.0 - t)) {
            return false;
        }
    }
    return true;
}

/** Extra height needed to clear a forest canopy at z. */
function shCanopyAt(terrain: Terrain, z: number): number {
    const b = terrain.biomeAt(z);
    return Math.max(b.pine, b.tunnel * 0.8) * 13.0;
}

/** The first segment of `type` past z whose [span start or end] passes the test; -1 if none in six. */
function shNextSegment(terrain: Terrain, type: int, z: number, exitEnd: boolean, beyond: number, lead: number): int {
    const layout = terrain.track.layout;
    const track = terrain.track;
    let from = z;
    for (let i = 0; i < 6; i++) {
        const index = layout.nextOfType(type, from);
        const seg = layout.segments[index];
        const f = type == SEG_TUNNEL ? terrain.tunnelSpan(seg) : terrain.bridgeSpan(seg);
        const s = track.sOfZ(exitEnd ? f.spanB : f.spanA) + lead;
        if (s > beyond) {
            return index;
        }
        from = seg.zc + 1.0;
    }
    return -1;
}

// --- The drone chase -----------------------------------------------------------------------------------

function shDroneFits(terrain: Terrain, c: ShotContext): boolean {
    return !shInTunnelBetween(terrain, c.sFront - 90.0, c.sFront + c.speed * 10.0 + 45.0);
}

/** Two ways of flying. A composed take (`place` given: the opening) rides behind the engine and holds it
 * and the horizon on chosen marks. Every other take chases from the front quarter, 30 to 45 degrees off
 * square and drifting about that angle, so the line runs diagonally across the frame with the engine
 * nearest, on a third, and the coaches running back into the country behind it. */
@final
class DroneRig {
    side = -1.0;
    place: number[] = [];
    back = 13.0;
    lat0 = 19.0;
    lat1 = 17.0;
    up0 = 4.5;
    up1 = 4.0;
    along0 = -15.5;
    along1 = -18.0;
    swing0 = 0.0;
    swing1 = 0.0;
    reach0 = 0.0;
    reach1 = 0.0;
    rise = 0.0;
    markX = 0.0;
    markY = 0.0;
    fov = 0.0;
    seed = 0.0;
    clear = 5.5;
    crop = 0.0;
    sight = 3.2;
    lift = NaN;
    clearPoles: number[] = [];
    private f = new ShFrame();
    private p: number[] = [0.0, 0.0, 0.0];

    constructor(terrain: Terrain, c: ShotContext, rng: Rng, o: ShotOptions) {
        this.side = shSet(o.side) ? o.side : rng.chance(0.7) ? -1.0 : 1.0;
        for (let i = 0; i < o.place.length; i++) {
            this.place.push(o.place[i]);
        }
        this.back = shSet(o.back) ? o.back : 13.0;
        this.lat0 = shSet(o.lat0) ? o.lat0 : 19.0;
        this.lat1 = shSet(o.lat1) ? o.lat1 : 17.0;
        this.up0 = shSet(o.up0) ? o.up0 : 4.5;
        this.up1 = shSet(o.up1) ? o.up1 : 4.0;
        this.along0 = shSet(o.along0) ? o.along0 : -15.5;
        this.along1 = shSet(o.along1) ? o.along1 : -18.0;
        this.swing0 = shSet(o.yaw0) ? o.yaw0 : rng.range(33.0, 42.0);
        this.swing1 = shSet(o.yaw1) ? o.yaw1 : shClamp(this.swing0 + rng.range(-6.0, 6.0), 32.0, 43.0);
        this.reach0 = shSet(o.dist0) ? o.dist0 : rng.range(37.0, 47.0);
        this.reach1 = shSet(o.dist1) ? o.dist1 : this.reach0 * rng.range(0.9, 1.07);
        this.rise = shSet(o.rise) ? o.rise : rng.range(0.215, 0.285);
        this.markX = shSet(o.markX) ? o.markX : rng.range(0.63, 0.68);
        this.markY = shSet(o.markY) ? o.markY : rng.range(0.62, 0.67);
        this.fov = shSet(o.fov) ? o.fov : rng.range(32.0, 37.0);
        this.seed = rng.range(0.0, 100.0);
        this.clear = shSet(o.clear) ? o.clear : 5.5;
        this.crop = shSet(o.crop) ? o.crop : 0.0;
        this.sight = shSet(o.sight) ? o.sight : 3.2;
        // A pole whose wires are too fine to see stood by the engine like a stake, so a chase leaves the
        // telegraph line out over the ground it covers. It is whole again as soon as the view cuts away.
        if (o.clearPolesSet) {
            for (let i = 0; i < o.clearPoles.length; i++) {
                this.clearPoles.push(o.clearPoles[i]);
            }
        } else if (this.place.length == 0) {
            const z0 = terrain.track.zOfS(c.sFront);
            this.clearPoles.push(z0 - 320.0);
            this.clearPoles.push(z0 + c.speed * 12.0 + 160.0);
        }
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const track = terrain.track;
        const noise = track.noise;
        const f = this.f;
        const p = this.p;
        const composed = this.place.length == 4;
        const u = 0.5 - 0.5 * skCos(SH_PI * shClamp(t / 11.0, 0.0, 1.0));
        const drift = Math.max(0.0, t - 11.0);
        // A composed take is only known to be safe where it was composed. Left running (manual mode), it
        // climbs, swings out and drops back to an ordinary chase, clear of platforms, roofs and trees,
        // with the whole engine in the frame.
        const retire = composed ? smoothstep(0.0, 14.0, drift) : 0.0;
        if (composed) {
            const a = lerp(this.along0, this.along1, u) + 14.0 * skSin(drift * 0.07) - 13.0 * retire;
            const l = lerp(this.lat0, this.lat1, u) + 3.0 * skSin(drift * 0.053) + 9.0 * retire;
            const h = lerp(this.up0, this.up1, u) + 1.1 * skSin(drift * 0.041) + 6.5 * retire;
            shPointAlong(track, f, c.sFront, this.back - a, this.side * l, h, p);
            out.px = p[0];
            out.py = p[1];
            out.pz = p[2];
            shPointAlong(track, f, c.sFront, 6.3, 0.0, 2.2, p);
            out.tx = p[0];
            out.ty = p[1];
            out.tz = p[2];
        } else {
            // Flown in the engine's own frame, so the angle holds however the line bends.
            const wave = 3.5 * skSin(t * 0.19 + this.seed) * smoothstep(0.0, 3.0, t);
            const off = (shClamp(lerp(this.swing0, this.swing1, u) + wave, 31.0, 45.0) * SH_PI) / 180.0;
            const dist = lerp(this.reach0, this.reach1, u) + 5.0 * skSin(drift * 0.057);
            shFrameAt(track, c.sFront - SH_CHASE_ANCHOR, f);
            let flat = hypot2(f.tx, f.tz);
            if (flat == 0.0) {
                flat = 1.0;
            }
            const ahead = dist * skSin(off), abeam = this.side * dist * skCos(off);
            out.tx = f.x;
            out.ty = f.y + 2.6;
            out.tz = f.z;
            out.px = f.x + (f.tx / flat) * ahead + f.sx * abeam;
            out.py = f.y + 2.6 + dist * this.rise + 1.4 * skSin(drift * 0.043);
            out.pz = f.z + (f.tz / flat) * ahead + f.sz * abeam;
        }
        const sway = composed ? 0.4 : 1.0;
        out.px += 0.28 * sway * noise.noise1(t * 0.31, this.seed);
        out.py += 0.2 * sway * noise.noise1(t * 0.27, this.seed + 1.0);

        // Stay above ground and canopy, and rise until the train is actually visible.
        const floor = terrain.height(out.px, out.pz, false) + this.clear + shCanopyAt(terrain, out.pz);
        let need = Math.max(0.0, floor - out.py);
        if (this.crop > 0.0 && retire < 1.0) {
            // Where the ground rises toward the line, standing wheat would swallow the wheels: look over it.
            // Only ever a small lift, and only while the composed move lasts (later the engine may be deep
            // in a tunnel, where this line of sight runs through a whole hill).
            shPointAlong(track, f, c.sFront, 8.0, 0.0, 0.35, p);
            let over = 0.0;
            for (let i = 3; i <= 14; i++) {
                const s = i / 18.0;
                const top = terrain.height(lerp(out.px, p[0], s), lerp(out.pz, p[2], s), false) + this.crop;
                over = Math.max(over, (top - p[1] * s) / (1.0 - s) - out.py);
            }
            need = Math.max(need, Math.min(over, 2.5) * (1.0 - retire));
        }
        let py = out.py + need;
        for (let i = 0; i < 7 && !shLineClear(terrain, out.px, py, out.pz, out.tx, out.ty, out.tz, this.sight, 18); i++) {
            py += 5.0;
            need += 5.0;
        }
        if (!shSet(this.lift)) {
            this.lift = need;
        } else {
            this.lift = this.lift + (need - this.lift) * (1.0 - skExp(-dt * (need > this.lift ? 2.4 : 0.7)));
        }
        out.py += this.lift;

        // Turn the lens so the engine lands on its mark.
        const tanV = skTan((this.fov * SH_PI) / 360.0), tanH = tanV * (16.0 / 9.0);
        const ex = composed ? lerp(this.place[0], this.place[2], u) : this.side < 0.0 ? this.markX : 1.0 - this.markX;
        const ax = out.tx - out.px, ay = out.ty - out.py, az = out.tz - out.pz;
        const yaw = skAtan2(ax, az) + skAtan((ex * 2.0 - 1.0) * tanH);   // +yaw turns the lens left
        const level = skAtan2(ay, hypot2(ax, az));
        let pitch = 0.0;
        if (composed) {
            // The composed take holds the horizon where it was asked for; as it retires it holds the
            // engine instead, however high the ground or the trees have made it climb.
            const hz = lerp(this.place[1], this.place[3], u);
            pitch = lerp(skAtan((hz * 2.0 - 1.0) * tanV), level + skAtan((2.0 * 0.63 - 1.0) * tanV), retire);
        } else {
            pitch = level + skAtan((2.0 * this.markY - 1.0) * tanV);
        }
        const cp = skCos(pitch);
        out.tx = skSin(yaw) * cp * 40.0 + out.px;
        out.ty = skSin(pitch) * 40.0 + out.py;
        out.tz = skCos(yaw) * cp * 40.0 + out.pz;
        out.fov = this.fov;
        out.near = 0.6;
    }
}

// --- Beside the rails ----------------------------------------------------------------------------------

/** One side of the line a trackside camera can stand on. */
@final
class TrackSpot {
    constructor(public side: number, public ground: number) {
    }
}

/** The sides of the line at arc length s a camera can stand on (none: an empty list). */
function shTracksideSpot(terrain: Terrain, f: ShFrame, s: number): TrackSpot[] {
    const track = terrain.track;
    const options: TrackSpot[] = [];
    const z = track.zOfS(s);
    for (let dz = -26.0; dz <= 26.0; dz += 13.0) {
        if (terrain.lineStateAt(z + dz) != LINE_GROUND) {
            return options;
        }
    }
    // A post right under the lens would loom over the whole frame.
    if (Math.abs(s - shRound(s / LS_MILE_QUARTER) * LS_MILE_QUARTER) < 7.0) {
        return options;
    }
    shFrameAt(track, s, f);
    const fx = f.x, fy = f.y, fz = f.z, fsx = f.sx, fsz = f.sz;
    const to: number[] = [0.0, 0.0, 0.0];
    for (let side = -1.0; side <= 1.0; side += 2.0) {
        const x = fx + fsx * side * 4.3, zz = fz + fsz * side * 4.3;
        const ground = terrain.height(x, zz, true);
        const level = terrain.waterLevelAt(x, zz);
        if (ground > fy + 0.15 || ground < fy - 2.6 || (level != NO_WATER && ground < level + 0.2)) {
            continue;
        }
        // Not inside a station platform, and not standing on the level crossing.
        if (terrain.townInfluence(x, zz)) {
            const plan = terrain.townPlan;
            if (plan) {
                const d = x - track.X(zz);
                const sign = d > 0.0 ? 1 : d < 0.0 ? -1 : 0;
                if (sign == plan.side && Math.abs(zz - plan.zc) < 92.0 / 2.0 + 8.0) {
                    continue;
                }
                if (Math.abs(zz - (plan.zc + 118.0)) < 6.0) {
                    continue;
                }
            }
        }
        // The approach has to be visible too.
        shPointAlong(track, f, s - 45.0, 0.0, 0.0, 0.0, to);
        if (!shLineClear(terrain, x, Math.max(ground + 0.7, fy - 0.1), zz, to[0], to[1] + 2.4, to[2], 0.5, 20)) {
            continue;
        }
        options.push(new TrackSpot(side, ground));
    }
    return options;
}

// The camera sets up a little way beyond a telegraph pole, so that one stands near in the frame, clear
// of the engine, with its insulators and the wires swinging away from it.
function shBesidePole(terrain: Terrain, f: ShFrame, s: number): number {
    const track = terrain.track;
    const z = track.zOfS(s);
    const nearest: int = shRound((z - SH_POLE_AHEAD) / LS_POLE_SPACING);
    const ks: int[] = [nearest, nearest + 1, nearest - 1];
    for (let i = 0; i < 3; i++) {
        const k = ks[i];
        const spot = track.sOfZ(k * LS_POLE_SPACING + (hashFloat(k, 301, 0) - 0.5) * 4.0 + SH_POLE_AHEAD);
        // never so much closer than asked that the engine is upon the camera as soon as the shot opens
        if (spot - s > -30.0 && spot - s < LS_POLE_SPACING && shTracksideSpot(terrain, f, spot).length > 0) {
            return spot;
        }
    }
    return s;
}

function shTracksideLead(speed: number): number {
    return Math.max(9.0, speed) * 3.0 + 8.0;
}

/** Where the trackside camera will stand for a train whose front is at sFront now. */
export function shTracksideSpotFor(terrain: Terrain, sFront: number, speed: number): number {
    const f = new ShFrame();
    return shBesidePole(terrain, f, sFront + shTracksideLead(speed));
}

function shTracksideFits(terrain: Terrain, c: ShotContext): boolean {
    const f = new ShFrame();
    return c.speed > 3.0 && shTracksideSpot(terrain, f, c.sFront + shTracksideLead(c.speed)).length > 0;
}

// Whether somebody can stand at the camera's spot (golden_line_nri_vr's lineside): the spot the rig takes itself, and
// at any speed (a train standing still too).
function shStandingFits(terrain: Terrain, c: ShotContext): boolean {
    const f = new ShFrame();
    return shTracksideSpot(terrain, f, shTracksideSpotFor(terrain, c.sFront, c.speed)).length > 0;
}

@final
class TracksideRig {
    spot = 0.0;
    side = -1.0;
    ground = 0.0;
    height = 0.0;
    lateral = 0.0;
    seed = 0.0;
    primed = false;
    private target: number[] = [0.0, 0.0, 0.0];
    private aim: number[] = [0.0, 0.0, 0.0];
    private p: number[] = [0.0, 0.0, 0.0];
    private f = new ShFrame();

    constructor(terrain: Terrain, c: ShotContext, rng: Rng) {
        const spot = shBesidePole(terrain, this.f, c.sFront + shTracksideLead(c.speed));
        this.seed = rng.range(0.0, 100.0);
        this.arm(terrain, rng, spot);
    }

    arm(terrain: Terrain, rng: Rng, s: number) {
        const track = terrain.track;
        this.spot = s;
        let options = shTracksideSpot(terrain, this.f, s);
        if (options.length == 0) {
            options = [new TrackSpot(-1.0, track.Y(track.zOfS(s)) - 0.8)];
        }
        // (options.find(o => o.side === -1 && rng.chance(0.72)) || rng.pick(options))
        let chosen = -1;
        for (let i = 0; i < options.length && chosen < 0; i++) {
            if (options[i].side == -1.0 && rng.chance(0.72)) {
                chosen = i;
            }
        }
        if (chosen < 0) {
            chosen = rng.pick(options.length);
        }
        this.side = options[chosen].side;
        this.ground = options[chosen].ground;
        shFrameAt(track, s, this.f);
        this.height = Math.max(this.ground - this.f.y + 0.55, -0.22) + rng.range(0.0, 0.55);
        this.lateral = rng.range(3.7, 4.5);
        this.primed = false;
    }

    /** The train is well past the camera. */
    passed(c: ShotContext): boolean {
        return c.sFront - shTrainLength() > this.spot + 55.0;
    }

    /** Somebody standing where the camera is, level, looking up the line the train comes along (golden_line_nri_vr's lineside). */
    stand(terrain: Terrain, out: ShotPose) {
        const track = terrain.track;
        const p = this.p;
        shPointAlong(track, this.f, this.spot, 0.0, this.side * this.lateral, 0.0, p);
        out.px = p[0];
        out.py = this.ground + SH_STANDING_EYE;
        out.pz = p[2];
        shPointAlong(track, this.f, this.spot, SH_STANDING_LOOK, 0.0, 0.0, p);
        out.tx = p[0];
        out.ty = out.py;
        out.tz = p[2];
        out.vehicle = -1;
    }

    /** Manual mode: once the train is well past, set up again further down the line. */
    rearm(terrain: Terrain, rng: Rng, c: ShotContext): boolean {
        if (this.passed(c)) {
            const s = shBesidePole(terrain, this.f, c.sFront + shTracksideLead(c.speed));
            if (shTracksideSpot(terrain, this.f, s).length > 0) {
                this.arm(terrain, rng, s);
                return true;
            }
        }
        return false;
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const track = terrain.track;
        const noise = track.noise;
        const f = this.f;
        const p = this.p;
        const aim = this.aim;
        const target = this.target;
        const length = shTrainLength();
        shPointAlong(track, f, this.spot, 0.0, this.side * this.lateral, this.height, p);
        out.px = p[0];
        out.py = p[1];
        out.pz = p[2];
        const gap = this.spot - c.sFront;                   // metres until the engine draws level
        const w = smoothstep(17.0, -9.0, gap);
        shPointAlong(track, f, c.sFront, 1.2, 0.0, 2.35, aim);
        const back = shClamp(c.sFront - this.spot + 8.5, 2.0, length - 1.5);
        shPointAlong(track, f, c.sFront, back, 0.0, 2.15, p);
        for (let k = 0; k < 3; k++) {
            aim[k] += (p[k] - aim[k]) * w;
        }
        if (!this.primed) {
            for (let k = 0; k < 3; k++) {
                target[k] = aim[k];
            }
            this.primed = true;
        }
        const k9 = 1.0 - skExp(-dt * 9.0);
        for (let k = 0; k < 3; k++) {
            target[k] += (aim[k] - target[k]) * k9;
        }
        out.tx = target[0];
        out.ty = target[1];
        out.tz = target[2];

        // The ground shakes as the engine arrives and keeps drumming while the coaches pass.
        const abreast = smoothstep(26.0, 4.0, gap) * smoothstep(length + 22.0, length - 6.0, -gap);
        const amp = abreast * Math.min(1.0, c.speed / 18.0) * (0.55 + 0.45 * smoothstep(14.0, 0.0, Math.abs(gap)));
        const seed = this.seed;
        out.px += 0.013 * amp * noise.noise1(t * 23.0, seed);
        out.py += 0.017 * amp * noise.noise1(t * 27.0, seed + 1.0);
        out.tx += 0.045 * amp * noise.noise1(t * 19.0, seed + 2.0);
        out.ty += 0.05 * amp * noise.noise1(t * 21.0, seed + 3.0);
        out.roll = 0.006 * amp * noise.noise1(t * 17.0, seed + 4.0);
        out.fov = lerp(37.0, 55.0, w);
        out.near = 0.15;
    }
}

// --- The viaduct, seen small in a big valley -----------------------------------------------------------

/** The viaduct about arc length s ([segment index, deck start z, deck end z]), or an empty list. */
function shViaductNear(terrain: Terrain, s: number): number[] {
    const track = terrain.track;
    const layout = track.layout;
    const z = track.zOfS(s);
    const list = layout.inRange(z - 700.0, z + 700.0);
    for (let k = 0; k < list.length; k++) {
        const seg = layout.segments[list[k]];
        if (seg.type != SEG_VIADUCT) {
            continue;
        }
        const span = terrain.bridgeSpan(seg);
        const a = span.spanA, b = span.spanB;
        const s0 = track.sOfZ(a), s1 = track.sOfZ(b);
        if (s > s0 + 45.0 && s < s1 + 35.0) {
            return [list[k], a, b];
        }
    }
    return [];
}

function shBridgeFits(terrain: Terrain, c: ShotContext): boolean {
    return shViaductNear(terrain, c.sFront).length > 0;
}

@final
class BridgeRig {
    private pos: number[] = [0.0, 0.0, 0.0];
    private target: number[] = [0.0, 0.0, 0.0];
    private toTarget: number[] = [0.0, 0.0, 0.0];
    private right: number[] = [0.0, 0.0, 0.0];
    private fov = 40.0;
    private drift = 1.0;

    constructor(terrain: Terrain, c: ShotContext, rng: Rng) {
        const track = terrain.track;
        const layout = track.layout;
        let hit = shViaductNear(terrain, c.sFront);
        if (hit.length == 0) {
            const next = layout.segments[layout.nextOfType(SEG_VIADUCT, track.zOfS(c.sFront))];
            hit = shViaductNear(terrain, track.sOfZ(terrain.bridgeSpan(next).spanA) + 120.0);
        }
        const seg = layout.segments[hit[0]];
        const v = terrain.features(seg);
        const floorY = v.floorY, depth = v.depth, deckY = v.deckY;
        const a = hit[1], b = hit[2];
        const mid = (a + b) / 2.0;
        const deck: number[] = [];
        const shares: number[] = [0.12, 0.32, 0.5, 0.68, 0.88];
        for (let i = 0; i < 5; i++) {
            const z = lerp(a, b, shares[i]);
            deck.push(track.X(z));
            deck.push(track.Y(z) - 3.0);
            deck.push(z);
        }
        // Scout the valley for a viewpoint that sees the whole span, and from which the train on the deck
        // stands clear against the sky and the haze rather than against a dark wooded hillside.
        let bestScore = 0.0;
        let found = false;
        const sides: number[] = [-1.0, 1.0];
        const dzs: number[] = [-190.0, -125.0, -70.0, 70.0, 125.0, 190.0];
        const lats: number[] = [255.0, 320.0, 395.0];
        for (let si = 0; si < 2; si++) {
            const side = sides[si];
            for (let di = 0; di < 6; di++) {
                for (let li = 0; li < 3; li++) {
                    const lat = lats[li];
                    const x = track.X(mid) + side * lat, z = mid + dzs[di];
                    const ground = terrain.height(x, z, false);
                    const y = Math.max(floorY + 24.0 + 18.0 * rng.next(), ground + 9.0);
                    let seen = 0, open = 0;
                    for (let d = 0; d < 5; d++) {
                        const dx = deck[d * 3], dy = deck[d * 3 + 1], dz = deck[d * 3 + 2];
                        if (!shLineClear(terrain, x, y, z, dx, dy, dz, 4.0, 30)) {
                            continue;
                        }
                        seen++;
                        if (shOpenBehind(terrain, x, y, z, dx, dy, dz)) {
                            open++;
                        }
                    }
                    const score = seen * 3.0 + open * 1.1 - Math.max(0.0, y - deckY - 8.0) * 0.08 + (side == -1.0 ? 1.4 : 0.4)
                        + rng.next() * 1.6 - Math.abs(lat - 320.0) * 0.004;
                    if (!found || score > bestScore) {
                        found = true;
                        bestScore = score;
                        this.pos[0] = x;
                        this.pos[1] = y;
                        this.pos[2] = z;
                    }
                }
            }
        }
        const target = this.target;
        target[0] = track.X(mid);
        target[1] = floorY + depth * 0.68;
        target[2] = mid;
        const pos = this.pos;
        const ddx = target[0] - pos[0], ddy = target[1] - pos[1], ddz = target[2] - pos[2];
        const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        const hfov = 2.0 * skAtan(((b - a) * 0.68) / dist);
        this.fov = shClamp((2.0 * skAtan(skTan(hfov / 2.0) / (16.0 / 9.0)) * 180.0) / SH_PI, 25.0, 44.0);
        const tt = this.toTarget;
        let len = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (len == 0.0) {
            len = 1.0;
        }
        // (three's normalize multiplies by 1 / length)
        const il = 1.0 / len;
        tt[0] = ddx * il;
        tt[1] = ddy * il;
        tt[2] = ddz * il;
        // right = toTarget x (0, 1, 0), normalised
        const rx = -tt[2], rz = tt[0];
        let rl = Math.sqrt(rx * rx + rz * rz);
        if (rl == 0.0) {
            rl = 1.0;
        }
        const irl = 1.0 / rl;
        this.right[0] = rx * irl;
        this.right[1] = 0.0;
        this.right[2] = rz * irl;
        this.drift = rng.sign();
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const u = smootherstep(0.0, 1.0, t / 13.0);
        const pos = this.pos, tt = this.toTarget, r = this.right;
        const a = 26.0 * u, d = this.drift * 16.0 * u;
        out.px = pos[0] + tt[0] * a + r[0] * d;
        out.py = pos[1] + tt[1] * a + r[1] * d + 2.5 * u;
        out.pz = pos[2] + tt[2] * a + r[2] * d;
        out.tx = this.target[0];
        out.ty = this.target[1];
        out.tz = this.target[2];
        out.fov = this.fov - 2.5 * u;
        out.near = 1.5;
    }
}

/** Does the line from (fx, fy, fz) past the deck point d run on into open sky? */
function shOpenBehind(terrain: Terrain, fx: number, fy: number, fz: number, dx: number, dy: number, dz: number): boolean {
    const rx = dx - fx, ry = dy - fy + 6.0, rz = dz - fz;     // (the coaches, a little above the parapet)
    const run = hypot2(rx, rz);
    for (let t = 120.0; t < 2000.0; t += 130.0) {
        const k = 1.0 + t / run;
        if (terrain.natural(fx + rx * k, fz + rz * k, false) > fy + ry * k - 4.0) {
            return false;
        }
    }
    return true;
}

// --- Out of the tunnel ---------------------------------------------------------------------------------

// The exit shot, keyed to `past`, the metres the engine's front has gone beyond the way out (negative while
// it is still inside). The camera stands low in the cutting on the sun side, so the low sun comes from over
// its shoulder, and looks back at the portal: first the black mouth and the headlamp coming; then the engine
// breaks out of it into the sun, while the camera backs away just ahead of it and swings wide.
//   [past, camera metres beyond the portal, camera lateral (+ = sun side), camera height above rail,
//    aim metres beyond the portal, aim lateral, aim height, lens]
const SH_EXIT: number[][] = [
    [-100.0, 45.5, 2.6, 2.05, 0.0, -0.1, 3.5, 23.5],
    [-40.0, 43.5, 2.65, 1.95, 0.0, -0.1, 3.45, 23.5],
    [-12.0, 41.0, 2.85, 1.8, 0.0, -0.05, 3.4, 23.0],
    [4.0, 40.0, 3.2, 1.7, 2.5, 0.1, 3.3, 23.0],
    [18.0, 41.5, 3.9, 1.8, 10.0, 0.15, 3.2, 25.0],
    [30.0, 47.0, 4.5, 2.05, 21.5, 0.2, 3.1, 26.5],
    [46.0, 60.0, 5.3, 2.25, 37.5, 0.3, 3.05, 29.0],
    [66.0, 78.0, 6.8, 2.5, 58.0, 0.35, 3.0, 32.0],
    [96.0, 106.5, 9.2, 2.85, 89.0, 0.2, 2.95, 35.0],
    [140.0, 149.5, 11.5, 3.3, 134.0, 0.0, 2.95, 38.0],
    // (held level and at the engine's own pace into the end, so the run-on past it joins without a bump)
    [190.0, 199.5, 11.5, 3.3, 184.0, 0.0, 2.95, 38.0],
];
// The eye as the engine comes out: [past, exposure, glare]. Adapted to the dark of the mouth, then dazzled
// as the sunlit engine and its steam burst out into view, then settling as the eye closes down.
const SH_EYE: number[][] = [
    [-100.0, 1.2, 0.0], [-14.0, 1.24, 0.05], [6.0, 1.65, 0.35], [22.0, 2.85, 1.0], [36.0, 2.5, 0.92],
    [56.0, 1.76, 0.55], [84.0, 1.36, 0.35], [150.0, 1.1, 0.2],
];

/** Catmull-Rom through uneven keys, so the camera never jerks as it passes one. Writes columns 1.. to out. */
function shKeyed(keys: number[][], x: number, out: number[]) {
    const last = keys.length - 1;
    const t = shClamp(x, keys[0][0], keys[last][0]);
    let i = 0;
    while (i < last - 1 && t > keys[i + 1][0]) {
        i++;
    }
    const p1 = keys[i], p2 = keys[i + 1], p0 = keys[Math.max(0, i - 1)], p3 = keys[Math.min(last, i + 2)];
    const span = p2[0] - p1[0], u = (t - p1[0]) / span, u2 = u * u, u3 = u2 * u;
    for (let c = 1; c < p1.length; c++) {
        const m1 = i > 0 ? ((p2[c] - p0[c]) / (p2[0] - p0[0])) * span : 0.0;
        const m2 = i < last - 1 ? ((p3[c] - p1[c]) / (p3[0] - p1[0])) * span : p2[c] - p1[c];
        out[c - 1] = (2.0 * u3 - 3.0 * u2 + 1.0) * p1[c] + (u3 - 2.0 * u2 + u) * m1 + (-2.0 * u3 + 3.0 * u2) * p2[c] + (u3 - u2) * m2;
    }
}

/** The bore the engine is in about arc length s ([way in, way out] as arc lengths), or an empty list. */
function shTunnelExitNear(terrain: Terrain, s: number): number[] {
    const track = terrain.track;
    const layout = track.layout;
    const z = track.zOfS(s);
    const list = layout.inRange(z - 500.0, z + 500.0);
    for (let k = 0; k < list.length; k++) {
        const seg = layout.segments[list[k]];
        if (seg.type != SEG_TUNNEL) {
            continue;
        }
        const span = terrain.tunnelSpan(seg);
        const s0 = track.sOfZ(span.spanA), s1 = track.sOfZ(span.spanB);
        if (s > s0 + 20.0 && s < s1) {
            return [s0, s1];
        }
    }
    return [];
}

// The shot opens with the engine still this far back in the dark: about two seconds to the mouth.
function shExitLead(speed: number): number {
    return shClamp(speed, 10.0, 30.0) * 2.0;
}

function shTunnelFits(terrain: Terrain, c: ShotContext): boolean {
    const hit = shTunnelExitNear(terrain, c.sFront);
    if (hit.length == 0 || c.speed < 3.0) {
        return false;
    }
    const gap = hit[1] - c.sFront;
    return gap > shExitLead(c.speed) * 0.7 && gap < shExitLead(c.speed) * 1.25;
}

/** Where to send the train for the tunnel take; NaN if nowhere. */
function shTunnelPlace(terrain: Terrain, c: ShotContext): number {
    const track = terrain.track;
    const lead = shExitLead(c.speed);
    const index = shNextSegment(terrain, SEG_TUNNEL, track.zOfS(c.sFront) - 200.0, true, c.sFront + 60.0, -lead);
    if (index < 0) {
        return NaN;
    }
    return track.sOfZ(terrain.tunnelSpan(track.layout.segments[index]).spanB) - lead;
}

/** Arc position at which a natural cut to the tunnel take should happen, if an exit is coming up; NaN if none. */
function shTunnelNatural(terrain: Terrain, c: ShotContext): number {
    const track = terrain.track;
    const layout = track.layout;
    const z = track.zOfS(c.sFront);
    const list = layout.inRange(z - 100.0, z + 900.0);
    for (let k = 0; k < list.length; k++) {
        const seg = layout.segments[list[k]];
        if (seg.type != SEG_TUNNEL) {
            continue;
        }
        const s = track.sOfZ(terrain.tunnelSpan(seg).spanB) - shExitLead(c.speed);
        if (s > c.sFront) {
            return s;
        }
    }
    return NaN;
}

/** Arc position at which a natural cut to the viaduct should happen, if one is coming up; NaN if none. */
function shBridgeNatural(terrain: Terrain, c: ShotContext): number {
    const track = terrain.track;
    const layout = track.layout;
    const z = track.zOfS(c.sFront);
    const list = layout.inRange(z, z + 900.0);
    for (let k = 0; k < list.length; k++) {
        const seg = layout.segments[list[k]];
        if (seg.type != SEG_VIADUCT) {
            continue;
        }
        const s = track.sOfZ(terrain.bridgeSpan(seg).spanA) + 120.0;
        if (s > c.sFront) {
            return s;
        }
    }
    return NaN;
}

@final
class TunnelRig {
    exitS = 0.0;
    seed = 0.0;
    clearPoles: number[] = [];
    private cleared = NaN;
    // the eye for this move (main.js): an exposure multiplier, and 0..1 of extra glare off bright things
    exposure = 1.0;
    glare = 0.0;
    private spans: number[] = [];            // the bores about `centre`: way in, way out, by pairs, in order
    private centre = -1.0e9;
    private pose: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    private eye: number[] = [1.0, 0.0];
    private p: number[] = [0.0, 0.0, 0.0];
    private f = new ShFrame();

    constructor(terrain: Terrain, c: ShotContext, rng: Rng) {
        const speed = Math.max(8.0, c.speed);
        let hit = shTunnelExitNear(terrain, c.sFront);
        if (hit.length == 0) {
            const placed = shTunnelPlace(terrain, c);
            hit = shTunnelExitNear(terrain, shSet(placed) ? placed : c.sFront);
        }
        this.exitS = hit.length > 0 ? hit[1] : c.sFront + shExitLead(speed);
        this.seed = rng.range(0.0, 100.0);
        this.clearAt(terrain.track, this.exitS);
    }

    // The telegraph poles stand on the camera's side here: none from the mouth to well past the take.
    // (A new list for each way out: the lineside notices a change by identity.)
    private clearAt(track: Track, s: number) {
        this.cleared = s;
        this.clearPoles = [track.zOfS(s) - 8.0, track.zOfS(s + 440.0)];
    }

    // The bores around arc length s. Refreshed only after real travel.
    private bores(terrain: Terrain, s: number) {
        if (Math.abs(s - this.centre) > 300.0) {
            const track = terrain.track;
            const layout = track.layout;
            this.centre = s;
            const found: number[] = [];
            const z = track.zOfS(s);
            const list = layout.inRange(z - 900.0, z + 900.0);
            for (let k = 0; k < list.length; k++) {
                const seg = layout.segments[list[k]];
                if (seg.type != SEG_TUNNEL) {
                    continue;
                }
                const span = terrain.tunnelSpan(seg);
                found.push(track.sOfZ(span.spanA));
                found.push(track.sOfZ(span.spanB));
            }
            // (sorted by the way in: a few pairs, by insertion)
            for (let i = 2; i < found.length; i += 2) {
                for (let j = i; j > 0 && found[j - 2] > found[j]; j -= 2) {
                    const a = found[j - 2], b = found[j - 1];
                    found[j - 2] = found[j];
                    found[j - 1] = found[j + 1];
                    found[j] = a;
                    found[j + 1] = b;
                }
            }
            this.spans = found;
        }
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const track = terrain.track;
        const noise = track.noise;
        // Manual mode only: once this way out is long past and the engine nears the next tunnel, the take
        // starts again outside that tunnel's way out.
        this.bores(terrain, c.sFront);
        const spans = this.spans;
        for (let i = 0; i < spans.length; i += 2) {
            const a = spans[i], b = spans[i + 1];
            if (b > this.exitS + 1.0 && c.sFront > a - 30.0 && c.sFront < b - 30.0) {
                this.exitS = b;
                break;
            }
        }
        if (this.exitS != this.cleared) {
            this.clearAt(track, this.exitS);
        }
        const past = c.sFront - this.exitS;
        const pose = this.pose;
        shKeyed(SH_EXIT, past, pose);
        let ahead = pose[0], side = pose[1], high = pose[2], aimAhead = pose[3];
        const aimSide = pose[4], aimHigh = pose[5], lens = pose[6];
        // Waiting long for the engine (manual mode), it creeps in toward the mouth rather than standing dead.
        ahead += shClamp(SH_EXIT[0][0] - past, 0.0, 260.0) * 0.03;
        // Past the last key (manual mode) the camera runs on beside the engine, then draws in to ride just
        // inside the lineside, high enough to clear parapets, platforms and fences.
        const run = Math.max(0.0, past - SH_EXIT[SH_EXIT.length - 1][0]);
        if (run > 0.0) {
            const settle = smootherstep(30.0, 260.0, run);
            ahead += run;
            aimAhead += run;
            side = lerp(side, -5.2, settle);
            high = lerp(high, 4.6, settle);
        }
        const p = this.p;
        shPointAlong(track, this.f, this.exitS + ahead, 0.0, side, high, p);
        out.px = p[0];
        out.py = p[1];
        out.pz = p[2];
        shPointAlong(track, this.f, this.exitS + aimAhead, 0.0, aimSide, aimHigh, p);
        out.tx = p[0];
        out.ty = p[1];
        out.tz = p[2];

        // a camera held low beside the line: it breathes, and shudders as the engine bears down on it
        const seed = this.seed;
        const near = smoothstep(34.0, 9.0, ahead - past) * smoothstep(-6.0, 14.0, past) * Math.min(1.0, c.speed / 18.0);
        out.px += 0.01 * (0.35 + near) * noise.noise1(t * 6.1, seed) + 0.009 * near * noise.noise1(t * 17.0, seed + 4.0);
        out.py += 0.012 * (0.35 + near) * noise.noise1(t * 7.7, seed + 1.0) + 0.01 * near * noise.noise1(t * 19.0, seed + 5.0);
        out.ty += 0.025 * (0.3 + near) * noise.noise1(t * 5.3, seed + 2.0) + 0.026 * near * noise.noise1(t * 15.0, seed + 6.0);
        out.roll = 0.0022 * (0.3 + near) * noise.noise1(t * 4.1, seed + 3.0);

        // never under the turf
        if (terrain.lineStateAt(out.pz) != LINE_TUNNEL) {
            const floor = terrain.height(out.px, out.pz, false) + 0.7;
            const over = out.py - floor;                     // a soft floor: eased into, never struck
            if (over < 1.5) {
                out.py = floor + shLog1p(skExp(over * 6.0)) / 6.0;
            }
        }
        shKeyed(SH_EYE, past, this.eye);
        this.exposure = this.eye[0];
        this.glare = Math.max(0.0, this.eye[1]);
        out.fov = lens;
        out.near = 0.3;
    }
}

// --- The window seat -----------------------------------------------------------------------------------

// The sun is low ahead on the +x side and its light travels back down the car, so both views look back
// along the train: that way the lit faces of the seats and the window are in frame together.
@final
class InteriorRig {
    side = 1.0;
    variant: int = 0;
    zk = 0.0;

    constructor(rng: Rng, o: ShotOptions) {
        this.side = shSet(o.side) ? o.side : 1.0;
        this.variant = shSet(o.variant) ? <int>o.variant : rng.chance(0.6) ? 0 : 1;
        const bay: int = shSet(o.bay) ? <int>o.bay : rng.int(2, 4);
        this.zk = COACH_WINDOW_CENTRES[bay];
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const u = smootherstep(0.0, 1.0, t / 11.0);
        const breathe = skSin(t * 0.55) * 0.012;
        shInteriorPose(this.side, this.variant, this.zk, u, breathe, out);
    }
}

/**
 * The window seat's pose in the camera coach (InteriorRig's): u the take's slow drift (0..1), breathe the
 * eye's rise and fall (metres). shInteriorBasePose is it standing still.
 */
export function shInteriorPose(side: number, variant: int, zk: number, u: number, breathe: number, out: ShotPose) {
    out.vehicle = SH_CAMERA_COACH;
    if (variant == 0) {
        // In the window seat: over the table to the sunlit chair facing, the country sliding by beside it.
        out.px = side * (0.6 - 0.03 * u);
        out.py = SH_COACH_FLOOR_Y + 1.25 + breathe;
        out.pz = zk + 0.9 - 0.12 * u;
        out.tx = side * (1.08 - 0.03 * u);
        out.ty = 2.14 + breathe;
        out.tz = zk - 0.98 + 0.16 * u;
    } else {
        // Across the aisle: one table, its lamp and the sunlit armchair against the window. The lens sits
        // at a seated eye and looks nearly level, so the country and its sky fill the upper frame.
        out.px = -side * (0.4 - 0.08 * u);
        out.py = SH_COACH_FLOOR_Y + 1.31 + breathe;
        out.pz = zk + 0.8 - 0.12 * u;
        out.tx = side * 1.0;
        out.ty = 2.295 + breathe * 0.5;
        out.tz = zk - 0.62 + 0.12 * u;
    }
    out.fov = variant == 0 ? 60.0 : 52.0;
    out.near = 0.04;
}

/** The window seat in bay `bay` (COACH_WINDOW_CENTRES), still: no drift, no breathing (golden_line_nri_vr's seat). */
export function shInteriorBasePose(side: number, variant: int, bay: int, out: ShotPose) {
    shInteriorPose(side, variant, COACH_WINDOW_CENTRES[bay], 0.0, 0.0, out);
}

// --- The driver's view ---------------------------------------------------------------------------------

// The cab's front windows are two small dark ports, so the road is watched as drivers watched it: from the
// left side of the cab, head out past the side sheet, looking along the boiler.
@final
class CabRig {
    seed = 0.0;

    constructor(rng: Rng) {
        this.seed = rng.range(0.0, 100.0);
    }

    update(terrain: Terrain, c: ShotContext, dt: number, t: number, out: ShotPose) {
        const noise = terrain.track.noise;
        const seed = this.seed;
        // metres from the front buffer to the driving axle under the cab: the one whose rail joints are felt
        const axle = VEHICLE_SPECS[0][0] / 2.0 + 3.15;
        const pace = Math.min(1.0, c.speed / 18.0);
        // a knock from each joint, in step with the clack: the same arc positions the sound uses
        const past = (((c.sFront - axle) % SH_RAIL_JOINT) + SH_RAIL_JOINT) % SH_RAIL_JOINT;
        const since = past / Math.max(3.0, c.speed);
        const knock = pace * skExp(-since / 0.13) * skSin(since * SH_PI * 12.0);
        // the slow roll of the engine on its springs, and a fine tremor over it
        const x = pace * (0.014 * noise.noise1(t * 0.85, seed) + 0.0025 * noise.noise1(t * 7.1, seed + 1.0));
        const y = pace * (0.008 * noise.noise1(t * 1.35, seed + 2.0) + 0.0025 * noise.noise1(t * 10.7, seed + 3.0)) + 0.007 * knock
            + 0.0015 * skSin(t * 1.7);
        out.vehicle = 0;
        out.px = SH_CAB_EYE[0] + x;
        out.py = SH_CAB_EYE[1] + y;
        out.pz = SH_CAB_EYE[2];
        // the head steadies itself: the aim follows only part of what the body does
        out.tx = SH_CAB_AIM[0] + x * 0.4;
        out.ty = SH_CAB_AIM[1] + y * 0.4;
        out.tz = SH_CAB_AIM[2];
        out.roll = pace * (0.0045 * noise.noise1(t * 0.7, seed + 4.0)) + 0.0012 * knock;
        out.fov = 58.0;
        out.near = 0.06;
    }
}

/** The driver's view, still: no shake, no roll (golden_line_nri_vr's cab). */
export function shCabBasePose(out: ShotPose) {
    out.vehicle = 0;
    out.px = SH_CAB_EYE[0];
    out.py = SH_CAB_EYE[1];
    out.pz = SH_CAB_EYE[2];
    out.tx = SH_CAB_AIM[0];
    out.ty = SH_CAB_AIM[1];
    out.tz = SH_CAB_AIM[2];
}

// --- The cameraman (manual) ----------------------------------------------------------------------------

/** Holds the running rig: composes a shot and plays it, frame by frame. */
@final
export class Cameraman {
    private world: Shared<World>;
    private rng = new Rng(11);
    private seeded: Rng | null = null;      // a composed shot's own stream (opts.seed), else the cameraman's
    shot: int = SHOT_DRONE;
    elapsed = 0.0;
    duration = 9.0;
    cuts: int = 0;
    readonly pose = new ShotPose();
    // the trackside camera stays where it is once passed, until a shot is chosen (golden_line_nri_vr moves the
    // player itself, behind black)
    holdTrackside = false;
    // Director mode (cameraman.js): cuts from take to take, sending the train on where the next one needs it.
    director = false;
    private planShot: int = -1;             // the take after this one, -1 until decided
    private planTeleport = NaN;             // where it takes place, if the train must be sent there
    private pendingShot: int = -1;          // a jump waiting for its place to stream in, -1 if none
    private pendingS = 0.0;
    private pendingWaited = 0.0;
    private pendingOpts = new ShotOptions();
    private rotationAt: int = 0;
    // set by update when the train was sent on for this frame (the arc length), NaN otherwise
    jumpTo = NaN;
    jumps: int = 0;
    private lookYaw = 0.0;
    private lookPitch = 0.0;
    private lookTargetYaw = 0.0;
    private lookTargetPitch = 0.0;
    private drone: DroneRig | null = null;
    private trackside: TracksideRig | null = null;
    private bridge: BridgeRig | null = null;
    private interiorRig: InteriorRig | null = null;
    private tunnel: TunnelRig | null = null;
    private cab: CabRig | null = null;

    constructor(world: Shared<World>) {
        this.world = world;
    }

    /** Does the world at c suit the shot? */
    fits(shot: int, c: ShotContext): boolean {
        const terrain = this.world.value.terrain;
        if (shot == SHOT_DRONE) return shDroneFits(terrain, c);
        if (shot == SHOT_TRACKSIDE) return this.holdTrackside ? shStandingFits(terrain, c) : shTracksideFits(terrain, c);
        if (shot == SHOT_BRIDGE) return shBridgeFits(terrain, c);
        if (shot == SHOT_TUNNEL) return shTunnelFits(terrain, c);
        if (shot == SHOT_INTERIOR) {
            return !shInTunnelBetween(terrain, c.sFront - 110.0, c.sFront + c.speed * 8.0 - 20.0);
        }
        return true;
    }

    /** Where to send the train for the shot (an arc length), NaN if nowhere. */
    place(shot: int, c: ShotContext): number {
        const terrain = this.world.value.terrain;
        const probe = new ShotContext();
        probe.speed = c.speed;
        if (shot == SHOT_DRONE || shot == SHOT_INTERIOR) {
            for (let s = c.sFront + 260.0; s < c.sFront + 6000.0; s += 70.0) {
                probe.sFront = s;
                if (this.fits(shot, probe)) return s;
            }
            return NaN;
        }
        if (shot == SHOT_TRACKSIDE) {
            for (let s = c.sFront + 300.0; s < c.sFront + 6000.0; s += 45.0) {
                probe.sFront = s;
                if (this.fits(shot, probe)) return s;
            }
            return NaN;
        }
        if (shot == SHOT_BRIDGE) {
            const track = terrain.track;
            const index = shNextSegment(terrain, SEG_VIADUCT, track.zOfS(c.sFront), false, c.sFront + 60.0, 120.0);
            if (index < 0) return NaN;
            return track.sOfZ(terrain.bridgeSpan(track.layout.segments[index]).spanA) + 120.0;
        }
        if (shot == SHOT_TUNNEL) return shTunnelPlace(terrain, c);
        return c.sFront;
    }

    /** The trackside camera's spot for a train whose front is at sFront. */
    tracksideSpotFor(sFront: number, speed: number): number {
        return shTracksideSpotFor(this.world.value.terrain, sFront, speed);
    }

    /** Starts a shot (cameraman.js's begin): its rig from the seeded stream or the cameraman's, its run. */
    begin(shot: int, c: ShotContext, o: ShotOptions) {
        this.shot = shot;
        this.seeded = shSet(o.seed) ? new Rng(o.seed) : null;
        const seeded = this.seeded;
        if (seeded) {
            this.create(shot, c, seeded, o);
        } else {
            this.create(shot, c, this.rng, o);
        }
        this.elapsed = 0.0;
        this.duration = this.rng.range(SH_TIMES[shot * 2], SH_TIMES[shot * 2 + 1]);
        this.lookYaw = 0.0;
        this.lookPitch = 0.0;
        this.lookTargetYaw = 0.0;
        this.lookTargetPitch = 0.0;
        this.cuts++;
    }

    private create(shot: int, c: ShotContext, rng: Rng, o: ShotOptions) {
        const terrain = this.world.value.terrain;
        this.drone = null;
        this.trackside = null;
        this.bridge = null;
        this.interiorRig = null;
        this.tunnel = null;
        this.cab = null;
        if (shot == SHOT_DRONE) {
            this.drone = new DroneRig(terrain, c, rng, o);
        } else if (shot == SHOT_TRACKSIDE) {
            this.trackside = new TracksideRig(terrain, c, rng);
        } else if (shot == SHOT_BRIDGE) {
            this.bridge = new BridgeRig(terrain, c, rng);
        } else if (shot == SHOT_INTERIOR) {
            this.interiorRig = new InteriorRig(rng, o);
        } else if (shot == SHOT_TUNNEL) {
            this.tunnel = new TunnelRig(terrain, c, rng);
        } else {
            this.cab = new CabRig(rng);
        }
    }

    /**
     * Advances the shot's clock (cameraman.js's update). `ready`: the place a waiting jump goes to has
     * streamed in. A jump made here moves c.sFront and sets jumpTo; in director mode a cut comes when the take
     * has run its time; by hand, a trackside camera sets up again once passed.
     */
    update(c: ShotContext, dt: number, ready: boolean) {
        this.jumpTo = NaN;
        if (this.pendingShot >= 0) {
            this.pendingWaited += dt;
            if (ready || this.pendingWaited > SH_MAX_WAIT) {
                const shot = this.pendingShot;
                this.pendingShot = -1;
                this.jumpTo = this.pendingS;
                c.sFront = this.pendingS;
                this.begin(shot, c, this.pendingOpts);
                this.jumps++;
            }
        }
        this.elapsed += dt;
        if (this.director && this.pendingShot < 0) {
            if (this.planShot < 0 && this.elapsed > 0.6) {
                this.makePlan(c);
            }
            if (this.elapsed >= this.duration) {
                this.directorCut(c);
            }
        }
        const trackside = this.trackside;
        if (trackside && !this.holdTrackside && !this.director && this.pendingShot < 0) {
            const seeded = this.seeded;
            const terrain = this.world.value.terrain;
            const rearmed = seeded ? trackside.rearm(terrain, seeded, c) : trackside.rearm(terrain, this.rng, c);
            if (rearmed) {
                this.elapsed = 0.0;
            }
        }
    }

    /** The trackside camera runs and the train is well past it. */
    tracksidePassed(c: ShotContext): boolean {
        const trackside = this.trackside;
        return trackside ? trackside.passed(c) : false;
    }

    /** Where somebody stands at the trackside camera's spot (TracksideRig.stand); false when it isn't running. */
    tracksideStand(out: ShotPose): boolean {
        const trackside = this.trackside;
        if (!trackside) {
            return false;
        }
        trackside.stand(this.world.value.terrain, out);
        return true;
    }

    /** The camera for this frame, once the train has been placed (cameraman.js's frame). */
    frame(c: ShotContext, dt: number) {
        const out = this.pose;
        const terrain = this.world.value.terrain;
        const t = this.elapsed;
        out.vehicle = -1;
        out.roll = 0.0;
        const drone = this.drone;
        const trackside = this.trackside;
        const bridge = this.bridge;
        const interiorRig = this.interiorRig;
        const tunnel = this.tunnel;
        const cab = this.cab;
        if (drone) drone.update(terrain, c, dt, t, out);
        else if (trackside) trackside.update(terrain, c, dt, t, out);
        else if (bridge) bridge.update(terrain, c, dt, t, out);
        else if (interiorRig) interiorRig.update(terrain, c, dt, t, out);
        else if (tunnel) tunnel.update(terrain, c, dt, t, out);
        else if (cab) cab.update(terrain, c, dt, t, out);
        const k = 1.0 - skExp(-dt * 14.0);
        this.lookYaw += (this.lookTargetYaw - this.lookYaw) * k;
        this.lookPitch += (this.lookTargetPitch - this.lookPitch) * k;
        out.lookYaw = this.lookYaw;
        out.lookPitch = this.lookPitch;
    }

    /** The mouse (cameraman.js's addLook): turns the lens off the shot, as far as the shot allows. By hand only. */
    addLook(dx: number, dy: number) {
        if (this.director) {
            return;
        }
        const yaw = SH_LOOK[this.shot * 2], pitch = SH_LOOK[this.shot * 2 + 1];
        this.lookTargetYaw = shClamp(this.lookTargetYaw - dx, -yaw, yaw);
        this.lookTargetPitch = shClamp(this.lookTargetPitch - dy, -pitch, pitch);
    }

    // --- the director (cameraman.js) -----------------------------------------------------------------

    /** The camera asked for: differs from `shot` only while the train is on its way to where it works. */
    get targetShot(): int {
        return this.pendingShot >= 0 ? this.pendingShot : this.shot;
    }

    /** The train is on its way somewhere else, waiting for the place to stream in. */
    get travelling(): boolean {
        return this.pendingShot >= 0;
    }

    /**
     * The second place to keep streamed in besides the train (an arc length): where a waiting jump goes, or
     * where the next take was planned; NaN if none.
     */
    get elsewhere(): number {
        if (this.pendingShot >= 0) {
            return this.pendingS;
        }
        return this.planShot >= 0 ? this.planTeleport : NaN;
    }

    /** Director mode on or off (cameraman.js's setDirector). */
    setDirector(c: ShotContext, on: boolean) {
        this.director = on;
        this.planShot = -1;
        if (on) {
            this.pendingShot = -1;
            this.rotationAt = 0;
            const shot = this.nextInRotation();
            if (shot != this.shot) {
                this.cutTo(c, shot, new ShotOptions(), false, NaN);
            } else {
                this.elapsed = 0.0;
                this.duration = this.rng.range(7.0, 9.0);
            }
        }
    }

    /** A camera chosen by hand (cameraman.js's select): the director stops; the train is sent on if it must be. */
    select(c: ShotContext, shot: int, o: ShotOptions) {
        this.director = false;
        this.planShot = -1;
        this.pendingShot = -1;
        this.cutTo(c, shot, o, false, NaN);
    }

    /** A composed shot from the capture tools (cameraman.js's compose): no director, nothing waiting. */
    compose(c: ShotContext, shot: int, o: ShotOptions) {
        this.director = false;
        this.pendingShot = -1;
        this.planShot = -1;
        this.begin(shot, c, o);
    }

    /** Sends the train somewhere else, cutting only once that place has streamed in. */
    private travelThenBegin(shot: int, s: number, o: ShotOptions) {
        this.pendingShot = shot;
        this.pendingS = s;
        this.pendingWaited = 0.0;
        this.pendingOpts = o.copy();
    }

    private cutTo(c: ShotContext, shot: int, o: ShotOptions, force: boolean, teleportS: number) {
        if (teleportS != teleportS && !this.fits(shot, c) && !force) {
            const s = this.place(shot, c);
            if (s == s) {
                this.travelThenBegin(shot, s, o);
                return;
            }
        }
        if (teleportS == teleportS) {
            this.travelThenBegin(shot, teleportS, o);
            return;
        }
        this.begin(shot, c, o);
    }

    private nextInRotation(): int {
        const shot = SH_ROTATION[this.rotationAt % SH_ROTATION.length];
        this.rotationAt++;
        return shot;
    }

    /** Arc position at which a natural cut to the tunnel take or the viaduct should happen; NaN if none. */
    private naturalStart(shot: int, c: ShotContext): number {
        const terrain = this.world.value.terrain;
        return shot == SHOT_TUNNEL ? shTunnelNatural(terrain, c) : shBridgeNatural(terrain, c);
    }

    /** Decides the take after this one, early enough to preload wherever it takes place. */
    private makePlan(c: ShotContext) {
        let shot = this.nextInRotation();
        if (shot == this.shot) {
            shot = this.nextInRotation();
        }
        const later = new ShotContext();
        later.sFront = c.sFront + c.speed * this.duration;
        later.speed = c.speed;
        // A tunnel exit or viaduct coming up on its own is better than jumping: time the cut to it.
        const naturals: int[] = [SHOT_TUNNEL, SHOT_BRIDGE];
        for (const natural of naturals) {
            if (natural == this.shot) {
                continue;
            }
            const start = this.naturalStart(natural, c);
            if (start != start || c.speed < 5.0) {
                continue;
            }
            const wait = (start - c.sFront) / c.speed;
            if (wait > 5.6 && wait < 10.8) {
                this.duration = wait;
                if (natural != shot) {
                    this.rotationAt--;
                }
                this.planShot = natural;
                this.planTeleport = NaN;
                return;
            }
        }
        this.planShot = shot;
        this.planTeleport = this.fits(shot, later) ? NaN : this.place(shot, later);
    }

    private directorCut(c: ShotContext) {
        let shot = this.planShot;
        let teleport = this.planTeleport;
        if (shot < 0) {
            shot = this.nextInRotation();
            teleport = NaN;
        }
        this.planShot = -1;
        if (this.fits(shot, c)) {
            this.cutTo(c, shot, new ShotOptions(), false, NaN);
            return;
        }
        const s = teleport == teleport ? teleport : this.place(shot, c);
        if (s == s && s > c.sFront - 5.0) {
            this.travelThenBegin(shot, s, new ShotOptions());
            return;
        }
        this.cutTo(c, this.fits(SHOT_INTERIOR, c) ? SHOT_INTERIOR : SHOT_DRONE, new ShotOptions(), true, NaN);
    }

    /** The window seat: the eye settles on the lamp-lit saloon. */
    get interior(): boolean {
        return this.shot == SHOT_INTERIOR;
    }

    /** The shot's own exposure multiplier (the tunnel take's eye), 1 otherwise. */
    get exposure(): number {
        const tunnel = this.tunnel;
        return tunnel ? tunnel.exposure : 1.0;
    }

    /** The shot's own glare 0..1 (the tunnel take), 0 otherwise. */
    get glare(): number {
        const tunnel = this.tunnel;
        return tunnel ? tunnel.glare : 0.0;
    }

    /** A stretch of the pole line [z0, z1] the shot leaves out, or an empty list. */
    clearPoles(): number[] {
        const drone = this.drone;
        const tunnel = this.tunnel;
        const out: number[] = [];
        if (drone) {
            for (let i = 0; i < drone.clearPoles.length; i++) out.push(drone.clearPoles[i]);
        } else if (tunnel) {
            for (let i = 0; i < tunnel.clearPoles.length; i++) out.push(tunnel.clearPoles[i]);
        }
        return out;
    }
}
