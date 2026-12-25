// Where the points of a character's skin are on the chart of a face that makeup.ts paints. The files don't have the coordinates of
// Humanoit's own chart, so this finds them by what a face has on it: the corners of the eyes, the line their lids close on (by the
// expressions that close them), the line between the lips (across which "jawOpen" tears), and the lips' redness. The rest is
// unrolled from the head as from a cylinder.
//
// Imported with `import { placeMakeup } from "./face_chart";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { CharacterMesh, FLOATS, NORMAL, SHADE, TEX_COORD, sortedOrder } from "./character_mesh";
import { Eyelids, FaceMeshes, LID_PLACES, LiddedEye } from "./eyelids";
import { clamp, lerp, smooth } from "./drawn_surface";

// The chart's width and height, and where it has the eyes' inner corners, their width, their row, the mouth's and half its width.
const CHART = 2048.0;
const EYE_INNER = 1160.0 - 0.5 * CHART;
const EYE_WIDTH = 190.0;
const EYE_ROW = 780.0;
const MOUTH_ROW = 1200.0;
const MOUTH_HALF = 174.0;
// The places across the mouth where the lips' heights are measured.
const COLUMNS: int = 41;
const UPPER_LID: int = 4;
const LOWER_LID: int = UPPER_LID + LID_PLACES;
const FAR = 1.0e30;

function larger(a: number, b: number): number {
    return a > b ? a : b;
}

function smaller(a: number, b: number): number {
    return a < b ? a : b;
}

function hypot(a: number, b: number): number {
    return Math.sqrt(a * a + b * b);
}

function bell(x: number): number {
    return Math.exp(-x * x);
}

function linear(value: int): number {
    const c = value / 255.0;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// A place, 0 to 1, along values that are as far apart as each other.
function along(values: number[], t: number): number {
    const at = clamp(t, 0.0, 1.0) * (values.length - 1.0);
    const floor: int = <int>Math.floor(at);
    const i: int = floor < values.length - 2 ? floor : values.length - 2;
    return values[i] + (values[i + 1] - values[i]) * (at - i);
}

// Smooths values, the first and the last by themselves or not at all.
function soften(values: number[], passes: int, ends: boolean) {
    const count: int = values.length;
    for (let pass = 0; pass < passes; pass++) {
        let before = values[0];
        for (let i = 0; i < count; i++) {
            const here = values[i];
            const next = values[i + 1 < count ? i + 1 : i];
            if (ends || (i > 0 && i + 1 < count)) {
                values[i] = 0.25 * before + 0.5 * here + 0.25 * next;
            }
            before = here;
        }
    }
}

// Humanoit's lips, on the chart: how far they reach above and below the line at a place across them, 0 to 1.
function outline(u: number, above: boolean): number {
    return above ? 85.0 * Math.pow(larger(0.0, 1.0 - u * u), 0.66) + 2.0 * bell((u - 0.6) / 0.28) - 10.0 * bell(u / 0.155)
        : 77.0 * Math.pow(larger(0.0, 1.0 - Math.pow(u, 2.55)), 0.59);
}

// A draw of the skin: its vertices that triangles use, where they are with the eyes closed (3 numbers each), how far an open jaw
// lowers them, and its color.
@final
class SkinPoints {
    mesh: CharacterMesh;
    used: int[] = [];
    closed: number[] = [];
    drop: number[] = [];
    private factors: f32[] = [];
    private texture: int = -1;
    private width: int = 0;
    private height: int = 0;

    constructor(character: GltfCharacter, mesh: CharacterMesh) {
        const seen: int[] = [];
        for (let i = 0; i < mesh.vertexCount; i++) {
            seen.push(0);
            this.drop.push(0.0);
            for (let d = 0; d < 3; d++) {
                this.closed.push(mesh.floats[i * FLOATS + d]);
            }
        }
        for (const index of mesh.indices) {
            if (seen[index] == 0) {
                seen[index] = 1;
                this.used.push(index);
            }
        }
        for (let i = 0; i < 38; i++) {
            this.factors.push(0.0);
        }
        const state: int[] = [0, 0, 0, 0, 0, 0];
        character.copyMaterial(mesh.material, Ref(this.factors[0]), Ref(state[0]));
        if (state[2] >= 0) {
            const size: int[] = [0, 0, 0, 0, 0];
            character.copyTexture(state[2], Ref(size[0]));
            if (size[2] > 0) {
                this.texture = state[2];
                this.width = size[0];
                this.height = size[1];
            }
        }
    }

    // Moves the points as an expression does: the lids to where it closes them, or the jaw's.
    move(character: GltfCharacter, expression: int, isJaw: boolean, firstVertex: int, vertexCount: int) {
        const count = character.getExpressionDeltaCount(expression);
        if (count == 0) {
            return;
        }
        const vertices: int[] = [];
        const deltas: f32[] = [];
        for (let i = 0; i < count; i++) {
            vertices.push(0);
            for (let d = 0; d < 6; d++) {
                deltas.push(0.0);
            }
        }
        character.copyExpressionDeltas(expression, Ref(vertices[0]), Ref(deltas[0]));
        for (let i = 0; i < count; i++) {
            const vertex = vertices[i] - firstVertex;
            if (vertex < 0 || vertex >= vertexCount) {
                continue;
            }
            if (isJaw) {
                this.drop[vertex] = -deltas[i * 6 + 1];
                continue;
            }
            for (let d = 0; d < 3; d++) {
                this.closed[vertex * 3 + d] += deltas[i * 6 + d];
            }
        }
    }

    // The base color at a vertex, linear.
    colorOf(character: GltfCharacter, floats: f32[], vertex: int): number[] {
        const color: number[] = [this.factors[0], this.factors[1], this.factors[2]];
        if (this.texture < 0) {
            return color;
        }
        const uv = vertex * FLOATS + TEX_COORD;
        const m = this.factors;
        const u: number = m[10] * floats[uv] + m[11] * floats[uv + 1] + m[12];
        const v: number = m[13] * floats[uv] + m[14] * floats[uv + 1] + m[15];
        const x: int = <int>clamp(Math.floor((u - Math.floor(u)) * this.width), 0.0, this.width - 1.0);
        const y: int = <int>clamp(Math.floor((v - Math.floor(v)) * this.height), 0.0, this.height - 1.0);
        const texel = character.getTexel(this.texture, 0, x, y);
        color[0] *= linear(texel & 255);
        color[1] *= linear((texel >> 8) & 255);
        color[2] *= linear((texel >> 16) & 255);
        return color;
    }
}

// What the chart needs of an eye: the |x| of its corners and their turns around the head's axis, the height its lids meet at from
// corner to corner, and the open ones' heights and z.
@final
class EyeOutline {
    inner = 0.0;
    width = 1.0;
    innerTurn = 0.0;
    outerTurn = 0.0;
    innerZ = 0.0;
    outerZ = 0.0;
    seam: number[] = [];
    upper: number[] = [];
    lower: number[] = [];
    upperZ: number[] = [];
    lowerZ: number[] = [];
}

@final
class FaceChart {
    private skins: SkinPoints[] = [];
    private eyes: EyeOutline[] = [];
    private eyeRow = 0.0;
    // How far ahead the inner corners are, and the z of the head's axis.
    private front = 0.0;
    private axis = 0.0;
    private radius = 0.0;
    // As large as a face of the size this was made with.
    private unit = 1.0;

    // The mouth: its middle, half its width, how far ahead its corner is; and by columns across it the height of the line between
    // the lips, and how far above and below it they end.
    private hasMouth = false;
    private mouthMiddle = 0.0;
    private mouthHalf = 0.0;
    private mouthDepth = 0.0;
    private seam: number[] = [];
    private upper: number[] = [];
    private lower: number[] = [];
    // The skin's points around it: their skin, vertex, x, y and z.
    private nearSkin: int[] = [];
    private nearVertex: int[] = [];
    private near: number[] = [];

    // The chart's pixels a metre, and how far the mouth's corner is around the axis.
    private scale = 1.0;
    private mouthRow = 0.0;
    private mouthTurn = 0.0;

    // The forehead's color.
    private sum: number[] = [0.0, 0.0, 0.0];
    private summed = 0.0;

    place(character: GltfCharacter, face: FaceMeshes, lids: Eyelids, tone: f32[]) {
        const expressions = character.getCount(GltfCharacterCount.Expressions);
        for (let s = 0; s < face.skins.length; s++) {
            const mesh = face.skins[s];
            const skin = new SkinPoints(character, mesh);
            for (let e = 0; e < expressions; e++) {
                const name = character.getExpressionName(e);
                if (name == "eyeBlinkLeft" || name == "eyeBlinkRight" || name == "jawOpen") {
                    skin.move(character, e, name == "jawOpen", mesh.baseVertex, mesh.vertexCount);
                }
            }
            this.skins.push(skin);
        }
        for (let side = 0; side < 2; side++) {
            this.eyes.push(this.outlineOf(face, lids.eyes[side]));
        }
        this.axis = this.front - 0.075 * (this.eyes[0].inner + this.eyes[0].width) / 0.045;
        for (let side = 0; side < 2; side++) {
            const eye = this.eyes[side];
            const outer = eye.inner + eye.width;
            eye.innerTurn = this.turn(eye.inner, eye.innerZ);
            eye.outerTurn = this.turn(outer, eye.outerZ);
            this.radius += 0.5 * hypot(outer, eye.outerZ - this.axis);
        }
        this.unit = 0.5 * (this.eyes[0].width + this.eyes[1].width) / 0.029;
        this.findMouth(face);
        this.findLips(character, face);

        this.mouthRow = this.seam[(COLUMNS - 1) / 2];
        this.scale = (MOUTH_ROW - EYE_ROW) / larger(0.01, this.eyeRow - this.mouthRow);
        this.mouthTurn = this.turn(this.mouthHalf, this.mouthDepth);
        for (let s = 0; s < face.skins.length; s++) {
            const mesh = face.skins[s];
            if (mesh.vertexCount == 0) {
                continue;
            }
            const shades: f32[] = [];
            for (let i = 0; i < mesh.vertexCount; i++) {
                for (let k = 0; k < 4; k++) {
                    shades.push(mesh.floats[i * FLOATS + SHADE + k]);
                }
            }
            for (let i = 0; i < this.skins[s].used.length; i++) {
                this.chart(character, s, this.skins[s].used[i], mesh.floats, shades);
            }
            character.setVertexValues(mesh.baseVertex, mesh.vertexCount, SHADE, 4, Ref(shades[0]));
        }
        for (let k = 0; k < 3 && this.summed > 0.0; k++) {
            tone[k] = this.sum[k] / this.summed;
        }
        const down = 1000.0 * (this.eyeRow - this.mouthRow);
        const across = 2000.0 * this.mouthHalf;
        const upper = 1000.0 * this.upper[(COLUMNS - 1) / 2];
        const lower = 1000.0 * this.lower[(COLUMNS - 1) / 2];
        console.log(`Makeup: a face ${down.toFixed(1)} mm from the eyes to the mouth, ${across.toFixed(1)} mm wide${this.hasMouth ? "" : " (none found)"}, lips ${upper.toFixed(1)} and ${lower.toFixed(1)} mm high`);
    }

    // How far a place is around the head's axis, to either side.
    private turn(x: number, z: number): number {
        return Math.atan2(Math.abs(x), z - this.axis);
    }

    private outlineOf(face: FaceMeshes, lids: LiddedEye): EyeOutline {
        const eye = new EyeOutline();
        const from = lids.place(UPPER_LID);
        const to = lids.place(UPPER_LID + LID_PLACES - 1);
        eye.inner = Math.abs(from[0]);
        eye.width = larger(0.001, Math.abs(to[0]) - eye.inner);
        eye.innerZ = from[2];
        eye.outerZ = to[2];
        this.front += 0.5 * from[2];
        for (let i = 0; i < LID_PLACES; i++) {
            const upper = lids.place(UPPER_LID + i);
            const lower = lids.place(LOWER_LID + i);
            eye.upper.push(upper[1]);
            eye.upperZ.push(upper[2]);
            eye.lower.push(lower[1]);
            eye.lowerZ.push(lower[2]);
            eye.seam.push(0.5 * (this.closedHeight(face, lids, UPPER_LID + i) + this.closedHeight(face, lids, LOWER_LID + i)));
        }
        soften(eye.seam, 4, false);
        this.eyeRow += 0.5 * eye.seam[(LID_PLACES - 1) / 2];
        return eye;
    }

    // How high a lid's point is with the eyes closed.
    private closedHeight(face: FaceMeshes, lids: LiddedEye, point: int): number {
        let height = 0.0;
        for (let k = point * 3; k < point * 3 + 3; k++) {
            for (let s = 0; s < face.skins.length; s++) {
                const vertex = lids.vertices[k] - face.skins[s].baseVertex;
                if (vertex >= 0 && vertex < face.skins[s].vertexCount) {
                    height += lids.weights[k] * this.skins[s].closed[vertex * 3 + 1];
                    break;
                }
            }
        }
        return height;
    }

    private columnX(column: int): number {
        return this.mouthMiddle + this.mouthHalf * (2.0 * column / (COLUMNS - 1.0) - 1.0);
    }

    // The line between the lips: pairs of points at one place, of which the jaw takes only one along.
    private findMouth(face: FaceMeshes) {
        const unit = this.unit;
        const eyeRow = this.eyeRow;
        const front = this.front;
        const xs: number[] = [];
        const at: int[] = [];
        for (let s = 0; s < face.skins.length; s++) {
            const f = face.skins[s].floats;
            for (const vertex of this.skins[s].used) {
                const x: number = f[vertex * FLOATS];
                const y: number = f[vertex * FLOATS + 1];
                const z: number = f[vertex * FLOATS + 2];
                if (Math.abs(x) < 0.036 * unit && y < eyeRow - 0.03 * unit && y > eyeRow - 0.11 * unit && z > front - 0.03 * unit) {
                    xs.push(x);
                    at.push(s);
                    at.push(vertex);
                }
            }
        }
        const drops: number[] = [];
        let farthest = 0.0;
        for (const i of sortedOrder(xs)) {
            const skin = at[i * 2];
            const vertex = at[i * 2 + 1];
            const f = face.skins[skin].floats;
            this.nearSkin.push(skin);
            this.nearVertex.push(vertex);
            for (let d = 0; d < 3; d++) {
                this.near.push(f[vertex * FLOATS + d]);
            }
            const drop = this.skins[skin].drop[vertex];
            drops.push(drop);
            farthest = larger(farthest, drop);
        }
        const p = this.near;
        const line: number[] = [];
        const touch = 0.0012 * unit;
        for (let i = 0; i < drops.length && farthest > 0.0; i++) {
            for (let k = i + 1; k < drops.length && p[k * 3] - p[i * 3] <= touch; k++) {
                if (Math.abs(drops[i] - drops[k]) <= 0.1 * farthest) {
                    continue;
                }
                const x = p[i * 3] - p[k * 3];
                const y = p[i * 3 + 1] - p[k * 3 + 1];
                const z = p[i * 3 + 2] - p[k * 3 + 2];
                if (x * x + y * y + z * z < touch * touch) {
                    for (let d = 0; d < 3; d++) {
                        line.push(0.5 * (p[i * 3 + d] + p[k * 3 + d]));
                    }
                }
            }
        }
        let left = 0.0;
        let right = 0.0;
        for (let i = 0; i < line.length; i += 3) {
            left = larger(left, line[i]);
            right = smaller(right, line[i]);
        }
        this.hasMouth = left - right > 0.025 * unit;
        if (!this.hasMouth) {
            left = 0.026 * unit;
            right = -left;
        }
        this.mouthMiddle = 0.5 * (left + right);
        this.mouthHalf = 0.5 * (left - right);
        this.mouthDepth = front;
        const width = 1.5 * this.mouthHalf / (COLUMNS - 1.0);
        for (let c = 0; c < COLUMNS; c++) {
            let nearest = -FAR;
            let distance = FAR;
            let height = 0.0;
            for (let i = 0; i < line.length; i += 3) {
                const away = larger(0.0, Math.abs(line[i] - this.columnX(c)) - width);
                if (away < distance || (away == distance && line[i + 2] > nearest)) {
                    distance = away;
                    nearest = line[i + 2];
                    height = line[i + 1];
                }
            }
            this.seam.push(this.hasMouth ? height : eyeRow - 0.062 * unit);
            if (c == 0 && this.hasMouth) {
                this.mouthDepth = nearest;
            }
        }
        soften(this.seam, 3, true);
    }

    // How high this face's lips are: where they stop being redder than the skin around them.
    private findLips(character: GltfCharacter, face: FaceMeshes) {
        const reds: number[] = []; // x, height, redness
        for (let i = 0; i < this.nearVertex.length; i++) {
            const skin = this.nearSkin[i];
            const vertex = this.nearVertex[i];
            const f = face.skins[skin].floats;
            if (f[vertex * FLOATS + NORMAL + 2] > 0.15 && this.near[i * 3 + 2] > this.mouthDepth - 0.012 * this.unit) {
                const color = this.skins[skin].colorOf(character, f, vertex);
                reds.push(this.near[i * 3]);
                reds.push(this.near[i * 3 + 1]);
                reds.push(color[0] / larger(0.001, color[1]));
            }
        }
        this.lower = this.lipHeights(reds, false);
        this.upper = this.lipHeights(reds, true);
    }

    private lipHeights(reds: number[], above: boolean): number[] {
        const unit = this.unit;
        const heights: number[] = [];
        const scales: number[] = [];
        for (let c = 0; c < COLUMNS; c++) {
            const u = Math.abs(2.0 * c / (COLUMNS - 1.0) - 1.0);
            let most = 0.0;
            let around = 0.0;
            let count = 0.0;
            const beside: number[] = []; // height and redness
            for (let i = 0; i < reds.length; i += 3) {
                const height = above ? reds[i + 1] - this.seam[c] : this.seam[c] - reds[i + 1];
                if (Math.abs(reds[i] - this.columnX(c)) >= 0.0016 * unit || height <= 0.0 || height >= 0.02 * unit) {
                    continue;
                }
                beside.push(height);
                beside.push(reds[i + 2]);
                if (height < 0.012 * unit) {
                    most = larger(most, reds[i + 2]);
                } else {
                    around += reds[i + 2];
                    count += 1.0;
                }
            }
            around = count > 0.0 ? around / count : 0.0;
            let highest = 0.0;
            if (count > 0.0 && u < 0.86 && this.hasMouth && most >= 1.25 * around) {
                for (let i = 0; i < beside.length; i += 2) {
                    if (beside[i] < 0.014 * unit && beside[i + 1] > around + 0.2 * (most - around)) {
                        highest = larger(highest, beside[i]);
                    }
                }
            }
            heights.push(highest);
            if (highest > 0.0) {
                scales.push(highest / outline(u, above));
            }
        }
        let scale = (above ? 0.0075 : 0.0115) * unit / 77.0;
        if (scales.length > 0) {
            const middle: int = (scales.length - scales.length % 2) / 2;
            scale = scales[sortedOrder(scales)[middle]];
        }
        // What stands out from the shape is a mistake; towards the corners there is only the shape.
        for (let c = 0; c < COLUMNS; c++) {
            const usual = scale * outline(Math.abs(2.0 * c / (COLUMNS - 1.0) - 1.0), above);
            heights[c] = heights[c] > 0.0 ? clamp(heights[c], 0.8 * usual, 1.25 * usual) : usual;
        }
        soften(heights, 2, true);
        return heights;
    }

    // Puts a vertex of the skin on the chart, in its widths: the first two of its shade, and the row for its folds, the last,
    // which the lips' outline doesn't bend.
    private chart(character: GltfCharacter, skin: int, vertex: int, floats: f32[], shades: f32[]) {
        const unit = this.unit;
        const closed = this.skins[skin].closed;
        const px = closed[vertex * 3];
        const py = closed[vertex * 3 + 1];
        const pz = closed[vertex * 3 + 2];
        const side = px < 0.0 ? -1.0 : 1.0;
        const eye = this.eyes[px < 0.0 ? 1 : 0];
        const a = this.turn(px, pz);
        const byEyes = a < eye.innerTurn ? EYE_INNER * a / eye.innerTurn
            : a < eye.outerTurn ? EYE_INNER + EYE_WIDTH * (a - eye.innerTurn) / (eye.outerTurn - eye.innerTurn)
            : EYE_INNER + EYE_WIDTH + (a - eye.outerTurn) * this.radius * this.scale;
        const byMouth = a < this.mouthTurn ? MOUTH_HALF * a / this.mouthTurn
            : MOUTH_HALF + (a - this.mouthTurn) * this.radius * this.scale;
        let x = side * lerp(byMouth, byEyes, smooth(this.mouthRow, this.eyeRow, py));
        // The nostrils are lower on the chart than halfway down.
        const down = (this.eyeRow - py) / larger(0.01, this.eyeRow - this.mouthRow);
        const within = clamp(down, 0.0, 1.0);
        let y = EYE_ROW + (MOUTH_ROW - EYE_ROW) * (down + 0.31 * within * (1.0 - within));

        // Around an eye, by its corners and the line the lids close on.
        const t = (Math.abs(px) - eye.inner) / eye.width;
        const beside = larger(0.0, Math.abs(t - 0.5) - 0.5) * eye.width;
        const above = py - along(eye.seam, t);
        const byEye = pz > this.axis ? 1.0 - smooth(0.55, 1.0, hypot(beside / 0.022, above / 0.028) / unit) : 0.0;
        if (byEye > 0.0) {
            const across = clamp(t, -0.3, 1.6);
            const ends = clamp((30.0 - EYE_WIDTH * across) / 42.0, 0.0, 1.0);
            const tail = clamp((EYE_WIDTH * across - 160.0) / 100.0, 0.0, 1.0);
            const arch = clamp(4.0 * across * (1.0 - across), 0.0, 1.0);
            // makeup.ts' lash line, and the lower lid's edge.
            const lash = 769.0 - 2.0 * arch + 29.0 * ends * ends + 5.0 * tail;
            const edge = larger(lash, 791.0 + 7.0 * clamp((10.0 - EYE_WIDTH * across) / 52.0 + 1.0, 0.0, 1.0) - 6.0 * tail);
            const margin = 0.0004 * unit;
            // The upper lashes grow a little above where the lids meet.
            const raised = above - 0.0008 * unit * smooth(0.0, 0.0016 * unit, above);
            const row = lerp(edge, lash, smooth(-margin, margin, above)) - raised * EYE_WIDTH / eye.width;
            x = lerp(x, side * (EYE_INNER + EYE_WIDTH * t), byEye);
            y = lerp(y, row, byEye);
        }

        const foldRow = y;
        // Around the mouth, by the line between the lips and where they end.
        const v = vertex * FLOATS;
        const m = (px - this.mouthMiddle) / this.mouthHalf;
        const over = py - along(this.seam, 0.5 + 0.5 * m);
        const past = larger(0.0, Math.abs(m) - 1.0) * this.mouthHalf;
        const byLips = pz > this.axis ? 1.0 - smooth(0.6, 1.0, hypot(past / 0.018, over / 0.024) / unit) : 0.0;
        if (byLips > 0.0) {
            const height = larger(1.0e-5, over > 0.0 ? along(this.upper, 0.5 + 0.5 * m) : along(this.lower, 0.5 + 0.5 * m));
            const reach = outline(smaller(1.0, Math.abs(m)), over > 0.0);
            const share = Math.abs(over) / height;
            // They roll in towards the line, where more of them is behind the same height; and nothing's on their inside.
            const rows = (share < 1.0 ? reach * Math.pow(share, 0.75) : reach + (Math.abs(over) - height) * this.scale)
                * smooth(-0.3, 0.1, floats[v + NORMAL + 2]);
            x = lerp(x, MOUTH_HALF * m, byLips);
            y = lerp(y, MOUTH_ROW - (over > 0.0 ? rows : -rows), byLips);
        }

        const s = vertex * 4;
        shades[s] = 0.5 + x / CHART;
        shades[s + 1] = y / CHART;
        shades[s + 2] = this.wetness(eye, t, above, floats, v);
        shades[s + 3] = foldRow / CHART;
        if (Math.abs(x) < 300.0 && y > 350.0 && y < 600.0) {
            const color = this.skins[skin].colorOf(character, floats, vertex);
            for (let k = 0; k < 3; k++) {
                this.sum[k] += color[k];
            }
            this.summed += 1.0;
        }
    }

    // How much of a vertex is a lid's wet edge or the tear duct: the lids' edges face each other, and what's behind them is as wet.
    private wetness(eye: EyeOutline, t: number, above: number, floats: f32[], vertex: int): number {
        const y: number = floats[vertex + 1];
        const z: number = floats[vertex + 2];
        const up: number = floats[vertex + NORMAL + 1];
        if (t <= -0.15 || t >= 1.08 || z <= this.axis) {
            return 0.0;
        }
        const unit = this.unit;
        const upper = along(eye.upper, t);
        const lower = along(eye.lower, t);
        const isUpper = y > 0.5 * (upper + lower);
        const away = isUpper ? y - upper : lower - y;
        const behind = (isUpper ? along(eye.upperZ, t) : along(eye.lowerZ, t)) - z;
        const close = 1.0 - smooth(0.0012 * unit, 0.002 * unit, away);
        const edge = larger(smooth(0.5, 0.85, isUpper ? -up : up), smooth(0.0002 * unit, 0.0009 * unit, behind));
        const duct = (1.0 - smooth(0.1, 0.2, t)) * smooth(-0.1, -0.04, t)
            * (1.0 - smooth(0.0007 * unit, 0.0014 * unit, Math.abs(above)));
        return larger(close * edge, duct);
    }
}

// Puts the skin's vertices on the chart, before they're uploaded, and the mean linear color of the forehead into tone. False if
// the character has no eyes with lids to find them by.
export function placeMakeup(character: GltfCharacter, face: FaceMeshes, lids: Eyelids, tone: f32[]): boolean {
    if (!lids.hasBoth()) {
        return false;
    }
    new FaceChart().place(character, face, lids, tone);
    return true;
}
