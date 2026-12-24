// How far a facial expression takes each part of the face's skin, for humanoit_viewer_folds.hlsli to fold and color it. After
// Humanoit (github.com/azakhary/humanoit, src/rig/face-skin.js):
//
//   MIT License
//
//   Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

import { CharacterFace } from "./character_face";

function larger(a: number, b: number) {
    return a > b ? a : b;
}

@final
export class SkinResponse {
    // 0 to 1 each: raised brows, a frown, a squint, a smile; a sneer, pursed lips, an open jaw, and a smile with a squint;
    // and the mouth's corners pulled down.
    parts: number[] = [];

    // For the left or the right side ("Left", "Right").
    constructor(face: CharacterFace, side: string) {
        const smile = larger(this.weight(face, "mouthSmile" + side), 0.58 * this.weight(face, "mouthDimple" + side));
        const squint = this.weight(face, "eyeSquint" + side);
        this.parts.push(larger(this.weight(face, "browInnerUp"), this.weight(face, "browOuterUp" + side)));
        this.parts.push(this.weight(face, "browDown" + side));
        this.parts.push(larger(larger(squint, this.weight(face, "cheekSquint" + side)), 0.36 * this.weight(face, "eyeBlink" + side)));
        this.parts.push(smile);
        this.parts.push(larger(this.weight(face, "noseSneer" + side), 0.62 * this.weight(face, "mouthUpperUp" + side)));
        this.parts.push(larger(this.weight(face, "mouthPucker"), 0.7 * this.weight(face, "mouthFunnel")));
        this.parts.push(this.weight(face, "jawOpen"));
        this.parts.push(smile * squint);
        this.parts.push(this.weight(face, "mouthFrown" + side));
    }

    private weight(face: CharacterFace, name: string): number {
        const weight = face.weight(name);
        return weight < 0.0 ? 0.0 : weight > 1.0 ? 1.0 : weight;
    }
}
