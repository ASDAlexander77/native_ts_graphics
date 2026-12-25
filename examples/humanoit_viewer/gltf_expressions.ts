// A character's expressions: its morph targets, by name across its meshes, the clips' weights of them over time, and what they
// add to the vertices.
//
// Imported with `import { Expressions, ExpressionTrack } from "./gltf_expressions";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

// Exporters write what doesn't move as well: a micrometer isn't seen.
const SMALLEST_MOVE = <f32>1e-6;
const SMALLEST_TURN = <f32>1e-3;

// A mesh's weights over time, a value for each of its expressions a key.
@final
export class ExpressionTrack {
    // interpolation: 0 linear, 1 step, 2 cubic spline (a key: in tangents, values, out tangents).
    @keeps("expressions", "times", "values")
    constructor(private expressions: int[], private interpolation: int, private times: f32[], private values: f32[]) {}

    // Overwrites the weights of its expressions by the time's.
    sample(time: f32, weights: Ref<f32>) {
        const times = this.times;
        const values = this.values;
        const count = this.expressions.length;
        // The first key after the time.
        let next = 0;
        let end = times.length;
        while (next < end) {
            const middle = (next + end) >> 1;
            if (time < times[middle]) {
                end = middle;
            } else {
                next = middle + 1;
            }
        }
        const a = next > 0 ? next - 1 : 0;
        const b = next < times.length ? next : times.length - 1;
        const span = times[b] - times[a];
        let t = <f32>0.0;
        if (span > <f32>0.0 && this.interpolation != 1) {
            t = <f32>((time - times[a]) / span);
            t = t < <f32>0.0 ? <f32>0.0 : t > <f32>1.0 ? <f32>1.0 : t;
        }
        const one = <f32>1.0;
        const two = <f32>2.0;
        const three = <f32>3.0;
        const t2 = t * t;
        const t3 = t2 * t;
        for (let i = 0; i < count; i++) {
            let value = <f32>0.0;
            if (this.interpolation == 2) {
                const from = a * count * 3 + i;
                const to = b * count * 3 + i;
                value = (two * t3 - three * t2 + one) * values[from + count] + (t3 - two * t2 + t) * span * values[from + count * 2]
                    + (three * t2 - two * t3) * values[to + count] + (t3 - t2) * span * values[to];
            } else {
                value = values[a * count + i] * (one - t) + values[b * count + i] * t;
            }
            Deref(weights[this.expressions[i]]) = value;
        }
    }
}

@final
export class Expressions {
    readonly names: string[] = [];
    // The file's weights.
    readonly weights: f32[] = [];
    // What each adds, only to the vertices it moves: 6 floats a vertex, position and normal.
    private vertices: int[][] = [];
    private deltas: f32[][] = [];
    // What the blend adds to every vertex, 6 floats each, and the weights that made it.
    private morphs: f32[] = [];
    private blended: f32[] = [];
    // The vertices any expression moves are among these.
    private firstMoved: int = 0;
    private endMoved: int = 0;

    // The expression of a name, a new one if there's none yet.
    find(name: string): int {
        for (let i = 0; i < this.names.length; i++) {
            if (this.names[i] == name) {
                return i;
            }
        }
        this.names.push(name + "");
        this.weights.push(<f32>0.0);
        this.blended.push(<f32>0.0);
        this.vertices.push([]);
        this.deltas.push([]);
        return this.names.length - 1;
    }

    // What an expression adds to count vertices from first on: their positions and normals, 3 floats each, or empty.
    addDeltas(expression: int, first: int, count: int, positions: f32[], normals: f32[]) {
        const vertices = this.vertices[expression];
        const deltas = this.deltas[expression];
        const none = <f32>0.0;
        const hasPositions = positions.length > 0;
        const hasNormals = normals.length > 0;
        let least = this.endMoved == 0 ? first + count : this.firstMoved;
        let end = this.endMoved;
        for (let i = 0; i < count; i++) {
            const x = hasPositions ? positions[i * 3] : none;
            const y = hasPositions ? positions[i * 3 + 1] : none;
            const z = hasPositions ? positions[i * 3 + 2] : none;
            const nx = hasNormals ? normals[i * 3] : none;
            const ny = hasNormals ? normals[i * 3 + 1] : none;
            const nz = hasNormals ? normals[i * 3 + 2] : none;
            if (!(x > SMALLEST_MOVE || x < -SMALLEST_MOVE || y > SMALLEST_MOVE || y < -SMALLEST_MOVE || z > SMALLEST_MOVE || z < -SMALLEST_MOVE
                || nx > SMALLEST_TURN || nx < -SMALLEST_TURN || ny > SMALLEST_TURN || ny < -SMALLEST_TURN || nz > SMALLEST_TURN || nz < -SMALLEST_TURN)) {
                continue;
            }
            const vertex = first + i;
            vertices.push(vertex);
            deltas.push(x);
            deltas.push(y);
            deltas.push(z);
            deltas.push(nx);
            deltas.push(ny);
            deltas.push(nz);
            least = vertex < least ? vertex : least;
            end = vertex >= end ? vertex + 1 : end;
        }
        if (end > 0) {
            this.firstMoved = least;
            this.endMoved = end;
        }
    }

    // Room for what's added to as many vertices.
    grow(vertexCount: int) {
        const from = this.morphs.length;
        this.morphs.length = vertexCount * 6;
        for (let i = from; i < vertexCount * 6; i++) {
            this.morphs[i] = <f32>0.0;
        }
    }

    // Blends by the weights; false if they are the last blend's (at first all 0).
    blend(weights: Ref<f32>): boolean {
        const blended = this.blended;
        let same = true;
        for (let e = 0; e < blended.length; e++) {
            same = same && blended[e] == Deref(weights[e]);
        }
        if (same) {
            return false;
        }
        const morphs = this.morphs;
        for (let i = this.firstMoved * 6; i < this.endMoved * 6; i++) {
            morphs[i] = <f32>0.0;
        }
        for (let e = 0; e < blended.length; e++) {
            const weight = Deref(weights[e]);
            blended[e] = weight;
            if (weight != <f32>0.0) {
                this.add(e, weight);
            }
        }
        return true;
    }

    private add(expression: int, weight: f32) {
        const count = this.vertices[expression].length;
        if (count == 0) {
            return;
        }
        const vertices = Ref(this.vertices[expression][0]);
        const deltas = Ref(this.deltas[expression][0]);
        const morphs = Ref(this.morphs[0]);
        for (let i = 0; i < count; i++) {
            const to = Deref(vertices[i]) * 6;
            const from = i * 6;
            const x = Deref(morphs[to]) + Deref(deltas[from]) * weight;
            const y = Deref(morphs[to + 1]) + Deref(deltas[from + 1]) * weight;
            const z = Deref(morphs[to + 2]) + Deref(deltas[from + 2]) * weight;
            const nx = Deref(morphs[to + 3]) + Deref(deltas[from + 3]) * weight;
            const ny = Deref(morphs[to + 4]) + Deref(deltas[from + 4]) * weight;
            const nz = Deref(morphs[to + 5]) + Deref(deltas[from + 5]) * weight;
            Deref(morphs[to]) = x;
            Deref(morphs[to + 1]) = y;
            Deref(morphs[to + 2]) = z;
            Deref(morphs[to + 3]) = nx;
            Deref(morphs[to + 4]) = ny;
            Deref(morphs[to + 5]) = nz;
        }
    }

    // 2 ints into dst: the first vertex any expression moves, and how many there are from it to the last.
    copyRange(dst: Ref<int>) {
        Deref(dst[0]) = this.firstMoved;
        Deref(dst[1]) = this.endMoved - this.firstMoved;
    }

    deltaCount(expression: int): int {
        return this.vertices[expression].length;
    }

    copyDeltas(expression: int, vertices: Ref<int>, deltas: Ref<f32>) {
        const from = this.vertices[expression];
        const added = this.deltas[expression];
        for (let i = 0; i < from.length; i++) {
            Deref(vertices[i]) = from[i];
        }
        for (let i = 0; i < added.length; i++) {
            Deref(deltas[i]) = added[i];
        }
    }

    // What the blend adds to the vertices from one on.
    morphsFrom(vertex: int): Opaque {
        return <Opaque>Ref(this.morphs[vertex * 6]);
    }

    copyMorph(vertex: int, dst: Ref<f32>) {
        for (let k = 0; k < 6; k++) {
            Deref(dst[k]) = this.morphs[vertex * 6 + k];
        }
    }
}
