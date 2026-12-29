// Who steers the ride: the player, with the stick or the keys, or, left alone for a while, the ride itself.

import { RideInput, RideScript } from "./erg_ride";

// With no controller and no key for this long, seconds, the ride steers itself.
const ALONE_FOR = 5.0;
// A stick this near its centre is at rest.
const STICK_RESTS = 0.12;

function stick(travel: number): number {
    const past = Math.abs(travel) - STICK_RESTS;
    return past <= 0.0 ? 0.0 : (travel > 0.0 ? 1.0 : -1.0) * Math.min(1.0, past / (1.0 - STICK_RESTS));
}

function larger(a: number, b: number): number {
    return Math.abs(a) >= Math.abs(b) ? a : b;
}

@final
export class Rider {
    private readonly script: RideScript = new RideScript("auto");
    private alone: number = 0.0;

    /**
     * `dt` seconds of the ride on: the ride's input from the stick (`controller`: there is one) and the keys, each to
     * the right and forward, -1 to 1.
     */
    step(controller: boolean, stickSteer: number, stickPace: number, keySteer: number, keyPace: number, dt: number, out: RideInput) {
        if (controller || keySteer != 0.0 || keyPace != 0.0) {
            this.alone = 0.0;
        } else {
            this.alone += dt;
        }
        if (this.alone > ALONE_FOR) {
            // (its script from its beginning: straight ahead)
            this.script.input(this.alone - ALONE_FOR, out);
            return;
        }
        out.steer = larger(stick(stickSteer), keySteer);
        out.pace = larger(stick(stickPace), keyPace);
    }
}
