// erg's creature, deck and tiller, all of boxes (stage 1: its real body comes later), as instances for the GPU.

import { BODY_HEIGHT, BODY_LENGTH, DeckPose, Ride, SEGMENTS, SegmentPose, segmentWidth } from "./erg_ride";

/** The most boxes there are, and a box's floats: 3 rows of 4, its colour, and 1 for the deck's. */
export const MAX_BOXES: int = 120;
export const BOX_FLOATS: int = 16;

// The deck: its floor, and its rails' height.
const DECK_LENGTH = 4.0;
const DECK_WIDTH = 3.0;
const FLOOR_THICK = 0.12;
const PLANKS: int = 5;
const RAIL_HEIGHT = 1.0;
const RAIL_THICK = 0.07;
const LEG_THICK = 0.16;
// The tiller's post, and its bar across: how far it turns, radians.
const TILLER_AHEAD = 1.45;
const TILLER_TURN = 0.7;

const HIDE: number[] = [0.24, 0.15, 0.1];
const HIDE_DARK: number[] = [0.15, 0.095, 0.07];
const WOOD: number[] = [0.36, 0.23, 0.12];
const WOOD_DARK: number[] = [0.27, 0.17, 0.09];
/** The rails', which a test looks for: nothing else is this blue under the horizon. */
const RAIL: number[] = [0.03, 0.2, 0.36];
const METAL: number[] = [0.2, 0.2, 0.21];

@final
export class ErgBoxes {
    count: int = 0;
    readonly data: f32[] = [];

    private readonly pose: SegmentPose = new SegmentPose();
    private readonly deck: DeckPose = new DeckPose();
    // the camera
    private x: number = 0.0;
    private y: number = 0.0;
    private z: number = 0.0;

    constructor() {
        for (let i = 0; i < MAX_BOXES * BOX_FLOATS; i++) {
            this.data.push(0.0);
        }
    }

    /** The boxes of the ride as it is shown now, relative to the camera at (x, y, z). */
    fill(ride: Ride, x: number, y: number, z: number) {
        this.count = 0;
        this.x = x;
        this.y = y;
        this.z = z;
        const pose = this.pose;
        for (let i = 0; i < SEGMENTS; i++) {
            ride.segment(i, pose);
            // (every other one a little narrower and lower, to show the segments)
            const width = segmentWidth(i) - (i % 2 == 0 ? 0.0 : 0.8);
            const height = i % 2 == 0 ? BODY_HEIGHT : BODY_HEIGHT - 0.1;
            const up = i % 2 == 0 ? 0.0 : -0.1;
            this.box(pose.x, pose.y, pose.z, pose.heading, pose.pitch, pose.roll, 0.0, up - 0.5 * height, 0.0, width, height,
                BODY_LENGTH / SEGMENTS + 0.2, i % 2 == 0 ? HIDE : HIDE_DARK, 0.0);
        }
        this.fillDeck(ride);
    }

    /** The middle of all that the body fill() put in reaches, relative to its camera. */
    bodyMiddle(): number[] {
        const middle: number[] = [0.0, 0.0, 0.0];
        for (let k = 0; k < 3; k++) {
            let least = 1e9;
            let most = -1e9;
            for (let i = 0; i < SEGMENTS; i++) {
                const at = this.data[i * BOX_FLOATS + 4 * k + 3];
                least = Math.min(least, at);
                most = Math.max(most, at);
            }
            middle[k] = 0.5 * (least + most);
        }
        return middle;
    }

    /** The middle of segment `i`. */
    segmentMiddle(i: int): number[] {
        const at = i * BOX_FLOATS;
        return [this.data[at + 3], this.data[at + 7], this.data[at + 11]];
    }

    private fillDeck(ride: Ride) {
        const deck = this.deck;
        ride.deck(deck);
        for (let i = 0; i < PLANKS; i++) {
            const length = DECK_LENGTH / PLANKS;
            this.part(0.0, -0.5 * FLOOR_THICK, (i + 0.5) * length - 0.5 * DECK_LENGTH, DECK_WIDTH, FLOOR_THICK, length,
                i % 2 == 0 ? WOOD : WOOD_DARK);
        }
        const side = 0.5 * (DECK_WIDTH - RAIL_THICK);
        const end = 0.5 * (DECK_LENGTH - RAIL_THICK);
        for (let i = 0; i < 2; i++) {
            const s = i == 0 ? -1.0 : 1.0;
            for (let j = -1; j <= 1; j++) {
                this.part(s * side, 0.5 * RAIL_HEIGHT, j * end, RAIL_THICK, RAIL_HEIGHT, RAIL_THICK, RAIL);
            }
            for (let j = 1; j <= 2; j++) {
                const height = 0.5 * j * RAIL_HEIGHT;
                this.part(s * side, height, 0.0, RAIL_THICK, RAIL_THICK, DECK_LENGTH, RAIL);
                this.part(0.0, height, s * end, DECK_WIDTH, RAIL_THICK, RAIL_THICK, RAIL);
            }
        }
        // the legs, from under the floor's corners to the back below
        for (let i = 0; i < 4; i++) {
            const aside = i % 2 == 0 ? -0.5 : 0.5;
            const ahead = i < 2 ? 0.5 : -0.5;
            this.part(aside * (DECK_WIDTH - LEG_THICK), -0.5 * deck.legs[i], ahead * (DECK_LENGTH - LEG_THICK), LEG_THICK, deck.legs[i],
                LEG_THICK, METAL);
        }
        this.part(0.0, 0.45, TILLER_AHEAD, 0.08, 0.9, 0.08, METAL);
        const turned = deck.heading + TILLER_TURN * deck.tiller;
        const ahead = TILLER_AHEAD;
        this.box(deck.x + ahead * Math.sin(deck.heading), deck.y + 0.93, deck.z - ahead * Math.cos(deck.heading), turned, 0.0, 0.0, 0.0, 0.0,
            0.0, 0.9, 0.06, 0.09, WOOD_DARK, 1.0);
    }

    // A part of the deck: its middle to the right of, above and ahead of the floor's; its width, height and length.
    private part(right: number, up: number, ahead: number, width: number, height: number, length: number, colour: number[]) {
        const deck = this.deck;
        this.box(deck.x, deck.y, deck.z, deck.heading, 0.0, 0.0, right, up, ahead, width, height, length, colour, 1.0);
    }

    // A box: a place and how it is turned (erg_ride.ts's angles), its middle from there (to the right, up, ahead), its
    // size.
    private box(x: number, y: number, z: number, heading: number, pitch: number, roll: number, right: number, up: number, ahead: number,
        width: number, height: number, length: number, colour: number[], ofDeck: number) {
        if (this.count >= MAX_BOXES) {
            return;
        }
        const sh = Math.sin(heading), ch = Math.cos(heading);
        const sp = Math.sin(pitch), cp = Math.cos(pitch);
        const sr = Math.sin(roll), cr = Math.cos(roll);
        // ahead; level to the right; up at right angles to both; then the last two rolled
        const fx = sh * cp, fy = sp, fz = -ch * cp;
        const ux = -sp * sh, uy = cp, uz = sp * ch;
        const rx = ch * cr - ux * sr, ry = -uy * sr, rz = sh * cr - uz * sr;
        const tx = ux * cr + ch * sr, ty = uy * cr, tz = uz * cr + sh * sr;
        const d = this.data;
        const at = this.count * BOX_FLOATS;
        d[at] = <f32>(rx * width);
        d[at + 1] = <f32>(tx * height);
        d[at + 2] = <f32>(fx * length);
        d[at + 3] = <f32>(x - this.x + rx * right + tx * up + fx * ahead);
        d[at + 4] = <f32>(ry * width);
        d[at + 5] = <f32>(ty * height);
        d[at + 6] = <f32>(fy * length);
        d[at + 7] = <f32>(y - this.y + ry * right + ty * up + fy * ahead);
        d[at + 8] = <f32>(rz * width);
        d[at + 9] = <f32>(tz * height);
        d[at + 10] = <f32>(fz * length);
        d[at + 11] = <f32>(z - this.z + rz * right + tz * up + fz * ahead);
        d[at + 12] = <f32>colour[0];
        d[at + 13] = <f32>colour[1];
        d[at + 14] = <f32>colour[2];
        d[at + 15] = <f32>ofDeck;
        this.count++;
    }
}
