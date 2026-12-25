// How a skirt moves with a character: as the net of points skirt_cloth.cpp lays over it, which hangs from the waist, keeps its
// lengths, resists bending, and stays off the legs, the body, the floor and the layer under it. After Humanoit
// (github.com/azakhary/humanoit, src/clothing/cloth-sheet.js and suspended-sheet.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: drawn_head.ts has its text. Unlike there, the net is laid over the file's
// triangles, not a pattern's grid; the body is radii about its bones, not its triangles; and what the file has is taken to be
// how the cloth hangs on a character that stands: there its weight is held.
//
// Imported with `import { SkirtMotion } from "./skirt_motion";` and listed in humanoit_viewer's sources.

import { GltfCharacter } from "./gltf_character";
import { CharacterRig } from "./character_rig";
import { floatZeros } from "./drawn_surface";

const LONGEST_STEP = 0.0084;
const LONGEST_FRAME = 0.1;
// A jump of the character, not a movement, in metres; and the steps the cloth then has to settle.
const JUMP = 0.25;
const SETTLING: int = 90;
const PASSES: int = 4;
const GRAVITY = 9.81;
// How fast the cloth swings back to where it hangs when the character's upright (a pendulum's of a skirt's length), and how
// much more so where it's held.
const SWING = 28.0;
const HOLD = 420.0;
// How much of its speed the air takes, a second; more while it settles.
const AIR = 2.4;
const SETTLING_AIR = 9.0;
const FASTEST = 8.0;
// How far it stays from the body, unless the file has it closer, and how much it's held back along that.
const CLEARANCE = 0.007;
const FRICTION = 0.2;
// and from the layer under it, and the floor.
const LAYER_GAP = 0.004;
const FLOOR_GAP = 0.004;
// How far the cloth gets from where the bones have it, at most: a skirt stays one that covers.
const ALLOWANCE = 0.085;
// Layers that have slid further than this along each other aren't kept in order there.
const LAYER_REACH = 0.05;
// Seconds for the cloth to be let go, and to be taken back.
const EASE = 0.35;
// How far a breeze of 1 pushes, in metres a second squared.
const BREEZE = 1.6;

// The places a sewn point is between, and the floats of a bone: its origin and axes, where it is along that, and its radii.
const NEIGHBORS: int = 8;
const LONGITUDES: int = 24;
const HEIGHTS: int = 16;
const BONE_FLOATS: int = 14 + LONGITUDES * HEIGHTS;

@final
export class SkirtMotion {
    // How much of the cloth's own movement there is, not the bones'.
    amount = 0.0;
    readonly count: int;

    private character: GltfCharacter;
    private free: f32[] = [];
    private anchors: int[] = [];
    private reaches: f32[] = [];
    private links: int[] = [];
    private lengths: f32[] = [];
    private stiffness: f32[] = [];
    private seams: int[] = [];
    private seamWeights: f32[] = [];
    private layers: int[] = [];
    private layerSides: f32[] = [];
    private triangles: int[] = [];
    private boneJoints: int[] = [];
    private bones: f32[] = [];
    private gaps: f32[] = [];
    // Where the pose has the points, now and a frame ago; where they are, and were a step ago; and the net's normals.
    private target: f32[];
    private before: f32[];
    private places: f32[];
    private last: f32[];
    private normals: f32[];
    // The bones' matrices now and a frame ago, and what takes the world to beside a bone in the step.
    private poses: f32[];
    private posesBefore: f32[];
    private toBone: f32[];
    private started = false;
    private time = 0.0;

    // Of a character whose skirts have been found (GltfCharacter.findSkirts).
    constructor(character: GltfCharacter) {
        this.character = character;
        this.count = character.getSkirtCount(GltfSkirtPart.Points);
        const floats = floatZeros(BONE_FLOATS);
        const ints: int[] = [];
        for (let i = 0; i <= NEIGHBORS; i++) {
            ints.push(0);
        }
        for (let i = 0; i < this.count; i++) {
            character.copySkirt(GltfSkirtPart.Points, i, Ref(floats[0]), Ref(ints[0]));
            this.free.push(floats[0]);
            this.reaches.push(floats[1]);
            this.anchors.push(ints[0]);
        }
        for (let i = 0; i < character.getSkirtCount(GltfSkirtPart.Links); i++) {
            character.copySkirt(GltfSkirtPart.Links, i, Ref(floats[0]), Ref(ints[0]));
            this.lengths.push(floats[0]);
            this.stiffness.push(floats[1]);
            this.links.push(ints[0] * 3);
            this.links.push(ints[1] * 3);
        }
        for (let i = 0; i < character.getSkirtCount(GltfSkirtPart.Seams); i++) {
            character.copySkirt(GltfSkirtPart.Seams, i, Ref(floats[0]), Ref(ints[0]));
            for (let k = 0; k <= NEIGHBORS; k++) {
                this.seamWeights.push(floats[k]);
                this.seams.push(ints[k] * 3);
            }
        }
        for (let i = 0; i < character.getSkirtCount(GltfSkirtPart.Layers); i++) {
            character.copySkirt(GltfSkirtPart.Layers, i, Ref(floats[0]), Ref(ints[0]));
            this.layerSides.push(floats[0]);
            this.layers.push(ints[0] * 3);
            this.layers.push(ints[1] * 3);
        }
        for (let i = 0; i < character.getSkirtCount(GltfSkirtPart.Triangles); i++) {
            character.copySkirt(GltfSkirtPart.Triangles, i, Ref(floats[0]), Ref(ints[0]));
            for (let k = 0; k < 3; k++) {
                this.triangles.push(ints[k] * 3);
            }
        }
        const boneCount = character.getSkirtCount(GltfSkirtPart.Bones);
        for (let i = 0; i < boneCount; i++) {
            character.copySkirt(GltfSkirtPart.Bones, i, Ref(floats[0]), Ref(ints[0]));
            this.boneJoints.push(ints[0]);
            for (let k = 0; k < BONE_FLOATS; k++) {
                this.bones.push(floats[k]);
            }
        }
        for (let i = 0; i < this.count; i++) {
            character.copySkirt(GltfSkirtPart.Gaps, i, Ref(floats[0]), Ref(ints[0]));
            for (let k = 0; k < boneCount; k++) {
                const gap: number = floats[k];
                this.gaps.push(gap < CLEARANCE ? gap : CLEARANCE);
            }
        }
        this.target = floatZeros(this.count * 3);
        this.before = floatZeros(this.count * 3);
        this.places = floatZeros(this.count * 3);
        this.last = floatZeros(this.count * 3);
        this.normals = floatZeros(this.count * 3);
        this.poses = floatZeros(boneCount * 16);
        this.posesBefore = floatZeros(boneCount * 16);
        this.toBone = floatZeros(boneCount * 12);
    }

    // Moves the cloth by a frame's seconds, after the rig, and has the character's vertices follow (GltfCharacter.getMorphs).
    // loose: whether it moves by itself, or goes back to its bones; at once if that's asked for.
    update(rig: CharacterRig, seconds: number, breeze: number, loose: boolean, atOnce: boolean) {
        const ease = atOnce ? 1.0 : seconds / EASE;
        const amount = loose ? this.amount + ease : this.amount - ease;
        this.amount = amount > 1.0 ? 1.0 : amount < 0.0 ? 0.0 : amount;
        if (this.amount > 0.0) {
            this.move(rig, seconds, breeze);
        } else {
            this.started = false;
        }
        this.character.deformSkirt(Ref(rig.palette[0]), Ref(this.places[0]), this.amount);
    }

    // How far the point that is furthest from where the bones have it is, in metres.
    farthest(): number {
        let most = 0.0;
        for (let k = 0; k < this.places.length && this.amount > 0.0; k += 3) {
            const x = this.places[k] - this.target[k];
            const y = this.places[k + 1] - this.target[k + 1];
            const z = this.places[k + 2] - this.target[k + 2];
            const square = x * x + y * y + z * z;
            most = square > most ? square : most;
        }
        return Math.sqrt(most);
    }

    // What takes the vertices from firstVertex on to where they are: 6 floats each, for the morphs' buffer.
    morphs(firstVertex: int): Opaque {
        return this.character.getMorphs(firstVertex);
    }

    private move(rig: CharacterRig, seconds: number, breeze: number) {
        for (let k = 0; k < this.target.length; k++) {
            this.before[k] = this.target[k];
        }
        for (let k = 0; k < this.poses.length; k++) {
            this.posesBefore[k] = this.poses[k];
        }
        this.character.copySkirtTargets(Ref(rig.palette[0]), Ref(this.target[0]));
        for (let b = 0; b < this.boneJoints.length; b++) {
            const from = this.boneJoints[b] * 16;
            for (let k = 0; k < 16; k++) {
                this.poses[b * 16 + k] = rig.palette[from + k];
            }
        }
        let farthest = 0.0;
        for (let k = 0; k < this.target.length; k++) {
            if (this.free[(k - k % 3) / 3] <= 0.0) {
                const way = Math.abs(this.target[k] - this.before[k]);
                farthest = way > farthest ? way : farthest;
            }
        }
        const floor = rig.floor();
        if (!this.started || farthest > JUMP) {
            this.started = true;
            for (let k = 0; k < this.target.length; k++) {
                this.before[k] = this.target[k];
                this.places[k] = this.target[k];
                this.last[k] = this.target[k];
            }
            for (let k = 0; k < this.poses.length; k++) {
                this.posesBefore[k] = this.poses[k];
            }
            for (let s = 0; s < SETTLING; s++) {
                this.step(1.0, 1.0 / 90.0, SETTLING_AIR, 0.0, floor);
            }
            return;
        }
        const span = seconds < LONGEST_FRAME ? seconds : LONGEST_FRAME;
        const steps: int = <int>Math.ceil(span / LONGEST_STEP);
        for (let s = 0; s < steps; s++) {
            this.time += span / steps;
            this.step((s + 1.0) / steps, span / steps, AIR, breeze, floor);
        }
    }

    // When it's done, as much as share of the frame has passed.
    private step(share: number, dt: number, air: number, breeze: number, floor: number) {
        const p = this.places;
        // How upright the hips are: that far the skirt's shape holds its weight, as it does in the file.
        const m0: number = this.poses[4];
        const m1: number = this.poses[5];
        const m2: number = this.poses[6];
        const size = Math.sqrt(m0 * m0 + m1 * m1 + m2 * m2);
        const upright = m1 > 0.0 ? m1 / size : 0.0;
        const lift = GRAVITY * upright / size;
        const keep = Math.exp(-dt * air);
        const gust = breeze > 0.0 ? breeze * BREEZE * (0.55 + 0.45 * Math.sin(0.9 * this.time) * Math.sin(0.37 * this.time + 1.0)) : 0.0;
        const most = FASTEST * dt;
        for (let i = 0; i < this.count; i++) {
            const k = 3 * i;
            const free: number = this.free[i];
            const gx = this.before[k] + (this.target[k] - this.before[k]) * share;
            const gy = this.before[k + 1] + (this.target[k + 1] - this.before[k + 1]) * share;
            const gz = this.before[k + 2] + (this.target[k + 2] - this.before[k + 2]) * share;
            if (free <= 0.0) {
                p[k] = gx;
                p[k + 1] = gy;
                p[k + 2] = gz;
                continue;
            }
            const x: number = p[k];
            const y: number = p[k + 1];
            const z: number = p[k + 2];
            let vx = (x - this.last[k]) * keep;
            let vy = (y - this.last[k + 1]) * keep;
            let vz = (z - this.last[k + 2]) * keep;
            const way = Math.sqrt(vx * vx + vy * vy + vz * vz);
            if (way > most) {
                vx *= most / way;
                vy *= most / way;
                vz *= most / way;
            }
            const held = (1.0 - free) * (1.0 - free);
            const pull = SWING * upright + HOLD * held;
            // Implicit, for a strong pull not to overshoot.
            const back = 1.0 - Math.exp(-pull * dt * dt);
            const flutter = 2.6 * this.time + 7.0 * y + 5.0 * x;
            const nx = x + vx + (lift * m0 + gust * free * (0.7 + 0.5 * Math.sin(flutter))) * dt * dt;
            const ny = y + vy + (lift * m1 - GRAVITY) * dt * dt;
            const nz = z + vz + (lift * m2 - 0.5 * gust * free * Math.sin(0.8 * flutter + 1.3)) * dt * dt;
            this.last[k] = x;
            this.last[k + 1] = y;
            this.last[k + 2] = z;
            p[k] = nx + (gx - nx) * back;
            p[k + 1] = ny + (gy - ny) * back;
            p[k + 2] = nz + (gz - nz) * back;
        }
        this.placeBones(share);
        for (let pass = 0; pass < PASSES; pass++) {
            this.tether();
            this.stretch(pass % 2 == 1);
            if (pass % 2 == 1) {
                this.findNormals();
                this.sew();
                this.order();
                this.confine(share);
                this.collide(floor);
            }
        }
    }

    // No point is further from where its cloth is held than there's cloth between them.
    private tether() {
        const p = this.places;
        for (let i = 0; i < this.count; i++) {
            const a = this.anchors[i] * 3;
            if (a < 0) {
                continue;
            }
            const k = i * 3;
            const x = p[k] - p[a];
            const y = p[k + 1] - p[a + 1];
            const z = p[k + 2] - p[a + 2];
            const square = x * x + y * y + z * z;
            const reach: number = this.reaches[i];
            if (square > reach * reach) {
                const back = 1.0 - reach / Math.sqrt(square);
                p[k] = p[k] - x * back;
                p[k + 1] = p[k + 1] - y * back;
                p[k + 2] = p[k + 2] - z * back;
            }
        }
    }

    // The links' lengths; from the last to the first in turns, for a skirt not to wind up.
    private stretch(reverse: boolean) {
        const p = this.places;
        const count: int = this.lengths.length;
        for (let n = 0; n < count; n++) {
            const e = reverse ? count - 1 - n : n;
            const i = this.links[2 * e];
            const j = this.links[2 * e + 1];
            const a: number = this.free[i / 3] > 0.0 ? 1.0 : 0.0;
            const b: number = this.free[j / 3] > 0.0 ? 1.0 : 0.0;
            if (a + b == 0.0) {
                continue;
            }
            const x = p[i] - p[j];
            const y = p[i + 1] - p[j + 1];
            const z = p[i + 2] - p[j + 2];
            const length = Math.sqrt(x * x + y * y + z * z);
            if (length < 1.0e-6) {
                continue;
            }
            const pull = (1.0 - this.lengths[e] / length) * this.stiffness[e] / (a + b);
            p[i] = p[i] - x * pull * a;
            p[i + 1] = p[i + 1] - y * pull * a;
            p[i + 2] = p[i + 2] - z * pull * a;
            p[j] = p[j] + x * pull * b;
            p[j + 1] = p[j + 1] + y * pull * b;
            p[j + 2] = p[j + 2] + z * pull * b;
        }
    }

    private findNormals() {
        const p = this.places;
        const n = this.normals;
        for (let k = 0; k < n.length; k++) {
            n[k] = 0.0;
        }
        for (let t = 0; t < this.triangles.length; t += 3) {
            const a = this.triangles[t];
            const b = this.triangles[t + 1];
            const c = this.triangles[t + 2];
            const ux = p[b] - p[a];
            const uy = p[b + 1] - p[a + 1];
            const uz = p[b + 2] - p[a + 2];
            const vx = p[c] - p[a];
            const vy = p[c + 1] - p[a + 1];
            const vz = p[c + 2] - p[a + 2];
            const x = uy * vz - uz * vy;
            const y = uz * vx - ux * vz;
            const z = ux * vy - uy * vx;
            for (let k = 0; k < 3; k++) {
                const i = this.triangles[t + k];
                n[i] = n[i] + x;
                n[i + 1] = n[i + 1] + y;
                n[i + 2] = n[i + 2] + z;
            }
        }
        for (let k = 0; k < n.length; k += 3) {
            const length = Math.sqrt(n[k] * n[k] + n[k + 1] * n[k + 1] + n[k + 2] * n[k + 2]) + 1.0e-20;
            n[k] = n[k] / length;
            n[k + 1] = n[k + 1] / length;
            n[k + 2] = n[k + 2] / length;
        }
    }

    // The upper edge of a layer goes with the one it's sewn to.
    private sew() {
        const p = this.places;
        for (let s = 0; s < this.seams.length; s += NEIGHBORS + 1) {
            const to = this.seams[s];
            for (let d = 0; d < 3; d++) {
                let sum = 0.0;
                let normal = 0.0;
                for (let k = 1; k <= NEIGHBORS; k++) {
                    const from = this.seams[s + k];
                    const weight: number = this.seamWeights[s + k];
                    sum += p[from + d] * weight;
                    normal += this.normals[from + d] * weight;
                }
                p[to + d] = sum + normal * this.seamWeights[s];
            }
        }
    }

    // Not too far from where the bones have it.
    private confine(share: number) {
        const p = this.places;
        for (let i = 0; i < this.count; i++) {
            const k = 3 * i;
            const allowance = ALLOWANCE * this.free[i];
            if (allowance <= 0.0) {
                continue;
            }
            const gx = this.before[k] + (this.target[k] - this.before[k]) * share;
            const gy = this.before[k + 1] + (this.target[k + 1] - this.before[k + 1]) * share;
            const gz = this.before[k + 2] + (this.target[k + 2] - this.before[k + 2]) * share;
            const x = p[k] - gx;
            const y = p[k + 1] - gy;
            const z = p[k + 2] - gz;
            const square = x * x + y * y + z * z;
            if (square > allowance * allowance) {
                const stays = allowance / Math.sqrt(square);
                p[k] = gx + x * stays;
                p[k + 1] = gy + y * stays;
                p[k + 2] = gz + z * stays;
            }
        }
    }

    // A layer stays on its side of the one it's next to.
    private order() {
        const p = this.places;
        for (let l = 0; l < this.layerSides.length; l++) {
            const i = this.layers[2 * l];
            const j = this.layers[2 * l + 1];
            const x = p[i] - p[j];
            const y = p[i + 1] - p[j + 1];
            const z = p[i + 2] - p[j + 2];
            if (x * x + y * y + z * z > LAYER_REACH * LAYER_REACH) {
                continue;
            }
            const nx: number = this.normals[j];
            const ny: number = this.normals[j + 1];
            const nz: number = this.normals[j + 2];
            const side: number = this.layerSides[l];
            const sign = side < 0.0 ? -1.0 : 1.0;
            const gap = sign * side < LAYER_GAP ? sign * side : LAYER_GAP;
            const missing = gap - sign * (x * nx + y * ny + z * nz);
            if (missing > 0.0) {
                // Each gives way by half.
                const way = 0.5 * sign * missing;
                p[i] = p[i] + nx * way;
                p[i + 1] = p[i + 1] + ny * way;
                p[i + 2] = p[i + 2] + nz * way;
                if (this.free[j / 3] > 0.0) {
                    p[j] = p[j] - nx * way;
                    p[j + 1] = p[j + 1] - ny * way;
                    p[j + 2] = p[j + 2] - nz * way;
                }
            }
        }
    }

    // What takes a place in the world to a bone's own axes in the file, as the bones are in the step.
    private placeBones(share: number) {
        for (let b = 0; b < this.boneJoints.length; b++) {
            const m: number[] = [];
            for (let k = 0; k < 16; k++) {
                const from: number = this.posesBefore[b * 16 + k];
                m.push(from + (this.poses[b * 16 + k] - from) * share);
            }
            const first = b * BONE_FLOATS;
            const scale = 1.0 / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
            for (let axis = 0; axis < 3; axis++) {
                // Along the bone, to its side and ahead of it.
                const x: number = this.bones[first + 3 + axis * 3];
                const y: number = this.bones[first + 4 + axis * 3];
                const z: number = this.bones[first + 5 + axis * 3];
                const out = b * 12 + axis * 4;
                let offset = -(this.bones[first] * x + this.bones[first + 1] * y + this.bones[first + 2] * z);
                for (let d = 0; d < 3; d++) {
                    const value = (m[d] * x + m[4 + d] * y + m[8 + d] * z) * scale;
                    this.toBone[out + d] = value;
                    offset -= value * m[12 + d];
                }
                this.toBone[out + 3] = offset;
            }
        }
    }

    // Off the body and the floor.
    private collide(floor: number) {
        const p = this.places;
        const t = this.toBone;
        const boneCount: int = this.boneJoints.length;
        for (let i = 0; i < this.count; i++) {
            if (this.free[i] <= 0.0) {
                continue;
            }
            const k = 3 * i;
            for (let b = 0; b < boneCount; b++) {
                const x: number = p[k];
                const y: number = p[k + 1];
                const z: number = p[k + 2];
                const f = b * BONE_FLOATS;
                const r = b * 12;
                const low: number = this.bones[f + 12];
                const high: number = this.bones[f + 13];
                const along = (t[r] * x + t[r + 1] * y + t[r + 2] * z + t[r + 3] - low) / (high - low) * (HEIGHTS - 1.0);
                if (along < 0.0 || along > HEIGHTS - 1.0) {
                    continue;
                }
                const side = t[r + 4] * x + t[r + 5] * y + t[r + 6] * z + t[r + 7];
                const front = t[r + 8] * x + t[r + 9] * y + t[r + 10] * z + t[r + 11];
                const square = side * side + front * front;
                if (square > 0.09 || square < 1.0e-10) {
                    continue;
                }
                const around = (Math.atan2(side, front) / (2.0 * Math.PI) + 1.0) * LONGITUDES;
                const u: int = <int>Math.floor(around);
                const row: int = <int>Math.floor(along);
                const v: int = row > HEIGHTS - 2 ? HEIGHTS - 2 : row;
                const fu = around - u;
                const fv = along - v;
                const u0 = f + 14 + u % LONGITUDES;
                const u1 = f + 14 + (u + 1) % LONGITUDES;
                const down = v * LONGITUDES;
                const radius = (this.bones[u0 + down] * (1.0 - fu) + this.bones[u1 + down] * fu) * (1.0 - fv)
                    + (this.bones[u0 + down + LONGITUDES] * (1.0 - fu) + this.bones[u1 + down + LONGITUDES] * fu) * fv;
                const out = Math.sqrt(square);
                const missing = radius + this.gaps[i * boneCount + b] - out;
                if (radius <= 0.0 || missing <= 0.0) {
                    continue;
                }
                // Straight out from the bone's axis.
                const way = missing / out;
                for (let d = 0; d < 3; d++) {
                    p[k + d] = p[k + d] + (t[r + 4 + d] * side + t[r + 8 + d] * front) * way;
                    this.last[k + d] = this.last[k + d] + (p[k + d] - this.last[k + d]) * FRICTION;
                }
            }
            if (p[k + 1] < floor + FLOOR_GAP) {
                p[k + 1] = floor + FLOOR_GAP;
                for (let d = 0; d < 3; d++) {
                    this.last[k + d] = this.last[k + d] + (p[k + d] - this.last[k + d]) * 2.0 * FRICTION;
                }
            }
        }
    }
}
