// How far a character's skin is out from the middle of its scalp. After Humanoit (github.com/azakhary/humanoit,
// src/hair-studio/scalp-field.js), Copyright (c) 2026 Avetis Zakharyan and Humanoit contributors, under the MIT License:
// drawn_head.ts has its text.
//
// Imported with `import { scalpRadii } from "./scalp";` and listed in humanoit_viewer's sources.

import { CharacterMesh, FLOATS, WEIGHTS } from "./character_mesh";
import { floatZeros } from "./drawn_surface";
import { SCALP_HEIGHT, SCALP_WIDTH } from "./hair_locks";

// The middle, in Humanoit's space, and what's below the head there.
const SCALP_Y = 1.61;
const SCALP_Z = 0.01;
const NAPE = 1.47;
const FARTHEST = 0.2;
const UNIT = FARTHEST / 255.0;

function least(a: number, b: number, c: number): number {
    const ab = a < b ? a : b;
    return ab < c ? ab : c;
}

function hypot(a: number, b: number): number {
    return Math.sqrt(a * a + b * b);
}

// By SCALP_WIDTH longitudes, from behind to the character's right, front and left, and SCALP_HEIGHT latitudes from below. The mesh
// is as skinned by palette's matrices from firstJoint on; hairMatrix is the one there that takes Humanoit's space to theirs.
export function scalpRadii(mesh: CharacterMesh, palette: f32[], firstJoint: int, hairMatrix: int): f32[] {
    const w = SCALP_WIDTH;
    const h = SCALP_HEIGHT;
    const f = mesh.floats;
    const hair = hairMatrix * 16;
    const h0: number = palette[hair];
    const h1: number = palette[hair + 1];
    const h2: number = palette[hair + 2];
    const scale = 1.0 / (h0 * h0 + h1 * h1 + h2 * h2);
    // By vertex, where on the grid it is, how far out, and how high.
    const seen: number[] = [];
    const out: number[] = [0.0, 0.0, 0.0];
    for (let i = 0; i < mesh.vertexCount; i++) {
        const v = i * FLOATS;
        let wx = 0.0 - palette[hair + 12];
        let wy = 0.0 - palette[hair + 13];
        let wz = 0.0 - palette[hair + 14];
        for (let j = 0; j < 4; j++) {
            const weight: number = f[v + WEIGHTS + j];
            if (weight == 0.0) {
                continue;
            }
            const m = (firstJoint + mesh.joints[i * 4 + j]) * 16;
            wx += weight * (palette[m] * f[v] + palette[m + 4] * f[v + 1] + palette[m + 8] * f[v + 2] + palette[m + 12]);
            wy += weight * (palette[m + 1] * f[v] + palette[m + 5] * f[v + 1] + palette[m + 9] * f[v + 2] + palette[m + 13]);
            wz += weight * (palette[m + 2] * f[v] + palette[m + 6] * f[v + 1] + palette[m + 10] * f[v + 2] + palette[m + 14]);
        }
        for (let d = 0; d < 3; d++) {
            const m = hair + 4 * d;
            out[d] = (palette[m] * wx + palette[m + 1] * wy + palette[m + 2] * wz) * scale;
        }
        const x = out[0];
        const y = out[1] - SCALP_Y;
        const z = out[2] - SCALP_Z;
        const across = hypot(x, z);
        seen.push(w * (0.5 + Math.atan2(x, z) / (2.0 * Math.PI)) - 0.5);
        seen.push(h * (0.5 + Math.atan2(y, across) / Math.PI) - 0.5);
        seen.push(hypot(across, y));
        seen.push(out[1]);
    }

    const radii = floatZeros(w * h);
    let crown = 0.0;
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
        const a = mesh.indices[i] * 4;
        const b = mesh.indices[i + 1] * 4;
        const c = mesh.indices[i + 2] * 4;
        const top = -least(-seen[a + 3], -seen[b + 3], -seen[c + 3]);
        if (top < NAPE) {
            continue;
        }
        crown = top - SCALP_Y > crown ? top - SCALP_Y : crown;
        const x = seen[a];
        const y = seen[a + 1];
        // The shorter way around.
        let dx = seen[b] - x;
        let ex = seen[c] - x;
        dx -= Math.floor(dx / w + 0.5) * w;
        ex -= Math.floor(ex / w + 0.5) * w;
        const dy = seen[b + 1] - y;
        const ey = seen[c + 1] - y;
        const det = dx * ey - ex * dy;
        if (Math.abs(det) < 1.0e-8) {
            continue;
        }
        const low = Math.ceil(y + least(0.0, dy, ey));
        const high = Math.floor(y - least(0.0, -dy, -ey));
        const firstRow: int = low < 0.0 ? 0 : <int>low;
        const lastRow: int = high > h - 1.0 ? h - 1 : <int>high;
        const left: int = <int>Math.ceil(x + least(0.0, dx, ex));
        const right: int = <int>Math.floor(x - least(0.0, -dx, -ex));
        const far = seen[a + 2];
        for (let j = firstRow; j <= lastRow; j++) {
            for (let k = left; k <= right; k++) {
                const s = ((k - x) * ey - (j - y) * ex) / det;
                const t = (dx * (j - y) - dy * (k - x)) / det;
                if (s < 0.0 || t < 0.0 || s + t > 1.0) {
                    continue;
                }
                const at = j * w + (k + w) % w;
                const reach = far + s * (seen[b + 2] - far) + t * (seen[c + 2] - far);
                const radius = reach < FARTHEST ? reach : FARTHEST;
                if (radius > radii[at]) {
                    radii[at] = radius;
                }
            }
        }
    }
    for (let i = (h - 5) * w; i < h * w; i++) {
        if (radii[i] == 0.0) {
            radii[i] = crown < FARTHEST ? crown : FARTHEST;
        }
    }

    // Over the hollows, those around the ears most.
    const before: number[] = [];
    for (let i = 0; i < w * h; i++) {
        before.push(radii[i]);
    }
    for (let j = 1; j < h - 1; j++) {
        for (let i = 0; i < w; i++) {
            const at = j * w + i;
            if (before[at] == 0.0) {
                continue;
            }
            let radius = before[at];
            const azimuth = Math.abs(2.0 * Math.PI * ((i + 0.5) / w - 0.5));
            const rim = hypot((azimuth - 0.5 * Math.PI) / 0.43, ((j + 0.5) / h - 0.47) * 5.5);
            const spread: int = rim < 1.0 ? 3 : 1;
            const lowest: int = j > spread ? j - spread : 0;
            const highest: int = j + spread < h - 1 ? j + spread : h - 1;
            for (let y = lowest; y <= highest; y++) {
                const off: int = y > j ? y - j : j - y;
                for (let x = -spread; x <= spread; x++) {
                    const beside: int = x < 0 ? -x : x;
                    const reach = before[y * w + (i + w + x) % w] - UNIT * (beside > off ? beside : off);
                    radius = reach > radius ? reach : radius;
                }
            }
            const extra = rim < 1.0 ? 1.0 - rim * rim : 0.0;
            radius += 5.0 * UNIT * extra * extra;
            radii[at] = radius < FARTHEST ? radius : FARTHEST;
        }
    }
    return radii;
}
