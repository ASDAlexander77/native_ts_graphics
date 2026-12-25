// Humanoit's drawn head (its Anime fill's), which the exported files don't have: a skull, face and ears built from
// formulas (drawn_surface.ts), large eyes, brows, mouth and nose (drawn_features.ts) and a neck that joins it to the
// body (drawn_neck.ts), in place of the character's own head. It moves by the character's expressions. Drawn by
// shaders/humanoit_viewer_drawn.hlsl. After Humanoit (github.com/azakhary/humanoit, src/portrait/anime.js):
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
//
// Imported with `import { DrawnHead } from "./drawn_head";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { inverse, multiply } from "../../core/matrix";
import { CommandList } from "../../core/donut";
import { GltfCharacter } from "./gltf_character";
import { CharacterRig } from "./character_rig";
import { CharacterFace } from "./character_face";
import { EarSurface, HeadSurface, VERTEX_FLOATS, clamp, floatZeros } from "./drawn_surface";
import { DrawnEye, DrawnMouth } from "./drawn_features";
import { DrawnNeck } from "./drawn_neck";
import { NeckCut, RING_FLOATS } from "./neck_cut";
import { CharacterMesh } from "./character_mesh";
import { OUTLINE_SAMPLES, ShellOutline } from "./drawn_outline";

// Where the head is by the joint it turns about, in its own height: the crown is this far above the joint.
const CROWN = 0.738;
const CHIN = -0.262;
const FORWARD = 0.054;

// The cut through the body's neck, in the way from the neck's joint to the head's: its height at the back, how much
// lower it is in front, and where that starts and ends ahead of the joint.
const CUT_HEIGHT = 0.35;
const CUT_DROP = 0.11;
const CUT_FROM = 0.05;
const CUT_TO = 0.42;
// The neck's middle, along the same way.
const NECK_MIDDLE = 0.28;
// The share of the neck's own turn, against the head's, that its middle takes.
const NECK_SHARE = 0.79;

// The parts, in the order of their vertices and of outline shells.
export enum DrawnPart {
    Face = 0,
    RightEar = 1,
    LeftEar = 2,
    Neck = 3,
    LeftEye = 4,
    RightEye = 5,
    Mouth = 6
}
export const DRAWN_SHELLS = 3;

@final
export class DrawnHead {
    // False if the character's body couldn't be cut for it.
    ready = false;
    // The body's triangles without its head.
    bodyFirstIndex: int = 0;
    bodyIndexCount: int = 0;
    // The skin's linear base color around the neck.
    skinTone: f32[] = [0.7991, 0.4969, 0.402];

    // Where the parts' vertices are in the vertex buffer, and which have changed since they were uploaded.
    firstVertex: int[] = [];
    vertexCount: int = 0;
    private changed: boolean[] = [];
    // The triangles of every part (which count from its first vertex): the skin's, then for both eyes the opening's and
    // the lines', then the mouth's.
    indices: int[] = [];
    firstIndex: int[] = [];
    indexCount: int[] = [];
    private spans: f32[];

    // From the head's frame to the world and back, by columns.
    toWorld: number[] = [];
    toLocal: number[] = [];
    // The irises' movement in the left and the right eye.
    gaze: number[] = [0.0, 0.0, 0.0, 0.0];
    jawOpen = 0.0;
    // The height of the body's opening.
    openingHeight = 0.0;

    private surface: HeadSurface;
    private rightEar: EarSurface;
    private leftEar: EarSurface;
    neck: DrawnNeck;
    private leftEye: DrawnEye;
    private rightEye: DrawnEye;
    mouth: DrawnMouth;
    // The outlines of the first three parts, by the camera (outline).
    outlines: ShellOutline[] = [];

    // The head in its joint's frame, and the neck joint's in the file's pose, inverted.
    private atHead: number[];
    private neckRest: number[];
    private ring: f32[] = [];
    private ringFirstMatrix: int = 0;
    private bottom: number[] = [];
    private bottomNormals: number[] = [];

    // The character as the file poses it (rig without a clip); body: its skin's draw, whose matrices start at
    // firstMatrix, crown the height of its top; browColor: linear.
    constructor(character: GltfCharacter, rig: CharacterRig, body: int, firstMatrix: int, crown: number, browColor: number[]) {
        this.surface = new HeadSurface();
        this.rightEar = new EarSurface(-1.0);
        this.leftEar = new EarSurface(1.0);
        this.leftEye = new DrawnEye(1.0, browColor);
        this.rightEye = new DrawnEye(-1.0, browColor);
        this.mouth = new DrawnMouth();
        this.spans = floatZeros(DRAWN_SHELLS * OUTLINE_SAMPLES * 4);

        const head = rig.nodeMatrix(rig.head);
        const neck = rig.nodeMatrix(rig.neck);
        const height = (crown - head[13]) / CROWN;
        const size = height > 0.01 ? height : 0.01;
        const rest = [size, 0.0, 0.0, 0.0, 0.0, size, 0.0, 0.0, 0.0, 0.0, size, 0.0,
            head[12], head[13] + CHIN * size, head[14] + FORWARD * size, 1.0];
        this.atHead = multiply(inverse(head), rest);
        this.neckRest = multiply(inverse(neck), rest);
        this.toWorld = rest;
        this.toLocal = inverse(rest);

        const way = head[13] - neck[13];
        const cut = new NeckCut();
        if (rig.head >= 0 && rig.neck >= 0 && height > 0.05) {
            const mesh = new CharacterMesh(character, body);
            mesh.readVertices(character);
            this.ready = cut.make(character, mesh, neck[13] + CUT_HEIGHT * way, CUT_DROP * way, neck[14] + CUT_FROM * way,
                neck[14] + CUT_TO * way);
        }
        if (this.ready) {
            for (let k = 0; k < 3; k++) {
                this.skinTone[k] = cut.tone[k];
            }
            this.bodyIndexCount = cut.indices.length;
            this.bodyFirstIndex = character.addIndices(Ref(cut.indices[0]), this.bodyIndexCount);
            this.ring = this.turnRing(cut.ring);
        } else {
            // A neck no one sees, for there to be one.
            this.ring = floatZeros(3 * RING_FLOATS);
        }
        this.ringFirstMatrix = firstMatrix;
        for (let i = 0; i < this.ring.length / RING_FLOATS * 3; i++) {
            this.bottom.push(0.0);
            this.bottomNormals.push(0.0);
        }
        this.poseRing(rig);
        for (let i = 1; i < this.bottom.length; i += 3) {
            this.openingHeight += this.bottom[i] / (this.bottom.length / 3);
        }
        this.neck = new DrawnNeck(this.surface.vertices, this.surface.indices, this.bottom);

        // As DrawnPart has them.
        this.addPart(this.surface.vertices);
        this.addPart(this.rightEar.vertices);
        this.addPart(this.leftEar.vertices);
        this.addPart(this.neck.vertices);
        this.addPart(this.leftEye.vertices);
        this.addPart(this.rightEye.vertices);
        this.addPart(this.mouth.vertices);
        this.outlines.push(new ShellOutline(this.surface.vertices.length / VERTEX_FLOATS, this.surface.indices));
        this.outlines.push(new ShellOutline(this.rightEar.vertices.length / VERTEX_FLOATS, this.rightEar.indices));
        this.outlines.push(new ShellOutline(this.leftEar.vertices.length / VERTEX_FLOATS, this.leftEar.indices));
        this.addIndices(this.neck.skullIndices);
        this.addIndices(this.rightEar.indices);
        this.addIndices(this.leftEar.indices);
        this.addIndices(this.neck.indices);
        this.addIndices(this.leftEye.openingIndices);
        this.addIndices(this.leftEye.lineIndices);
        this.addIndices(this.rightEye.openingIndices);
        this.addIndices(this.rightEye.lineIndices);
        this.addIndices(this.mouth.indices);
    }

    // color: linear.
    paintBrows(color: number[]) {
        this.leftEye.paintBrow(color);
        this.rightEye.paintBrow(color);
    }

    // color: linear; none: as they are drawn.
    paintLashes(color: number[]) {
        this.leftEye.paintLashes(color);
        this.rightEye.paintLashes(color);
    }

    // The body's opening from its vertex furthest ahead on.
    private turnRing(ring: f32[]): f32[] {
        const count: int = ring.length / RING_FLOATS;
        let middle = 0.0;
        for (let i = 0; i < count; i++) {
            middle += ring[i * RING_FLOATS + 2] / count;
        }
        let start: int = 0;
        let nearest = 10.0;
        for (let i = 0; i < count; i++) {
            const angle = Math.abs(Math.atan2(ring[i * RING_FLOATS], ring[i * RING_FLOATS + 2] - middle));
            if (angle < nearest) {
                nearest = angle;
                start = i;
            }
        }
        const turned: f32[] = [];
        for (let i = 0; i < ring.length; i++) {
            turned.push(ring[(i + start * RING_FLOATS) % ring.length]);
        }
        return turned;
    }

    private addIndices(indices: int[]) {
        this.firstIndex.push(this.indices.length);
        this.indexCount.push(indices.length);
        for (const index of indices) {
            this.indices.push(index);
        }
    }

    private addPart(vertices: f32[]) {
        this.firstVertex.push(this.vertexCount);
        this.vertexCount += vertices.length / VERTEX_FLOATS;
        this.changed.push(true);
    }

    // Writes the parts that have changed, and the outlines, into their buffers.
    upload(commandList: CommandList, vertices: BufferHandle, outlines: BufferHandle) {
        this.uploadPart(commandList, vertices, DrawnPart.Face, this.surface.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.RightEar, this.rightEar.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.LeftEar, this.leftEar.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.Neck, this.neck.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.LeftEye, this.leftEye.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.RightEye, this.rightEye.vertices);
        this.uploadPart(commandList, vertices, DrawnPart.Mouth, this.mouth.vertices);
        commandList.writeBuffer(outlines, Ref(this.spans[0]), this.spans.length * 4);
    }

    private uploadPart(commandList: CommandList, buffer: BufferHandle, part: DrawnPart, vertices: f32[]) {
        if (this.changed[part]) {
            commandList.writeBufferAt(buffer, this.firstVertex[part] * VERTEX_FLOATS * 4, Ref(vertices[0]), vertices.length * 4);
            this.changed[part] = false;
        }
    }

    // Whether an eye's opening is to be drawn.
    isOpen(part: DrawnPart): boolean {
        return part == DrawnPart.LeftEye ? this.leftEye.open : this.rightEye.open;
    }

    // Where the skin of the body's opening is, in the head's frame.
    private poseRing(rig: CharacterRig) {
        const world = this.toLocal;
        const size = Math.sqrt(world[0] * world[0] + world[1] * world[1] + world[2] * world[2]);
        const count: int = this.ring.length / RING_FLOATS;
        for (let i = 0; i < count; i++) {
            const at = i * RING_FLOATS;
            const p = [0.0, 0.0, 0.0];
            const n = [0.0, 0.0, 0.0];
            for (let j = 0; j < 4; j++) {
                const weight: number = this.ring[at + 10 + j];
                const m = (this.ringFirstMatrix + <int>this.ring[at + 6 + j]) * 16;
                for (let k = 0; k < 3; k++) {
                    const x = rig.palette[m + k];
                    const y = rig.palette[m + 4 + k];
                    const z = rig.palette[m + 8 + k];
                    p[k] = p[k] + weight * (x * this.ring[at] + y * this.ring[at + 1] + z * this.ring[at + 2] + rig.palette[m + 12 + k]);
                    n[k] = n[k] + weight * (x * this.ring[at + 3] + y * this.ring[at + 4] + z * this.ring[at + 5]);
                }
            }
            for (let k = 0; k < 3; k++) {
                this.bottom[i * 3 + k] = world[k] * p[0] + world[4 + k] * p[1] + world[8 + k] * p[2] + world[12 + k];
                this.bottomNormals[i * 3 + k] = (world[k] * n[0] + world[4 + k] * n[1] + world[8 + k] * n[2]) / size;
            }
        }
    }

    private share(face: CharacterFace, left: string, right: string): number {
        return 0.5 * (face.weight(left) + face.weight(right));
    }

    // Poses the head as the rig and the face are now.
    update(rig: CharacterRig, face: CharacterFace) {
        this.toWorld = multiply(rig.nodeMatrix(rig.head), this.atHead);
        this.toLocal = inverse(this.toWorld);

        const jaw = clamp(face.weight("jawOpen"), 0.0, 1.0);
        const smile = clamp(this.share(face, "mouthSmileLeft", "mouthSmileRight"), 0.0, 1.0);
        const kiss = face.weight("mouthPucker");
        const funnel = face.weight("mouthFunnel");
        const pucker = clamp(kiss > funnel ? kiss : funnel, 0.0, 1.0);
        this.jawOpen = jaw;
        const moved = this.surface.update(jaw, smile, pucker);
        if (moved) {
            this.changed[DrawnPart.Face] = true;
        }
        if (this.mouth.update(this.surface, jaw, smile, pucker)) {
            this.changed[DrawnPart.Mouth] = true;
        }
        // Up or down and to the character's left or right.
        const side = 0.5 * (face.weight("eyeLookOutLeft") + face.weight("eyeLookInRight") - face.weight("eyeLookInLeft")
            - face.weight("eyeLookOutRight"));
        const rise = this.share(face, "eyeLookUpLeft", "eyeLookUpRight") - this.share(face, "eyeLookDownLeft", "eyeLookDownRight");
        this.gaze[0] = clamp(side, -1.0, 1.0) * 0.38;
        this.gaze[1] = clamp(rise, -1.0, 1.0) * 0.31;
        this.gaze[2] = -this.gaze[0];
        this.gaze[3] = this.gaze[1];
        if (this.moveEye(this.leftEye, face, "Left", smile, moved)) {
            this.changed[DrawnPart.LeftEye] = true;
        }
        if (this.moveEye(this.rightEye, face, "Right", smile, moved)) {
            this.changed[DrawnPart.RightEye] = true;
        }
        this.poseNeck(rig);
    }

    private moveEye(eye: DrawnEye, face: CharacterFace, side: string, smile: number, again: boolean): boolean {
        const blink = clamp(face.weight("eyeBlink" + side) + 0.45 * face.weight("eyeSquint" + side), 0.0, 1.0);
        const inner = face.weight("browInnerUp");
        const outer = face.weight("browOuterUp" + side);
        return eye.update(this.surface, blink, clamp(inner > outer ? inner : outer, 0.0, 1.0), smile, again);
    }

    private poseNeck(rig: CharacterRig) {
        this.poseRing(rig);
        // The neck joint's turn and place since the file's pose, in the head's frame: none if both turned alike.
        const turned = multiply(this.toLocal, multiply(rig.nodeMatrix(rig.neck), this.neckRest));
        // Rows, of the axes between the head's and those.
        const turn: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        for (let column = 0; column < 3; column++) {
            const axis: number[] = [];
            let square = 0.0;
            for (let row = 0; row < 3; row++) {
                const value = (row == column ? 1.0 - NECK_SHARE : 0.0) + NECK_SHARE * turned[column * 4 + row];
                axis.push(value);
                square += value * value;
            }
            for (let row = 0; row < 3; row++) {
                turn[row * 3 + column] = axis[row] / Math.sqrt(square);
            }
        }
        const head = rig.nodeMatrix(rig.head);
        const neck = rig.nodeMatrix(rig.neck);
        const base: number[] = [0.0, 0.0, 0.0];
        for (let k = 0; k < 3; k++) {
            base[k] = this.toLocal[12 + k];
            for (let i = 0; i < 3; i++) {
                base[k] = base[k] + this.toLocal[i * 4 + k] * (neck[12 + i] + NECK_MIDDLE * (head[12 + i] - neck[12 + i]));
            }
        }
        this.neck.update(this.surface.vertices, this.bottom, this.bottomNormals, turn, base);
        this.changed[DrawnPart.Neck] = true;
    }

    // Finds the outlines under a view and projection (by columns).
    outline(viewProj: number[]) {
        const projection = multiply(viewProj, this.toWorld);
        const shellFloats = OUTLINE_SAMPLES * 4;
        this.outlines[0].update(this.surface.vertices, projection, this.spans, 0);
        this.outlines[1].update(this.rightEar.vertices, projection, this.spans, shellFloats);
        this.outlines[2].update(this.leftEar.vertices, projection, this.spans, 2 * shellFloats);
    }
}
