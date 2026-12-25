// Humanoit's light rigs, its "moods": the four lamps, the light from all around and the backdrop. Ported from Humanoit
// (github.com/azakhary/humanoit, src/studio/rig-light.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under
// the MIT License: character_eyes.ts has its text.
//
// Imported with `import { MOODS } from "./light_moods";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

// A combo box's items.
export const MOODS = "Nocturne|Daylight|Sienna|Carbon|Softbox";

export enum Mood {
    Nocturne = 0,
    Daylight = 1,
    Sienna = 2,
    Carbon = 3,
    Softbox = 4
}

export enum Lamp {
    Key = 0,
    Fill = 1,
    Edge = 2,
    Back = 3,
    Sky = 4,
    Ground = 5
}

export const LIGHTS = 4;
export const BACKDROP_STOPS = 4;

// Of each mood: the lamps' colors, sRGB, in Lamp's order.
const LAMPS = 6;
const COLORS = [
    0xfff4ea, 0xd0defd, 0xb6e9ff, 0xffece7, 0xeceeff, 0xffece9,
    0xfff1e8, 0xe3f1ff, 0xfff6fa, 0xf1f3ff, 0xfffcff, 0xffede8,
    0xffe3ca, 0xc3d6ff, 0xffede2, 0xffe7d8, 0xffede8, 0xffd1bb,
    0xfff9ef, 0xc7dcff, 0x8ecbff, 0xffd8b6, 0xc7cce3, 0xffeeea,
    0xfff5ef, 0xeef5ff, 0xfff8f2, 0xf2f6ff, 0xfffeff, 0xfff4ed
];
// And how strong they are; the sky's is the ground's too.
const POWERS = 5;
const POWER = [
    2.38, 0.82, 3.43, 2.2, 1.31,
    2.3, 0.38, 2.2, 1.1, 1.75,
    2.8, 0.59, 3.4, 1.7, 1.5,
    2.0, 0.62, 4.25, 3.2, 1.09,
    3.79, 0.184, 0.402, 0.254, 0.659
];
// Towards the lamps.
const DIRECTIONS = [-2.45, 3.2, 3.25, 3.4, 0.9, 2.85, 2.2, 1.4, -3.3, -2.0, 2.0, -2.9];
// The softbox stands on the other side: its key light turned by this and this high, the others mirrored and turned, in degrees.
const SOFTBOX_TURN = 88.0;
const SOFTBOX_HEIGHT = 31.0;
const SOFTBOX_ROTATION = 11.0;

// The backdrops: ellipses to the farthest corner around a point of the image, from color to color.
const CENTERS = [0.48, 0.41, 0.48, 0.38, 0.45, 0.43, 0.49, 0.61, 0.49, 0.49];
const STOP_COLORS = [
    0x384252, 0x262d39, 0x171b24, 0x13151e,
    0xfafafb, 0xe6e8ed, 0xd6d8df, 0xd6d8df,
    0xf0dbc7, 0xd3af9a, 0xb89481, 0xb89481,
    0x242731, 0x0e1017, 0x08090e, 0x08090e,
    0xc5c3bf, 0xb8b7b3, 0xa3a29e, 0xa3a29e
];
const STOP_PLACES = [
    0.0, 0.38, 0.76, 1.0,
    0.0, 0.68, 1.0, 2.0,
    0.0, 0.75, 1.0, 2.0,
    0.0, 0.65, 1.0, 2.0,
    0.0, 0.6, 1.0, 2.0
];
// How dark the floor is.
const DEPTHS = [1.0, 0.0, 0.2, 1.0, 0.15];

// -1 if there's none of that name.
export function findMood(name: string): int {
    const wanted = name.toLowerCase();
    const names = MOODS.split("|");
    for (let i = 0; i < names.length; i++) {
        if (names[i].toLowerCase() == wanted) {
            return i;
        }
    }
    return -1;
}

// 0 to 255: red, green, blue.
function channels(color: int): int[] {
    return [(color >> 16) & 255, (color >> 8) & 255, color & 255];
}

export function lampColor(mood: int, lamp: int): int[] {
    return channels(COLORS[mood * LAMPS + lamp]);
}

export function lampPower(mood: int, lamp: int): number {
    return POWER[mood * POWERS + (lamp > Lamp.Sky ? Lamp.Sky : lamp)];
}

// Towards one of the four lamps, angle degrees around the character from where it is; not of length 1.
export function lampDirection(mood: int, lamp: int, angle: number): number[] {
    let x = DIRECTIONS[lamp * 3];
    let y = DIRECTIONS[lamp * 3 + 1];
    let z = DIRECTIONS[lamp * 3 + 2];
    let turn = angle;
    if (mood == Mood.Softbox) {
        if (lamp == Lamp.Key) {
            const length = Math.sqrt(x * x + y * y + z * z);
            const height = SOFTBOX_HEIGHT * Math.PI / 180.0;
            const flat = length * Math.cos(height) / Math.sqrt(x * x + z * z);
            x *= flat;
            y = length * Math.sin(height);
            z *= flat;
            turn += SOFTBOX_TURN;
        } else {
            x = -x;
            turn += SOFTBOX_ROTATION;
        }
    }
    const radians = turn * Math.PI / 180.0;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    return [x * cos + z * sin, y, z * cos - x * sin];
}

export function backdropCenter(mood: int, axis: int): number {
    return CENTERS[mood * 2 + axis];
}

export function backdropColor(mood: int, stop: int): int[] {
    return channels(STOP_COLORS[mood * BACKDROP_STOPS + stop]);
}

export function backdropPlace(mood: int, stop: int): number {
    return STOP_PLACES[mood * BACKDROP_STOPS + stop];
}

export function floorDepth(mood: int): number {
    return DEPTHS[mood];
}
