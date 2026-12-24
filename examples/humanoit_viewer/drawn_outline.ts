// The outline of a closed shell as the camera sees it: for each of a number of rows and columns across its extent on
// the screen, where the shell starts and ends. The shader draws the ink line by a pixel's distance from those. Ported
// from Humanoit (github.com/azakhary/humanoit, src/portrait/anime-outline.js), Copyright (c) 2026 Avetis Zakharyan and
// Humanoit contributors, under the MIT License: drawn_head.ts has its text.
//
// Imported with `import { ShellOutline } from "./drawn_outline";` and listed in humanoit_viewer's sources.

import { VERTEX_FLOATS } from "./drawn_surface";

export const OUTLINE_SAMPLES = 1024;

@final
export class ShellOutline {
    // The shell's least x and y on the screen, and samples a unit from there; all 0 if it isn't all ahead of the camera.
    rect: number[] = [0.0, 0.0, 0.0, 0.0];

    private indices: int[] = [];
    // Two vertices and the two triangles of each edge.
    private edges: int[] = [];
    private x: number[] = [];
    private y: number[] = [];
    private front: boolean[] = [];

    constructor(vertexCount: int, indices: int[]) {
        for (const index of indices) {
            this.indices.push(index);
        }
        // The edges found so far, by their lower vertex.
        const first: int[] = [];
        const next: int[] = [];
        for (let i = 0; i < vertexCount; i++) {
            first.push(-1);
            this.x.push(0.0);
            this.y.push(0.0);
        }
        for (let t = 0; t < indices.length; t += 3) {
            this.front.push(false);
            for (let k = 0; k < 3; k++) {
                const a = indices[t + k];
                const b = indices[t + (k + 1) % 3];
                const low = a < b ? a : b;
                const high = a < b ? b : a;
                let edge = first[low];
                while (edge >= 0 && this.edges[edge * 4 + 1] != high) {
                    edge = next[edge];
                }
                if (edge >= 0) {
                    this.edges[edge * 4 + 3] = t / 3;
                } else {
                    next.push(first[low]);
                    first[low] = next.length - 1;
                    this.edges.push(low);
                    this.edges.push(high);
                    this.edges.push(t / 3);
                    this.edges.push(t / 3);
                }
            }
        }
    }

    // Takes the edge from a, b to c, d (along the samples, across them) into the least and greatest from at on.
    private sweep(spans: f32[], at: int, a: number, b: number, c: number, d: number) {
        if (a == c) {
            return;
        }
        const step = (d - b) / (c - a);
        const first = Math.ceil(a < c ? a : c);
        const last = Math.floor(a < c ? c : a);
        let value = b + (first - a) * step;
        let i = <int>first;
        const end = <int>last;
        while (i <= end) {
            const k = at + i * 4;
            if (value < spans[k]) {
                spans[k] = value;
            }
            if (value > spans[k + 1]) {
                spans[k + 1] = value;
            }
            value += step;
            i++;
        }
    }

    // Finds the outline under a projection (by columns), into the 4 floats a sample from at on: left, right, bottom, top.
    update(vertices: f32[], m: number[], spans: f32[], at: int) {
        const count: int = this.x.length;
        let left = 1.0e30;
        let bottom = 1.0e30;
        let right = -1.0e30;
        let top = -1.0e30;
        for (let i = 0; i < count; i++) {
            const u: number = vertices[i * VERTEX_FLOATS];
            const v: number = vertices[i * VERTEX_FLOATS + 1];
            const w: number = vertices[i * VERTEX_FLOATS + 2];
            const depth = m[3] * u + m[7] * v + m[11] * w + m[15];
            if (depth <= 1e-6) {
                this.rect = [0.0, 0.0, 0.0, 0.0];
                return;
            }
            const x = (m[0] * u + m[4] * v + m[8] * w + m[12]) / depth;
            const y = (m[1] * u + m[5] * v + m[9] * w + m[13]) / depth;
            this.x[i] = x;
            this.y[i] = y;
            left = x < left ? x : left;
            right = x > right ? x : right;
            bottom = y < bottom ? y : bottom;
            top = y > top ? y : top;
        }
        const last = OUTLINE_SAMPLES - 1.0;
        this.rect = [left, bottom, last / (right - left), last / (top - bottom)];
        for (let i = 0; i < count; i++) {
            this.x[i] = (this.x[i] - left) * this.rect[2];
            this.y[i] = (this.y[i] - bottom) * this.rect[3];
        }
        for (let i = 0; i < OUTLINE_SAMPLES; i++) {
            spans[at + i * 4] = last;
            spans[at + i * 4 + 1] = 0.0;
            spans[at + i * 4 + 2] = last;
            spans[at + i * 4 + 3] = 0.0;
        }
        for (let t = 0; t < this.front.length; t++) {
            const a = this.indices[t * 3];
            const b = this.indices[t * 3 + 1];
            const c = this.indices[t * 3 + 2];
            this.front[t] = (this.x[b] - this.x[a]) * (this.y[c] - this.y[a]) > (this.y[b] - this.y[a]) * (this.x[c] - this.x[a]);
        }
        for (let e = 0; e < this.edges.length; e += 4) {
            if (this.front[this.edges[e + 2]] == this.front[this.edges[e + 3]]) {
                continue;
            }
            const a = this.edges[e];
            const b = this.edges[e + 1];
            this.sweep(spans, at, this.y[a], this.x[a], this.y[b], this.x[b]);
            this.sweep(spans, at + 2, this.x[a], this.y[a], this.x[b], this.y[b]);
        }
    }
}
