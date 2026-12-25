// How large a character's body is where something else meets it: the torso under hanging hair, and the soles on the floor.
//
// Imported with `import { torsoRadii } from "./body_measures";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfCharacter, GltfCharacterCount } from "./gltf_character";
import { CharacterMesh, FLOATS, WEIGHTS, rounded } from "./character_mesh";
import { clamp, floatZeros } from "./drawn_surface";

// The body around the hair's ends as torsoRadii gives it: by longitude and height.
export const TORSO_WIDTH: int = 96;
export const TORSO_HEIGHT: int = 80;
export const TORSO_LOW = 0.8;
export const TORSO_HIGH = 1.56;
// and then the x and z of its axis.
export const TORSO_FLOATS: int = TORSO_WIDTH * TORSO_HEIGHT + 2;

const FAR = 1.0e30;
// The samples of a triangle are no further apart, in metres.
const SPACING = 0.005;
// As high as a foot goes, in metres.
const ANKLE = 0.143;

function least(a: number, b: number, c: number): number {
    const ab = a < b ? a : b;
    return ab < c ? ab : c;
}

// Whether a joint moves on its own, without the torso.
function isApart(name: string): boolean {
    for (const part of ["Head", "head", "Neck", "Arm", "Hand", "arm_", "hand_", "thumb_", "index_", "middle_", "ring_", "pinky_"]) {
        if (name.indexOf(part) >= 0) {
            return true;
        }
    }
    return false;
}

// The joints of a skin that do.
function apartJoints(character: GltfCharacter, skin: int): int[] {
    const count = character.getSkinJointCount(skin);
    const joints: int[] = [0];
    for (let i = 0; i < count; i++) {
        joints.push(0);
    }
    const matrices = floatZeros(count * 16 + 1);
    character.copySkin(skin, Ref(joints[0]), Ref(matrices[0]));
    const apart: int[] = [];
    for (let i = 0; i < count; i++) {
        apart.push(isApart(character.getNodeName(joints[i])) ? 1 : 0);
    }
    return apart;
}

// How far the body and its clothes, without head and arms, are out from an upright axis through the chest, by longitude
// (TORSO_WIDTH, from behind to the character's right, front and left) and height (TORSO_HEIGHT, from TORSO_LOW to TORSO_HIGH), 0
// where there's nothing; then the axis' x and z. Posed by palette, where each skin's matrices start at skinFirstMatrix.
export function torsoRadii(character: GltfCharacter, palette: f32[], skinFirstMatrix: int[]): f32[] {
    const corners: number[] = [];
    const draw: int[] = [0, 0, 0, 0, 0, 0];
    const box = floatZeros(6);
    for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
        character.copyDraw(d, Ref(draw[0]));
        if (draw[1] < 0) {
            continue;
        }
        character.copyDrawBounds(d, Ref(palette[0]), skinFirstMatrix[draw[1]], Ref(box[0]));
        if (box[4] < TORSO_LOW || box[1] > TORSO_HIGH) {
            continue;
        }
        const mesh = new CharacterMesh(character, d);
        mesh.readVertices(character);
        const places = mesh.posed(palette, skinFirstMatrix[mesh.skin]);
        const apart = apartJoints(character, mesh.skin);
        const shares: number[] = [];
        for (let i = 0; i < mesh.vertexCount; i++) {
            let share = 0.0;
            for (let j = 0; j < 4; j++) {
                share += apart[mesh.joints[i * 4 + j]] == 1 ? mesh.floats[i * FLOATS + WEIGHTS + j] : 0.0;
            }
            shares.push(share);
        }
        for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
            const a = mesh.indices[i];
            const b = mesh.indices[i + 1];
            const c = mesh.indices[i + 2];
            const bottom = least(places[a * 3 + 1], places[b * 3 + 1], places[c * 3 + 1]);
            const top = -least(-places[a * 3 + 1], -places[b * 3 + 1], -places[c * 3 + 1]);
            if (shares[a] + shares[b] + shares[c] < 1.5 && top >= TORSO_LOW && bottom <= TORSO_HIGH) {
                for (let k = 0; k < 9; k++) {
                    const corner = k < 3 ? a : k < 6 ? b : c;
                    corners.push(places[corner * 3 + k % 3]);
                }
            }
        }
    }

    let left = FAR;
    let right = -FAR;
    let behind = FAR;
    let front = -FAR;
    for (let i = 0; i < corners.length; i += 3) {
        if (corners[i + 1] > 1.2 && corners[i + 1] < 1.4) {
            left = corners[i] < left ? corners[i] : left;
            right = corners[i] > right ? corners[i] : right;
            behind = corners[i + 2] < behind ? corners[i + 2] : behind;
            front = corners[i + 2] > front ? corners[i + 2] : front;
        }
    }
    const x0 = left < right ? 0.5 * (left + right) : 0.0;
    const z0 = behind < front ? 0.5 * (behind + front) : 0.0;
    const w = TORSO_WIDTH;
    const h = TORSO_HEIGHT;
    const radii = floatZeros(TORSO_FLOATS);
    radii[TORSO_FLOATS - 2] = x0;
    radii[TORSO_FLOATS - 1] = z0;
    const way: number[] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    for (let i = 0; i < corners.length; i += 9) {
        let ab = 0.0;
        let ac = 0.0;
        let bc = 0.0;
        for (let d = 0; d < 3; d++) {
            way[d] = corners[i + 3 + d] - corners[i + d];
            way[3 + d] = corners[i + 6 + d] - corners[i + d];
            ab += way[d] * way[d];
            ac += way[3 + d] * way[3 + d];
            bc += (way[3 + d] - way[d]) * (way[3 + d] - way[d]);
        }
        const cuts: int = <int>clamp(Math.ceil(Math.sqrt(-least(-ab, -ac, -bc)) / SPACING), 1.0, 100.0);
        for (let u = 0; u <= cuts; u++) {
            for (let v = 0; u + v <= cuts; v++) {
                const s = 1.0 * u / cuts;
                const t = 1.0 * v / cuts;
                const y = corners[i + 1] + s * way[1] + t * way[4];
                const row: int = <int>rounded((y - TORSO_LOW) / (TORSO_HIGH - TORSO_LOW) * (h - 1));
                if (row < 0 || row >= h) {
                    continue;
                }
                const x = corners[i] + s * way[0] + t * way[3] - x0;
                const z = corners[i + 2] + s * way[2] + t * way[5] - z0;
                const column: int = (<int>rounded(w * (0.5 + Math.atan2(x, z) / (2.0 * Math.PI)) - 0.5) + w) % w;
                const radius = Math.sqrt(x * x + z * z);
                if (radius > radii[row * w + column]) {
                    radii[row * w + column] = radius;
                }
            }
        }
    }

    // Without edges that hair would jump over.
    const before = floatZeros(w * h);
    for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < w * h; i++) {
            before[i] = radii[i];
        }
        for (let j = 0; j < h; j++) {
            const below: int = j > 0 ? (j - 1) * w : 0;
            const above: int = j + 1 < h ? (j + 1) * w : j * w;
            for (let i = 0; i < w; i++) {
                let sum = 0.0;
                for (let x = -1; x <= 1; x++) {
                    const column = (i + x + w) % w;
                    sum += (x == 0 ? 2.0 : 1.0) * (before[below + column] + 2.0 * before[j * w + column] + before[above + column]);
                }
                radii[j * w + i] = sum / 16.0;
            }
        }
    }
    return radii;
}

// The feet and what they wear, near the floor.
@final
export class SolePoints {
    private places: number[] = [];

    // Posed by palette, where each skin's matrices start at skinFirstMatrix.
    constructor(character: GltfCharacter, palette: f32[], skinFirstMatrix: int[]) {
        const draw: int[] = [0, 0, 0, 0, 0, 0];
        const box = floatZeros(6);
        for (let d = 0; d < character.getCount(GltfCharacterCount.Draws); d++) {
            character.copyDraw(d, Ref(draw[0]));
            if (draw[1] < 0) {
                continue;
            }
            character.copyDrawBounds(d, Ref(palette[0]), skinFirstMatrix[draw[1]], Ref(box[0]));
            if (box[1] >= ANKLE) {
                continue;
            }
            const mesh = new CharacterMesh(character, d);
            mesh.readVertices(character);
            const posed = mesh.posed(palette, skinFirstMatrix[mesh.skin]);
            const isTaken: int[] = [];
            for (let i = 0; i < mesh.vertexCount; i++) {
                isTaken.push(0);
            }
            for (const vertex of mesh.indices) {
                if (isTaken[vertex] == 0 && posed[vertex * 3 + 1] < ANKLE) {
                    isTaken[vertex] = 1;
                    for (let k = 0; k < 3; k++) {
                        this.places.push(posed[vertex * 3 + k]);
                    }
                }
            }
        }
    }

    // The least of plane's (x, y, z, offset) values over the sole to the character's left (0) or right (1); 0 without one.
    height(side: int, plane: f32[]): number {
        let lowest = FAR;
        for (let i = 0; i < this.places.length; i += 3) {
            const x = this.places[i];
            if (side == 0 ? x > 0.0 : x < 0.0) {
                const value = plane[0] * x + plane[1] * this.places[i + 1] + plane[2] * this.places[i + 2] + plane[3];
                lowest = value < lowest ? value : lowest;
            }
        }
        return lowest < FAR ? lowest : 0.0;
    }
}
