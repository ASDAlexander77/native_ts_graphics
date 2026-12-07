// The Golden Line's ride without the GPU: the options that choose a camera (main.js's capture tools and
// PRESETS), and the ride itself (main.js's step, the camera's part, and its camera placement): the
// distance along the line, the train's speed, the Cameraman's running shot (golden_line_shots.ts), the
// cuts and the jumps down the line, the camera's eye, target, up, field of view and near plane.
// golden-line: github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt).
//
// RideCore is what golden_line.ts (Donut) and examples/golden_line_nri/golden_line_nri.ts (NRI) extend: they
// say whether a place has streamed in (streamedAround) and where a point of a vehicle is (rideVehiclePoint,
// rideVehicleUp); the ride composes and steps the shots and places the camera. RideOptions holds the
// options both parse (rideOption), with the presets applied (finish).
//
// Imported with `import { RideCore, RideOptions, VIEW_OUTSIDE, ... } from "./golden_line_ride";` (from examples/golden_line/).

import { World, START_Z, SEED } from "./golden_line_world";
import { Cameraman, ShotContext, ShotOptions, SHOT_NAMES, SHOT_DRONE, SHOT_TRACKSIDE, SHOT_BRIDGE, SHOT_INTERIOR, SHOT_TUNNEL, SHOT_CAB } from "./golden_line_shots";

// The cameras (the original's shots.js): from beside the line, the driver's cab, the window seat.
export const VIEW_OUTSIDE = 0;
export const VIEW_CAB = 1;
export const VIEW_SEAT = 2;

// The ride: the original's cruising speed (main.js), 18 m/s, and its top speed.
export const CRUISE = 18.0;
export const MAX_SPEED = 36.0;

// The original's near plane (0.5 m), the camera's unless a shot says otherwise.
export const RIDE_NEAR = 0.5;

// The options RideOptions reads, and how many values each takes (for a framework that must be told of them).
export const RIDE_OPTION_NAMES: string[] = ["-time", "-speed", "-eye", "-target", "-fov", "-vehicle", "-near", "-base", "-trainz", "-shot",
    "-director", "-preset", "-seed", "-variant", "-side", "-bay", "-clock", "-at"];
export const RIDE_OPTION_VALUES: int[] = [1, 1, 3, 3, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1];

// v turned by angle a (radians, right-handed) about the unit axis k
export function glRotate(v: number[], k: number[], a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1.0 - c);
    return [v[0] * c + (k[1] * v[2] - k[2] * v[1]) * s + k[0] * d,
        v[1] * c + (k[2] * v[0] - k[0] * v[2]) * s + k[1] * d,
        v[2] * c + (k[0] * v[1] - k[1] * v[0]) * s + k[2] * d];
}

export function glNormalize(v: number[]): number[] {
    const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
}

// The camera a shot is seen from: out of doors, or riding in the cab or the camera coach.
export function glViewOf(shot: int): int {
    return shot == SHOT_INTERIOR ? VIEW_SEAT : shot == SHOT_CAB ? VIEW_CAB : VIEW_OUTSIDE;
}

// The original's opening take (main.js's OPENING): riding behind the engine, the engine and the
// horizon on chosen marks, no telegraph pole crossing the engine while the take plays.
export function glOpening(o: ShotOptions) {
    o.seed = 5.0;
    o.side = -1.0;
    o.back = 13.0;
    o.lat0 = 19.0;
    o.lat1 = 17.2;
    o.up0 = 3.5;
    o.up1 = 3.15;
    o.along0 = -15.5;
    o.along1 = -18.0;
    o.fov = 33.0;
    o.place = [0.65, 0.44, 0.675, 0.455];
    o.clear = 2.2;
    o.sight = 0.5;
    o.crop = 1.7;
    o.clearPoles = [1640.0, 2160.0];
    o.clearPolesSet = true;
}

/** The options that choose the hour, the camera and the ride (both examples' command lines). */
@final
export class RideOptions {
    // -time <0..1>: the hour to start at, 0 golden hour to 1 blue hour (0.1 by default).
    time = 0.1;
    // -speed <m/s>: the train's speed (18 by default, up to 36; composeNow's speed).
    speed = CRUISE;
    // -eye <x> <y> <z> -target <x> <y> <z>: a still camera, in world metres (the original's
    // inspect shot with space 'world'), instead of the ride along the line.
    eye: number[] = [];
    target: number[] = [];
    // -fov <degrees>: the vertical field of view (40 by default).
    fov = 40.0;
    // -vehicle <k>: -eye and -target are in vehicle k's own frame (the inspect shot's space
    // 'vehicle': x to the left, y up from the rail head, z forward), and -near <m> the near plane.
    vehicle = -1;
    near = -1.0;
    // -base <z>: where the ride starts (the opening, by default); with -eye, the z the floating
    // origin follows (the eye's, by default).
    base = -1.0;
    // -trainz <z>: where the engine's front buffer stands (with -eye: at -base, as the original's
    // composed shots put it; on the ride: 30 m ahead of the camera). It holds the train still.
    trainZ = -1.0;
    // -shot <drone|trackside|bridge|tunnel|seat|cab>: the camera (shots.js's rigs): the drone chase, beside
    // the rails, the viaduct, out of a tunnel, the window seat or the driver's cab; by default the
    // original's opening take. The train is sent to where the shot works if it doesn't here (from -base).
    // -variant <0|1> (the seat: over the table, or across the aisle), -side <1|-1> (the seat's side of
    // the coach; the drone's side of the line), -bay <0..6> (which window), -seed <n> (the shot's own
    // random stream), -at <seconds|pass> (how far into the shot, played at 60 Hz as the original's
    // composeNow; pass: the trackside camera just before the engine draws level).
    shot: int = -1;
    view = VIEW_OUTSIDE;
    opts = new ShotOptions();
    atPass = false;
    // -preset <name>: one of the original's composed camera presets (main.js's PRESETS): hero, drone,
    // trackside, bridge, interior, tunnel, sunset, dusk, dusk-interior, cab, dusk-cab, motion.
    preset = "";
    // -director: the original's director mode from the start (cameraman.js): it cuts from take to take
    // every 6 to 10 seconds, sending the train on down the line when the next take needs somewhere else.
    director = false;
    variant = 0;
    side = 1.0;
    sideSet = false;
    bay = 3;
    at = 0.0;
    // -clock <seconds>: the ride's clock, held still (the steam, the drift of the air and the water stop).
    clock = -1.0;

    /**
     * Reads option `arg` with the values after it (`values`, as many as there are, up to three): how many
     * of them it took, or -1 if it isn't one of these.
     */
    rideOption(arg: string, values: string[]): int {
        const n = values.length;
        if (arg == "-time" && n >= 1) {
            this.time = parseFloat(values[0]);
            return 1;
        } else if (arg == "-speed" && n >= 1) {
            this.speed = parseFloat(values[0]);
            return 1;
        } else if (arg == "-eye" && n >= 3) {
            this.eye = [parseFloat(values[0]), parseFloat(values[1]), parseFloat(values[2])];
            return 3;
        } else if (arg == "-target" && n >= 3) {
            this.target = [parseFloat(values[0]), parseFloat(values[1]), parseFloat(values[2])];
            return 3;
        } else if (arg == "-vehicle" && n >= 1) {
            this.vehicle = parseInt(values[0]);
            return 1;
        } else if (arg == "-near" && n >= 1) {
            this.near = parseFloat(values[0]);
            return 1;
        } else if (arg == "-fov" && n >= 1) {
            this.fov = parseFloat(values[0]);
            return 1;
        } else if (arg == "-base" && n >= 1) {
            this.base = parseFloat(values[0]);
            return 1;
        } else if (arg == "-trainz" && n >= 1) {
            this.trainZ = parseFloat(values[0]);
            return 1;
        } else if (arg == "-shot" && n >= 1) {
            const shot = values[0];
            this.shot = shot == "seat" ? SHOT_INTERIOR : SHOT_NAMES.indexOf(shot);
            return 1;
        } else if (arg == "-director") {
            this.director = true;
            return 0;
        } else if (arg == "-preset" && n >= 1) {
            this.preset = values[0];
            return 1;
        } else if (arg == "-seed" && n >= 1) {
            this.opts.seed = parseFloat(values[0]);
            return 1;
        } else if (arg == "-variant" && n >= 1) {
            this.variant = parseInt(values[0]);
            return 1;
        } else if (arg == "-side" && n >= 1) {
            this.side = parseFloat(values[0]) < 0.0 ? -1.0 : 1.0;
            this.sideSet = true;
            return 1;
        } else if (arg == "-bay" && n >= 1) {
            this.bay = Math.max(0, Math.min(6, parseInt(values[0])));
            return 1;
        } else if (arg == "-clock" && n >= 1) {
            this.clock = parseFloat(values[0]);
            return 1;
        } else if (arg == "-at" && n >= 1) {
            if (values[0] == "pass") {
                this.atPass = true;
            } else {
                this.at = parseFloat(values[0]);
            }
            return 1;
        }
        return -1;
    }

    /** After the options are read: the preset applied, the shot's own options, the opening by default. */
    finish() {
        this.applyPreset();
        const o = this.opts;
        if (this.shot == SHOT_INTERIOR) {
            o.variant = this.variant;
            o.side = this.side;
            o.bay = this.bay;
        } else if (this.shot == SHOT_DRONE && this.sideSet) {
            o.side = this.side;
        }
        if (this.shot < 0) {
            // the original's opening (main.js: cameraman.start(ctx, 'drone', OPENING))
            this.shot = SHOT_DRONE;
            glOpening(o);
        }
        this.view = this.eye.length == 3 ? VIEW_OUTSIDE : this.shot == SHOT_INTERIOR ? VIEW_SEAT : this.shot == SHOT_CAB ? VIEW_CAB : VIEW_OUTSIDE;
    }

    copy(): RideOptions {
        const r = new RideOptions();
        r.time = this.time;
        r.speed = this.speed;
        r.eye = [];
        for (const v of this.eye) {
            r.eye.push(v);
        }
        r.target = [];
        for (const v of this.target) {
            r.target.push(v);
        }
        r.fov = this.fov;
        r.vehicle = this.vehicle;
        r.near = this.near;
        r.base = this.base;
        r.trainZ = this.trainZ;
        r.shot = this.shot;
        r.view = this.view;
        r.opts = this.opts.copy();
        r.atPass = this.atPass;
        r.preset = this.preset;
        r.director = this.director;
        r.variant = this.variant;
        r.side = this.side;
        r.sideSet = this.sideSet;
        r.bay = this.bay;
        r.at = this.at;
        r.clock = this.clock;
        return r;
    }

    // main.js's PRESETS: the shot, the hour, how far in, its seed and options, where along the line.
    private applyPreset() {
        const name = this.preset;
        if (name == "") {
            return;
        }
        const o = this.opts;
        if (name == "hero" || name == "sunset") {
            this.shot = SHOT_DRONE;
            glOpening(o);
            this.time = name == "hero" ? 0.1 : 0.36;
            this.at = name == "hero" ? 1.2 : 3.0;
            if (name == "sunset") {
                o.lat0 = 19.5;
                o.lat1 = 18.0;
                o.up0 = 3.5;
                o.up1 = 3.2;
                o.fov = 34.0;
                o.place = [0.665, 0.5, 0.66, 0.51];
                this.base = START_Z;
            }
        } else if (name == "drone") {
            this.shot = SHOT_DRONE;
            this.time = 0.12;
            this.at = 3.0;
            o.seed = 21.0;
            o.side = -1.0;
            this.base = 4350.0;
        } else if (name == "trackside" || name == "motion" || name == "dusk") {
            this.shot = SHOT_TRACKSIDE;
            this.time = name == "dusk" ? 0.7 : 0.12;
            this.atPass = true;
            o.seed = name == "dusk" ? 12.0 : 4.0;
            this.base = name == "dusk" ? 4300.0 : 1500.0;
        } else if (name == "bridge") {
            this.shot = SHOT_BRIDGE;
            this.time = 0.17;
            this.at = 3.5;
            o.seed = 3.0;
        } else if (name == "interior" || name == "dusk-interior") {
            this.shot = SHOT_INTERIOR;
            this.time = name == "interior" ? 0.14 : 0.74;
            this.at = 2.5;
            o.seed = 3.0;
            this.variant = name == "interior" ? 0 : 1;
            this.side = 1.0;
            this.bay = 3;
        } else if (name == "tunnel") {
            this.shot = SHOT_TUNNEL;
            this.time = 0.12;
            this.at = 3.8;
            o.seed = 2.0;
        } else if (name == "cab" || name == "dusk-cab") {
            this.shot = SHOT_CAB;
            this.time = name == "cab" ? 0.12 : 0.72;
            this.at = 2.0;
            o.seed = 3.0;
        }
    }
}

/** The ride: where along the line, which shot, and the camera it gives (an example extends it with the GPU). */
export class RideCore {
    /** The world the ride runs through (the original's seed). */
    readonly world: Shared<World> = new Shared(new World(SEED));
    /** The ride's options (a copy of the constructor's). */
    ride = new RideOptions();
    // The ride: distance along the line, and whether it moves.
    s: number;
    riding = true;
    // Which camera: the running shot (shots.js's rigs), or a still camera from -eye.
    view = VIEW_OUTSIDE;
    cameraman: Cameraman;
    shotContext = new ShotContext();
    inspect = false;
    // the train was sent somewhere else for a shot: stream the place in at once
    jumped = false;
    treesJumped = false;
    // a new take or a jump: the plume, the flocks begin again; the eye snaps to the new view
    steamCut = true;
    birdsCut = true;
    snapExposure = true;
    // the train's speed (main.js's state.speed)
    trainSpeed = CRUISE;
    // The camera: eye and target in world metres (true z), its up, field of view and near plane.
    cameraEye: number[] = [0.0, 0.0, 0.0];
    cameraTarget: number[] = [0.0, 0.0, 0.0];
    cameraUp: number[] = [0.0, 1.0, 0.0];
    fov = 40.0;
    near = RIDE_NEAR;

    /** The ride's options (copied): where it starts, whether a still camera, the speed. */
    constructor(options: RideOptions) {
        this.cameraman = new Cameraman(this.world);
        this.ride = options.copy();
        this.setSpeed(options.speed);
        this.s = this.world.value.track.sOfZ(options.base >= 0.0 && options.eye.length != 3 ? options.base : START_Z);
        this.inspect = options.eye.length == 3 && options.target.length == 3;
        this.riding = !this.inspect;
        this.view = options.view;
    }

    /** The ride begun: the shot composed (unless a still camera), director mode if asked for. */
    beginRide() {
        if (!this.inspect) {
            const r = this.ride;
            this.compose(r.shot, r.opts, r.at, r.atPass);
            if (r.director) {
                this.cameraman.setDirector(this.shotContext, true);
                this.view = glViewOf(this.cameraman.shot);
            }
        }
    }

    /** Whether every chunk within [z - behind, z + ahead] and the water bodies there are on the GPU (the example's). */
    streamedAround(z: number, behind: number, ahead: number): boolean {
        return false;
    }

    /** A point given in vehicle k's own frame, in true world metres (the example's train). */
    rideVehiclePoint(k: int, x: number, y: number, z: number): number[] {
        return [x, y, z];
    }

    /** Vehicle k's up (the example's train). */
    rideVehicleUp(k: int): number[] {
        return [0.0, 1.0, 0.0];
    }

    // Composes a shot as the original's capture tools do (main.js's composeNow): the train sent to where
    // the shot works if it doesn't at -base, the rig made, then played `at` seconds in at 60 Hz.
    compose(shot: int, opts: ShotOptions, at0: number, atPass: boolean) {
        const c = this.shotContext;
        const track = this.world.value.track;
        c.speed = this.ride.trainZ >= 0.0 ? 0.0 : this.trainSpeed;
        c.sFront = this.ride.trainZ >= 0.0 ? track.sOfZ(this.ride.trainZ) : this.s;
        if (this.ride.trainZ < 0.0 && !this.cameraman.fits(shot, c)) {
            const placed = this.cameraman.place(shot, c);
            if (placed == placed) {
                c.sFront = placed;
            }
        }
        let at = at0;
        // (at: 'pass': the trackside camera just before the engine draws level)
        if (shot == SHOT_TRACKSIDE && atPass && c.speed > 0.0) {
            at = (this.cameraman.tracksideSpotFor(c.sFront, c.speed) - c.sFront - 13.0) / c.speed;
        }
        this.cameraman.compose(c, shot, opts);
        if (at < 0.0) {
            // a long lead-in starts before the composed position: the train goes back along the line
            c.sFront += at * c.speed;
            at = 0.0;
        }
        this.s = c.sFront;
        this.view = glViewOf(shot);
        // The plume and the flocks begin again where the take begins and run on through its lead-in, as
        // composeNow's steps move every module (composeStep; an example that doesn't step them begins them at
        // the take's first frame instead).
        this.steamCut = true;
        let steps = 0;
        for (let t = 0.0; t < at - 1e-6; t += 1.0 / 60.0) {
            steps++;
        }
        this.stepShot(0.0);
        this.composeStep(0.0, steps / 60.0);
        let step = 0;
        for (let t = 0.0; t < at - 1e-6; t += 1.0 / 60.0) {
            this.stepShot(1.0 / 60.0);
            step++;
            this.composeStep(1.0 / 60.0, (steps - step) / 60.0);
        }
        this.snapExposure = true;
    }

    /**
     * One step of a composed take's lead-in, after the rig's (main.js's composeNow steps the effects too):
     * the example's train, camera, steam and birds moved on by dt, `ago` seconds before the take's first
     * frame. The first step (dt 0) is the jump, where the plume is rebuilt and the flocks scattered (steamCut).
     */
    composeStep(dt: number, ago: number) {
    }

    // One step of the ride (main.js's step, the camera's part): the shot's clock (and, in director mode,
    // the cuts; a jump down the line once the place it goes to has streamed in), the train on, the rig.
    stepShot(dt: number) {
        const c = this.shotContext;
        const cam = this.cameraman;
        const cuts = cam.cuts;
        const elsewhere = cam.elsewhere;
        const ready = cam.travelling && elsewhere == elsewhere
            && this.streamedAround(this.world.value.track.zOfS(elsewhere), 420.0, 1000.0);
        cam.update(c, dt, ready);
        if (cam.jumpTo == cam.jumpTo) {
            // (main.js's onJump: everything near the new place is there on this frame, the plume and the
            // flocks begin again)
            this.s = c.sFront;
            this.jumped = true;
            this.treesJumped = true;
            this.birdsCut = true;
            this.steamCut = true;
        }
        if (cam.cuts != cuts) {
            this.snapExposure = true;
            this.view = glViewOf(cam.shot);
        }
        if (this.ride.trainZ < 0.0) {
            c.speed = this.trainSpeed;
        }
        this.s += c.speed * dt;
        c.sFront = this.s;
        cam.frame(c, dt);
    }

    // The train's speed (main.js's setSpeed): 0 to MAX_SPEED.
    setSpeed(speed: number) {
        this.trainSpeed = Math.min(Math.max(speed, 0.0), MAX_SPEED);
    }

    // A camera chosen by hand (cameraman.js's select): the director stops, and the train is sent on if the
    // shot needs somewhere else (the cut comes once that place has streamed in).
    setShot(shot: int) {
        const opts = new ShotOptions();
        if (shot == SHOT_INTERIOR) {
            opts.variant = this.ride.variant;
            opts.side = this.ride.side;
            opts.bay = this.ride.bay;
        }
        this.riding = true;
        if (this.inspect) {
            // from a still camera: composed where the shot works, at once
            const before = this.s;
            this.inspect = false;
            this.compose(shot, opts, 0.0, false);
            this.jumped = Math.abs(this.s - before) > 1.0;
            this.treesJumped = this.jumped;
            this.birdsCut = this.jumped;
            return;
        }
        const cuts = this.cameraman.cuts;
        this.cameraman.select(this.shotContext, shot, opts);
        if (this.cameraman.cuts != cuts) {
            this.snapExposure = true;
            this.view = glViewOf(this.cameraman.shot);
        }
    }

    // Director mode on or off (the D key, the panel).
    setDirector(on: boolean) {
        if (this.inspect) {
            return;
        }
        this.riding = true;
        const cuts = this.cameraman.cuts;
        this.cameraman.setDirector(this.shotContext, on);
        if (this.cameraman.cuts != cuts) {
            this.snapExposure = true;
            this.view = glViewOf(this.cameraman.shot);
        }
    }

    get director(): boolean {
        return this.cameraman.director;
    }

    get shot(): int {
        return this.cameraman.shot;
    }

    // The camera asked for (the shot the train is on its way to, while it travels).
    get targetShot(): int {
        return this.cameraman.targetShot;
    }

    // The arc length of the engine's front buffer.
    trainFront(): number {
        const track = this.world.value.track;
        if (this.ride.trainZ >= 0.0) {
            return track.sOfZ(this.ride.trainZ);
        }
        if (this.inspect) {
            return track.sOfZ(this.ride.base >= 0.0 ? this.ride.base : START_Z);
        }
        return this.s;
    }

    // The z the floating origin and the valley mist follow: the camera's riding in the train, else the ride's
    // place along the line (a still camera's: -base, else its eye).
    focusZ(): number {
        return this.view != VIEW_OUTSIDE || this.ride.vehicle >= 0 ? this.cameraEye[2]
            : !this.inspect ? this.world.value.track.zOfS(this.s) : (this.ride.base >= 0.0 ? this.ride.base : this.cameraEye[2]);
    }

    // The camera of this frame (the train placed first: the camera may ride in it).
    placeCamera() {
        this.cameraUp = [0.0, 1.0, 0.0];
        this.fov = this.ride.fov;
        this.near = RIDE_NEAR;
        if (this.inspect) {
            if (this.ride.near > 0.0) {
                this.near = this.ride.near;
            }
            const vehicle = this.ride.vehicle;
            if (vehicle >= 0) {
                // (copied out: the train's answers may not borrow the options)
                const ex = this.ride.eye[0], ey = this.ride.eye[1], ez = this.ride.eye[2];
                const tx = this.ride.target[0], ty = this.ride.target[1], tz = this.ride.target[2];
                this.cameraEye = this.rideVehiclePoint(vehicle, ex, ey, ez);
                this.cameraTarget = this.rideVehiclePoint(vehicle, tx, ty, tz);
                this.cameraUp = this.rideVehicleUp(vehicle);
                return;
            }
            for (let k = 0; k < 3; k++) {
                this.cameraEye[k] = this.ride.eye[k];
                this.cameraTarget[k] = this.ride.target[k];
            }
            return;
        }
        // The running shot, its vehicle-space shots (the cab, the window seat) placed with the train.
        const pose = this.cameraman.pose;
        if (pose.vehicle >= 0) {
            this.cameraEye = this.rideVehiclePoint(pose.vehicle, pose.px, pose.py, pose.pz);
            this.cameraTarget = this.rideVehiclePoint(pose.vehicle, pose.tx, pose.ty, pose.tz);
            this.cameraUp = this.rideVehicleUp(pose.vehicle);
        } else {
            this.cameraEye = [pose.px, pose.py, pose.pz];
            this.cameraTarget = [pose.tx, pose.ty, pose.tz];
        }
        this.fov = pose.fov;
        this.near = pose.near;
        if (pose.lookYaw != 0.0 || pose.lookPitch != 0.0) {
            // three's camera.rotateOnWorldAxis(up, yaw), then rotateX(pitch), after lookAt
            const e = this.cameraEye, t = this.cameraTarget;
            const back = [e[0] - t[0], e[1] - t[1], e[2] - t[2]];
            const dist = Math.sqrt(back[0] * back[0] + back[1] * back[1] + back[2] * back[2]);
            let b = glNormalize(back);
            const w = glNormalize(this.cameraUp);
            let r = glNormalize([w[1] * b[2] - w[2] * b[1], w[2] * b[0] - w[0] * b[2], w[0] * b[1] - w[1] * b[0]]);
            let u = [b[1] * r[2] - b[2] * r[1], b[2] * r[0] - b[0] * r[2], b[0] * r[1] - b[1] * r[0]];
            b = glRotate(b, w, pose.lookYaw);
            r = glRotate(r, w, pose.lookYaw);
            u = glRotate(u, w, pose.lookYaw);
            b = glRotate(b, r, pose.lookPitch);
            u = glRotate(u, r, pose.lookPitch);
            this.cameraTarget = [e[0] - b[0] * dist, e[1] - b[1] * dist, e[2] - b[2] * dist];
            this.cameraUp = u;
        }
        if (pose.roll != 0.0) {
            // three's camera.rotateZ(roll) after lookAt: the up turned about the line of sight
            const e = this.cameraEye, t = this.cameraTarget, u = this.cameraUp;
            let bx = e[0] - t[0], by = e[1] - t[1], bz = e[2] - t[2];
            const bl = Math.sqrt(bx * bx + by * by + bz * bz);
            bx /= bl;
            by /= bl;
            bz /= bl;
            let rx = u[1] * bz - u[2] * by, ry = u[2] * bx - u[0] * bz, rz = u[0] * by - u[1] * bx;
            const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
            rx /= rl;
            ry /= rl;
            rz /= rl;
            const ux = by * rz - bz * ry, uy = bz * rx - bx * rz, uz = bx * ry - by * rx;
            const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
            this.cameraUp = [ux * cr - rx * sr, uy * cr - ry * sr, uz * cr - rz * sr];
        }
    }
}
