// The creature's ride: its head is steered over the ride's surface, its body and the deck on its back follow the path
// the head took, and its speed is what keeps the rider comfortable. In fixed steps, so that a ride is the same whatever
// the frame rate; what is shown is between the last two steps.
//
// A heading is an angle from -z towards +x (to the right, seen from above), in radians. Positions are along the
// path: `s` metres of it, measured level.

import { FixedStep } from "../../core/fixed_step";
import { RideSurface } from "./erg_surface";

export const RIDE_STEP = 1.0 / 90.0;
/** The body: this many boxes, this long. */
export const SEGMENTS: int = 64;
export const BODY_LENGTH = 400.0;
export const BODY_WIDTH = 20.0;
export const BODY_HEIGHT = 8.0;
/** The deck's centre is this far behind the head's front, along the path. */
export const DECK_BEHIND = 12.0;
/** The rider's eyes over the deck's floor, in a window. */
export const EYE_ABOVE_DECK = 1.6;

// The most steps a frame takes: after a longer one, the ride falls behind.
export const MAX_STEPS: int = 6;

const MAX_SPEED = 15.0;
const START_SPEED = 8.0;
// How fast the stick changes the speed wanted, m/s^2.
const PACE = 3.0;
// The tightest turn is 70 m in radius (and a hair more: the path between samples isn't quite the head's).
const MAX_CURVATURE = 1.0 / 70.2;

// What the ride keeps the deck's accelerations to. Less than the rider's limits (1.5 m/s^2, 5 degrees/s^2), which the
// tests hold it to: changing speed adds to turning, and a slope to rising.
const FORWARD_ACC = 1.2;
const VERTICAL_ACC = 1.15;
// ... and with what changing speed on a slope adds to it: less is left to brake or to speed up with there.
const RISING_ACC = 1.25;
// How quickly the deck begins and ends to change its speed, m/s^3: on a slope the rider feels it as a jolt.
const JERK = 6.0;
const SIDE_ACC = 1.35;
const TURN_ACC = 0.055;
// How fast the head's curvature may change along the path, whatever its speed: a turn begun near standstill is still
// gentle when the deck comes through it at 5 m/s.
const CURVATURE_CHANGE = 0.0022;

// The path is kept as samples this far apart, SAMPLES of them (512 m, longer than the body; a power of 2).
const SAMPLE = 0.25;
const SAMPLES: int = 2048;

// The steps segmentAt() knows: more than a frame takes (a power of 2).
export const KEPT: int = 8;

// The path ahead of the deck is looked at in points this far apart, from one behind the deck to 120 m ahead.
const LOOK = 2.0;
const LOOKS: int = 60;
// Braking begins this many points early.
const EARLY: int = 3;

// The back over the surface, and the deck's floor over the back.
const BACK_HEIGHT = 4.0;
const FLOOR_ABOVE_BACK = 2.0;
// The legs' places on the deck: ahead or behind its centre, and to a side.
const LEG_AHEAD = 1.92;
const LEG_ASIDE = 1.42;
// The body leans with the ground no further than this.
const MAX_ROLL = 10.0 * Math.PI / 180.0;

// How fast the tiller follows the stick, full travels a second.
const TILLER_RATE = 4.0;

/** The player's stick: steer to the right, pace for faster; -1 to 1 each. */
@final
export class RideInput {
    steer: number = 0.0;
    pace: number = 0.0;
}

/** The deck: its floor's centre, where it heads and how it moves. It never rolls or pitches. */
@final
export class DeckPose {
    x: number = 0.0;
    y: number = 0.0;
    z: number = 0.0;
    heading: number = 0.0;
    speed: number = 0.0;
    forwardAcc: number = 0.0;
    sideAcc: number = 0.0;
    upAcc: number = 0.0;
    // radians/s^2
    turnAcc: number = 0.0;
    // the tiller's turn, as the stick's steer
    tiller: number = 0.0;
    // the legs' lengths: ahead left, ahead right, behind left, behind right
    readonly legs: number[] = [0.0, 0.0, 0.0, 0.0];
}

/** A body segment: the middle of its back; pitch is up to the front, roll down to the right. */
@final
export class SegmentPose {
    x: number = 0.0;
    y: number = 0.0;
    z: number = 0.0;
    heading: number = 0.0;
    pitch: number = 0.0;
    roll: number = 0.0;
}

// A place on the path.
@final
class PathPoint {
    x: number = 0.0;
    z: number = 0.0;
    heading: number = 0.0;
    curvature: number = 0.0;
}

function clamp(x: number, low: number, high: number): number {
    return x < low ? low : x > high ? high : x;
}

/** How wide the body is `back` metres behind its front: narrower to the head and to the tail. */
export function widthAt(back: number): number {
    return Math.min(BODY_WIDTH, Math.min(12.0 + 0.5 * back, 3.0 + 17.0 * (BODY_LENGTH - back) / 60.0));
}

/** ... at the middle of segment `i`. */
export function segmentWidth(i: int): number {
    return widthAt((i + 0.5) * BODY_LENGTH / SEGMENTS);
}

// How quickly the speed may grow where the path's bend gives the acceleration `rising` upwards and the path climbs by
// `climb` a metre; how quickly it may fall, with -rising.
function changeAllowed(rising: number, climb: number): number {
    const left = climb > 0.0 ? RISING_ACC - rising : RISING_ACC + rising;
    return clamp(left / Math.max(Math.abs(climb), 1e-6), 0.0, FORWARD_ACC);
}

@final
export class Ride {
    /** The time ridden, a whole number of steps. */
    time: number = 0.0;
    /** The speed wanted, m/s. */
    targetSpeed: number = START_SPEED;

    private steps: int = 0;
    private readonly clock: FixedStep = new FixedStep();
    private readonly surface: RideSurface = new RideSurface();
    // the head: its place on the path after the last step and the one before, and in the world
    private s: number = 0.0;
    private before: number = 0.0;
    private x: number = 0.0;
    private z: number = 0.0;
    private heading: number = 0.0;
    private curvature: number = 0.0;
    private speed: number = 0.0;
    private acceleration: number = 0.0;
    private tiller: number = 0.0;
    // the path behind it: a sample every SAMPLE metres of s, sample n at n % SAMPLES; lastSample is the newest
    private readonly pathX: number[] = [];
    private readonly pathZ: number[] = [];
    private readonly pathHeading: number[] = [];
    private readonly pathCurvature: number[] = [];
    private lastSample: int = 0;
    private readonly point: PathPoint = new PathPoint();
    private readonly slope: number[] = [0.0, 0.0];
    // the back's height at the points looked at
    private readonly heights: number[] = [];
    // how far behind the head, along the path, each segment's middle is shown
    private readonly segmentBack: number[] = [];
    // the head's s after each of the last KEPT steps, step n at n % KEPT
    private readonly stepped: number[] = [];

    /** At rest at (x, z), its body straight behind it. */
    constructor(x: number, z: number, heading: number) {
        this.x = x;
        this.z = z;
        this.heading = heading;
        this.lastSample = SAMPLES - 1;
        this.s = SAMPLE * this.lastSample;
        this.before = this.s;
        for (let i = 0; i < SAMPLES; i++) {
            const back = SAMPLE * (SAMPLES - 1 - i);
            this.pathX.push(x - back * Math.sin(heading));
            this.pathZ.push(z + back * Math.cos(heading));
            this.pathHeading.push(heading);
            this.pathCurvature.push(0.0);
        }
        for (let i = 0; i < LOOKS + 3; i++) {
            this.heights.push(0.0);
        }
        for (let i = 0; i < SEGMENTS; i++) {
            this.segmentBack.push(0.0);
        }
        for (let i = 0; i < KEPT; i++) {
            this.stepped.push(this.s);
        }
        this.placeBody();
    }

    /** The steps ridden. */
    get stepCount(): int {
        return this.steps;
    }

    /** How far what is shown is from the last step but one to the last, 0 to 1. */
    get shownFraction(): number {
        return this.clock.fraction(RIDE_STEP);
    }

    /** The way ridden, along the path, as it is shown. */
    get ridden(): number {
        return this.shown() - SAMPLE * (SAMPLES - 1);
    }

    /** ... after the step `step`, one of the last KEPT. */
    riddenAt(step: int): number {
        return this.stepped[step & (KEPT - 1)] - SAMPLE * (SAMPLES - 1);
    }

    /** The time ridden as it is shown: between the last two steps. */
    get shownTime(): number {
        return this.time - RIDE_STEP * (1.0 - this.clock.fraction(RIDE_STEP));
    }

    /** `frameTime` seconds more, with the stick at `input`. */
    advance(frameTime: number, input: RideInput) {
        const steps = this.clock.advance(frameTime, RIDE_STEP, MAX_STEPS);
        for (let i = 0; i < steps; i++) {
            this.step(input);
        }
        this.placeBody();
    }

    /** At rest at once, to go on from there at the speed wanted before. */
    pause() {
        this.clock.reset();
        this.speed = 0.0;
        this.acceleration = 0.0;
        this.before = this.s;
        this.placeBody();
    }

    /** The deck as shown now. */
    deck(out: DeckPose) {
        const s = this.shown() - DECK_BEHIND;
        const point = this.point;
        this.at(s, point);
        out.x = point.x;
        out.z = point.z;
        out.heading = point.heading;
        const back = this.back(point);
        out.y = back + FLOOR_ABOVE_BACK;
        out.tiller = this.tiller;
        const v = this.speed;
        const a = this.acceleration;
        const curvature = point.curvature;
        out.speed = v;
        out.forwardAcc = a;
        out.sideAcc = v * v * curvature;
        // (from the path within a metre: the same differences as the look ahead's)
        this.at(s + 1.0, point);
        const ahead = this.back(point);
        const curvatureAhead = point.curvature;
        this.at(s - 1.0, point);
        const behind = this.back(point);
        out.upAcc = v * v * (ahead - 2.0 * back + behind) + a * 0.5 * (ahead - behind);
        out.turnAcc = v * v * 0.5 * (curvatureAhead - point.curvature) + a * curvature;
        for (let i = 0; i < 4; i++) {
            this.at(i < 2 ? s + LEG_AHEAD : s - LEG_AHEAD, point);
            const aside = i % 2 == 0 ? -LEG_ASIDE : LEG_ASIDE;
            out.legs[i] = out.y - (this.back(point) - aside * Math.tan(this.roll(point)));
        }
    }

    /** Segment `i`, from the head, as shown now. */
    segment(i: int, out: SegmentPose) {
        this.pose(this.shown() - this.segmentBack[i], out);
    }

    /** Segment `i` as it was after the step `step`, one of the last KEPT. */
    segmentAt(i: int, step: int, out: SegmentPose) {
        this.pose(this.stepped[step & (KEPT - 1)] - this.segmentBack[i], out);
    }

    /** The body `back` metres behind its front, along the slope, as shown now. */
    poseAt(back: number, out: SegmentPose) {
        const length = BODY_LENGTH / SEGMENTS;
        const place = back / length - 0.5;
        let level = 0.0;
        if (place < 0.0) {
            level = this.segmentBack[0] * back / (0.5 * length);
        } else {
            const i: int = Math.min(Math.floor(place), SEGMENTS - 2);
            level = this.segmentBack[i] + (this.segmentBack[i + 1] - this.segmentBack[i]) * (place - i);
        }
        this.pose(this.shown() - level, out);
    }

    private pose(s: number, out: SegmentPose) {
        const point = this.point;
        this.at(s, point);
        out.x = point.x;
        out.y = this.back(point);
        out.z = point.z;
        out.heading = point.heading;
        out.pitch = Math.atan(this.climb(point));
        out.roll = this.roll(point);
    }

    private step(input: RideInput) {
        this.steps++;
        this.time = this.steps * RIDE_STEP;
        this.surface.prepare(this.x, this.z);
        this.before = this.s;
        const steer = clamp(input.steer, -1.0, 1.0);
        this.tiller += clamp(steer - this.tiller, -TILLER_RATE * RIDE_STEP, TILLER_RATE * RIDE_STEP);

        // the speed wanted
        this.targetSpeed = clamp(this.targetSpeed + PACE * RIDE_STEP * clamp(input.pace, -1.0, 1.0), 0.0, MAX_SPEED);

        // the head turns towards the curve asked for
        const asked = steer * MAX_CURVATURE;
        const v = this.speed;
        const most = this.mostCurvature(v);
        const change = this.curvatureChange(v) * v * RIDE_STEP;
        const curvature = this.curvature + clamp(clamp(asked, -most, most) - this.curvature, -change, change);

        // the speed allowed there, and the change towards it
        const allowed = this.allowedSpeed(asked, curvature);
        const rising = v * v * this.bendAt(1);
        const climb = this.climbAt(1);
        const missing = allowed - v;
        // (as much as can still end as gently when the speed is reached)
        const gentle = Math.min(Math.sqrt(2.0 * JERK * Math.abs(missing)), Math.abs(missing) / RIDE_STEP);
        let faster = clamp(missing < 0.0 ? -gentle : gentle, this.acceleration - JERK * RIDE_STEP, this.acceleration + JERK * RIDE_STEP);
        faster = clamp(faster, -changeAllowed(-rising, climb), changeAllowed(rising, climb));
        if (missing >= 0.0) {
            faster = Math.min(faster, missing / RIDE_STEP);
        }
        const next = clamp(v + faster * RIDE_STEP, 0.0, MAX_SPEED);
        this.acceleration = (next - v) / RIDE_STEP;
        this.speed = next;
        this.move(0.5 * (v + next) * RIDE_STEP, curvature);
        this.stepped[this.steps & (KEPT - 1)] = this.s;
    }

    // The tightest curve for the rider at speed `v`.
    private mostCurvature(v: number): number {
        return v * v * MAX_CURVATURE > SIDE_ACC ? SIDE_ACC / (v * v) : MAX_CURVATURE;
    }

    // The fastest change of the head's curvature at speed `v`, per metre.
    private curvatureChange(v: number): number {
        return v * v * CURVATURE_CHANGE > TURN_ACC ? TURN_ACC / (v * v) : CURVATURE_CHANGE;
    }

    // The head `distance` metres on, its curvature changing evenly to `curvature`; the path's samples passed are kept.
    private move(distance: number, curvature: number) {
        if (distance <= 0.0) {
            return;
        }
        const start = this.s;
        const end = start + distance;
        const from = this.curvature;
        const change = (curvature - from) / distance;
        while (SAMPLE * (this.lastSample + 1) <= end) {
            this.lastSample++;
            const d = SAMPLE * this.lastSample - start;
            const middle = this.heading + 0.5 * from * d + 0.125 * change * d * d;
            const i: int = this.lastSample & (SAMPLES - 1);
            this.pathX[i] = this.x + d * Math.sin(middle);
            this.pathZ[i] = this.z - d * Math.cos(middle);
            this.pathHeading[i] = this.heading + from * d + 0.5 * change * d * d;
            this.pathCurvature[i] = from + change * d;
        }
        const middle = this.heading + 0.5 * from * distance + 0.125 * change * distance * distance;
        this.x += distance * Math.sin(middle);
        this.z -= distance * Math.cos(middle);
        this.heading += from * distance + 0.5 * change * distance * distance;
        this.curvature = curvature;
        this.s = end;
    }

    // The fastest the deck may go now: for the curves between it and the head and the one asked for, and for the
    // rises and falls ahead, which it can still brake for.
    private allowedSpeed(asked: number, curvature: number): number {
        let sharpest = Math.max(Math.abs(asked), Math.abs(curvature));
        let quickest = 0.0;
        const deck = this.s - DECK_BEHIND;
        let i: int = Math.floor(deck / SAMPLE);
        let last = this.pathCurvature[i & (SAMPLES - 1)];
        while (i < this.lastSample) {
            i++;
            const c = this.pathCurvature[i & (SAMPLES - 1)];
            sharpest = Math.max(sharpest, Math.abs(c));
            quickest = Math.max(quickest, Math.abs(c - last) / SAMPLE);
            last = c;
        }
        let allowed = this.targetSpeed;
        if (allowed * allowed * sharpest > SIDE_ACC) {
            allowed = Math.sqrt(SIDE_ACC / sharpest);
        }
        if (allowed * allowed * quickest > TURN_ACC) {
            allowed = Math.sqrt(TURN_ACC / quickest);
        }

        // the path from the deck to the head, then as it goes on: held, or turned at its fastest to either side
        const known: int = DECK_BEHIND / LOOK + 1.5;
        for (let j = 0; j <= known; j++) {
            this.at(deck + LOOK * (j - 1), this.point);
            this.heights[j] = this.back(this.point);
        }
        for (let way = -1; way <= 1; way++) {
            this.lookAhead(known, way, curvature);
            // from the furthest point back: how fast (squared) the deck may be at each, to be slow enough at the next
            let square = MAX_SPEED * MAX_SPEED;
            for (let j = LOOKS + 1; j >= 1; j--) {
                const bend = this.bendAt(j);
                square += 2.0 * LOOK * changeAllowed(-square * bend, this.climbAt(j));
                if (square * Math.abs(bend) > VERTICAL_ACC) {
                    square = VERTICAL_ACC / Math.abs(bend);
                }
                // (a little ahead of the deck too: braking begins gently)
                if (j <= EARLY) {
                    allowed = Math.min(allowed, Math.sqrt(square));
                }
            }
        }
        return allowed;
    }

    // The bend and the climb of the path at the point `j` of those looked at.
    private bendAt(j: int): number {
        return (this.heights[j + 1] - 2.0 * this.heights[j] + this.heights[j - 1]) / (LOOK * LOOK);
    }

    private climbAt(j: int): number {
        return 0.5 * (this.heights[j + 1] - this.heights[j - 1]) / LOOK;
    }

    // The back's heights along the path from the head (the point `known`) on, the head's curvature changing to
    // `way` (-1, 0 or 1) at its fastest for a second.
    private lookAhead(known: int, way: int, curvature: number) {
        const most = this.mostCurvature(this.speed);
        const change = way * this.curvatureChange(this.speed);
        const turning = Math.max(this.speed, LOOK);
        let x = this.x;
        let z = this.z;
        let heading = this.heading;
        let c = curvature;
        for (let j = known + 1; j < LOOKS + 3; j++) {
            if (LOOK * (j - known) <= turning) {
                c = clamp(c + change * LOOK, -most, most);
            }
            const middle = heading + 0.5 * c * LOOK;
            x += LOOK * Math.sin(middle);
            z -= LOOK * Math.cos(middle);
            heading += c * LOOK;
            this.heights[j] = this.surface.height(x, z) + BACK_HEIGHT;
        }
    }

    // The place shown: between the last two steps.
    private shown(): number {
        return this.before + (this.s - this.before) * this.clock.fraction(RIDE_STEP);
    }

    // The path at `s`: a cubic between its samples, so that what follows it moves smoothly.
    private at(s: number, out: PathPoint) {
        let i: int = Math.floor(s / SAMPLE);
        if (i > this.lastSample) {
            i = this.lastSample;
        }
        const a: int = i & (SAMPLES - 1);
        const start = SAMPLE * i;
        // (after the last sample: up to the head)
        const toHead = i == this.lastSample;
        const length = toHead ? this.s - start : SAMPLE;
        if (length < 1e-9) {
            out.x = this.pathX[a];
            out.z = this.pathZ[a];
            out.heading = this.pathHeading[a];
            out.curvature = this.pathCurvature[a];
            return;
        }
        const b: int = (i + 1) & (SAMPLES - 1);
        const t = (s - start) / length;
        const u = 1.0 - t;
        const h00 = (1.0 + 2.0 * t) * u * u;
        const h10 = t * u * u * length;
        const h01 = t * t * (3.0 - 2.0 * t);
        const h11 = -t * t * u * length;
        const headingA = this.pathHeading[a];
        const headingB = toHead ? this.heading : this.pathHeading[b];
        const curvatureA = this.pathCurvature[a];
        const curvatureB = toHead ? this.curvature : this.pathCurvature[b];
        out.x = h00 * this.pathX[a] + h10 * Math.sin(headingA) + h01 * (toHead ? this.x : this.pathX[b]) + h11 * Math.sin(headingB);
        out.z = h00 * this.pathZ[a] - h10 * Math.cos(headingA) + h01 * (toHead ? this.z : this.pathZ[b]) - h11 * Math.cos(headingB);
        out.heading = h00 * headingA + h10 * curvatureA + h01 * headingB + h11 * curvatureB;
        out.curvature = curvatureA + (curvatureB - curvatureA) * t;
    }

    // The height of the back over a place on the path.
    private back(point: PathPoint): number {
        return this.surface.height(point.x, point.z) + BACK_HEIGHT;
    }

    // The path's rise there, a metre on.
    private climb(point: PathPoint): number {
        this.surface.slope(point.x, point.z, this.slope);
        return this.slope[0] * Math.sin(point.heading) - this.slope[1] * Math.cos(point.heading);
    }

    // The body's lean there, down to the right: the surface's, as far as it leans.
    private roll(point: PathPoint): number {
        this.surface.slope(point.x, point.z, this.slope);
        const right = this.slope[0] * Math.cos(point.heading) + this.slope[1] * Math.sin(point.heading);
        return clamp(-Math.atan(right), -MAX_ROLL, MAX_ROLL);
    }

    // Where the segments are for the place shown: an equal distance apart along the slope, not along the level path.
    private placeBody() {
        const length = BODY_LENGTH / SEGMENTS;
        const head = this.shown();
        let back = 0.0;
        for (let i = 0; i < SEGMENTS; i++) {
            const step = i == 0 ? 0.5 * length : length;
            this.at(head - back - 0.5 * step, this.point);
            const climb = this.climb(this.point);
            back += step / Math.sqrt(1.0 + climb * climb);
            this.segmentBack[i] = back;
        }
    }
}

// How long `uturn` steers for half a turn.
const UTURN_SECONDS = 23.6;

/** The stick moved by a script, for the tests and for measuring; throws on a name it doesn't know. */
@final
export class RideScript {
    private readonly name: string;

    constructor(name: string) {
        this.name = name;
        if (name != "cruise" && name != "straight" && name != "slalom" && name != "wander" && name != "circle" && name != "stop" && name != "auto"
            && name != "uturn") {
            throw new Error(`There is no ride script ${name}: cruise, straight, slalom, wander, circle, stop, auto or uturn`);
        }
    }

    /** The stick at `time` seconds into the ride. */
    input(time: number, out: RideInput) {
        out.steer = 0.0;
        out.pace = 1.0;
        if (this.name == "cruise") {
            out.pace = 0.0;
        } else if (this.name == "slalom") {
            // (from full speed: straight ahead first)
            out.steer = time < 20.0 ? 0.0 : Math.floor(time / 4.0) % 2.0 == 0.0 ? 1.0 : -1.0;
        } else if (this.name == "wander") {
            // (gently enough to stay fast)
            out.steer = Math.floor(time / 5.0) % 2.0 == 0.0 ? 0.3 : -0.3;
        } else if (this.name == "circle") {
            out.steer = 1.0;
        } else if (this.name == "stop") {
            out.pace = time >= 30.0 && time < 60.0 ? -1.0 : 1.0;
        } else if (this.name == "uturn") {
            // (a half circle about 140 m across)
            out.steer = time >= 25.0 && time < 25.0 + UTURN_SECONDS ? 1.0 : 0.0;
        } else if (this.name == "auto") {
            out.steer = 0.35 * Math.sin(2.0 * Math.PI * time / 40.0);
            out.pace = 0.0;
        }
    }
}
