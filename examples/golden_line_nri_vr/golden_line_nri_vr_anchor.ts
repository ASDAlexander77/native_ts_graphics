// The Golden Line in VR: where the head sits in the seat. The window seat (golden_line_shots.ts's interior shot,
// standing still: shInteriorBasePose) in the camera coach's frame without its roll: the coach's own origin and
// line (its z axis: the gradient's pitch kept), x level, y = z x x. The horizon stays steady while the coach's
// interior rocks around the player (the design's comfort calls).
//
// Imported with `import { SeatAnchor } from "./golden_line_nri_vr_anchor";` (from examples/golden_line_nri_vr/).

import { ShotPose, SH_CAMERA_COACH, shInteriorBasePose } from "../golden_line/golden_line_shots";
import { quatFromBasis } from "./golden_line_nri_vr_eyes";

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

/** The seat's anchor: a position and an orientation (x right, y up, -z ahead), true world metres. */
@final
export class SeatAnchor {
    private seat = new ShotPose();
    private at: number[] = [0.0, 0.0, 0.0];
    private turn: number[] = [0.0, 0.0, 0.0, 1.0];

    constructor() {
        shInteriorBasePose(SEAT_SIDE, SEAT_VARIANT, SEAT_BAY, this.seat);
    }

    /**
     * From the camera coach's pose (vehicleMatrix: 3 x 4 by rows, its columns the coach's x, y and z axes and its
     * position, true world): the seat's eye in the roll-free frame, facing where the seat looks, level in that
     * frame (the head does the looking).
     */
    update(matrix: number[]) {
        const origin = [matrix[3], matrix[7], matrix[11]];
        const z = seatNormalize([matrix[2], matrix[6], matrix[10]]);
        let x = seatNormalize(seatCross([0.0, 1.0, 0.0], z));
        if (x[0] * matrix[0] + x[1] * matrix[4] + x[2] * matrix[8] < 0.0) {
            x = [-x[0], -x[1], -x[2]];
        }
        const y = seatCross(z, x);
        const s = this.seat;
        this.at = [
            origin[0] + x[0] * s.px + y[0] * s.py + z[0] * s.pz,
            origin[1] + x[1] * s.px + y[1] * s.py + z[1] * s.pz,
            origin[2] + x[2] * s.px + y[2] * s.py + z[2] * s.pz,
        ];
        // the seat's look, flattened onto the coach's floor
        const lx = s.tx - s.px;
        const lz = s.tz - s.pz;
        const ll = Math.sqrt(lx * lx + lz * lz);
        const forward = [(x[0] * lx + z[0] * lz) / ll, (x[1] * lx + z[1] * lz) / ll, (x[2] * lx + z[2] * lz) / ll];
        const right = seatCross(forward, y);
        this.turn = quatFromBasis(right, y, forward);
    }

    /** The seat's eye. */
    position(): number[] {
        return [this.at[0], this.at[1], this.at[2]];
    }

    /** The seat's orientation (x y z w). */
    orientation(): number[] {
        return [this.turn[0], this.turn[1], this.turn[2], this.turn[3]];
    }

    /** The camera coach (the train's vehicle index the seat is in). */
    static coach(): int {
        return SH_CAMERA_COACH;
    }
}
