// erg's ground and ride, without a window or graphics: `erg_ride_test <case>` checks one of them and prints
// "Test PASSED", or what is wrong and "Test FAILED".
//
//   dunes, surface: the ground's shape, and the smooth surface the creature's back follows over it.
//   cruise, straight, slalom, wander, auto, circle, stop: scripted rides from eight headings, the rider's comfort limits held.
//   uturn: out and back beside it. size, tread: the body, and where it presses the sand.
//   clear: the body never meets itself, and stays in the sand.
//   shapes, parts, parts_steady: the creature's meshes, how its parts lie over each other, and that none jumps.
//   rates: the same ride at 60, 90 and 144 frames a second. hitch: a frame of 3 seconds. pause: held, then on.
//   vignette: how it follows the ride. rider: who steers. far: a ride 400 km out. script: a script that doesn't exist.

import { Nri } from "../../core/nri";
import { duneHeight, setDuneSize } from "./erg_dunes";
import { RideSurface } from "./erg_surface";
import { DUST_FLOATS, ErgDust, MAX_DUST } from "./erg_dust";
import { BODY_LENGTH, DECK_BEHIND, DeckPose, KEPT, MAX_STEPS, RIDE_STEP, Ride, RideInput, RideScript, SEGMENTS, SegmentPose, segmentWidth, widthAt } from "./erg_ride";
import { BROW_BACK, ErgCreature, NOSE_BACK, PART_FLOATS } from "./erg_creature";
import { MOUTH_UP, SHAPES, SHAPE_FLOATS, Shape, Shapes } from "./erg_shapes";
import { ErgSpray, MAX_PUFFS, PUFF_FLOATS } from "./erg_spray";
import { RIDE_STEPS, SAND_STEPS } from "./erg_sand";
import { Footprint, footprints } from "./erg_tread";
import { Vignette } from "./erg_vignette";
import { Rider } from "./erg_rider";

const RADIANS = Math.PI / 180.0;

// The ground is checked on patches of this size, a sample a metre, spread over 120 km.
const PATCHES = 8;
const PATCH_X = 900;
const PATCH_Z = 260;

let failures: int = 0;

function check(passed: boolean, what: string) {
    if (!passed) {
        failures++;
        console.log(`FAILED: ${what}`);
    }
}

function patchX(patch: int): number {
    return -60000.0 + 15731.0 * patch + 0.25;
}

function patchZ(patch: int): number {
    return 52000.0 - 14407.0 * patch + 0.5;
}

/** The dunes: no steeper than sand can lie, and as high as a ride wants them. */
function testDunes() {
    let steepest = 0.0;
    for (let patch = 0; patch < PATCHES; patch++) {
        let low = 1e9;
        let high = -1e9;
        const row: number[] = [];
        for (let j = 0; j < PATCH_Z; j++) {
            row.push(duneHeight(patchX(patch), patchZ(patch) + j));
        }
        for (let i = 1; i < PATCH_X; i++) {
            let beside = 0.0;
            for (let j = 0; j < PATCH_Z; j++) {
                const h = duneHeight(patchX(patch) + i, patchZ(patch) + j);
                const dx = h - row[j];
                const dz = j > 0 ? h - beside : 0.0;
                steepest = Math.max(steepest, Math.sqrt(dx * dx + dz * dz));
                low = Math.min(low, h);
                high = Math.max(high, h);
                beside = h;
                row[j] = h;
            }
        }
        check(high - low >= 40.0 && high - low <= 70.0, `patch ${patch} rises ${high - low} m`);
    }
    // (across the noises' cells and the dunes' ends, near the origin and on both sides of it)
    let step = 0.0;
    for (let line = 0; line < 40; line++) {
        for (let i = -4000; i < 4000; i++) {
            const across = -1000.0 + 50.0 * line;
            step = Math.max(step, Math.abs(duneHeight(i + 1.0, across) - duneHeight(i, across)));
            step = Math.max(step, Math.abs(duneHeight(across, i + 1.0) - duneHeight(across, i)));
        }
    }
    check(step <= 0.7, `the ground jumps ${step} m in a metre`);
    const degrees = Math.atan(steepest) / RADIANS;
    console.log(`Steepest ground ${degrees} degrees`);
    check(degrees <= 34.0, "the ground is steeper than 34 degrees");
    check(degrees >= 25.0, "there is no slip face");
    check(duneHeight(1234.5, -987.25) == duneHeight(1234.5, -987.25), "the ground changes from call to call");
    // (-dunes)
    const full = duneHeight(1234.5, -987.25);
    setDuneSize(0.5);
    check(Math.abs(duneHeight(1234.5, -987.25) - 0.5 * full) < 1e-9 && full > 1.0, "half the dunes are not half as high");
    setDuneSize(1.0);
}

/** The surface of the back's path: near the ground, gentle, and as smooth as its slope() says. */
function testSurface() {
    const surface = new RideSurface();
    const slope: number[] = [0.0, 0.0];
    let below = 0.0;
    let above = 0.0;
    let steepest = 0.0;
    let slopeError = 0.0;
    let bend = 0.0;
    for (let patch = 0; patch < PATCHES; patch++) {
        for (let i = 0; i < PATCH_X; i++) {
            for (let j = 0; j < PATCH_Z; j += 4) {
                const x = patchX(patch) + i;
                const z = patchZ(patch) + j;
                const y = surface.height(x, z);
                const gap = y - duneHeight(x, z);
                below = Math.min(below, gap);
                above = Math.max(above, gap);
                surface.slope(x, z, slope);
                steepest = Math.max(steepest, Math.sqrt(slope[0] * slope[0] + slope[1] * slope[1]));
                bend = Math.max(bend, Math.abs(surface.height(x + 1.0, z) - 2.0 * y + surface.height(x - 1.0, z)));
                if (i % 7 == 0) {
                    const e = 0.01;
                    const dx = (surface.height(x + e, z) - surface.height(x - e, z)) / (2.0 * e);
                    const dz = (surface.height(x, z + e) - surface.height(x, z - e)) / (2.0 * e);
                    slopeError = Math.max(slopeError, Math.max(Math.abs(dx - slope[0]), Math.abs(dz - slope[1])));
                }
            }
        }
    }
    const degrees = Math.atan(steepest) / RADIANS;
    const slowest = Math.sqrt(1.2 / bend);
    console.log(`Surface ${below} to ${above} m from the ground, ${degrees} degrees at most, crests at ${slowest} m/s`);
    check(below >= -3.0 && above <= 3.0, "the surface is over 3 m from the ground");
    check(degrees <= 31.0, "the surface is steeper than 31 degrees");
    check(slopeError <= 1e-4, `slope() is off by ${slopeError}`);
    check(slowest >= 6.0, "a crest asks for less than 6 m/s");
}

// The limits on the deck's motion, in m/s, m/s^2, degrees/s^2 and metres.
const SPEED_LIMIT = 15.0;
const ACC_LIMIT = 1.5;
const TURN_ACC_LIMIT = 5.0;
const RADIUS_LIMIT = 70.0;
const LEG_SHORTEST = 0.5;
const LEG_LONGEST = 3.5;

// A deck's accelerations are taken from where it was, over this many steps.
const SPAN: int = 3;
const STRIDE: int = 7;

/** Watches a ride from outside: what the rider feels, from the deck's positions alone. */
@final
class Watch {
    private readonly deck: DeckPose = new DeckPose();
    // the last 2 SPAN + 1 poses: x, y, z, heading of each, then the accelerations the ride gave there: to the side,
    // up, turning (STRIDE numbers)
    private readonly poses: number[] = [];
    // how far those are from what the positions say
    private wrong: number = 0.0;
    private readonly before: SegmentPose = new SegmentPose();
    private readonly behind: SegmentPose = new SegmentPose();
    speed: number = 0.0;
    forward: number = 0.0;
    side: number = 0.0;
    up: number = 0.0;
    turn: number = 0.0;
    curvature: number = 0.0;
    legShortest: number = 1e9;
    legLongest: number = 0.0;
    spacing: number = 0.0;
    roll: number = 0.0;
    travelled: number = 0.0;
    headingLow: number = 1e9;
    headingHigh: number = -1e9;
    // whether the deck kept its place at the last look
    still: boolean = false;

    /** What it saw forgotten, but for the largest of each (after a pause). */
    restart() {
        while (this.poses.length > 0) {
            this.poses.pop();
        }
    }

    look(ride: Ride) {
        const deck = this.deck;
        ride.deck(deck);
        const n: int = this.poses.length;
        this.still = n > 0 && this.poses[n - STRIDE] == deck.x && this.poses[n - STRIDE + 1] == deck.y
            && this.poses[n - STRIDE + 2] == deck.z;
        if (n > 0) {
            const dx = deck.x - this.poses[n - STRIDE];
            const dz = deck.z - this.poses[n - STRIDE + 2];
            this.travelled += Math.sqrt(dx * dx + dz * dz);
        }
        if (n == STRIDE * (2 * SPAN + 1)) {
            for (let i = 0; i + STRIDE < n; i++) {
                this.poses[i] = this.poses[i + STRIDE];
            }
            for (let i = 0; i < STRIDE; i++) {
                this.poses.pop();
            }
        }
        this.poses.push(deck.x);
        this.poses.push(deck.y);
        this.poses.push(deck.z);
        this.poses.push(deck.heading);
        this.poses.push(deck.sideAcc);
        this.poses.push(deck.upAcc);
        this.poses.push(deck.turnAcc);
        this.headingLow = Math.min(this.headingLow, deck.heading);
        this.headingHigh = Math.max(this.headingHigh, deck.heading);
        for (let i = 0; i < 4; i++) {
            this.legShortest = Math.min(this.legShortest, deck.legs[i]);
            this.legLongest = Math.max(this.legLongest, deck.legs[i]);
        }
        const p = this.poses;
        if (p.length < STRIDE * (2 * SPAN + 1)) {
            return;
        }
        const m = STRIDE * SPAN;
        const e = 2 * STRIDE * SPAN;
        const t = SPAN * RIDE_STEP;
        const ax = (p[0] - 2.0 * p[m] + p[e]) / (t * t);
        const ay = (p[1] - 2.0 * p[m + 1] + p[e + 1]) / (t * t);
        const az = (p[2] - 2.0 * p[m + 2] + p[e + 2]) / (t * t);
        const forwardX = Math.sin(p[m + 3]);
        const forwardZ = -Math.cos(p[m + 3]);
        this.forward = Math.max(this.forward, Math.abs(ax * forwardX + az * forwardZ));
        const side = az * forwardX - ax * forwardZ;
        this.side = Math.max(this.side, Math.abs(side));
        this.up = Math.max(this.up, Math.abs(ay));
        const turn = (p[3] - 2.0 * p[m + 3] + p[e + 3]) / (t * t);
        this.turn = Math.max(this.turn, Math.abs(turn) / RADIANS);
        this.wrong = Math.max(this.wrong, Math.abs(side - p[m + 4]));
        this.wrong = Math.max(this.wrong, Math.abs(ay - p[m + 5]));
        this.wrong = Math.max(this.wrong, 10.0 * Math.abs(turn - p[m + 6]));
        const dx = p[e] - p[0];
        const dz = p[e + 2] - p[2];
        const distance = Math.sqrt(dx * dx + dz * dz);
        this.speed = Math.max(this.speed, distance / (2.0 * t));
        if (distance > 0.01) {
            this.curvature = Math.max(this.curvature, Math.abs(p[e + 3] - p[3]) / distance);
        }
    }

    /** The creature's segments, an equal distance apart. */
    lookAtBody(ride: Ride) {
        const spacing = BODY_LENGTH / SEGMENTS;
        ride.segment(0, this.before);
        for (let i = 1; i < SEGMENTS; i++) {
            ride.segment(i, this.behind);
            const dx = this.behind.x - this.before.x;
            const dy = this.behind.y - this.before.y;
            const dz = this.behind.z - this.before.z;
            this.spacing = Math.max(this.spacing, Math.abs(Math.sqrt(dx * dx + dy * dy + dz * dz) / spacing - 1.0));
            this.roll = Math.max(this.roll, Math.abs(this.behind.roll) / RADIANS);
            ride.segment(i, this.before);
        }
    }

    report(what: string) {
        console.log(`${what}: ${this.speed} m/s, acceleration ${this.forward} forward, ${this.side} to the side, ${this.up} up, `
            + `turning ${this.turn} degrees/s2, radius ${1.0 / Math.max(this.curvature, 1e-9)} m, legs ${this.legShortest} to ${this.legLongest} m, told ${this.wrong} off`);
        check(this.wrong <= 0.5, `${what}: the accelerations told are ${this.wrong} off`);
        check(this.speed <= SPEED_LIMIT + 1e-6, `${what}: too fast`);
        check(this.forward <= ACC_LIMIT, `${what}: too much forward acceleration`);
        check(this.side <= ACC_LIMIT, `${what}: too much sideways acceleration`);
        check(this.up <= ACC_LIMIT, `${what}: too much vertical acceleration`);
        check(this.turn <= TURN_ACC_LIMIT, `${what}: too much turning acceleration`);
        check(this.curvature <= 1.0 / RADIUS_LIMIT + 1e-6, `${what}: too tight a turn`);
        check(this.legShortest >= LEG_SHORTEST && this.legLongest <= LEG_LONGEST, `${what}: a leg is out of its travel`);
        check(this.spacing <= 0.01, `${what}: the segments' spacing is off by ${this.spacing}`);
        check(this.roll <= 10.001, `${what}: the body rolls ${this.roll} degrees`);
    }
}

/** A script ridden for `seconds` from each of eight headings. */
function testScript(name: string, x: number, z: number, seconds: number) {
    const script = new RideScript(name);
    const input = new RideInput();
    for (let i = 0; i < 8; i++) {
        const watch = new Watch();
        const ride = new Ride(x + 5000.0 * i, z - 3000.0 * i, 45.0 * i * RADIANS);
        const steps: int = seconds / RIDE_STEP + 0.5;
        let stillFor = 0;
        for (let step = 0; step < steps; step++) {
            script.input(ride.time, input);
            ride.advance(RIDE_STEP, input);
            watch.look(ride);
            if (step % 30 == 0) {
                watch.lookAtBody(ride);
            }
            if (step > 1000 && watch.still) {
                stillFor++;
            }
        }
        const what = `${name}, ${45 * i} degrees`;
        watch.report(what);
        const mean = watch.travelled / seconds;
        const swing = (watch.headingHigh - watch.headingLow) / RADIANS;
        console.log(`  ${mean} m/s on average, turned through ${swing} degrees, still for ${stillFor} steps`);
        check(mean >= (name == "straight" ? 11.0 : name == "cruise" ? 7.0 : 4.0), `${what}: slow`);
        if (name == "slalom") {
            check(swing >= 10.0, `${what}: it hardly steers`);
        } else if (name == "wander") {
            check(mean >= 9.0 && swing >= 10.0, `${what}: slow, or hardly steered`);
        } else if (name == "circle") {
            check(swing >= 720.0, `${what}: it hardly turns`);
        } else if (name == "stop") {
            check(stillFor >= 900, `${what}: it doesn't stop`);
        }
    }
}

/** The same steps whatever the frame rate. */
function testRates() {
    const script = new RideScript("slalom");
    const input = new RideInput();
    const deck = new DeckPose();
    const ends: number[] = [];
    for (const rate of [60.0, 90.0, 144.0]) {
        const ride = new Ride(100.0, 200.0, 1.0);
        // (a frame's time is a rounded number: a hair more, so that the last step is in)
        const frames: int = 60.0 * rate;
        for (let i = 0; i < frames; i++) {
            script.input(ride.time, input);
            ride.advance(i == 0 ? 1.0 / rate + 1e-7 : 1.0 / rate, input);
        }
        ride.pause();
        ride.deck(deck);
        console.log(`${rate} frames a second: ${ride.time} s, at ${deck.x}, ${deck.y}, ${deck.z}, ${deck.heading}`);
        ends.push(ride.time);
        ends.push(deck.x);
        ends.push(deck.y);
        ends.push(deck.z);
        ends.push(deck.heading);
    }
    for (let i = 5; i < ends.length; i++) {
        check(ends[i] == ends[i % 5], `value ${i % 5} differs at rate ${i / 5}`);
    }
    check(Math.abs(ends[0] - 60.0) < 0.001, `60 s of frames were ${ends[0]} s of ride`);
}

function rideOn(ride: Ride, script: RideScript, input: RideInput, watch: Watch, seconds: number) {
    const steps: int = seconds / RIDE_STEP + 0.5;
    for (let i = 0; i < steps; i++) {
        script.input(ride.time, input);
        ride.advance(RIDE_STEP, input);
        watch.look(ride);
    }
}

/** A frame of three seconds: the ride falls behind. */
function testHitch() {
    const script = new RideScript("slalom");
    const input = new RideInput();
    const deck = new DeckPose();
    const watch = new Watch();
    const ride = new Ride(0.0, 0.0, 0.5);
    rideOn(ride, script, input, watch, 30.0);
    ride.deck(deck);
    const x = deck.x;
    const z = deck.z;
    script.input(ride.time, input);
    ride.advance(3.0, input);
    ride.deck(deck);
    const moved = Math.sqrt((deck.x - x) * (deck.x - x) + (deck.z - z) * (deck.z - z));
    check(moved > 0.0 && moved <= 1.1, `the deck moved ${moved} m in the long frame`);
    watch.restart();
    rideOn(ride, script, input, watch, 60.0);
    watch.report("hitch");
}

/** Held in a full-speed turn: at rest at once, then on from rest to the speed it had. */
function testPause() {
    const right = new RideScript("circle");
    const ahead = new RideScript("cruise");
    const input = new RideInput();
    const deck = new DeckPose();
    const watch = new Watch();
    const ride = new Ride(0.0, 0.0, 2.0);
    rideOn(ride, right, input, watch, 40.0);
    const target = ride.targetSpeed;
    ride.pause();
    ride.deck(deck);
    const x = deck.x;
    const y = deck.y;
    const z = deck.z;
    check(deck.speed == 0.0, "it moves while paused");
    ride.pause();
    ride.deck(deck);
    check(deck.x == x && deck.y == y && deck.z == z, "the deck moved while paused");
    check(ride.targetSpeed == target && target > 8.0, "the speed wanted was lost");
    watch.restart();
    // (from rest: the same pose for as long as the accelerations span)
    for (let i = 0; i < 2 * SPAN; i++) {
        watch.look(ride);
    }
    rideOn(ride, ahead, input, watch, 60.0);
    watch.report("pause");
    ride.deck(deck);
    check(deck.speed > 8.0, `back to ${deck.speed} m/s only`);
}

/** A script that isn't there is an error, not another ride. */
function testUnknownScript() {
    let refused = false;
    try {
        const script = new RideScript("sideways");
        const input = new RideInput();
        script.input(0.0, input);
    } catch (e) {
        refused = true;
    }
    check(refused, "a script that doesn't exist was accepted");
}

/** The vignette follows the acceleration, whichever way, over 0.3 s; none of it with strength 0. */
function testVignette() {
    const deck = new DeckPose();
    const full = new Vignette(1.0);
    const half = new Vignette(0.5);
    const none = new Vignette(0.0);
    check(full.step(deck, 1.0) == 0.0, "dark at rest");
    deck.sideAcc = -1.5;
    check(Math.abs(full.step(deck, 0.15) - 0.5) < 1e-9, "not half way after 0.15 s");
    check(Math.abs(full.step(deck, 0.15) - 1.0) < 1e-9, "not all there after 0.3 s");
    check(Math.abs(half.step(deck, 1.0) - 0.5) < 1e-9, "strength 0.5 isn't half as dark");
    check(none.step(deck, 1.0) == 0.0, "strength 0 is dark");
    deck.sideAcc = 0.0;
    deck.forwardAcc = 0.75;
    check(Math.abs(full.step(deck, 1.0) - 0.5) < 1e-9, "speeding up isn't followed");
    deck.forwardAcc = 5.0;
    check(full.step(deck, 1.0) == 1.0, "darker than 1");
}

/** Who steers: the stick or the keys, whichever asks for more; nobody for 5 s: the ride itself, until somebody does. */
function testRider() {
    const rider = new Rider();
    const out = new RideInput();
    rider.step(true, 0.6, -0.5, -1.0, 0.0, 0.1, out);
    check(out.steer == -1.0, "the key asks for more than the stick, and isn't heard");
    check(out.pace < -0.4 && out.pace > -0.5, "the stick's pace isn't heard");
    rider.step(true, 1.0, 0.09, 0.0, 0.0, 0.1, out);
    check(out.steer == 1.0 && out.pace == 0.0, "a stick a little off its centre isn't at rest");
    // a controller held still is somebody
    for (let i = 0; i < 100; i++) {
        rider.step(true, 0.0, 0.0, 0.0, 0.0, 0.1, out);
        check(out.steer == 0.0 && out.pace == 0.0, "it steers by itself with a controller in the hand");
    }
    let from = -1;
    for (let i = 0; i < 100; i++) {
        rider.step(false, 0.0, 0.0, 0.0, 0.0, 0.1, out);
        if (out.steer != 0.0 && from < 0) {
            from = i;
        }
    }
    check(from >= 49 && from <= 52, `left alone, it steers after ${from} tenths of a second`);
    rider.step(false, 0.0, 0.0, 0.0, 1.0, 0.1, out);
    check(out.steer == 0.0 && out.pace == 1.0, "a key doesn't end it");
    rider.step(false, 0.0, 0.0, 0.0, 0.0, 0.1, out);
    check(out.steer == 0.0, "it goes on right after a key");
}

/** The body is as wide as designed, and so are the boxes it is drawn as. */
function testSize() {
    let widest = 0.0;
    for (let i = 0; i < SEGMENTS; i++) {
        widest = Math.max(widest, segmentWidth(i));
    }
    check(Math.abs(widest - 20.0) < 1e-9, `the body is ${widest} m wide`);
    check(BODY_LENGTH == 400.0, `the body is ${BODY_LENGTH} m long`);
    const backs: number[] = [0.0, 16.0, 340.0, 400.0];
    const widths: number[] = [12.0, 20.0, 20.0, 3.0];
    for (let i = 0; i < backs.length; i++) {
        check(Math.abs(widthAt(backs[i]) - widths[i]) < 1e-9, `the body is ${widthAt(backs[i])} m wide ${backs[i]} m behind its front`);
    }
    // places along it: as far behind the front as asked for, along the slope
    const near = new SegmentPose();
    const far = new SegmentPose();
    const slope = new Ride(500.0, 300.0, 1.5);
    let off = 0.0;
    for (let i = 0; i < 199; i++) {
        slope.poseAt(2.0 * i, near);
        slope.poseAt(2.0 * i + 2.0, far);
        const dx = far.x - near.x;
        const dy = far.y - near.y;
        const dz = far.z - near.z;
        off = Math.max(off, Math.abs(Math.sqrt(dx * dx + dy * dy + dz * dz) - 2.0));
    }
    slope.poseAt(0.0, near);
    check(Math.abs(near.x - 500.0) < 1e-6 && Math.abs(near.z - 300.0) < 1e-6, "the front isn't where the ride is");
    check(off < 0.03, `places 2 m apart along the body are ${off} m off`);
}

/** The body in the tightest turns and over every script's ground: it never meets itself, and its back and belly keep to the sand. */
function testClear() {
    const input = new RideInput();
    const pose = new SegmentPose();
    const feet: Footprint[] = [];
    for (const name of ["circle", "slalom", "wander", "straight"]) {
        const script = new RideScript(name);
        let nearest = 1e9;
        let lowest = 1e9;
        let highest = 0.0;
        let edge = 0.0;
        for (let i = 0; i < 8; i++) {
            const ride = new Ride(4000.0 * i, -7000.0 * i, 45.0 * i * RADIANS);
            for (let step = 1; step <= 10800; step++) {
                script.input(ride.time, input);
                ride.advance(RIDE_STEP, input);
                if (step % 90 != 0) {
                    continue;
                }
                footprints(ride, -1, feet);
                for (let a = 0; a < SEGMENTS; a++) {
                    lowest = Math.min(lowest, feet[a].clear);
                    highest = Math.max(highest, feet[a].clear);
                    edge = Math.max(edge, Math.max(feet[a].clearLeft, feet[a].clearRight));
                    for (let b = a + 10; b < SEGMENTS; b++) {
                        const dx = feet[a].x - feet[b].x;
                        const dz = feet[a].z - feet[b].z;
                        nearest = Math.min(nearest, Math.sqrt(dx * dx + dz * dz));
                    }
                }
            }
        }
        console.log(`${name}: parts of the body ${nearest} m apart, the back ${lowest} to ${highest} m over the ground, ${edge} at its edges`);
        check(nearest >= 25.0, `${name}: the body comes ${nearest} m near itself`);
        check(lowest >= 1.0 && highest <= 7.0 && edge <= 7.5, `${name}: the back is ${lowest} to ${highest} m over the ground, ${edge} at its edges`);
    }
}

/** The creature's meshes: normals as their triangles face, outwards; and as large as they should be. */
// A tooth's vertices, and those of a piece of it from one ring to the next.
const TOOTH: int = 252;
const TOOTH_PIECE: int = 42;

function testShapes() {
    const shapes = new Shapes();
    const v = shapes.vertices;
    check(shapes.first.length == SHAPES && shapes.count.length == SHAPES, `${shapes.first.length} shapes`);
    let next = 0;
    for (let k = 0; k < SHAPES; k++) {
        const first = shapes.first[k];
        const count = shapes.count[k];
        check(first == next && count > 0 && count % 3 == 0, `shape ${k}: ${count} vertices from ${first}, not from ${next}`);
        next = first + count;
        const middle: number[] = [0.0, 0.0, 0.0];
        const least: number[] = [1e9, 1e9, 1e9];
        const most: number[] = [-1e9, -1e9, -1e9];
        let unit = 0.0;
        let deep = true;
        for (let i = first; i < next; i++) {
            const at = i * SHAPE_FLOATS;
            for (let c = 0; c < 3; c++) {
                middle[c] += v[at + c] / count;
                least[c] = Math.min(least[c], v[at + c]);
                most[c] = Math.max(most[c], v[at + c]);
            }
            unit = Math.max(unit, Math.abs(Math.sqrt(v[at + 4] * v[at + 4] + v[at + 5] * v[at + 5] + v[at + 6] * v[at + 6]) - 1.0));
            deep = deep && v[at + 3] >= 0.0 && v[at + 3] <= 1.0;
        }
        let aslant = 0;
        let inwards = 0;
        for (let i = first; i < next; i += 3) {
            const a = i * SHAPE_FLOATS;
            const b = a + SHAPE_FLOATS;
            const c = b + SHAPE_FLOATS;
            const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
            const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
            const fx = uy * wz - uz * wy, fy = uz * wx - ux * wz, fz = ux * wy - uy * wx;
            const nx = v[a + 4] + v[b + 4] + v[c + 4], ny = v[a + 5] + v[b + 5] + v[c + 5], nz = v[a + 6] + v[b + 6] + v[c + 6];
            const lengths = Math.sqrt(fx * fx + fy * fy + fz * fz) * Math.sqrt(nx * nx + ny * ny + nz * nz);
            aslant += Math.abs(fx * nx + fy * ny + fz * nz) >= 0.7 * lengths ? 0 : 1;
            if (k == Shape.Nose) {
                // (the collar faces away from the mouth's middle, the throat towards it)
                const out = nx * (v[a] - middle[0]) + ny * (v[a + 1] - MOUTH_UP);
                inwards += v[a + 3] <= 0.1 && out < -0.3 || v[a + 3] > 0.5 && v[a + 3] < 0.9 && out > 0.3 ? 1 : 0;
                continue;
            }
            if (k == Shape.Teeth && (i - first) % TOOTH_PIECE == 0) {
                // (a piece of a tooth, all around it)
                for (let c = 0; c < 3; c++) {
                    middle[c] = 0.0;
                    for (let n = 0; n < TOOTH_PIECE; n++) {
                        middle[c] += v[(i + n) * SHAPE_FLOATS + c] / TOOTH_PIECE;
                    }
                }
            }
            inwards += nx * (v[a] - middle[0]) + ny * (v[a + 1] - middle[1]) + nz * (v[a + 2] - middle[2]) > (k == Shape.Teeth ? 0.0 : -0.3) ? 0 : 1;
        }
        console.log(`shape ${k}: ${count} vertices, ${most[0] - least[0]} x ${most[1] - least[1]} x ${most[2] - least[2]} m, ${aslant} aslant, ${inwards} inwards`);
        check(unit < 1e-3, `shape ${k}: a normal ${unit} too long or too short`);
        check(deep, `shape ${k}: its seams aren't from 0 to 1`);
        check(aslant * 100 <= count, `shape ${k}: ${aslant} triangles face elsewhere than their normals`);
        check(inwards * 100 <= count, `shape ${k}: ${inwards} triangles face inwards`);
        // (none so long that it stands off the path: 7.5 m, its outline broken by 0.3 at each end)
        check(most[2] - least[2] <= (k == Shape.Nose ? 8.5 : 8.1) && most[0] - least[0] <= 21.0 && most[1] - least[1] <= (k == Shape.Nose ? 11.0 : 9.0), `shape ${k} is too large`);
    }
    // the teeth: rooted in the throat's side, their tips nearer its middle
    const from = shapes.first[Shape.Teeth];
    const teeth: int = shapes.count[Shape.Teeth] / TOOTH;
    let loose = 0;
    for (let i = 0; i < teeth; i++) {
        const root = (from + i * TOOTH) * SHAPE_FLOATS;
        const tip = (from + i * TOOTH + TOOTH - 1) * SHAPE_FLOATS;
        const rootAway = Math.sqrt(v[root] * v[root] + (v[root + 1] - MOUTH_UP) * (v[root + 1] - MOUTH_UP));
        const tipAway = Math.sqrt(v[tip] * v[tip] + (v[tip + 1] - MOUTH_UP) * (v[tip + 1] - MOUTH_UP));
        loose += rootAway - tipAway > 0.4 && tipAway > 0.5 ? 0 : 1;
    }
    check(shapes.count[Shape.Teeth] % TOOTH == 0 && teeth >= 30 && loose == 0, `${loose} of ${teeth} teeth don't point into the mouth`);
    // over the head the rider sees level sand from 50 m ahead on: the eyes are 3.1 m over the back, that 4 m over the sand
    let slope = -1e9;
    for (const k of [Shape.Nose, Shape.Brow, Shape.Teeth]) {
        const back = k == Shape.Brow ? BROW_BACK : NOSE_BACK;
        for (let i = shapes.first[k]; i < shapes.first[k] + shapes.count[k]; i++) {
            const at = i * SHAPE_FLOATS;
            slope = Math.max(slope, (v[at + 1] - 3.1) / (DECK_BEHIND - back + v[at + 2]));
        }
    }
    console.log(`${teeth} teeth; over the head the sand is seen from ${-7.1 / slope} m ahead on`);
    check(slope < -7.1 / 50.0, `the head hides the sand up to ${-7.1 / slope} m ahead`);
    check(next * SHAPE_FLOATS == v.length, "vertices of no shape");
}

// A place of part `part` (to the right, up, ahead) in the world, into `out`.
function placeOf(creature: ErgCreature, part: int, x: number, y: number, z: number, out: number[]) {
    const d = creature.data;
    for (let r = 0; r < 3; r++) {
        const at = part * PART_FLOATS + 4 * r;
        out[r] = d[at] * x + d[at + 1] * y + d[at + 2] * z + d[at + 3];
    }
}

// How far ahead of part `part`'s middle a place in the world is.
function aheadOf(creature: ErgCreature, part: int, place: number[]): number {
    const at = part * PART_FLOATS;
    const d = creature.data;
    return d[at + 2] * (place[0] - d[at + 3]) + d[at + 6] * (place[1] - d[at + 7]) + d[at + 10] * (place[2] - d[at + 11]);
}

// The parts of the shapes `from` to `to`, from the head to the tail.
function partsOf(creature: ErgCreature, from: Shape, to: Shape): int[] {
    const parts: int[] = [];
    for (let k: int = from; k <= to; k++) {
        for (let i = 0; i < creature.count[k]; i++) {
            const part = creature.first[k] + i;
            let at = parts.length;
            parts.push(part);
            while (at > 0 && creature.data[parts[at - 1] * PART_FLOATS + 12] > creature.data[part * PART_FLOATS + 12]) {
                parts[at] = parts[at - 1];
                at--;
            }
            parts[at] = part;
        }
    }
    return parts;
}

// By how much each of `parts` lies over the front of the next at (x, y) across the body, at the least; both are `half` long to each end.
function overlap(creature: ErgCreature, parts: int[], x: number, y: number, half: number): number {
    let least = 1e9;
    const place: number[] = [0.0, 0.0, 0.0];
    for (let i = 1; i < parts.length; i++) {
        placeOf(creature, parts[i], x, y, half, place);
        least = Math.min(least, aheadOf(creature, parts[i - 1], place) + half);
    }
    return least;
}

/** The creature's parts in turns: each lies over the next, the deck's space is free, and its legs stand on the saddle. */
function testParts() {
    const creature = new ErgCreature();
    const shapes = creature.shapes;
    const input = new RideInput();
    const deck = new DeckPose();
    const place: number[] = [0.0, 0.0, 0.0];
    const v = shapes.vertices;
    for (const name of ["circle", "slalom", "straight"]) {
        const script = new RideScript(name);
        const ride = new Ride(300.0, -700.0, 0.7);
        const plates: number[] = [1e9, 1e9, 1e9, 1e9];
        let inside = 0;
        let off = 0.0;
        for (let step = 1; step <= 7200; step++) {
            script.input(ride.time, input);
            ride.advance(RIDE_STEP, input);
            if (step % 60 != 0) {
                continue;
            }
            ride.deck(deck);
            creature.fill(ride, deck.x, deck.y, deck.z);
            const backs = partsOf(creature, Shape.Plate, Shape.PlateC);
            check(backs.length == 76, `${backs.length} plates on the back`);
            plates[0] = Math.min(plates[0], overlap(creature, backs, 0.0, 0.0, 3.75));
            for (let s = -1; s <= 1; s += 2) {
                plates[1] = Math.min(plates[1], overlap(creature, backs, 5.2 * s, -0.8, 3.75));
            }
            for (const side of [Shape.SideRight, Shape.SideLeft]) {
                const s = side == Shape.SideRight ? 1.0 : -1.0;
                const sides: int[] = [];
                for (const part of partsOf(creature, Shape.SideRight, Shape.SideLeftB)) {
                    placeOf(creature, part, s, 0.0, 0.0, place);
                    if (creature.data[part * PART_FLOATS + 14] == s) {
                        sides.push(part);
                    }
                }
                check(sides.length == 77, `${sides.length} plates on a side`);
                plates[2] = Math.min(plates[2], overlap(creature, sides, 10.0 * s, -4.0, 3.75));
            }
            check(creature.count[Shape.Hide] == 77, `${creature.count[Shape.Hide]} rings of the hide`);
            plates[3] = Math.min(plates[3], Math.min(overlap(creature, partsOf(creature, Shape.Hide, Shape.Hide), 10.0, -4.0, 3.0),
                overlap(creature, partsOf(creature, Shape.Hide, Shape.Hide), -10.0, -4.0, 3.0)));
            // the deck's space, and its legs' feet on the saddle
            const sh = Math.sin(deck.heading), ch = Math.cos(deck.heading);
            const nearest: number[] = [1e9, 1e9, 1e9, 1e9];
            const height: number[] = [0.0, 0.0, 0.0, 0.0];
            for (let k = 0; k < SHAPES; k++) {
                for (let i = 0; i < creature.count[k]; i++) {
                    const part = creature.first[k] + i;
                    if (creature.data[part * PART_FLOATS + 12] > 30.0) {
                        continue;
                    }
                    for (let n = 0; n < shapes.count[k]; n++) {
                        const at = (shapes.first[k] + n) * SHAPE_FLOATS;
                        placeOf(creature, part, v[at], v[at + 1], v[at + 2], place);
                        const right = place[0] * ch + place[2] * sh;
                        const ahead = place[0] * sh - place[2] * ch;
                        inside += Math.abs(right) < 1.5 && Math.abs(ahead) < 2.0 && place[1] > -0.2 && place[1] < 3.0 ? 1 : 0;
                        if (k == Shape.Saddle) {
                            for (let leg = 0; leg < 4; leg++) {
                                const dx = right - (leg % 2 == 0 ? -1.42 : 1.42);
                                const dz = ahead - (leg < 2 ? 1.92 : -1.92);
                                if (dx * dx + dz * dz < nearest[leg]) {
                                    nearest[leg] = dx * dx + dz * dz;
                                    // (as high as the saddle is at the foot itself, beside the vertex)
                                    height[leg] = place[1] - dx * 0.5 * (deck.legs[0] - deck.legs[1] + deck.legs[2] - deck.legs[3]) / 2.84
                                        - dz * 0.5 * (deck.legs[2] - deck.legs[0] + deck.legs[3] - deck.legs[1]) / 3.84;
                                }
                            }
                        }
                    }
                }
            }
            for (let leg = 0; leg < 4; leg++) {
                off = Math.max(off, Math.abs(height[leg] + deck.legs[leg]));
            }
        }
        console.log(`${name}: the plates lie ${plates[0]} m over the next in the middle, ${plates[1]} at their edges, ${plates[2]} at the sides, the hide ${plates[3]}; `
            + `${inside} vertices in the deck's space, its feet ${off} m off the saddle`);
        // (their outline is broken by 0.3 m at each end)
        check(plates[0] >= 1.6 && plates[1] >= 0.8 && plates[2] >= 0.8 && plates[3] >= 0.1, `${name}: gaps between the plates`);
        check(inside == 0, `${name}: ${inside} vertices in the deck's space`);
        check(off < 0.1, `${name}: the deck's feet are ${off} m off the saddle`);
    }
}

/** No part moves by more from one frame to the next than the ride did, and none at rest. */
function testPartsSteady() {
    const creature = new ErgCreature();
    const input = new RideInput();
    const deck = new DeckPose();
    const place: number[] = [0.0, 0.0, 0.0];
    for (const from of [0.0, 400000.0]) {
        for (const name of ["slalom", "stop"]) {
            const script = new RideScript(name);
            const ride = new Ride(from, from, 2.0);
            const last: number[] = [];
            let most = 0.0;
            let resting = 0.0;
            let rested = 0;
            // (a frame may be a step behind: at rest from the third on)
            let still = 0;
            let speed = 1.0;
            for (let step = 0; step < 7200; step++) {
                script.input(ride.time, input);
                ride.advance(RIDE_STEP, input);
                ride.deck(deck);
                creature.fill(ride, from, 0.0, from);
                for (let part = 0; part < creature.parts; part++) {
                    // (a corner of it: how it turns counts too)
                    placeOf(creature, part, 0.0, 0.0, 3.0, place);
                    const at = 3 * part;
                    if (last.length <= at) {
                        for (let c = 0; c < 3; c++) {
                            last.push(place[c]);
                        }
                    }
                    const dx = place[0] - last[at], dy = place[1] - last[at + 1], dz = place[2] - last[at + 2];
                    const moved = Math.sqrt(dx * dx + dy * dy + dz * dz);
                    if (still > 2) {
                        resting = Math.max(resting, moved);
                    } else {
                        most = Math.max(most, moved - 1.02 * (Math.max(deck.speed, speed) + 0.02) * RIDE_STEP);
                    }
                    for (let c = 0; c < 3; c++) {
                        last[at + c] = place[c];
                    }
                }
                rested += deck.speed == 0.0 ? 1 : 0;
                speed = deck.speed;
                still = speed == 0.0 ? still + 1 : 0;
            }
            console.log(`${name} from ${from}: a part moved ${most} m more than the ride, ${resting} at rest (${rested} frames)`);
            // (paddles row: 3 m of one at up to 3 m/s)
            check(most < 0.04, `${name} from ${from}: a part moved ${most} m more than the ride did`);
            check(resting == 0.0 && (name != "stop" || rested > 300), `${name} from ${from}: a part moved ${resting} m at rest, ${rested} frames of it`);
        }
    }
}

// `wander` for 60 s at `rate` frames a second (hitch: with a frame of half a second after 20 s): the footprints of every
// third step, x, z and heading of each, into `out`.
function tread(rate: number, hitch: boolean, out: number[]) {
    const script = new RideScript("wander");
    const input = new RideInput();
    const ride = new Ride(100.0, 200.0, 1.0);
    const feet: Footprint[] = [];
    let done = 0;
    let furthest = 0.0;
    let lowest = 1e9;
    let highest = 0.0;
    const frames: int = 60.0 * rate;
    for (let i = 0; i < frames; i++) {
        script.input(ride.time, input);
        ride.advance(hitch && i == 20.0 * rate ? 0.5 : i == 0 ? 1.0 / rate + 1e-7 : 1.0 / rate, input);
        while (done + 3 <= ride.stepCount) {
            done += 3;
            footprints(ride, done, feet);
            check(feet.length == SEGMENTS, `${feet.length} footprints`);
            const before: int = out.length - 3 * SEGMENTS;
            for (let k = 0; k < SEGMENTS; k++) {
                const f = feet[k];
                if (before >= 0) {
                    const dx = f.x - out[before + 3 * k];
                    const dz = f.z - out[before + 3 * k + 1];
                    furthest = Math.max(furthest, Math.sqrt(dx * dx + dz * dz));
                }
                lowest = Math.min(lowest, f.clear);
                highest = Math.max(highest, f.clear);
            }
            for (let k = 0; k < SEGMENTS; k++) {
                out.push(feet[k].x);
                out.push(feet[k].z);
                out.push(feet[k].heading);
            }
        }
    }
    console.log(`${rate} frames a second: ${done} steps, ${furthest} m apart at most, the back ${lowest} to ${highest} m over the ground`);
    check(furthest > 0.3 && furthest <= 0.52, `the footprints are ${furthest} m apart`);
    check(lowest >= 1.0 && highest <= 7.0, `the back is ${lowest} to ${highest} m over the ground`);
}

/** Where the body presses the sand: the same places whatever the frame rate, and no gaps between them. */
function testTread() {
    // (the longest frame: the sand has room for its steps, and the ride still knows where the body was at each)
    check(RIDE_STEPS * SAND_STEPS >= MAX_STEPS && KEPT >= MAX_STEPS, `${MAX_STEPS} steps of the ride in a frame are too many for the sand`);
    const first: number[] = [];
    tread(90.0, false, first);
    for (const rate of [60.0, 144.0]) {
        const other: number[] = [];
        tread(rate, false, other);
        check(other.length == first.length, `${other.length} numbers at ${rate} frames a second, not ${first.length}`);
        let off = 0.0;
        for (let i = 0; i < first.length && i < other.length; i++) {
            off = Math.max(off, Math.abs(other[i] - first[i]));
        }
        console.log(`  ${off} off`);
        check(off < 0.01, `the footprints at ${rate} frames a second are ${off} off`);
    }
    const held: number[] = [];
    tread(90.0, true, held);
    // the footprint shown now is the last one's place, or a little further
    const ride = new Ride(0.0, 0.0, 0.0);
    const feet: Footprint[] = [];
    footprints(ride, -1, feet);
    const f = feet[0];
    check(Math.abs(f.z - 3.125) < 0.1 && f.halfWidth == 0.5 * segmentWidth(0) && f.halfLength == 3.125, "the head's footprint is elsewhere");
    check(f.ridge == 1.0 && feet[SEGMENTS - 1].ridge == 0.0, "the ridges are the tail's, not the head's");
    check(Math.abs(f.clear - (4.0 + new RideSurface().height(f.x, f.z) - duneHeight(f.x, f.z))) < 1e-6, "its height over the ground is wrong");
}

/** Out, round and back beside the way out. */
function testUturn() {
    const script = new RideScript("uturn");
    const input = new RideInput();
    const deck = new DeckPose();
    const watch = new Watch();
    const ride = new Ride(-20000.0, 10000.0, 0.0);
    rideOn(ride, script, input, watch, 25.0);
    rideOn(ride, script, input, watch, 50.0);
    ride.deck(deck);
    const heading = Math.abs(deck.heading) / RADIANS;
    const beside = Math.abs(deck.x + 20000.0);
    watch.report("uturn");
    console.log(`  turned by ${heading} degrees, ${beside} m beside the way out`);
    check(Math.abs(heading - 180.0) <= 3.0, `turned by ${heading} degrees`);
    check(beside >= 120.0 && beside <= 180.0, `${beside} m beside the way out`);
}

// The spray of two minutes: never in the deck's space, and always the same.
function spray(name: string, watched: boolean, out: ErgSpray): number {
    const script = new RideScript(name);
    const input = new RideInput();
    const ride = new Ride(0.0, 0.0, 0.0);
    const deck = new DeckPose();
    const feet: Footprint[] = [];
    const p: number[] = [0.0, 0.0, 0.0, 0.0];
    let nearest = 1e9;
    let most = 0;
    let atRest = 0;
    let restedFor = 0;
    let rested = 0;
    const steps: int = 120.0 / RIDE_STEP + 0.5;
    for (let step = 1; step <= steps; step++) {
        script.input(ride.time, input);
        ride.advance(RIDE_STEP, input);
        ride.deck(deck);
        if (step % 3 != 0) {
            continue;
        }
        const time = step * RIDE_STEP;
        footprints(ride, step, feet);
        out.step(feet, deck.speed, time);
        out.fill(deck.x, deck.y, deck.z, time);
        most = Math.max(most, out.count);
        // (2 s at rest: longer than a puff lives)
        restedFor = deck.speed < 0.01 ? restedFor + 1 : 0;
        if (restedFor > 60) {
            atRest = Math.max(atRest, out.count);
            rested++;
        }
        if (!watched || step % 9 != 0) {
            continue;
        }
        for (let i = 0; i < MAX_PUFFS; i++) {
            if (!out.place(i, time, p)) {
                continue;
            }
            const dx = p[0] - deck.x;
            const dz = p[2] - deck.z;
            // (the deck's box, 4 x 3 m and 2.5 m high, 0.3 m wider all around)
            const ahead = Math.max(0.0, Math.abs(dx * Math.sin(deck.heading) - dz * Math.cos(deck.heading)) - 2.3);
            const right = Math.max(0.0, Math.abs(dx * Math.cos(deck.heading) + dz * Math.sin(deck.heading)) - 1.8);
            const up = Math.max(0.0, Math.abs(p[1] - deck.y - 1.25) - 1.55);
            nearest = Math.min(nearest, Math.sqrt(ahead * ahead + right * right + up * up) - p[3]);
        }
    }
    console.log(`${name}: ${most} puffs at most, ${out.count} at the end, ${atRest} at rest, ${nearest} m from the deck's space`);
    check(atRest == 0, `${name}: ${atRest} puffs at rest`);
    check(name != "stop" || rested > 100, `${name}: it hardly rests`);
    check(most > 500 && most <= MAX_PUFFS, `${name}: ${most} puffs`);
    return nearest;
}

function testSpray() {
    for (const name of ["wander", "slalom", "circle", "stop"]) {
        const nearest = spray(name, true, new ErgSpray());
        check(nearest > 0.0 && nearest < 100.0, `${name}: a puff is ${nearest} m from the deck's space`);
    }
    const a = new ErgSpray();
    const b = new ErgSpray();
    spray("wander", false, a);
    spray("wander", false, b);
    let same = a.count == b.count && a.count > 100;
    for (let i = 0; i < a.count * PUFF_FLOATS; i++) {
        same = same && a.data[i] == b.data[i];
    }
    check(same, "two rides' sprays differ");
}

// How much of a puff is let through at the most where it still counts as seen.
const HARDLY_SEEN = 0.01;

// The dust of `seconds` of a ride, at `rate` frames a second: seen from the deck, never in its space, the furthest first.
function dust(name: string, heading: number, rate: number, seconds: number, watched: boolean, out: ErgDust) {
    const script = new RideScript(name);
    const input = new RideInput();
    const ride = new Ride(0.0, 0.0, heading);
    const deck = new DeckPose();
    const feet: Footprint[] = [];
    let nearest = 1e9;
    let most = 0;
    let unsorted = 0;
    let bornAtRest = 0;
    let rested = 0;
    let taken: int = 0;
    const frames: int = seconds * rate + 0.5;
    for (let frame = 1; frame <= frames; frame++) {
        script.input(ride.time, input);
        ride.advance(1.0 / rate, input);
        ride.deck(deck);
        const due: int = ride.stepCount - ride.stepCount % RIDE_STEPS;
        while (taken < due) {
            taken += RIDE_STEPS;
            footprints(ride, taken, feet);
            const before = out.born;
            out.step(feet, ride.riddenAt(taken), taken * RIDE_STEP);
            if (deck.speed < 0.001) {
                rested++;
                bornAtRest += out.born - before;
            }
        }
        if (!watched || frame % 9 != 0) {
            continue;
        }
        // (the eyes in the deck's middle, or over one of its corners)
        const place = frame / 9 % 5;
        const eyeAhead = place == 0 ? 0.0 : place < 3 ? 1.7 : -1.7;
        const eyeRight = place == 0 ? 0.0 : place % 2 == 0 ? 1.2 : -1.2;
        const sin = Math.sin(deck.heading);
        const cos = Math.cos(deck.heading);
        const eyeX = eyeAhead * sin + eyeRight * cos;
        const eyeZ = -eyeAhead * cos + eyeRight * sin;
        out.fill(deck.x + eyeX, deck.y + 1.6, deck.z + eyeZ, ride.time);
        most = Math.max(most, out.count);
        let last = 1e18;
        for (let i = 0; i < out.count; i++) {
            const at = i * DUST_FLOATS;
            const x = out.data[at];
            const y = out.data[at + 1];
            const z = out.data[at + 2];
            const away = x * x + y * y + z * z;
            unsorted += away > last + 0.001 * last ? 1 : 0;
            last = away;
            if (out.data[at + 4] <= HARDLY_SEEN) {
                continue;
            }
            const dx = x + eyeX;
            const dz = z + eyeZ;
            // (the deck's box, 4 x 3 m and 2.5 m high)
            const ahead = Math.max(0.0, Math.abs(dx * sin - dz * cos) - 2.0);
            const right = Math.max(0.0, Math.abs(dx * cos + dz * sin) - 1.5);
            const up = Math.max(0.0, Math.abs(y + 1.6 - 1.25) - 1.25);
            nearest = Math.min(nearest, Math.sqrt(ahead * ahead + right * right + up * up) - out.data[at + 3]);
        }
    }
    if (watched) {
        console.log(`${name} at ${heading}: ${most} puffs of dust at most, ${bornAtRest} born in ${rested} steps at rest, ${nearest} m from the deck's space`);
        check(most > 300 && most <= MAX_DUST, `${name}: ${most} puffs of dust`);
        check(bornAtRest == 0, `${name}: ${bornAtRest} puffs born at rest`);
        check(name != "stop" || rested > 100, `${name}: it hardly rests`);
        check(unsorted == 0, `${name}: ${unsorted} puffs are nearer than the one after them`);
        check(nearest > 0.0 && nearest < 100.0, `${name}: dust that is seen is ${nearest} m from the deck's space`);
    }
}

function testDust() {
    for (const name of ["straight", "slalom", "wander", "circle", "stop", "uturn"]) {
        dust(name, 0.0, 90.0, 120.0, true, new ErgDust());
    }
    // (the wind blows along x: from behind)
    dust("stop", 0.5 * Math.PI, 90.0, 120.0, true, new ErgDust());
    // the same at any rate of frames, 40 s into the ride
    const rates: number[] = [90.0, 60.0, 144.0];
    const a = new ErgDust();
    const p: number[] = [0.0, 0.0, 0.0, 0.0];
    const q: number[] = [0.0, 0.0, 0.0, 0.0];
    dust("circle", 0.0, 90.0, 40.1, false, a);
    for (const rate of rates) {
        const b = new ErgDust();
        dust("circle", 0.0, rate, 40.1, false, b);
        let alive = 0;
        let apart = 0;
        let furthest = 0.0;
        for (let i = 0; i < MAX_DUST; i++) {
            const one = a.place(i, 40.0, p);
            const other = b.place(i, 40.0, q);
            alive += one ? 1 : 0;
            // (the body's segments are along the slope as it is shown, some millimetres from where they were at the step)
            const off = one && other ? Math.max(Math.abs(p[0] - q[0]), Math.max(Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]))) : 0.0;
            furthest = Math.max(furthest, off);
            if (one != other || off > 0.01 || one && p[3] != q[3]) {
                apart++;
            }
        }
        console.log(`At ${rate} frames a second: ${alive} puffs, ${apart} elsewhere, ${furthest} m at most`);
        check(alive > 300 && apart == 0, `at ${rate} frames a second ${apart} of ${alive} puffs are elsewhere`);
    }
}

function main(argc: int, argv: Ref<string>): int {
    const name = argc > 1 ? Nri.getArg(argc, argv, 1) : "";
    if (name == "dunes") {
        testDunes();
    } else if (name == "surface") {
        testSurface();
    } else if (name == "rates") {
        testRates();
    } else if (name == "hitch") {
        testHitch();
    } else if (name == "pause") {
        testPause();
    } else if (name == "vignette") {
        testVignette();
    } else if (name == "rider") {
        testRider();
    } else if (name == "size") {
        testSize();
    } else if (name == "tread") {
        testTread();
    } else if (name == "spray") {
        testSpray();
    } else if (name == "dust") {
        testDust();
    } else if (name == "uturn") {
        testUturn();
    } else if (name == "clear") {
        testClear();
    } else if (name == "shapes") {
        testShapes();
    } else if (name == "parts") {
        testParts();
    } else if (name == "parts_steady") {
        testPartsSteady();
    } else if (name == "script") {
        testUnknownScript();
    } else if (name == "far") {
        testScript("wander", 400000.0, 400000.0, 60.0);
    } else if (name == "cruise" || name == "straight" || name == "slalom" || name == "wander" || name == "auto" || name == "circle" || name == "stop") {
        testScript(name, -20000.0, 10000.0, 180.0);
    } else {
        check(false, `no such test: ${name}`);
    }
    console.log(failures == 0 ? "Test PASSED" : "Test FAILED");
    return failures == 0 ? 0 : 1;
}
