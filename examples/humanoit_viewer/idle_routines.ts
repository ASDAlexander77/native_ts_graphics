// Humanoit's idle routines: loops of 5 seconds in which a standing character goes from one leg to the other and back, with
// smiles or a surprise on the way. idle_motion.ts moves the body by them, character_face.ts the face. Ported from Humanoit
// (github.com/azakhary/humanoit, src/motion/routines.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors,
// under the MIT License: character_eyes.ts has its text. The clip its routines play below that isn't in the exports.
//
// Imported with `import { ROUTINES } from "./idle_routines";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

// A combo box's items. The first is the idle motion by itself, which doesn't repeat.
export const ROUTINES = "Free|Standard|Quiet|Expressive";
export const ROUTINE_COUNT = 4;

export enum Routine {
    None = 0,
    Standard = 1,
    Quiet = 2,
    Expressive = 3
}

const LOOP_SECONDS = 5.0;
// Seconds an accent comes and goes in.
const ACCENT_SECONDS = 0.82;
// The accents, in the exports' names for the shapes.
const SMILE = "mouthSmileLeft=0.62,mouthSmileRight=0.62,cheekSquintLeft=0.32,cheekSquintRight=0.32";
const SURPRISE = "browInnerUp=0.5,browOuterUpLeft=0.45,browOuterUpRight=0.45,eyeWideLeft=0.34,eyeWideRight=0.34,jawOpen=0.18";

function ease(x: number): number {
    const t = x < 0.0 ? 0.0 : x > 1.0 ? 1.0 : x;
    return t * t * (3.0 - 2.0 * t);
}

function loopTime(seconds: number): number {
    return seconds - Math.floor(seconds / LOOP_SECONDS) * LOOP_SECONDS;
}

// A routine by its name, in any case; -1 if there's none.
export function findRoutine(name: string): int {
    const names = ROUTINES.split("|");
    for (let i = 0; i < names.length; i++) {
        if (names[i].toLowerCase() == name.toLowerCase()) {
            return i;
        }
    }
    return -1;
}

// Which leg the weight is on: 1 the character's left, -1 the right.
export function stance(routine: int, seconds: number): number {
    const t = loopTime(seconds);
    const travel = routine == Routine.Quiet ? 0.72 : 1.0;
    return travel * (0.8 - 1.72 * ease((t - 0.35) / 1.85) + 1.72 * ease((t - 2.9) / 1.85));
}

// The accent there is at a time, "" for none, and how strong it is.
export function accent(routine: int, seconds: number): string {
    if (routine == Routine.Standard) {
        return loopTime(seconds) > 0.85 ? SMILE : "";
    }
    if (routine == Routine.Expressive) {
        return loopTime(seconds) < 1.9 ? SURPRISE : SMILE;
    }
    return "";
}

export function accentStrength(routine: int, seconds: number): number {
    const t = loopTime(seconds);
    let start = 0.85;
    let end = LOOP_SECONDS;
    let strength = 0.65;
    if (routine == Routine.Expressive) {
        const smiles = t >= 1.9;
        start = smiles ? 1.9 : 0.0;
        end = smiles ? LOOP_SECONDS : 1.9;
        strength = smiles ? 1.0 : 0.72;
    } else if (routine != Routine.Standard) {
        return 0.0;
    }
    const inside = t - start < end - t ? t - start : end - t;
    return strength * ease(inside / ACCENT_SECONDS);
}
