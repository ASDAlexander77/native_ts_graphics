// The sofa a seated character has under them: rounded boxes, as vertices of the character's format, moved by one matrix. After
// Humanoit (github.com/azakhary/humanoit, src/studio/seat.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors,
// under the MIT License: body_pose.ts has its text.

import { cross } from "./skeleton_math";

export const SEAT_ROUGHNESS = 0.87;
// How high the hips are over the floor where the sofa has its own size.
const HIP_HEIGHT = 0.537;
const TURNED = 0.11;
// gltf_character.cpp's vertex: position, normal, tangent, texture coordinates, color, joints, weights, shade, thickness.
const VERTEX_FLOATS = 27;
const NORMAL = 3;
const COLOR = 12;
const WEIGHTS = 18;
// Steps around a quarter of an edge.
const ROUND_STEPS = 4;
const SIDE_VERTICES = 2 * ROUND_STEPS + 2;

function linear(value: int): number {
    const c = value / 255.0;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

@final
export class StudioSeat {
    vertices: f32[] = [];
    indices: int[] = [];
    vertexCount: int = 0;

    constructor() {
        this.addBox([1.46, 0.21, 0.51], 0.042, 0x565665, [0.0, 0.218, -0.106]);
        this.addBox([1.35, 0.064, 0.46], 0.018, 0x2d2d36, [0.0, 0.093, -0.101]);
        for (let side = 0; side < 2; side++) {
            const sign = side == 0 ? -1.0 : 1.0;
            this.addBox([0.726, 0.124, 0.52], 0.04, 0x7d7c89, [0.365 * sign, 0.376, -0.076]);
            this.addBox([0.734, 0.46, 0.156], 0.055, 0x747481, [0.366 * sign, 0.568, -0.32]);
            this.addBox([0.12, 0.45, 0.58], 0.045, 0x6d6c79, [0.78 * sign, 0.369, -0.109]);
            this.addBox([0.065, 0.09, 0.064], 0.012, 0x34313a, [0.68 * sign, 0.045, -0.3]);
            this.addBox([0.065, 0.09, 0.064], 0.012, 0x34313a, [0.68 * sign, 0.045, 0.08]);
        }
    }

    private addBox(size: number[], radius: number, color: int, middle: number[]) {
        for (let face = 0; face < 6; face++) {
            const axis = face >> 1;
            const out = (face & 1) == 0 ? 1.0 : -1.0;
            const n: number[] = [0.0, 0.0, 0.0];
            n[axis] = out;
            const u: number[] = [0.0, 0.0, 0.0];
            u[(axis + 1) % 3] = 1.0;
            const v = cross(n, u);
            const first = this.vertexCount;
            for (let row = 0; row < SIDE_VERTICES; row++) {
                for (let column = 0; column < SIDE_VERTICES; column++) {
                    this.addVertex(size, radius, color, middle, n, u, v, column, row);
                }
            }
            for (let row = 0; row < SIDE_VERTICES - 1; row++) {
                for (let column = 0; column < SIDE_VERTICES - 1; column++) {
                    const at = first + row * SIDE_VERTICES + column;
                    const corners: int[] = [at, at + 1, at + SIDE_VERTICES + 1, at, at + SIDE_VERTICES + 1, at + SIDE_VERTICES];
                    for (let i = 0; i < 6; i++) {
                        this.indices.push(corners[i]);
                    }
                }
            }
        }
    }

    // One of a face's: up to the middle they go around the edge's first half, then, across the flat part, around the other's.
    private addVertex(size: number[], radius: number, color: int, middle: number[], n: number[], u: number[], v: number[],
        column: int, row: int) {
        const vertex: number[] = [];
        for (let i = 0; i < VERTEX_FLOATS; i++) {
            vertex.push(0.0);
        }
        const x = this.around(column);
        const y = this.around(row);
        const length = Math.sqrt(1.0 + x * x + y * y);
        const right = column > ROUND_STEPS ? 1.0 : -1.0;
        const up = row > ROUND_STEPS ? 1.0 : -1.0;
        for (let i = 0; i < 3; i++) {
            const normal = (n[i] + x * u[i] + y * v[i]) / length;
            const corner = n[i] + right * u[i] + up * v[i];
            vertex[i] = middle[i] + corner * (0.5 * size[i] - radius) + normal * radius;
            vertex[NORMAL + i] = normal;
            vertex[COLOR + i] = linear((color >> (16 - 8 * i)) & 255);
        }
        vertex[COLOR + 3] = 1.0;
        vertex[WEIGHTS] = 1.0;
        for (let i = 0; i < VERTEX_FLOATS; i++) {
            this.vertices.push(vertex[i]);
        }
        this.vertexCount++;
    }

    // How far around the edge a vertex's normal is: -1 to 0, then 0 to 1, as tangents.
    private around(step: int): number {
        const angle = step <= ROUND_STEPS ? 1.0 * (step - ROUND_STEPS) / ROUND_STEPS : 1.0 * (step - ROUND_STEPS - 1) / ROUND_STEPS;
        return Math.tan(0.25 * Math.PI * angle);
    }

    // Where the sofa is, by columns, for hips this high and this far ahead.
    place(hipHeight: number, hipAhead: number, floor: number): f32[] {
        const scale = (hipHeight - floor) / HIP_HEIGHT;
        const c = scale * Math.cos(TURNED);
        const s = scale * Math.sin(TURNED);
        return [c, 0.0, -s, 0.0, 0.0, scale, 0.0, 0.0, s, 0.0, c, 0.0, 0.0, floor, hipAhead, 1.0];
    }
}
