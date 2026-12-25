// What can be other than a light rig's (light_moods.ts) in humanoit_viewer's realistic look: the lamps' colors, the key light's
// warmth and height, a rim light that goes its own way, Humanoit's rig for portraits, and a backdrop of one color; and the
// camera's lens. Ported from Humanoit (github.com/azakhary/humanoit, src/studio/rig-light.js, close-light.js, optics.js and
// stage.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License: character_eyes.ts has its text.
//
// Imported with `import { StudioLights } from "./studio_lights";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { BACKDROP_STOPS, Lamp, Mood, backdropColor, floorDepth, lampColor, lampDirection, lampPower } from "./light_moods";
import { parseHex, toLinear } from "./hair_colors";

// Lenses, as a combo box's items, and their focal lengths in millimetres; the first is the viewer's own, 18 degrees high.
export const LENSES = "Studio|35 mm|50 mm|100 mm|Other";
export const OTHER_LENS = 4;
const FOCAL_LENGTHS = [0.0, 35.0, 50.0, 100.0];
export const SHORTEST_LENS = 15.0;
export const LONGEST_LENS = 300.0;
// A Super 35 film's width, in millimetres.
const FILM_WIDTH = 24.89;

// The key light's height is the rig's.
export const RIG_HEIGHT = -1000.0;
export const LOWEST_KEY = -30.0;
export const HIGHEST_KEY = 80.0;

// The rig for portraits: its lamps' colors and how strong they are, in Lamp's order (the sky's is the ground's too), how far the
// lamps but the key light are turned, and where that is.
const PORTRAIT_COLORS = [0xfff5ee, 0xd3e3ff, 0xffebdc, 0xdbe5ff, 0xf3f6ff, 0xffdfd6];
const PORTRAIT_POWER = [3.18, 0.57, 2.42, 1.23, 0.91, 0.91];
const PORTRAIT_ROTATION = 12.0;
const PORTRAIT_KEY_ANGLE = 6.0;
const PORTRAIT_KEY_HEIGHT = 34.0;

// A backdrop darker than this, linear, has the dark floor.
const DARK_BACKDROP = 0.28;

function heightOf(direction: number[]): number {
    return Math.atan2(direction[1], Math.sqrt(direction[0] * direction[0] + direction[2] * direction[2])) * 180.0 / Math.PI;
}

// The direction at another height, in degrees above the horizon.
function atHeight(direction: number[], height: number): number[] {
    const flat = Math.sqrt(direction[0] * direction[0] + direction[2] * direction[2]);
    const radians = height * Math.PI / 180.0;
    return [direction[0] / flat * Math.cos(radians), Math.sin(radians), direction[2] / flat * Math.cos(radians)];
}

// A color that may take the place of the rig's.
@final
export class Tint {
    on = false;
    // sRGB, and an unused alpha for ImGui's widget.
    color: f32[] = [1.0, 1.0, 1.0, 1.0];

    set(rgb: int[]) {
        for (let i = 0; i < 3; i++) {
            this.color[i] = rgb[i] / 255.0;
        }
    }

    // Six hexadecimal digits, or nothing for the rig's: whether it was that.
    parse(text: string): boolean {
        if (text == "") {
            return true;
        }
        const rgb = parseHex(text);
        if (rgb < 0) {
            return false;
        }
        this.set([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255]);
        this.on = true;
        return true;
    }

    // 0 to 255.
    channel(i: int): int {
        return <int>Math.floor(this.color[i] * 255.0 + 0.5);
    }

    linear(i: int): number {
        return toLinear(this.color[i]);
    }
}

@final
export class StudioLights {
    // Humanoit's rig for portraits, in front of the mood's backdrop.
    portrait = false;
    key: Tint = new Tint();
    fill: Tint = new Tint();
    // The rim light's, if it's on its own.
    rim: Tint = new Tint();
    ambient: Tint = new Tint();
    backdrop: Tint = new Tint();
    // The key light's color, -1 (bluer) to 1 (redder), as bright as it was.
    warmth = 0.0;
    // Its degrees above the horizon.
    keyHeight = RIG_HEIGHT;
    // Whether the rim light stays where it is when the others turn: how far around the character that is, and how high, in
    // degrees, and how strong it is.
    rimAlone = false;
    rimAngle = 0.0;
    rimHeight = 19.4;
    rimPower = 1.0;
    // One of LENSES, and the focal length.
    lens: int = 0;
    focalLength = 50.0;

    // The rim light where the rig has it, in degrees above the horizon.
    static rigRimHeight(): number {
        return heightOf(lampDirection(Mood.Nocturne, Lamp.Edge, 0.0));
    }

    rigKeyHeight(mood: int): number {
        return this.portrait ? PORTRAIT_KEY_HEIGHT : heightOf(lampDirection(mood, Lamp.Key, 0.0));
    }

    // Towards a lamp; not of length 1.
    direction(mood: int, lamp: int, angle: number): number[] {
        if (lamp == Lamp.Edge && this.rimAlone) {
            return atHeight(lampDirection(Mood.Nocturne, lamp, this.rimAngle), this.rimHeight);
        }
        if (this.portrait) {
            return lamp == Lamp.Key ? atHeight(lampDirection(Mood.Nocturne, lamp, PORTRAIT_KEY_ANGLE), PORTRAIT_KEY_HEIGHT)
                : lampDirection(Mood.Nocturne, lamp, angle + PORTRAIT_ROTATION);
        }
        const direction = lampDirection(mood, lamp, angle);
        return lamp == Lamp.Key && this.keyHeight != RIG_HEIGHT ? atHeight(direction, this.keyHeight) : direction;
    }

    power(mood: int, lamp: int): number {
        return this.portrait ? PORTRAIT_POWER[lamp] : lampPower(mood, lamp);
    }

    // The lamp's color in the rig, 0 to 255.
    rigColor(mood: int, lamp: int): int[] {
        const rgb = PORTRAIT_COLORS[lamp];
        return this.portrait ? [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255] : lampColor(mood, lamp);
    }

    // Linear.
    color(mood: int, lamp: int): number[] {
        const rig = this.rigColor(mood, lamp);
        const c = [toLinear(rig[0] / 255.0), toLinear(rig[1] / 255.0), toLinear(rig[2] / 255.0)];
        for (let i = 0; i < 3; i++) {
            if (lamp == Lamp.Key && this.key.on) {
                c[i] = this.key.linear(i);
            } else if (lamp == Lamp.Fill && this.fill.on) {
                c[i] = this.fill.linear(i);
            } else if (lamp == Lamp.Edge && this.rimAlone && this.rim.on) {
                c[i] = this.rim.linear(i);
            } else if (lamp >= Lamp.Sky && this.ambient.on) {
                c[i] = this.ambient.linear(i);
            }
        }
        if (lamp == Lamp.Key && this.warmth != 0.0) {
            const red = c[0] * (Math.pow(2.0, 0.65 * this.warmth) - 1.0);
            const blue = c[2] * (Math.pow(2.0, -0.91 * this.warmth) - 1.0);
            // Green makes up for how bright that is.
            const change = (0.2126 * red + 0.0722 * blue) / 0.7152;
            const scale = change > c[1] ? c[1] / change : 1.0;
            const green = c[1] - change * scale;
            c[0] += red * scale;
            c[1] = green > 0.0 ? green : 0.0;
            c[2] += blue * scale;
        }
        return c;
    }

    // Whether the key light is a wide one, whose shadows are soft.
    isSoft(mood: int): boolean {
        return this.portrait || mood == Mood.Softbox;
    }

    // 0 to 255.
    backdropColor(mood: int, stop: int): int[] {
        return this.backdrop.on ? [this.backdrop.channel(0), this.backdrop.channel(1), this.backdrop.channel(2)] : backdropColor(mood, stop);
    }

    // The backdrop's color at the image's corners.
    edge(mood: int): int[] {
        return this.backdropColor(mood, BACKDROP_STOPS - 1);
    }

    floorDepth(mood: int): number {
        if (!this.backdrop.on) {
            return floorDepth(mood);
        }
        let least = 1.0;
        let most = 0.0;
        for (let i = 0; i < 3; i++) {
            const c = this.backdrop.linear(i);
            least = c < least ? c : least;
            most = c > most ? c : most;
        }
        return 0.5 * (least + most) < DARK_BACKDROP ? 1.0 : 0.0;
    }

    setLens(lens: int) {
        this.lens = lens;
        if (lens > 0 && lens < OTHER_LENS) {
            this.focalLength = FOCAL_LENGTHS[lens];
        }
    }

    // The tangent of half the field of view's height, for an image that's aspect times as wide as high.
    tangent(studio: number, aspect: number): number {
        return this.lens == 0 ? studio : 0.5 * FILM_WIDTH / (this.focalLength * aspect);
    }
}
