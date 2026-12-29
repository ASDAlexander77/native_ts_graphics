// The creature's body as the sand feels it: a footprint a segment, taken from the ride. Nothing here knows the GPU.

import { duneHeight } from "./erg_dunes";
import { BODY_LENGTH, BODY_WIDTH, Ride, SEGMENTS, SegmentPose, segmentWidth } from "./erg_ride";

/** A segment on the ground: its middle, where it heads, half its size, and how high its back is over the undisturbed
 * ground at its left edge, in its middle and at its right edge. */
@final
export class Footprint {
    x: number = 0.0;
    z: number = 0.0;
    heading: number = 0.0;
    halfWidth: number = 0.0;
    halfLength: number = 0.0;
    clearLeft: number = 0.0;
    clear: number = 0.0;
    clearRight: number = 0.0;
    // 1: the sand it pushes aside stands in ridges at its sides; 0: it passes where a wider part made them
    ridge: number = 1.0;
}

/** The body's footprints into `out`, the head's first: after the ride's step `step` (one of its last 8), or as shown now (-1). */
export function footprints(ride: Ride, step: int, out: Footprint[]) {
    const pose = new SegmentPose();
    while (out.length < SEGMENTS) {
        out.push(new Footprint());
    }
    for (let i = 0; i < SEGMENTS; i++) {
        if (step < 0) {
            ride.segment(i, pose);
        } else {
            ride.segmentAt(i, step, pose);
        }
        const f = out[i];
        f.x = pose.x;
        f.z = pose.z;
        f.heading = pose.heading;
        f.halfWidth = 0.5 * segmentWidth(i);
        f.halfLength = 0.5 * BODY_LENGTH / SEGMENTS;
        f.ridge = i > SEGMENTS / 2 && segmentWidth(i) < BODY_WIDTH ? 0.0 : 1.0;
        // (to the right; the back rolls down to it)
        const aside = f.halfWidth;
        const rightX = aside * Math.cos(pose.heading);
        const rightZ = aside * Math.sin(pose.heading);
        const drop = aside * Math.tan(pose.roll);
        f.clearLeft = pose.y + drop - duneHeight(pose.x - rightX, pose.z - rightZ);
        f.clear = pose.y - duneHeight(pose.x, pose.z);
        f.clearRight = pose.y - drop - duneHeight(pose.x + rightX, pose.z + rightZ);
    }
}
