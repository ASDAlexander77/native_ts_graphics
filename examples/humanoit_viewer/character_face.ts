// A glTF character's facial expressions, its morph targets: presets, easing from one to the next, the eyes' own
// movements (character_eyes.ts) and the clips'. Humanoit names them as ARKit does.
//
// Imported with `import { CharacterFace } from "./character_face";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { EyeMotion } from "./character_eyes";
import { Eyelids } from "./eyelids";
import { Routine, accent, accentStrength } from "./idle_routines";

// A combo box's items; recipe gives each one's weights.
export const EXPRESSION_PRESETS = "Neutral|Smile|Laugh|Surprise|Sad|Angry|Kiss|Wink";

// Seconds an expression takes to come (to within a third of the way).
const EASE_SECONDS = 0.09;
// The eyes' random streams (Humanoit's for seed 1).
const AIM_SEED = 1.0;
const LID_SEED = 10771686.0;

function recipe(preset: string): string {
    if (preset == "Smile") {
        return "mouthSmileLeft=0.7,mouthSmileRight=0.7,cheekSquintLeft=0.4,cheekSquintRight=0.4,eyeSquintLeft=0.2,eyeSquintRight=0.2";
    }
    if (preset == "Laugh") {
        return "mouthSmileLeft=0.9,mouthSmileRight=0.9,jawOpen=0.35,cheekSquintLeft=0.7,cheekSquintRight=0.7,eyeSquintLeft=0.5,eyeSquintRight=0.5";
    }
    if (preset == "Surprise") {
        return "eyeWideLeft=0.8,eyeWideRight=0.8,browInnerUp=0.8,browOuterUpLeft=0.7,browOuterUpRight=0.7,jawOpen=0.35";
    }
    if (preset == "Sad") {
        return "browInnerUp=0.8,mouthFrownLeft=0.7,mouthFrownRight=0.7,mouthShrugLower=0.4,eyeSquintLeft=0.2,eyeSquintRight=0.2";
    }
    if (preset == "Angry") {
        return "browDownLeft=1,browDownRight=1,eyeSquintLeft=0.5,eyeSquintRight=0.5,noseSneerLeft=0.5,noseSneerRight=0.5,mouthPressLeft=0.5,mouthPressRight=0.5";
    }
    if (preset == "Kiss") {
        return "mouthPucker=0.9,mouthFunnel=0.2";
    }
    if (preset == "Wink") {
        return "eyeBlinkLeft=1,cheekSquintLeft=0.6,mouthSmileLeft=0.6";
    }
    return "";
}

// The expressions an eye moves by, by their indices (-1: not there), each eye with its own names for left and right.
@final
class EyeShapes {
    toRight: int;
    toLeft: int;
    up: int;
    down: int;
    blink: int;
    wide: int;
    squint: int;
    cheek: int;

    constructor(names: string[], side: string) {
        const isRight = side == "Right";
        this.toRight = names.indexOf((isRight ? "eyeLookOut" : "eyeLookIn") + side);
        this.toLeft = names.indexOf((isRight ? "eyeLookIn" : "eyeLookOut") + side);
        this.up = names.indexOf("eyeLookUp" + side);
        this.down = names.indexOf("eyeLookDown" + side);
        this.blink = names.indexOf("eyeBlink" + side);
        this.wide = names.indexOf("eyeWide" + side);
        this.squint = names.indexOf("eyeSquint" + side);
        this.cheek = names.indexOf("cheekSquint" + side);
    }

    canLook(): boolean {
        return (this.toRight >= 0 && this.toLeft >= 0) || (this.up >= 0 && this.down >= 0);
    }
}

@final
export class CharacterFace {
    names: string[];
    // The weights asked for, which the shown ones ease towards.
    targets: number[];
    // The preset last set (by its index in EXPRESSION_PRESETS).
    preset: int = 0;
    blinking = true;
    // Whether the eyes move by themselves, and the point they follow, if any: towards the character's right and up,
    // in the weights of the shapes that turn them.
    glancing = true;
    pointed = false;
    pointX = 0.0;
    pointY = 0.0;
    // The idle routine whose accents the face has, and the time in it.
    routine: int = Routine.None;
    routineSeconds = 0.0;
    // The vertices the expressions move.
    firstVertex: int;
    vertexCount: int;
    lids: Eyelids = new Eyelids();

    private character: Shared<GltfCharacter>;
    private rest: number[];
    private eased: number[];
    private weights: f32[];
    private eyes: EyeShapes[];
    private motion: EyeMotion;

    constructor(shared: Shared<GltfCharacter>) {
        this.character = shared;
        const character = shared.value;
        this.names = [];
        this.targets = [];
        this.rest = [];
        this.eased = [];
        this.weights = [];
        const count = character.getCount(GltfCharacterCount.Expressions);
        for (let i = 0; i < count; i++) {
            this.names.push(character.getExpressionName(i));
            this.weights.push(0.0);
        }
        if (count > 0) {
            character.copyExpressionWeights(Ref(this.weights[0]));
        }
        for (let i = 0; i < count; i++) {
            this.rest.push(this.weights[i]);
            this.targets.push(this.weights[i]);
            this.eased.push(this.weights[i]);
        }
        const range: int[] = [0, 0];
        character.copyMorphRange(Ref(range[0]));
        this.firstVertex = range[0];
        this.vertexCount = range[1];
        this.eyes = [new EyeShapes(this.names, "Left"), new EyeShapes(this.names, "Right")];
        this.motion = new EyeMotion(AIM_SEED, LID_SEED);
    }

    // The index of an expression, -1 if the character doesn't have it.
    find(name: string): int {
        for (let i = 0; i < this.names.length; i++) {
            if (this.names[i] == name) {
                return i;
            }
        }
        return -1;
    }

    // An expression's weight as last updated, 0 if the character doesn't have it.
    weight(name: string): number {
        const index = this.find(name);
        return index < 0 ? 0.0 : this.weights[index];
    }

    canBlink(): boolean {
        return this.eyes[0].blink >= 0 && this.eyes[1].blink >= 0;
    }

    // Whether the character's eyes can turn.
    canLook(): boolean {
        return this.eyes[0].canLook() || this.eyes[1].canLook();
    }

    // Whether the presets' names are the character's.
    hasPresets(): boolean {
        return this.find("mouthSmileLeft") >= 0 && this.find("browInnerUp") >= 0;
    }

    setPreset(index: int) {
        this.preset = index;
        this.apply(recipe(EXPRESSION_PRESETS.split("|")[index]));
    }

    // A preset's name, or name=weight,name=weight...; false if the character doesn't have it.
    set(expression: string): boolean {
        const presets = EXPRESSION_PRESETS.split("|");
        for (let i = 0; i < presets.length; i++) {
            if (presets[i] == expression) {
                this.setPreset(i);
                return this.hasPresets();
            }
        }
        return this.apply(expression);
    }

    // Asks for the weights of name=weight,name=weight... and the file's for the rest.
    private apply(expression: string): boolean {
        for (let i = 0; i < this.targets.length; i++) {
            this.targets[i] = this.rest[i];
        }
        if (expression == "") {
            return true;
        }
        let known = true;
        for (const part of expression.split(",")) {
            const pair = part.split("=");
            const index = this.find(pair[0]);
            if (index < 0 || pair.length != 2) {
                known = false;
            } else {
                this.targets[index] = parseFloat(pair[1]);
            }
        }
        return known;
    }

    // Moves the face on by some seconds, over a clip's (-1 for none) at a time in it; at once: without easing or
    // the eyes' own movements. True if what morphs gives has changed.
    update(animation: int, clipSeconds: number, seconds: number, atOnce: boolean): boolean {
        const count = this.names.length;
        if (count == 0) {
            return false;
        }
        for (let i = 0; i < count; i++) {
            this.weights[i] = 0.0;
        }
        if (animation >= 0) {
            this.character.value.sampleExpressions(animation, clipSeconds, Ref(this.weights[0]));
        }
        const step = atOnce ? 1.0 : 1.0 - Math.exp(-seconds / EASE_SECONDS);
        for (let i = 0; i < count; i++) {
            const left = this.targets[i] - this.eased[i];
            // The last of the way at once, for the blending to rest.
            this.eased[i] = Math.abs(left) < 0.001 ? this.targets[i] : this.eased[i] + left * step;
            this.weights[i] = this.weights[i] + this.eased[i];
        }
        const strength = accentStrength(this.routine, this.routineSeconds);
        if (strength > 0.0) {
            for (const part of accent(this.routine, this.routineSeconds).split(",")) {
                const pair = part.split("=");
                const index = this.find(pair[0]);
                if (index >= 0) {
                    this.weights[index] = this.weights[index] + (parseFloat(pair[1]) - this.weights[index]) * strength;
                }
            }
        }
        if (!atOnce) {
            this.motion.step(seconds, this.pointed, this.pointX, this.pointY);
            for (let i = 0; i < this.eyes.length; i++) {
                this.moveEye(i);
            }
        }
        return this.character.value.blendExpressions(Ref(this.weights[0]));
    }

    // How much wider than the eyes' colors have them the pupils are, in shares of the iris.
    pupil(): number {
        return this.glancing ? this.motion.pupil : 0.0;
    }

    // Adds the eyes' own movements to the expression's, the less the further it closes the eye.
    private moveEye(index: int) {
        const shapes = this.eyes[index];
        const blink = this.blinking ? this.motion.blink : 0.0;
        const closed = shapes.blink < 0 ? 0.0 : this.weights[shapes.blink];
        const open = closed < 1.0 ? 1.0 - closed : 0.0;
        if (this.glancing) {
            this.steer(shapes.toLeft, shapes.toRight, this.motion.x * open);
            this.steer(shapes.down, shapes.up, (this.motion.y - 0.055 * blink) * open);
        }
        if (blink == 0.0 || shapes.blink < 0) {
            return;
        }
        this.weights[shapes.blink] = this.weights[shapes.blink] + open * blink;
        // These move the lids too: with them a closed eye's would stay open, or go past each other.
        this.release(shapes.wide, blink);
        this.release(shapes.up, blink);
        this.release(shapes.down, blink);
        const effort = open * this.motion.squeeze;
        this.tense(shapes.cheek, 0.12 * effort);
        this.tense(shapes.squint, 0.09 * effort);
    }

    // Turns an eye by a pair of shapes that turn it in opposite directions.
    private steer(negative: int, positive: int, offset: number) {
        if (negative < 0 || positive < 0) {
            return;
        }
        const turned = this.weights[positive] - this.weights[negative] + offset;
        this.weights[negative] = turned < 0.0 ? -turned : 0.0;
        this.weights[positive] = turned > 0.0 ? turned : 0.0;
    }

    // Takes a share of an expression away.
    private release(expression: int, share: number) {
        if (expression >= 0) {
            this.weights[expression] = this.weights[expression] * (1.0 - share);
        }
    }

    // Takes an expression a share of the rest of its way.
    private tense(expression: int, share: number) {
        if (expression >= 0) {
            this.weights[expression] = this.weights[expression] + (1.0 - this.weights[expression]) * share;
        }
    }

    // The left (0) or right (1) eye as it's turned and its lids are (Eyelids.copy).
    copyEye(eye: int, dst: f32[]) {
        this.lids.copy(this.character.value, eye, dst);
    }

    // What the expressions add to the vertices from firstVertex on, 24 bytes each.
    morphs(): Opaque {
        return this.character.value.getMorphs(this.firstVertex);
    }
}
