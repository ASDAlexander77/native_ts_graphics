// The comfort vignette: the sides of the view darkened while the deck speeds up, slows down or turns, but never the
// deck itself (shaders/erg_common.hlsli's vignette).

import { DeckPose } from "./erg_ride";

// The acceleration, m/s^2, at which it is at its strongest, and how long it takes from nothing to there, seconds.
const STRONGEST_AT = 1.5;
const FOLLOWS = 0.3;

@final
export class Vignette {
    private level: number = 0.0;

    /** `strength`: how much of it there is, 0 (none) to 1. */
    constructor(private readonly strength: number) {
    }

    /** `dt` seconds on, with the deck moving so; returns how dark the sides are, 0 to 1. */
    step(deck: DeckPose, dt: number): number {
        const felt = Math.max(Math.abs(deck.sideAcc), Math.abs(deck.forwardAcc)) / STRONGEST_AT;
        const wanted = Math.min(1.0, felt * this.strength);
        const change = dt / FOLLOWS;
        if (wanted > this.level) {
            this.level = Math.min(wanted, this.level + change);
        } else {
            this.level = Math.max(wanted, this.level - change);
        }
        return this.level;
    }
}
