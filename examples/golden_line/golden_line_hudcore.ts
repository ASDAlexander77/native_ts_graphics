// The Golden Line's HUD and photo mode: a port of golden-line's src/ui/hud.js and the label of
// src/ui/controls.js (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit
// (StarKnightt)), laid out as the page's style sheet lays them out.
//
// In manual mode the corners of the screen carry the hour and the weather, the next station and how far it
// is, and the speed on a gauge; bottom left, the photo and sound buttons and the way into the driver's cab;
// at the foot, the camera's name for a moment (and the keys, when asked for). Photo mode (H, or the camera
// button) clears all of it from the screen; a click, H or Esc brings it back. Director mode shows none of it.
//
// The words go through ImGui in the page's own faces (Palatino Linotype and Segoe UI, read from the
// system's fonts at run time; Open Sans where they aren't there), each placed on the baseline the page's
// line boxes give it. Everything else (the soft shades behind the corners, the rules, the gauge, the
// buttons and their icons) is a list of shapes the HUD pass (shaders/golden_line_hud.hlsl) lays over the
// finished frame in its sRGB-encoded values, as the page blends them, taking the blit's place. (The back
// buffer is SRGBA8, so ImGui's words get their colours linearized: they are stored as the page's.)
//
// This is the HUD without a renderer: its state, its layout and its shapes. The examples extend HudCore
// with the ImGui calls that load the faces and draw the words (loadFont, pushFont, popFont, textWidth,
// fontSize, drawText, drawRect) and the pass that draws the shapes: golden_line_hud.ts with Donut,
// golden_line_nri_hud.ts with NRI.
//
// Imported with `import { HudCore, HudRide } from "../golden_line/golden_line_hudcore";` (from examples/).

import { World, SEG_TOWN } from "./golden_line_world";

// ---------------------------------------------------------------- hud.js: what the HUD says

/** Clock time in minutes against time of day, following the sun: 11° at 18:23 down to -7.5° at 20:26. */
const HUD_CLOCK: number[] = [0.0, 1103.0, 0.46, 1164.0, 0.6, 1184.0, 0.78, 1204.0, 1.0, 1226.0];
const HUD_NIGHT_PACE = 0.26;      // clock minutes per second once the sky has settled into night
const HUD_PLATFORM_HALF = 46.0;   // metres from a station's middle to either end of its platform
const HUD_SHORTEST_LEG = 1000.0;  // the approach line never starts more than part full

/** An sRGB-encoded value as linear light (ImGui draws into the SRGBA8 back buffer). */
function hudLinear(c: number): number {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hudPad2(n: int): string {
    return n < 10 ? `0${n}` : `${n}`;
}

/** The clock for the hour t; `night` is the seconds the sky has been holding at its darkest. */
export function hudClockAt(t: number, night: number): string {
    const keys = HUD_CLOCK.length / 2;
    let i = 0;
    while (i < keys - 2 && t > HUD_CLOCK[(i + 1) * 2]) {
        i++;
    }
    const t0 = HUD_CLOCK[i * 2], m0 = HUD_CLOCK[i * 2 + 1];
    const t1 = HUD_CLOCK[i * 2 + 2], m1 = HUD_CLOCK[i * 2 + 3];
    const f = Math.min(1.0, Math.max(0.0, (t - t0) / (t1 - t0)));
    const minutes: int = Math.floor(m0 + (m1 - m0) * f + night * HUD_NIGHT_PACE) % 1440;
    return `${hudPad2(Math.floor(minutes / 60))}:${hudPad2(minutes % 60)}`;
}

export function hudPhaseAt(t: number, night: number): string {
    if (night > 90.0) {
        return "Night";
    }
    return t < 0.36 ? "Golden hour" : t < 0.56 ? "Sunset" : t < 0.86 ? "Dusk" : "Blue hour";
}

/** Only what the sky and the haze really show; there is no weather simulation behind it. */
export function hudWeatherAt(stars: number, valley: number): string {
    if (stars >= 0.45) {
        return "High thin cloud, stars out";
    }
    if (stars >= 0.12) {
        return "High thin cloud, first stars";
    }
    return valley > 0.35 ? "Clear, haze in the valley" : "Clear, high thin cloud";
}

export function hudDistanceText(metres: number): string {
    if (metres <= HUD_PLATFORM_HALF + 4.0) {
        return "Passing now";
    }
    if (metres < 995.0) {
        return `${Math.round(metres / 10.0) * 10} m`;
    }
    return `${hudFixed1(metres / 1000.0)} km`;
}

/**
 * x.toFixed(1) as JS gives it: a tie goes up, where printf's goes to even. (A double is exactly half way
 * between tenths only at a quarter: x * 4, exact, an odd whole number.)
 */
function hudFixed1(x: number): string {
    const four = x * 4.0;
    if (four == Math.floor(four) && Math.abs(four % 2.0) == 1.0) {
        return ((Math.floor(x * 10.0) + 1.0) / 10.0).toFixed(1);
    }
    return x.toFixed(1);
}

/**
 * The first station the train has not yet left (createStationFinder): it stays on the board until the last
 * coach has cleared the platform. Distances are from the front of the engine.
 */
@final
export class HudStationFinder {
    private leftBehind: number;
    private found = false;
    private s = 0.0;
    private leg = 0.0;
    private before = NaN;
    name = "";
    distance = 0.0;
    progress = 0.0;

    constructor(trainLength: number) {
        this.leftBehind = trainLength + HUD_PLATFORM_HALF;
    }

    update(world: World, sFront: number) {
        // Look again once the station is behind us, and whenever a camera move has carried the train elsewhere.
        if (!this.found || this.s - sFront < -this.leftBehind || !(Math.abs(sFront - this.before) < 150.0)) {
            const layout = world.layout;
            const terrain = world.terrain;
            const track = world.track;
            // The search starts behind the engine, so a station stays on the board while the train runs through.
            let index = layout.nextOfType(SEG_TOWN, track.zOfS(sFront) - this.leftBehind - 700.0);
            for (;;) {
                const seg = layout.segments[index];
                const plan = terrain.features(seg).plan;
                if (plan != null) {
                    const s = track.sOfZ(plan.zc);
                    if (s - sFront >= -this.leftBehind) {
                        this.found = true;
                        this.name = plan.name;
                        this.s = s;
                        this.leg = Math.max(HUD_SHORTEST_LEG, s - sFront);
                        break;
                    }
                }
                index = layout.nextOfType(SEG_TOWN, seg.zc + 1.0);
            }
        }
        this.before = sFront;
        this.distance = this.s - sFront;
        this.progress = Math.min(1.0, Math.max(0.0, 1.0 - this.distance / this.leg));
    }
}

// ---------------------------------------------------------------- the page's style sheet

// colours (sRGB), as the style sheet gives them
const HUD_INK: number[] = [0xf6 / 255.0, 0xec / 255.0, 0xda / 255.0];
const HUD_GOLD: number[] = [0xd9 / 255.0, 0xb5 / 255.0, 0x6e / 255.0];
const HUD_CAPS: number[] = [0xf0 / 255.0, 0xd6 / 255.0, 0x97 / 255.0];
const HUD_SHADE: number[] = [0x12 / 255.0, 0x0b / 255.0, 0x06 / 255.0];

// the shapes the HUD pass draws (shaders/golden_line_hud.hlsl)
const HP_BOX = 1.0;         // a rounded box, filled or (stroke > 0) outlined
const HP_SEGMENT = 2.0;     // a stroke from a to b; joined strokes make one shape
const HP_RING = 3.0;        // a circle's stroke
const HP_RADIAL = 4.0;      // a radial gradient of the shade (stops by set)
const HP_RAMP = 5.0;        // a box whose alpha follows a linear gradient (stops by set)
const HP_DIAMOND = 6.0;     // a square turned 45°
export const HUD_MAX_SHAPES: int = 96;
// per shape: geometry; kind and parameters; colour; clip box; and the box outside which it covers nothing
// (the pass skips the shape there: a run of joined strokes shares the union of its strokes')
export const HP_FLOATS: int = 20;

// the gradients' stops (the shader holds them by these numbers)
const HG_CORNER = 0.0;      // the sky's and the speed's corner shades
const HG_STATION = 1.0;     // the station's darker corner
const HG_LABEL = 2.0;       // the label's closest-side shade
const HG_CABKEY = 3.0;      // the cab key's
const HG_RULE = 4.0;        // the hour's upright rule
const HG_APPROACH = 5.0;    // the approach line before the train reaches it

const HUD_EN_DASH = "–";
const HUD_SANS_EM = 2724.0 / 2048.0;    // ImGui's size of a Segoe UI face against its CSS size
const HUD_HINT: string[] = ["C driver's cab ", "\u00b7", " D director ", "\u00b7", " 1", "\u2013", "5 cameras ", "\u00b7",
    " drag to look ", "\u00b7", " W / S speed ", "\u00b7", " H photo mode ", "\u00b7", " M sound ", "\u00b7", " ? shows this again"];
// (the page's HTML folds runs of spaces into one)
const HUD_TOAST: string[] = ["Photo mode ", "\u00b7", " click, H or Esc brings the controls back"];
const HUD_TIP_PHOTO: string[] = ["Photo mode ", "\u00b7", " H"];
// the sound button's tips, by HUD_SOUND_* state
const HUD_TIP_SOUND: string[][] = [["Sound is not available"], ["Sound on ", "·", " M"], ["Sound off ", "·", " M"]];

/** The sound button's states: no sound to be had, sound on, muted. */
export const HUD_SOUND_NONE = 0;
export const HUD_SOUND_ON = 1;
export const HUD_SOUND_OFF = 2;

/** An svg arc of radius r from (ax, ay) to (bx, by), bulging to the right of the way along it, as n pieces. */
function hudArc(ax: number, ay: number, bx: number, by: number, r: number, n: int): number[] {
    const mx = (ax + bx) / 2.0, my = (ay + by) / 2.0;
    const dx = bx - ax, dy = by - ay;
    const half = Math.sqrt(dx * dx + dy * dy) / 2.0;
    const back = Math.sqrt(r * r - half * half);
    // the centre lies to the left of the way along (y down: left of (dx, dy) is (dy, -dx))
    const cx = mx + dy / (2.0 * half) * back, cy = my - dx / (2.0 * half) * back;
    const a0 = Math.atan2(ay - cy, ax - cx);
    let a1 = Math.atan2(by - cy, bx - cx);
    if (a1 < a0) {
        a1 += 2.0 * Math.PI;
    }
    const points: number[] = [];
    for (let i = 0; i <= n; i++) {
        const a = a0 + (a1 - a0) * i / n;
        points.push(cx + r * Math.cos(a));
        points.push(cy + r * Math.sin(a));
    }
    return points;
}

/** One face at one size, and where its glyphs sit in a CSS line box. */
@final
class HudFace {
    slot: int;             // the example's font (loadFont), -1 if none could be read
    size: number;          // CSS px
    // em fractions: ImGui's ascent (the font's hhea), and the browser's content box (its OS/2 win metrics)
    ascentImGui: number;
    ascentPage: number;
    contentPage: number;

    constructor(slot: int, size: number, ascentImGui: number, ascentPage: number, contentPage: number) {
        this.slot = slot;
        this.size = size;
        this.ascentImGui = ascentImGui;
        this.ascentPage = ascentPage;
        this.contentPage = contentPage;
    }
}

// the faces (HudCore.loadFaces), in the order they are loaded
const FACE_TIME: int = 0;
const FACE_NAME: int = 1;
const FACE_KMH: int = 2;
const FACE_LABEL: int = 3;
const FACE_CAPS: int = 4;
const FACE_KBD: int = 5;
const FACE_BODY: int = 6;
const FACE_HINT: int = 7;
const FACE_TOAST: int = 8;

/** What the HUD reads from the ride each frame. */
@final
export class HudRide {
    t = 0.0;
    stars = 0.0;
    valley = 0.0;
    sFront = 0.0;
    speed = 0.0;
    topSpeed = 36.0;
    inCab = false;
    director = false;
}

/**
 * The HUD: its state, its words and its shapes, without a renderer. An example's subclass loads the faces
 * and draws the words (the methods at the end, through ImGui) and draws the shapes (shapes, shapeCount).
 */
export class HudCore {
    readonly ride = new HudRide();
    // -hud under -test: everything shown at once, in full, the keys too
    still = false;
    enabled = true;

    // the faces (loadFaces), by FACE_*
    private faces: HudFace[] = [];

    // state (hud.js, controls.js)
    photo = false;
    private now = 0.0;                 // seconds since the start (wall clock)
    private showAt = 2.2;              // hud.show(): fades in after the opening has had a moment to itself
    private refreshedAt = -1e9;
    private nightSince = NaN;
    private lastT = NaN;
    private dawnAt = -1e9;
    private toastAt = -1e9;
    private labelText = "";
    private labelKeys = false;
    private labelUntil = -1e9;
    private labelFrom = -1e9;
    private revealed = false;
    private stations: HudStationFinder;
    // the words, as last worked out (refreshed every 100 ms)
    private clock = "";
    private phase = "";
    private weather = "";
    private station = "";
    private distance = "";
    private progress = 0.0;
    private speedKmh = "";
    private gauge = 0.0;

    // the pointer (UI pixels) and what it is over
    mouseX = -1.0;
    mouseY = -1.0;
    private hoverPhoto = false;
    private hoverSound = false;
    private hoverPhotoAt = -1e9;
    private hoverSoundAt = -1e9;

    // the sound: its state (HUD_SOUND_*, set each frame) and a press on its button not yet taken
    sound: int = HUD_SOUND_NONE;
    private soundPressed = false;

    // the screen
    width = 1280.0;
    height = 720.0;

    // the shapes for the HUD pass: a header (x: the count, set by the pass) and HP_FLOATS each
    shapes: f32[] = [];
    shapeCount: int = 0;
    // the first shape of the run of joined strokes being listed (-1: none)
    private runStart: int = -1;

    constructor(trainLength: number) {
        this.stations = new HudStationFinder(trainLength);
        for (let i = 0; i < 4 + HUD_MAX_SHAPES * HP_FLOATS; i++) {
            this.shapes.push(<f32>0.0);
        }
    }

    // ------------------------------------------------------------ fonts

    /** The faces (Palatino Linotype and Segoe UI, else Open Sans), once ImGui is there to load them. */
    loadFaces() {
        // (ImGui sizes a face by its hhea ascent + descent; the page's line boxes go by its OS/2 win metrics)
        const serif = "C:/Windows/Fonts/pala.ttf";
        const sans = "C:/Windows/Fonts/segoeui.ttf";
        const sansBold = "C:/Windows/Fonts/seguisb.ttf";
        const fallback = "media/fonts/OpenSans/OpenSans-Regular.ttf";
        this.faces = [];
        this.addFace(serif, fallback, 38.0, true);       // FACE_TIME
        this.addFace(serif, fallback, 23.0, true);       // FACE_NAME
        this.addFace(serif, fallback, 54.0, true);       // FACE_KMH
        this.addFace(serif, fallback, 17.0, true);       // FACE_LABEL
        this.addFace(sansBold, fallback, 11.5, false);   // FACE_CAPS
        this.addFace(sansBold, fallback, 12.0, false);   // FACE_KBD
        this.addFace(sans, fallback, 14.0, false);       // FACE_BODY
        this.addFace(sans, fallback, 12.0, false);       // FACE_HINT
        this.addFace(sans, fallback, 12.5, false);       // FACE_TOAST
    }

    private addFace(path: string, fallback: string, size: number, serif: boolean) {
        // Palatino Linotype: hhea 1499 / -582, win 2150 / 613; Segoe UI: 2210 / -514 either way;
        // Open Sans: 2189 / -600 either way (2048 units to the em)
        const slot = this.loadFont(path, size * (serif ? 2081.0 : 2724.0) / 2048.0);
        if (slot >= 0) {
            this.faces.push(serif ? new HudFace(slot, size, 1499.0 / 2048.0, 2150.0 / 2048.0, 2763.0 / 2048.0)
                : new HudFace(slot, size, 2210.0 / 2048.0, 2210.0 / 2048.0, 2724.0 / 2048.0));
            return;
        }
        const open = this.loadFont(fallback, size * 2789.0 / 2048.0);
        this.faces.push(new HudFace(open, size, 2189.0 / 2048.0, 2189.0 / 2048.0, 2789.0 / 2048.0));
    }

    // ------------------------------------------------------------ intents (controls.js, hud.js)

    /** The camera's name for a moment; the keys only when asked for (controls.js's reveal). */
    reveal(text: string, seconds: number, keys: boolean) {
        if (this.ride.director || this.photo) {
            return;
        }
        this.labelText = text;
        this.labelKeys = keys;
        if (this.now >= this.labelUntil) {
            this.labelFrom = this.now;
        }
        this.labelUntil = this.now + seconds;
    }

    /** The director took over (or let go): nothing of the HUD shows meanwhile. */
    hideLabel() {
        this.labelUntil = -1e9;
    }

    setPhoto(on: boolean) {
        if (this.photo == on) {
            return;
        }
        this.photo = on;
        this.toastAt = on ? this.now : -1e9;
        if (on) {
            this.labelUntil = -1e9;
        } else {
            this.refreshedAt = -1e9;
        }
    }

    togglePhoto() {
        this.setPhoto(!this.photo);
    }

    /** A press on one of the HUD's buttons (true: it was one, so it is not a drag on the scene). */
    press(x: number, y: number): boolean {
        if (!this.visible()) {
            return false;
        }
        const e = this.edge();
        const top = this.height - e - 44.0;
        if (y >= top && y < top + 44.0 && x >= e && x < e + 44.0) {
            this.setPhoto(true);
            return true;
        }
        if (y >= top && y < top + 44.0 && x >= e + 54.0 && x < e + 98.0) {
            // (disabled when there is no sound to be had)
            if (this.sound != HUD_SOUND_NONE) {
                this.soundPressed = true;
            }
            return true;
        }
        return false;
    }

    /** Whether the sound button was pressed since the last call. */
    takeSoundPress(): boolean {
        const pressed = this.soundPressed;
        this.soundPressed = false;
        return pressed;
    }

    // ------------------------------------------------------------ per frame

    private edge(): number {
        return Math.min(34.0, Math.max(16.0, this.width * 0.024));
    }

    /** Whether the corners show at all (not in director or photo mode, nor before the HUD came up). */
    private visible(): boolean {
        return this.enabled && !this.ride.director && !this.photo && this.hudAlpha() > 0.0;
    }

    private hudAlpha(): number {
        if (this.still) {
            return 1.0;
        }
        return Math.min(1.0, Math.max(0.0, (this.now - this.showAt) / 1.1));
    }

    /** The clock moves on; the words are worked out again every 100 ms (hud.js's update). */
    update(world: World, dt: number) {
        this.now += dt;
        if (!this.revealed && (this.still || this.now >= 1.4)) {
            // (controls.js: the keys once when the ride starts)
            this.revealed = true;
            this.reveal("Manual", this.still ? 1e9 : 7.0, true);
        }
        const ride = this.ride;
        // hover (the tips fade in over 0.18 s)
        const e = this.edge();
        const top = this.height - e - 44.0;
        const inRow = this.mouseY >= top && this.mouseY < top + 44.0;
        const overPhoto = this.visible() && inRow && this.mouseX >= e && this.mouseX < e + 44.0;
        const overSound = this.visible() && inRow && this.mouseX >= e + 54.0 && this.mouseX < e + 98.0;
        if (overPhoto && !this.hoverPhoto) {
            this.hoverPhotoAt = this.now;
        }
        if (overSound && !this.hoverSound) {
            this.hoverSoundAt = this.now;
        }
        this.hoverPhoto = overPhoto;
        this.hoverSound = overSound;
        if (this.photo || ride.director || (this.now - this.refreshedAt < 0.1 && !this.still)) {
            return;
        }
        this.refreshedAt = this.now;
        // A new day starts in the dark of a tunnel: the clock fades out and back rather than snap back two hours.
        if (this.lastT == this.lastT && ride.t < this.lastT - 0.5) {
            this.dawnAt = this.now;
        }
        this.lastT = ride.t;
        // the sky stops changing once it is fully dark, but time does not
        let night = 0.0;
        if (ride.t < 0.999) {
            this.nightSince = NaN;
        } else {
            if (this.nightSince != this.nightSince) {
                this.nightSince = this.now;
            }
            night = this.now - this.nightSince;
        }
        this.clock = hudClockAt(ride.t, night);
        this.phase = hudPhaseAt(ride.t, night);
        this.weather = hudWeatherAt(ride.stars, ride.valley);
        this.stations.update(world, ride.sFront);
        this.station = this.stations.name;
        this.distance = hudDistanceText(this.stations.distance);
        this.progress = this.stations.progress;
        this.speedKmh = `${Math.round(ride.speed * 3.6)}`;
        this.gauge = ride.speed / ride.topSpeed;
    }

    // ------------------------------------------------------------ words (in the ImGui pass) and shapes

    /** Lays the HUD out, draws its words through ImGui and lists its shapes for the HUD pass. */
    build() {
        this.shapeCount = 0;
        this.runStart = -1;
        if (!this.enabled || this.ride.director) {
            return;
        }
        const W = this.width, H = this.height;
        const E = this.edge();
        const R = W - E;
        const a = this.hudAlpha();
        const photo = this.photo;

        // ---- the way into the cab (there from the first frame; under the rest, as the page stacks it)
        if (!photo) {
            const kbd = FACE_KBD;
            const body = FACE_BODY;
            const cy = H - E - 56.0 - 26.0;
            const words = this.ride.inCab ? "back outside" : "driver's cab";
            this.pushFace(body);
            const wordsW = this.textWidth(words);
            this.popFace(body);
            const rowW = 26.0 + 10.0 + wordsW;
            this.radialBox(E - 74.0, cy - 26.0, E + rowW + 74.0, cy + 26.0 + 26.0, HG_CABKEY, 1.0);
            this.box(E, cy, E + 26.0, cy + 26.0, 3.0, 1.0, 0.0, HUD_SHADE, 0x8c / 255.0);
            this.box(E, cy, E + 26.0, cy + 26.0, 3.0, 1.0, 1.0, HUD_GOLD, 1.0);
            this.pushFace(kbd);
            const cw = this.textWidth("C");
            this.text(kbd, E + 13.0 - cw / 2.0, this.baseline(kbd, cy + 1.0, 24.0), "C", HUD_CAPS, 1.0, 0.0, false);
            this.popFace(kbd);
            this.pushFace(body);
            this.text(body, E + 36.0, this.baseline(body, cy + 6.0, 14.0), words, HUD_INK, 1.0, 0.0, false);
            this.popFace(body);
        }

        // ---- the corners' soft shades (section:before)
        const sw = Math.min(560.0, W * 0.62);
        if (!photo && a > 0.0) {
            const sky = a * this.skyAlpha();
            this.radial(0.0, 0.0, sw, 250.0, 0.0, 0.0, sw, 250.0, HG_CORNER, sky);
            this.radial(W, 0.0, sw, 250.0, W - sw, 0.0, W, 250.0, HG_STATION, a);
            this.radial(W, H, sw, 250.0, W - sw, H - 250.0, W, H, HG_CORNER, a);
        }

        // ---- the hour and the weather, top left
        const time = FACE_TIME;
        const caps = FACE_CAPS;
        const body = FACE_BODY;
        const name = FACE_NAME;
        const kmh = FACE_KMH;
        if (!photo && a > 0.0) {
            const sky = a * this.skyAlpha();
            this.pushFace(time);
            const timeW = Math.max(2.45 * 38.0, this.textWidth(this.clock));
            this.text(time, E, this.baseline(time, E + 0.5, 38.0), this.clock, HUD_INK, sky, 0.0, false);
            this.popFace(time);
            const ruleX = E + timeW + 14.0;
            this.ramp(ruleX, E + 0.5, ruleX + 1.0, E + 38.5, HG_RULE, HUD_GOLD, sky, 1.0);
            const colX = ruleX + 1.0 + 14.0;
            this.spaced(caps, colX, this.baseline(caps, E, 15.0), [this.phase.toUpperCase()], 0.2 * 11.5, HUD_CAPS, sky, 0, true);
            this.pushFace(body);
            this.text(body, colX, this.baseline(body, E + 18.0, 21.0), this.weather, HUD_INK, sky * 0.96, 0.0, false);
            this.popFace(body);

            // ---- the next station, top right
            this.spaced(caps, R, this.baseline(caps, E, 15.0), ["NEXT STATION"], 0.2 * 11.5, HUD_CAPS, a, 2, true);
            this.pushFace(name);
            this.text(name, R, this.baseline(name, E + 18.0, 28.75), this.station, HUD_INK, a, 0.0, true);
            this.popFace(name);
            const ay = E + 18.0 + 28.75 + 5.0;
            const ax = R - 172.0;
            const at = this.progress;
            // (filter: drop-shadow(0 1px 1.5px #000000bf))
            for (let pass = 0; pass < 2; pass++) {
                const dy = pass == 0 ? 1.0 : 0.0;
                const soft = pass == 0 ? 3.0 : 1.0;
                const dark = pass == 0;
                const k = pass == 0 ? 0.75 : 1.0;
                this.ramp(ax, ay + 4.0 + dy, R, ay + 5.0 + dy, HG_APPROACH, dark ? [0.0, 0.0, 0.0] : HUD_INK, a * k, soft);
                this.box(R + 1.0, ay + 1.0 + dy, R + 2.0, ay + 8.0 + dy, 0.0, soft, 0.0, dark ? [0.0, 0.0, 0.0] : HUD_INK, a * k * (dark ? 1.0 : 1.0));
                if (at > 0.0) {
                    this.box(ax, ay + 4.0 + dy, ax + at * 172.0, ay + 5.0 + dy, 0.0, soft, 0.0, dark ? [0.0, 0.0, 0.0] : HUD_GOLD, a * k);
                }
                this.diamond(ax + at * 172.0, ay + 4.5 + dy, 4.243, soft, dark ? [0.0, 0.0, 0.0] : HUD_GOLD, a * k);
            }
            this.pushFace(body);
            this.text(body, R, this.baseline(body, ay + 12.0, 19.0), this.distance, HUD_INK, a, 0.0, true);
            this.popFace(body);

            // ---- the speed, bottom right
            const gy = H - E - 7.0;
            const ry = gy - 9.0 - 51.3;
            const base = this.baseline(kmh, ry, 51.3);
            const capsW = this.spacedWidth(caps, ["KM/H"], 0.2 * 11.5);
            this.spaced(caps, R, base, ["KM/H"], 0.2 * 11.5, HUD_CAPS, a, 2, false);
            this.pushFace(kmh);
            this.text(kmh, R - capsW - 9.0, base, this.speedKmh, HUD_INK, a, 0.0, true);
            this.popFace(kmh);
            const step = 172.0 * 0.0769231 - 0.0769231;
            const fill = Math.min(1.0, Math.max(0.0, this.gauge)) * 172.0;
            for (let pass = 0; pass < 2; pass++) {
                const dy = pass == 0 ? 1.0 : 0.0;
                const soft = pass == 0 ? 3.0 : 1.0;
                const k = pass == 0 ? 0.75 : 1.0;
                const dark = pass == 0;
                for (let i = 0; i < 14; i++) {
                    const x = R - 172.0 + i * step;
                    if (x + 1.0 > R + 0.01) {
                        break;
                    }
                    this.box(x, gy + 3.0 + dy, x + 1.0, gy + 7.0 + dy, 0.0, soft, 0.0, dark ? [0.0, 0.0, 0.0] : HUD_INK, a * k * (dark ? 0.5 : 0.502));
                }
                if (fill > 0.0) {
                    this.box(R - 172.0, gy + 5.5 + dy, R - 172.0 + fill, gy + 7.0 + dy, 0.0, soft, 0.0, dark ? [0.0, 0.0, 0.0] : HUD_GOLD, a * k);
                }
            }

            // ---- the buttons, bottom left
            const by = H - E - 44.0;
            this.button(E, by, this.hoverPhoto, false, a);
            this.photoIcon(E + 11.0, by + 11.0, a);
            const noSound = this.sound == HUD_SOUND_NONE;
            this.button(E + 54.0, by, this.hoverSound, noSound, a);
            if (this.sound == HUD_SOUND_ON) {
                this.soundIcon(E + 65.0, by + 11.0, a);
            } else {
                this.mutedIcon(E + 65.0, by + 11.0, noSound ? a * 0.4 : a);
            }
            if (this.hoverPhoto) {
                this.tip(E, by, HUD_TIP_PHOTO, a * Math.min(1.0, (this.now - this.hoverPhotoAt) / 0.18));
            }
            if (this.hoverSound) {
                this.tip(E + 54.0, by, HUD_TIP_SOUND[this.sound], a * Math.min(1.0, (this.now - this.hoverSoundAt) / 0.18));
            }
        }

        // ---- the label at the foot (controls.js's reveal)
        const la = this.labelAlpha();
        if (!photo && la > 0.0) {
            const label = FACE_LABEL;
            const hint = FACE_HINT;
            const ls = 0.03;
            const labelW = this.spacedWidth(label, [this.labelText], ls * 17.0);
            const hintW = this.labelKeys ? this.spacedWidth(hint, HUD_HINT, ls * 12.0) : 0.0;
            const boxW = Math.min(W - 480.0, Math.max(labelW, hintW));
            const boxH = 25.5 + (this.labelKeys ? 1.0 + 19.2 : 0.0);
            const x0 = W / 2.0 - boxW / 2.0;
            const y0 = H - E - boxH;
            this.radialBox(x0 - 54.0, y0 - 16.0, x0 + boxW + 54.0, y0 + boxH + 16.0, HG_LABEL, la);
            this.spacedCentered(label, W / 2.0, this.baseline(label, y0, 25.5), [this.labelText], ls * 17.0, HUD_INK, la);
            if (this.labelKeys) {
                this.spacedCentered(hint, W / 2.0, this.baseline(hint, y0 + 26.5, 19.2), HUD_HINT, ls * 12.0, HUD_INK, la);
            }
        }

        // ---- photo mode's toast
        const ta = this.toastAlpha();
        if (photo && ta > 0.0) {
            const face = FACE_TOAST;
            const ls = 0.05 * 12.5;
            const tw = this.spacedWidth(face, HUD_TOAST, ls);
            const bw = tw + 32.0;
            const x0 = W / 2.0 - bw / 2.0;
            const y1 = H - E - 8.0;
            const y0 = y1 - 31.5;
            this.box(x0, y0, x0 + bw, y1, 0.0, 1.0, 0.0, HUD_SHADE, 0.6 * ta);
            this.box(x0, y0, x0 + bw, y0 + 1.0, 0.0, 1.0, 0.0, HUD_GOLD, 0.702 * ta);
            this.spaced(face, x0 + 16.0, this.baseline(face, y0 + 10.0, 12.5), HUD_TOAST, ls, HUD_INK, ta, 0, false);
        }
    }

    private skyAlpha(): number {
        const since = this.now - this.dawnAt;
        if (since >= 1.4) {
            return 1.0;
        }
        // (gl-dawn: out over 0.5 s, held to 0.9 s, back over 0.5 s)
        return since < 0.9 ? Math.max(0.0, 1.0 - since / 0.5) : Math.min(1.0, (since - 0.9) / 0.5);
    }

    private labelAlpha(): number {
        if (this.ride.director) {
            return 0.0;
        }
        if (this.now < this.labelUntil) {
            return 0.96 * Math.min(1.0, (this.now - this.labelFrom) / 0.6);
        }
        return 0.96 * Math.max(0.0, 1.0 - (this.now - this.labelUntil) / 0.6);
    }

    private toastAlpha(): number {
        const since = this.now - this.toastAt;
        if (since < 2.4) {
            return Math.min(1.0, since / 0.3);
        }
        return Math.max(0.0, 1.0 - (since - 2.4) / 0.5);
    }

    // ------------------------------------------------------------ words

    /**
     * A line of text whose glyphs stand on `baseline`, with the page's text-shadow under it: a dark copy a
     * pixel down, and a faint one round about (the 18 px glow is the shapes' soft box).
     */
    private text(face: int, x: number, baseline: number, text: string, colour: number[], alpha: number, spacing: number, alignRight: boolean) {
        const y = this.topFor(face, baseline);
        const right: int = alignRight ? 1 : 0;
        this.drawText(x, y + 1.0, text, 0.0, 0.0, 0.0, 0.5 * alpha, right);
        this.drawText(x + 0.7, y, text, 0.0, 0.0, 0.0, 0.14 * alpha, right);
        this.drawText(x - 0.7, y, text, 0.0, 0.0, 0.0, 0.14 * alpha, right);
        this.drawText(x, y - 0.7, text, 0.0, 0.0, 0.0, 0.12 * alpha, right);
        this.drawText(x, y, text, hudLinear(colour[0]), hudLinear(colour[1]), hudLinear(colour[2]), alpha, right);
    }

    /** The width of letter-spaced pieces (ASCII runs, or one other character each), trailing space included. */
    private spacedWidth(face: int, pieces: string[], spacing: number): number {
        this.pushFace(face);
        let w = 0.0;
        for (const piece of pieces) {
            w += this.pieceWidth(piece, spacing);
        }
        this.popFace(face);
        return w;
    }

    private pieceWidth(piece: string, spacing: number): number {
        if (piece == HUD_EN_DASH) {
            return 0.5 * this.fontSize() / HUD_SANS_EM + spacing;
        }
        // (ImGui rounds each measure up to a whole pixel: a run is measured whole, not glyph by glyph)
        return this.textWidth(piece) + (this.ascii(piece) ? piece.length : 1) * spacing;
    }

    private ascii(piece: string): boolean {
        for (let i = 0; i < piece.length; i++) {
            if (piece.charCodeAt(i) > 127) {
                return false;
            }
        }
        return true;
    }

    /** Letter-spaced text: align 0 left at x, 2 right at x (the trailing space inside, as CSS lays it). */
    private spaced(face: int, x: number, baseline: number, pieces: string[], spacing: number, colour: number[], alpha: number, align: int, caps: boolean) {
        const w = this.spacedWidth(face, pieces, spacing);
        let cx = align == 2 ? x - w : x;
        this.pushFace(face);
        for (const piece of pieces) {
            if (this.ascii(piece)) {
                // each glyph where the run up to it ends, plus the spacing so far
                for (let i = 0; i < piece.length; i++) {
                    const before = i == 0 ? 0.0 : this.textWidth(piece.substring(0, i));
                    this.text(face, cx + before + i * spacing, baseline, piece.substring(i, i + 1), colour, alpha, 0.0, false);
                }
                cx += this.textWidth(piece) + piece.length * spacing;
            } else if (piece == HUD_EN_DASH) {
                // (outside the glyphs ImGui rasterizes here: drawn, as Segoe UI's, half an em wide)
                const fs = this.faces[face].size;
                const y0 = baseline - 0.36 * fs;
                const y1 = y0 + Math.max(1.0, 0.075 * fs);
                this.box(cx + 0.03 * fs, y0 + 1.0, cx + 0.47 * fs, y1 + 1.0, 0.0, 1.5, 0.0, [0.0, 0.0, 0.0], 0.5 * alpha);
                this.box(cx + 0.03 * fs, y0, cx + 0.47 * fs, y1, 0.0, 1.0, 0.0, colour, alpha);
                cx += 0.5 * fs + spacing;
            } else {
                this.text(face, cx, baseline, piece, colour, alpha, 0.0, false);
                cx += this.textWidth(piece) + spacing;
            }
        }
        this.popFace(face);
    }

    private spacedCentered(face: int, cx: number, baseline: number, pieces: string[], spacing: number, colour: number[], alpha: number) {
        const w = this.spacedWidth(face, pieces, spacing);
        this.spaced(face, cx - w / 2.0, baseline, pieces, spacing, colour, alpha, 0, false);
    }

    // ------------------------------------------------------------ shapes

    private shape(kind: number, v0x: number, v0y: number, v0z: number, v0w: number, p1: number, p2: number, p3: number,
        colour: number[], alpha: number, cx0: number, cy0: number, cx1: number, cy1: number) {
        if (this.shapeCount >= HUD_MAX_SHAPES || alpha <= 0.0) {
            return;
        }
        const o = 4 + this.shapeCount * HP_FLOATS;
        const s = this.shapes;
        s[o] = <f32>v0x; s[o + 1] = <f32>v0y; s[o + 2] = <f32>v0z; s[o + 3] = <f32>v0w;
        s[o + 4] = <f32>kind; s[o + 5] = <f32>p1; s[o + 6] = <f32>p2; s[o + 7] = <f32>p3;
        s[o + 8] = <f32>colour[0]; s[o + 9] = <f32>colour[1]; s[o + 10] = <f32>colour[2]; s[o + 11] = <f32>alpha;
        s[o + 12] = <f32>cx0; s[o + 13] = <f32>cy0; s[o + 14] = <f32>cx1; s[o + 15] = <f32>cy1;
        // Its bounds: past them its coverage is 0 (a soft edge reaches half its softness out), with a pixel to spare.
        let bx0 = 0.0, by0 = 0.0, bx1 = 0.0, by1 = 0.0;
        if (kind == HP_SEGMENT) {
            const m = p1 + p2 * 0.5 + 2.0;
            bx0 = Math.min(v0x, v0z) - m; by0 = Math.min(v0y, v0w) - m; bx1 = Math.max(v0x, v0z) + m; by1 = Math.max(v0y, v0w) + m;
        } else if (kind == HP_RING) {
            const m = v0z + p1 + p2 * 0.5 + 2.0;
            bx0 = v0x - m; by0 = v0y - m; bx1 = v0x + m; by1 = v0y + m;
        } else if (kind == HP_RADIAL) {
            bx0 = Math.max(v0x - v0z, cx0) - 2.0; by0 = Math.max(v0y - v0w, cy0) - 2.0;
            bx1 = Math.min(v0x + v0z, cx1) + 2.0; by1 = Math.min(v0y + v0w, cy1) + 2.0;
        } else if (kind == HP_DIAMOND) {
            const m = v0z + p2 + 2.0;
            bx0 = v0x - m; by0 = v0y - m; bx1 = v0x + m; by1 = v0y + m;
        } else {
            // a box, or a box along a gradient (softness p2 for both)
            const m = p2 * 0.5 + 2.0;
            bx0 = v0x - m; by0 = v0y - m; bx1 = v0z + m; by1 = v0w + m;
        }
        const stroke = kind == HP_SEGMENT || kind == HP_RING;
        if (stroke && this.runStart >= 0) {
            // joined to the strokes before it: the run's bounds grow, and every stroke of it has them
            const r = 4 + this.runStart * HP_FLOATS + 16;
            bx0 = Math.min(bx0, s[r]); by0 = Math.min(by0, s[r + 1]); bx1 = Math.max(bx1, s[r + 2]); by1 = Math.max(by1, s[r + 3]);
            for (let k = this.runStart; k < this.shapeCount; k++) {
                const q = 4 + k * HP_FLOATS + 16;
                s[q] = <f32>bx0; s[q + 1] = <f32>by0; s[q + 2] = <f32>bx1; s[q + 3] = <f32>by1;
            }
        }
        s[o + 16] = <f32>bx0; s[o + 17] = <f32>by0; s[o + 18] = <f32>bx1; s[o + 19] = <f32>by1;
        if (stroke && p3 > 0.5) {
            if (this.runStart < 0) {
                this.runStart = this.shapeCount;
            }
        } else {
            this.runStart = -1;
        }
        this.shapeCount++;
    }

    /** A box (x0, y0)-(x1, y1), corner radius r, edge softness `soft` px; outlined `stroke` px wide if > 0. */
    private box(x0: number, y0: number, x1: number, y1: number, r: number, soft: number, stroke: number, colour: number[], alpha: number) {
        this.shape(HP_BOX, x0, y0, x1, y1, r, soft, stroke, colour, alpha, -1e5, -1e5, 1e5, 1e5);
    }

    /** A radial shade centred on (cx, cy) with radii (rx, ry), drawn only inside the clip box. */
    private radial(cx: number, cy: number, rx: number, ry: number, x0: number, y0: number, x1: number, y1: number, stops: number, alpha: number) {
        this.shape(HP_RADIAL, cx, cy, rx, ry, stops, 0.0, 0.0, HUD_SHADE, alpha, x0, y0, x1, y1);
    }

    /** A closest-side radial shade filling a box. */
    private radialBox(x0: number, y0: number, x1: number, y1: number, stops: number, alpha: number) {
        this.radial((x0 + x1) / 2.0, (y0 + y1) / 2.0, (x1 - x0) / 2.0, (y1 - y0) / 2.0, x0, y0, x1, y1, stops, alpha);
    }

    /** A box whose alpha follows a gradient: along x for the approach line, along y for the rule. */
    private ramp(x0: number, y0: number, x1: number, y1: number, stops: number, colour: number[], alpha: number, soft: number) {
        this.shape(HP_RAMP, x0, y0, x1, y1, stops, soft, 0.0, colour, alpha, -1e5, -1e5, 1e5, 1e5);
    }

    private diamond(cx: number, cy: number, h: number, soft: number, colour: number[], alpha: number) {
        this.shape(HP_DIAMOND, cx, cy, h, 0.0, 0.0, soft, 0.0, colour, alpha, -1e5, -1e5, 1e5, 1e5);
    }

    /** A stroke from (ax, ay) to (bx, by), w px wide; `join` merges it with the next into one shape. */
    private segment(ax: number, ay: number, bx: number, by: number, w: number, soft: number, join: boolean, colour: number[], alpha: number) {
        this.shape(HP_SEGMENT, ax, ay, bx, by, w / 2.0, soft, join ? 1.0 : 0.0, colour, alpha, -1e5, -1e5, 1e5, 1e5);
    }

    private ring(cx: number, cy: number, r: number, w: number, soft: number, join: boolean, colour: number[], alpha: number) {
        this.shape(HP_RING, cx, cy, r, 0.0, w / 2.0, soft, join ? 1.0 : 0.0, colour, alpha, -1e5, -1e5, 1e5, 1e5);
    }

    /** A 44 px button (.gl-buttons button), hovered or disabled. */
    private button(x: number, y: number, hover: boolean, disabled: boolean, alpha: number) {
        const k = disabled ? 0.4 : 1.0;
        this.box(x, y, x + 44.0, y + 44.0, 3.0, 1.0, 0.0, HUD_SHADE, (hover && !disabled ? 0x9e : 0x61) / 255.0 * alpha * k);
        this.box(x, y, x + 44.0, y + 44.0, 3.0, 1.0, 1.0, HUD_GOLD, (hover && !disabled ? 1.0 : 0x8c / 255.0) * alpha * k);
    }

    /** An icon's polyline in the svg's 24-unit box, drawn 22 px at (x, y): a drop shadow, then the stroke. */
    private polyline(x: number, y: number, points: number[], closed: boolean, extra: number, alpha: number) {
        const s = 22.0 / 24.0;
        const w = 1.35 * s;
        const n = points.length / 2;
        const segments = closed ? n : n - 1;
        for (let pass = 0; pass < 2; pass++) {
            const dy = pass == 0 ? 1.0 : 0.0;
            const soft = pass == 0 ? 3.0 : 1.0;
            const colour = pass == 0 ? [0.0, 0.0, 0.0] : HUD_INK;
            const k = pass == 0 ? 0.6 : 1.0;
            for (let i = 0; i < segments; i++) {
                const j = (i + 1) % n;
                const last = i == segments - 1 && extra == 0.0;
                this.segment(x + points[i * 2] * s, y + points[i * 2 + 1] * s + dy, x + points[j * 2] * s, y + points[j * 2 + 1] * s + dy,
                    w, soft, !last, colour, alpha * k);
            }
            if (extra > 0.0) {
                // (the camera's lens: a circle of radius `extra` about (12, 13.2))
                this.ring(x + 12.0 * s, y + 13.2 * s + dy, extra * s, w, soft, false, colour, alpha * k);
            }
        }
    }

    private photoIcon(x: number, y: number, alpha: number) {
        this.polyline(x, y, [3.5, 8.5, 6.7, 8.5, 8.3, 6.1, 15.7, 6.1, 17.3, 8.5, 20.5, 8.5, 20.5, 18.5, 3.5, 18.5], true, 3.4, alpha);
    }

    // the speaker sounding: its two waves, the svg's arcs (radius 4 and 7.4 about (12.34, 12)) as polylines
    private soundIcon(x: number, y: number, alpha: number) {
        this.polyline(x, y, [4.0, 9.5, 7.2, 9.5, 12.0, 5.6, 12.0, 18.4, 7.2, 14.5, 4.0, 14.5], true, 0.0, alpha);
        this.polyline(x, y, hudArc(15.2, 9.2, 15.2, 14.8, 4.0, 6), false, 0.0, alpha);
        this.polyline(x, y, hudArc(17.6, 6.8, 17.6, 17.2, 7.4, 10), false, 0.0, alpha);
    }

    private mutedIcon(x: number, y: number, alpha: number) {
        this.polyline(x, y, [4.0, 9.5, 7.2, 9.5, 12.0, 5.6, 12.0, 18.4, 7.2, 14.5, 4.0, 14.5], true, 0.0, alpha);
        this.polyline(x, y, [15.4, 9.6, 20.2, 14.4], false, 0.0, alpha);
        this.polyline(x, y, [20.2, 9.6, 15.4, 14.4], false, 0.0, alpha);
    }

    /** A button's tip above it (.gl-buttons button:after). */
    private tip(x: number, y: number, pieces: string[], alpha: number) {
        const face = FACE_HINT;
        const ls = 0.03 * 12.0;
        const tw = this.spacedWidth(face, pieces, ls);
        const lift = 3.0 * (1.0 - alpha);
        const y1 = y - 9.0 + lift;
        const y0 = y1 - 24.0;
        // (through ImGui, so that it lies over the cab key's words as the page stacks them)
        this.drawRect(x, y0, x + tw + 19.0, y1, hudLinear(HUD_SHADE[0]), hudLinear(HUD_SHADE[1]), hudLinear(HUD_SHADE[2]), 0.702 * alpha);
        this.drawRect(x, y0, x + 1.0, y1, hudLinear(HUD_GOLD[0]), hudLinear(HUD_GOLD[1]), hudLinear(HUD_GOLD[2]), alpha);
        this.spaced(face, x + 10.0, this.baseline(face, y0 + 6.0, 12.0), pieces, ls, HUD_INK, alpha, 0, false);
    }

    // ------------------------------------------------------------ the faces

    private pushFace(face: int) {
        const slot = this.faces[face].slot;
        if (slot >= 0) {
            this.pushFont(slot);
        }
    }

    private popFace(face: int) {
        const slot = this.faces[face].slot;
        if (slot >= 0) {
            this.popFont();
        }
    }

    /** The baseline of a line box of height `line` whose top is at `top` (CSS half-leading). */
    private baseline(face: int, top: number, line: number): number {
        const f = this.faces[face];
        return top + (line - f.contentPage * f.size) / 2.0 + f.ascentPage * f.size;
    }

    /** Where ImGui's text must start for its glyphs to stand on `baseline`. */
    private topFor(face: int, baseline: number): number {
        const f = this.faces[face];
        return baseline - f.ascentImGui * f.size;
    }

    // ------------------------------------------------------------ the example's ImGui

    /** A TrueType font at `size` ImGui pixels: its slot, or -1 if it can't be read. */
    loadFont(path: string, size: number): int {
        return -1;
    }

    /** Draws with the font of a slot until popFont. */
    pushFont(slot: int) {
    }

    popFont() {
    }

    /** The width of a line of text in the current font. */
    textWidth(text: string): number {
        return 0.0;
    }

    /** The current font's size. */
    fontSize(): number {
        return 0.0;
    }

    /** A line of text from (x, y), its top left (alignRight 1: its top right), in a linear colour. */
    drawText(x: number, y: number, text: string, r: number, g: number, b: number, a: number, alignRight: int) {
    }

    /** A filled box, in a linear colour. */
    drawRect(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number, a: number) {
    }
}
