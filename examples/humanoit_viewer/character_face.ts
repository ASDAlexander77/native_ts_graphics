// A glTF character's facial expressions, its morph targets: presets, easing from one to the next, blinking and the
// clips' own. Humanoit names them as ARKit does.
//
// Imported with `import { CharacterFace } from "./character_face";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter } from "./gltf_character";

// A combo box's items; recipe gives each one's weights.
export const EXPRESSION_PRESETS = "Neutral|Smile|Laugh|Surprise|Sad|Angry|Kiss|Wink";

// Seconds an expression takes to come (to within a third of the way).
const EASE_SECONDS = 0.09;
const BLINK_EVERY_SECONDS = 3.7;
const BLINK_SECONDS = 0.18;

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

@final
export class CharacterFace {
    names: string[];
    // The weights asked for, which the shown ones ease towards.
    targets: number[];
    // The preset last set (by its index in EXPRESSION_PRESETS).
    preset: int = 0;
    blinking = true;
    // The vertices the expressions move.
    firstVertex: int;
    vertexCount: int;

    private character: GltfCharacter;
    private rest: number[];
    private eased: number[];
    private weights: f32[];
    private blinkLeft: int;
    private blinkRight: int;
    private seconds = 0.0;

    constructor(character: GltfCharacter) {
        this.character = character;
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
        this.blinkLeft = this.find("eyeBlinkLeft");
        this.blinkRight = this.find("eyeBlinkRight");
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

    canBlink(): boolean {
        return this.blinkLeft >= 0 && this.blinkRight >= 0;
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
    // blinking. True if what morphs gives has changed.
    update(animation: int, clipSeconds: number, seconds: number, atOnce: boolean): boolean {
        const count = this.names.length;
        if (count == 0) {
            return false;
        }
        this.seconds += seconds;
        for (let i = 0; i < count; i++) {
            this.weights[i] = 0.0;
        }
        if (animation >= 0) {
            this.character.sampleExpressions(animation, clipSeconds, Ref(this.weights[0]));
        }
        const step = atOnce ? 1.0 : 1.0 - Math.exp(-seconds / EASE_SECONDS);
        for (let i = 0; i < count; i++) {
            const left = this.targets[i] - this.eased[i];
            // The last of the way at once, for the blending to rest.
            this.eased[i] = Math.abs(left) < 0.001 ? this.targets[i] : this.eased[i] + left * step;
            this.weights[i] = this.weights[i] + this.eased[i];
        }
        if (this.blinking && !atOnce && this.canBlink()) {
            const phase = (this.seconds - Math.floor(this.seconds / BLINK_EVERY_SECONDS) * BLINK_EVERY_SECONDS)
                - (BLINK_EVERY_SECONDS - BLINK_SECONDS);
            if (phase > 0.0) {
                const closed = Math.sin(Math.PI * phase / BLINK_SECONDS);
                this.close(this.blinkLeft, closed);
                this.close(this.blinkRight, closed);
            }
        }
        return this.character.blendExpressions(Ref(this.weights[0]));
    }

    // Closes an eye at least as far.
    private close(eye: int, closed: number) {
        if (this.weights[eye] < closed) {
            this.weights[eye] = closed;
        }
    }

    // What the expressions add to the vertices from firstVertex on, 24 bytes each.
    morphs(): Opaque {
        return this.character.getMorphs(this.firstVertex);
    }
}
