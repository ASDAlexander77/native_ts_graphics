// The Golden Line in VR: what the controllers do to the view, without OpenXR or the GPU: the snap turn,
// and the fade a change of place happens behind.
//
// Imported with `import { PlaceFade, SnapTurn } from "./golden_line_nri_vr_places";` (from examples/golden_line_nri_vr/).

// A turn, and the stick's travel (0..1) that makes one and that arms the next.
const TURN = 30.0 * Math.PI / 180.0;
const STICK_FIRES = 0.7;
const STICK_RESTS = 0.3;

// The fade to black, and back: seconds each way.
const FADE_TIME = 0.25;
// The longest the view stays black for a place that isn't there yet, seconds: longer than the cameraman's longest
// wait for the country to stream in.
const FADE_LONGEST_WAIT = 10.0;

const FADE_CLEAR: int = 0;
const FADE_OUT: int = 1;
const FADE_CHANGE: int = 2;
const FADE_WAIT: int = 3;
const FADE_IN: int = 4;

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

/**
 * A change of place: the view fades to black, the place changes behind it (as long as that takes: the train may have
 * to be sent on, and the country there to stream in), and the view fades back in.
 */
@final
export class PlaceFade {
    /** How much of the view shows: 1 all, 0 black. */
    level = 1.0;
    private state: int = FADE_CLEAR;
    private place: int = 0;
    private waited = 0.0;

    /** The place has been waited for too long: it isn't going to be there by itself. */
    get overdue(): boolean {
        return this.state == FADE_WAIT && this.waited > FADE_LONGEST_WAIT;
    }

    /** Asks for a place: only when the view is clear (a press during a change is ignored). */
    request(place: int) {
        if (this.state == FADE_CLEAR) {
            this.place = place;
            this.state = FADE_OUT;
        }
    }

    /**
     * A frame about to be drawn, dt seconds after the last (0: held). arrived: the place asked for is there.
     * Returns the place to change to now, on a black frame after a black frame; else -1.
     */
    step(dt: number, arrived: boolean): int {
        if (dt <= 0.0) {
            return -1;
        }
        if (this.state == FADE_OUT) {
            this.level = Math.max(0.0, this.level - dt / FADE_TIME);
            if (this.level <= 0.0) {
                this.state = FADE_CHANGE;
            }
        } else if (this.state == FADE_CHANGE) {
            this.state = FADE_WAIT;
            this.waited = 0.0;
            return this.place;
        } else if (this.state == FADE_WAIT) {
            this.waited += dt;
            if (arrived) {
                this.state = FADE_IN;
            }
        } else if (this.state == FADE_IN) {
            this.level = Math.min(1.0, this.level + dt / FADE_TIME);
            if (this.level >= 1.0) {
                this.state = FADE_CLEAR;
            }
        }
        return -1;
    }
}
