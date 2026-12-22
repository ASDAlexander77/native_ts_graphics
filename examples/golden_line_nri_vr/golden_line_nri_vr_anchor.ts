// The Golden Line in VR: the places the player can be, and where the head sits in each. The window seat
// (golden_line_shots.ts's interior shot, standing still: shInteriorBasePose) and the driver's cab (shCabBasePose)
// ride in their vehicle's frame without its roll: the vehicle's own origin and line (its z axis: the gradient's
// pitch kept), x level, y = z x x. The horizon stays steady while the vehicle rocks around the player (the
// design's comfort calls). At the lineside the player stands beside the track, level, in the world.
//
// Imported with `import { PlaceAnchor } from "./golden_line_nri_vr_anchor";` (from examples/golden_line_nri_vr/).

import {
    ShotPose, SH_CAMERA_COACH, SHOT_CAB, SHOT_INTERIOR, SHOT_TRACKSIDE, shCabBasePose, shInteriorBasePose
} from "../golden_line/golden_line_shots";
import { quatFromBasis } from "./golden_line_nri_vr_eyes";

/** The places, in the order the controller's button goes through them. */
export const PLACE_SEAT: int = 0;
export const PLACE_CAB: int = 1;
export const PLACE_LINESIDE: int = 2;
export const PLACES: int = 3;

/** The ride's shot for a place: what the sound, the exposure, the trees and the streaming go by. */
export function placeShot(place: int): int {
    return place == PLACE_CAB ? SHOT_CAB : place == PLACE_LINESIDE ? SHOT_TRACKSIDE : SHOT_INTERIOR;
}

/** The place a shot stands for: the seat for any shot that isn't one. */
export function placeOfShot(shot: int): int {
    return shot == SHOT_CAB ? PLACE_CAB : shot == SHOT_TRACKSIDE ? PLACE_LINESIDE : PLACE_SEAT;
}

// the window seat: on the coach's right side, the first variant (over the table), bay 2
const SEAT_SIDE = 1.0;
const SEAT_VARIANT: int = 0;
const SEAT_BAY: int = 2;

function seatNormalize(v: number[]): number[] {
    const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
}

function seatCross(a: number[], b: number[]): number[] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Where the head sits in a place: a position and an orientation (x right, y up, -z ahead), true world metres. */
@final
export class PlaceAnchor {
    private seat = new ShotPose();
    private cab = new ShotPose();
    private at: number[] = [0.0, 0.0, 0.0];
    private turn: number[] = [0.0, 0.0, 0.0, 1.0];

    constructor() {
        shInteriorBasePose(SEAT_SIDE, SEAT_VARIANT, SEAT_BAY, this.seat);
        shCabBasePose(this.cab);
    }

    /**
     * In the seat or the cab, from its vehicle's pose (vehicleMatrix: 3 x 4 by rows, its columns the vehicle's x, y
     * and z axes and its position, true world): the place's eye in the roll-free frame, facing where its shot looks,
     * level in that frame (the head does the looking).
     */
    ride(place: int, matrix: number[]) {
        const origin = [matrix[3], matrix[7], matrix[11]];
        const z = seatNormalize([matrix[2], matrix[6], matrix[10]]);
        let x = seatNormalize(seatCross([0.0, 1.0, 0.0], z));
        if (x[0] * matrix[0] + x[1] * matrix[4] + x[2] * matrix[8] < 0.0) {
            x = [-x[0], -x[1], -x[2]];
        }
        const y = seatCross(z, x);
        const s = place == PLACE_CAB ? this.cab : this.seat;
        this.at = [
            origin[0] + x[0] * s.px + y[0] * s.py + z[0] * s.pz,
            origin[1] + x[1] * s.px + y[1] * s.py + z[1] * s.pz,
            origin[2] + x[2] * s.px + y[2] * s.py + z[2] * s.pz,
        ];
        // the look, flattened onto the vehicle's floor
        const lx = s.tx - s.px;
        const lz = s.tz - s.pz;
        const ll = Math.sqrt(lx * lx + lz * lz);
        const forward = [(x[0] * lx + z[0] * lz) / ll, (x[1] * lx + z[1] * lz) / ll, (x[2] * lx + z[2] * lz) / ll];
        const right = seatCross(forward, y);
        this.turn = quatFromBasis(right, y, forward);
    }

    /** At the lineside: standing at pose's eye (true world), level, facing its target. */
    stand(pose: ShotPose) {
        this.at = [pose.px, pose.py, pose.pz];
        const forward = seatNormalize([pose.tx - pose.px, 0.0, pose.tz - pose.pz]);
        const up = [0.0, 1.0, 0.0];
        this.turn = quatFromBasis(seatCross(forward, up), up, forward);
    }

    /** The place's eye. */
    position(): number[] {
        return [this.at[0], this.at[1], this.at[2]];
    }

    /** The place's orientation (x y z w). */
    orientation(): number[] {
        return [this.turn[0], this.turn[1], this.turn[2], this.turn[3]];
    }

    /** The train's vehicle a place is in: the camera coach, the engine; -1 for none. */
    static vehicle(place: int): int {
        return place == PLACE_CAB ? 0 : place == PLACE_LINESIDE ? -1 : SH_CAMERA_COACH;
    }
}
