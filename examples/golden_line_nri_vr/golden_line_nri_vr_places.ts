// The Golden Line in VR: what the controllers do to the view, without OpenXR or the GPU: the snap turn.
//
// Imported with `import { SnapTurn } from "./golden_line_nri_vr_places";` (from examples/golden_line_nri_vr/).

// A turn, and the stick's travel (0..1) that makes one and that arms the next.
const TURN = 30.0 * Math.PI / 180.0;
const STICK_FIRES = 0.7;
const STICK_RESTS = 0.3;

/** The turn stick: one 30 degree turn a push, the stick back near its centre before the next. */
@final
export class SnapTurn {
    private armed = true;

    /** From the stick's position (-1 left to 1 right): the turn to make now, in radians, positive to the left; else 0. */
    step(axis: number): number {
        const travel = Math.abs(axis);
        if (this.armed && travel > STICK_FIRES) {
            this.armed = false;
            return axis > 0.0 ? -TURN : TURN;
        }
        if (travel < STICK_RESTS) {
            this.armed = true;
        }
        return 0.0;
    }
}
