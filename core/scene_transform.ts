// A scene graph node's transform as Donut's math makes it (donut/core/math's daffine3 and dquat), in doubles, step for step: the
// nodes' transforms round to the same floats as Donut's.
//
// Imported with `import { NodePose, compose } from "./scene_transform";` and listed in the example's sources.

// A transform for row vectors: its 3 x 3 matrix by rows, then its translation: 12 numbers.
export function identityTransform(): number[] {
    return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
}

// a, then b.
export function compose(a: number[], b: number[]): number[] {
    const result: number[] = [];
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            result.push(0.0 + a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
        }
    }
    for (let j = 0; j < 3; j++) {
        result.push(a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j]);
    }
    return result;
}

function swapRows(m: number[], a: int, b: int) {
    for (let k = 0; k < 3; k++) {
        const value = m[a * 3 + k];
        m[a * 3 + k] = m[b * 3 + k];
        m[b * 3 + k] = value;
    }
}

// The inverse (by Gaussian elimination); all NaN if there's none.
export function invert(transform: number[]): number[] {
    const epsilon = <number>(<f32>1e-6);
    const a: number[] = [];
    for (let i = 0; i < 9; i++) {
        a.push(transform[i]);
    }
    const b: number[] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    for (let j = 0; j < 3; j++) {
        let pivot: int = j;
        for (let i = j + 1; i < 3; i++) {
            if (Math.abs(a[i * 3 + j]) > Math.abs(a[pivot * 3 + j])) {
                pivot = i;
            }
        }
        if (Math.abs(a[pivot * 3 + j]) < epsilon) {
            const none: number[] = [];
            for (let i = 0; i < 12; i++) {
                none.push(NaN);
            }
            return none;
        }
        if (pivot != j) {
            swapRows(a, j, pivot);
            swapRows(b, j, pivot);
        }
        if (a[j * 3 + j] != 1.0) {
            const scale = a[j * 3 + j];
            for (let k = 0; k < 3; k++) {
                a[j * 3 + k] /= scale;
                b[j * 3 + k] /= scale;
            }
        }
        for (let i = 0; i < 3; i++) {
            if (i != j && Math.abs(a[i * 3 + j]) > epsilon) {
                const scale = -a[i * 3 + j];
                for (let k = 0; k < 3; k++) {
                    a[i * 3 + k] += a[j * 3 + k] * scale;
                    b[i * 3 + k] += b[j * 3 + k] * scale;
                }
            }
        }
    }
    for (let j = 0; j < 3; j++) {
        b.push(-transform[9] * b[j] + -transform[10] * b[3 + j] + -transform[11] * b[6 + j]);
    }
    return b;
}

function sign(size: number, of: number): number {
    return of < 0.0 || (of == 0.0 && 1.0 / of < 0.0) ? -size : size;
}

// A node's translation, rotation (a quaternion: x, y, z, w) and scale.
@final
export class NodePose {
    translation: number[] = [0.0, 0.0, 0.0];
    rotation: number[] = [0.0, 0.0, 0.0, 1.0];
    scale: number[] = [1.0, 1.0, 1.0];

    // Of a glTF node's matrix (16 floats).
    setMatrix(m: f32[]) {
        this.setTransform([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10], m[12], m[13], m[14]]);
    }

    // Of a transform (12 numbers).
    setTransform(m: number[]) {
        // Its columns' lengths, as Donut's decomposeAffine takes them; a mirrored one's x negated.
        const columns: number[] = [];
        for (let c = 0; c < 3; c++) {
            const x = m[c];
            const y = m[3 + c];
            const z = m[6 + c];
            const length = Math.sqrt(x * x + y * y + z * z);
            this.scale[c] = length;
            columns.push(length > 0.0 ? x / length : x);
            columns.push(length > 0.0 ? y / length : y);
            columns.push(length > 0.0 ? z / length : z);
            this.translation[c] = m[9 + c];
        }
        const nx = columns[1] * columns[5] - columns[2] * columns[4];
        const ny = columns[2] * columns[3] - columns[0] * columns[5];
        const nz = columns[0] * columns[4] - columns[1] * columns[3];
        if (nx * columns[6] + ny * columns[7] + nz * columns[8] < 0.0) {
            this.scale[0] = -this.scale[0];
            for (let k = 0; k < 3; k++) {
                columns[k] = -columns[k];
            }
        }
        const xx = columns[0];
        const yy = columns[4];
        const zz = columns[8];
        const x = halfRoot(1.0 + xx - yy - zz);
        const y = halfRoot(1.0 - xx + yy - zz);
        const z = halfRoot(1.0 - xx - yy + zz);
        this.rotation[0] = sign(x, columns[7] - columns[5]);
        this.rotation[1] = sign(y, columns[2] - columns[6]);
        this.rotation[2] = sign(z, columns[3] - columns[1]);
        this.rotation[3] = halfRoot(1.0 + xx + yy + zz);
    }

    // Of angles about x, then y, then z, in radians.
    setEuler(angles: number[]) {
        const sx = Math.sin(0.5 * angles[0]);
        const cx = Math.cos(0.5 * angles[0]);
        const sy = Math.sin(0.5 * angles[1]);
        const cy = Math.cos(0.5 * angles[1]);
        const sz = Math.sin(0.5 * angles[2]);
        const cz = Math.cos(0.5 * angles[2]);
        this.rotation = multiplyQuaternions(multiplyQuaternions([0.0, 0.0, sz, cz], [0.0, sy, 0.0, cy]), [sx, 0.0, 0.0, cx]);
    }

    copyFrom(other: NodePose) {
        for (let k = 0; k < 3; k++) {
            this.translation[k] = other.translation[k];
            this.scale[k] = other.scale[k];
        }
        for (let k = 0; k < 4; k++) {
            this.rotation[k] = other.rotation[k];
        }
    }

    // The scale, then the rotation, then the translation.
    transform(): number[] {
        const x = this.rotation[0];
        const y = this.rotation[1];
        const z = this.rotation[2];
        const w = this.rotation[3];
        const scaling = [this.scale[0], 0.0, 0.0, 0.0, this.scale[1], 0.0, 0.0, 0.0, this.scale[2], 0.0, 0.0, 0.0];
        const turning = [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w),
            2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w),
            2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y), 0.0, 0.0, 0.0];
        const moving = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, this.translation[0], this.translation[1], this.translation[2]];
        return compose(compose(scaling, turning), moving);
    }
}

function halfRoot(x: number): number {
    return Math.sqrt(x > 0.0 ? x : 0.0) * 0.5;
}

// (x, y, z, w each.)
function multiplyQuaternions(a: number[], b: number[]): number[] {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] + a[1] * b[3] + a[2] * b[0] - a[0] * b[2],
        a[3] * b[2] + a[2] * b[3] + a[0] * b[1] - a[1] * b[0],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ];
}
