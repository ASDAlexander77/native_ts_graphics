// Rotations as quaternions (x, y, z, w), and a skeleton's nodes: where they are in the character's space, and turning them
// there. A pose is TRANSFORM_FLOATS a node, relative to its parent; parents has each node's, -1 for none.

// Floats of a node's transform: translation, rotation (x, y, z, w), scale (CharacterRig's).
export const TRANSFORM_FLOATS = 10;

// a after b, of rotations (x, y, z, w).
export function after(a: number[], b: number[]): number[] {
    return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}

export function back(q: number[]): number[] {
    return [-q[0], -q[1], -q[2], q[3]];
}

export function rotate(q: number[], v: number[]): number[] {
    const x = 2.0 * (q[1] * v[2] - q[2] * v[1]);
    const y = 2.0 * (q[2] * v[0] - q[0] * v[2]);
    const z = 2.0 * (q[0] * v[1] - q[1] * v[0]);
    return [v[0] + q[3] * x + q[1] * z - q[2] * y, v[1] + q[3] * y + q[2] * x - q[0] * z, v[2] + q[3] * z + q[0] * y - q[1] * x];
}

export function lengthOf(v: number[]): number {
    return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
}

export function minus(a: number[], b: number[]): number[] {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

// The rotation about x, y and z by small angles.
export function turnBy(x: number, y: number, z: number): number[] {
    const angle = Math.sqrt(x * x + y * y + z * z);
    const s = angle > 1.0e-9 ? Math.sin(0.5 * angle) / angle : 0.5;
    return [s * x, s * y, s * z, Math.cos(0.5 * angle)];
}

// The shortest one that takes a direction to another.
export function turnTo(from: number[], to: number[]): number[] {
    const scale = 1.0 / (lengthOf(from) * lengthOf(to) + 1.0e-12);
    const x = scale * (from[1] * to[2] - from[2] * to[1]);
    const y = scale * (from[2] * to[0] - from[0] * to[2]);
    const z = scale * (from[0] * to[1] - from[1] * to[0]);
    const w = 1.0 + scale * (from[0] * to[0] + from[1] * to[1] + from[2] * to[2]);
    const length = Math.sqrt(x * x + y * y + z * z + w * w) + 1.0e-12;
    return [x / length, y / length, z / length, w / length];
}

// The rotation of a node (-1: none) to the character's space.
export function rotationOf(pose: f32[], parents: int[], node: int): number[] {
    let q: number[] = [0.0, 0.0, 0.0, 1.0];
    let n = node;
    while (n >= 0) {
        const at = n * TRANSFORM_FLOATS + 3;
        q = after([pose[at], pose[at + 1], pose[at + 2], pose[at + 3]], q);
        n = parents[n];
    }
    return q;
}

export function placeOf(pose: f32[], parents: int[], node: int): number[] {
    const own = node * TRANSFORM_FLOATS;
    let p: number[] = [pose[own], pose[own + 1], pose[own + 2]];
    let n = parents[node];
    while (n >= 0) {
        const at = n * TRANSFORM_FLOATS;
        p = rotate([pose[at + 3], pose[at + 4], pose[at + 5], pose[at + 6]],
            [p[0] * pose[at + 7], p[1] * pose[at + 8], p[2] * pose[at + 9]]);
        p = [p[0] + pose[at], p[1] + pose[at + 1], p[2] + pose[at + 2]];
        n = parents[n];
    }
    return p;
}

// The rotation whose x, y and z axes are these (square to each other, one long).
export function fromAxes(x: number[], y: number[], z: number[]): number[] {
    const w = 1.0 + x[0] + y[1] + z[2];
    let q: number[] = [y[2] - z[1], z[0] - x[2], x[1] - y[0], w];
    if (w < 1.0) {
        // By the largest of the others, for turns of about half a circle.
        if (x[0] >= y[1] && x[0] >= z[2]) {
            q = [1.0 + x[0] - y[1] - z[2], x[1] + y[0], z[0] + x[2], y[2] - z[1]];
        } else if (y[1] >= z[2]) {
            q = [x[1] + y[0], 1.0 - x[0] + y[1] - z[2], y[2] + z[1], z[0] - x[2]];
        } else {
            q = [z[0] + x[2], y[2] + z[1], 1.0 - x[0] - y[1] + z[2], x[1] - y[0]];
        }
    }
    const size = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return [q[0] / size, q[1] / size, q[2] / size, q[3] / size];
}

// The rotation about x, then y, then z, all of them fixed, by angles in degrees.
export function fromDegrees(x: number, y: number, z: number): number[] {
    const half = Math.PI / 360.0;
    const a: number[] = [Math.sin(x * half), 0.0, 0.0, Math.cos(x * half)];
    const b: number[] = [0.0, Math.sin(y * half), 0.0, Math.cos(y * half)];
    const c: number[] = [0.0, 0.0, Math.sin(z * half), Math.cos(z * half)];
    return after(c, after(b, a));
}

export function cross(a: number[], b: number[]): number[] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalized(v: number[]): number[] {
    const size = lengthOf(v) + 1.0e-12;
    return [v[0] / size, v[1] / size, v[2] / size];
}

// Gives a node a rotation to the character's space.
export function setRotation(pose: f32[], parents: int[], node: int, rotation: number[]) {
    const q = after(back(rotationOf(pose, parents, parents[node])), rotation);
    const length = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    for (let i = 0; i < 4; i++) {
        pose[node * TRANSFORM_FLOATS + 3 + i] = q[i] / length;
    }
}

// Turns a node, and what hangs on it, about the character's axes.
export function turn(pose: f32[], parents: int[], node: int, by: number[]) {
    if (node >= 0) {
        setRotation(pose, parents, node, after(by, rotationOf(pose, parents, node)));
    }
}

// Points a bone, from its node to the next one's, in a direction.
export function aim(pose: f32[], parents: int[], node: int, next: int, direction: number[]) {
    turn(pose, parents, node, turnTo(minus(placeOf(pose, parents, next), placeOf(pose, parents, node)), direction));
}
