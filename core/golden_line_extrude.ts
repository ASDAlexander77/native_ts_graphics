// Geometry algorithms from three.js r187 (MIT License, Copyright 2010-2026 three.js authors), ported for
// The Golden Line's train (golden-line's src/train/geo.js builds its parts with them):
//   - extras/lib/earcut.js (mapbox/earcut 3.0.2, ISC License, Copyright (c) 2024 Mapbox) and
//     extras/ShapeUtils.js triangulateShape,
//   - extras/curves/CatmullRomCurve3.js (centripetal) with extras/core/Curve.js's arc-length tables,
//     getPointAt / getTangentAt and computeFrenetFrames,
//   - geometries/TubeGeometry.js and geometries/ExtrudeGeometry.js (shapes built from points, holes,
//     bevels, WorldUVGenerator, computeVertexNormals of the non-indexed result).
// The ports keep three's operation order, so they reproduce its triangles and (after the float32 rounding
// three's Float32BufferAttributes apply, done here too) its vertex data.
//
// Imported with `import { ... } from "../core/golden_line_extrude";` (from examples/).

// --- Small helpers (tslang's Math.max/min mishandle some inputs, so use plain comparisons) -------------

function extrMin(a: number, b: number): number {
    return a < b ? a : b;
}

function extrMax(a: number, b: number): number {
    return a > b ? a : b;
}

function extrClamp(v: number, lo: number, hi: number): number {
    // MathUtils.clamp: Math.max(min, Math.min(max, value))
    return extrMax(lo, extrMin(hi, v));
}

function extrF32(v: number): number {
    const f: f32 = v;
    const back: number = f;
    return back;
}

// --- Geometry container -----------------------------------------------------------------------------

export class RawGeometry {
    p: number[] = [];   // positions, xyz
    n: number[] = [];   // normals, xyz
    t: number[] = [];   // uvs
    i: number[] = [];   // index (empty = non-indexed)
}

// --- earcut (three's extras/lib/earcut.js, mapbox/earcut 3.0.2) -------------------------------------
//
// The nodes of earcut's circular doubly linked lists live in a pool, as a struct of arrays: a node is an
// index into it, and its links (prev, next, prevZ, nextZ) are indices, -1 for null. Every step and every
// floating-point operation is earcut's, in its order, so the triangles are the same; -mm=own needs no
// object cycles this way.

class EarPool {
    i: int[] = [];          // vertex index in the input
    x: number[] = [];
    y: number[] = [];
    prev: int[] = [];       // previous / next node in the polygon ring
    next: int[] = [];
    z: int[] = [];          // z-order curve value
    prevZ: int[] = [];      // previous / next node in z-order (-1: none)
    nextZ: int[] = [];
    steiner: int[] = [];    // 1: a Steiner point
}

// new Node(i, x, y): a ring of one, z 0, no z links, not a Steiner point
function earNewNode(P: EarPool, i: int, x: number, y: number): int {
    const n: int = P.i.length;
    P.i.push(i);
    P.x.push(x);
    P.y.push(y);
    P.prev.push(n);
    P.next.push(n);
    P.z.push(0);
    P.prevZ.push(-1);
    P.nextZ.push(-1);
    P.steiner.push(0);
    return n;
}

function earSignedArea(data: number[], start: int, end: int): number {
    let sum: number = 0.0;
    let j: int = end - 2;
    for (let i: int = start; i < end; i += 2) {
        sum += (data[j] - data[i]) * (data[i + 1] + data[j + 1]);
        j = i;
    }
    return sum;
}

function earInsertNode(P: EarPool, i: int, x: number, y: number, last: int): int {
    const p = earNewNode(P, i, x, y);
    if (last != -1) {
        P.next[p] = P.next[last];
        P.prev[p] = last;
        P.prev[P.next[last]] = p;
        P.next[last] = p;
    }
    return p;
}

function earRemoveNode(P: EarPool, p: int) {
    P.prev[P.next[p]] = P.prev[p];
    P.next[P.prev[p]] = P.next[p];
    const pz: int = P.prevZ[p];
    if (pz != -1) {
        P.nextZ[pz] = P.nextZ[p];
    }
    const nz: int = P.nextZ[p];
    if (nz != -1) {
        P.prevZ[nz] = P.prevZ[p];
    }
}

function earEquals(P: EarPool, p1: int, p2: int): boolean {
    return P.x[p1] == P.x[p2] && P.y[p1] == P.y[p2];
}

function earArea(P: EarPool, p: int, q: int, r: int): number {
    return (P.y[q] - P.y[p]) * (P.x[r] - P.x[q]) - (P.x[q] - P.x[p]) * (P.y[r] - P.y[q]);
}

// create a circular doubly linked list from polygon points in the specified winding order
function earLinkedList(P: EarPool, data: number[], start: int, end: int, clockwise: boolean): int {
    let last: int = -1;
    if (clockwise == (earSignedArea(data, start, end) > 0.0)) {
        for (let i: int = start; i < end; i += 2) {
            last = earInsertNode(P, i / 2, data[i], data[i + 1], last);
        }
    } else {
        for (let i: int = end - 2; i >= start; i -= 2) {
            last = earInsertNode(P, i / 2, data[i], data[i + 1], last);
        }
    }
    if (last != -1) {
        if (earEquals(P, last, P.next[last])) {
            earRemoveNode(P, last);
            last = P.next[last];
        }
    }
    return last;
}

// eliminate colinear or duplicate points
function earFilterPoints(P: EarPool, start: int, endIn: int): int {
    let end: int = endIn;
    let p: int = start;
    let again = false;
    do {
        again = false;
        if (P.steiner[p] == 0 && (earEquals(P, p, P.next[p]) || earArea(P, P.prev[p], p, P.next[p]) == 0.0)) {
            earRemoveNode(P, p);
            p = P.prev[p];
            end = p;
            if (p == P.next[p]) {
                break;
            }
            again = true;
        } else {
            p = P.next[p];
        }
    } while (again || p != end);
    return end;
}

function earPointInTriangle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, px: number, py: number): boolean {
    return (cx - px) * (ay - py) >= (ax - px) * (cy - py) &&
        (ax - px) * (by - py) >= (bx - px) * (ay - py) &&
        (bx - px) * (cy - py) >= (cx - px) * (by - py);
}

function earPointInTriangleExceptFirst(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, px: number, py: number): boolean {
    return !(ax == px && ay == py) && earPointInTriangle(ax, ay, bx, by, cx, cy, px, py);
}

// z-order of a point given coords and inverse of the longer side of data bbox
function earZOrder(xIn: number, yIn: number, minX: number, minY: number, invSize: number): int {
    let x: int = (xIn - minX) * invSize;
    let y: int = (yIn - minY) * invSize;
    x = (x | (x << 8)) & 0x00FF00FF;
    x = (x | (x << 4)) & 0x0F0F0F0F;
    x = (x | (x << 2)) & 0x33333333;
    x = (x | (x << 1)) & 0x55555555;
    y = (y | (y << 8)) & 0x00FF00FF;
    y = (y | (y << 4)) & 0x0F0F0F0F;
    y = (y | (y << 2)) & 0x33333333;
    y = (y | (y << 1)) & 0x55555555;
    return x | (y << 1);
}

// check whether a polygon node forms a valid ear with adjacent nodes
function earIsEar(P: EarPool, ear: int): boolean {
    const a: int = P.prev[ear];
    const b: int = ear;
    const c: int = P.next[ear];
    if (earArea(P, a, b, c) >= 0.0) {
        return false;
    }
    const ax = P.x[a];
    const bx = P.x[b];
    const cx = P.x[c];
    const ay = P.y[a];
    const by = P.y[b];
    const cy = P.y[c];
    const x0 = extrMin(ax, extrMin(bx, cx));
    const y0 = extrMin(ay, extrMin(by, cy));
    const x1 = extrMax(ax, extrMax(bx, cx));
    const y1 = extrMax(ay, extrMax(by, cy));
    let p: int = P.next[c];
    while (p != a) {
        if (P.x[p] >= x0 && P.x[p] <= x1 && P.y[p] >= y0 && P.y[p] <= y1 &&
            earPointInTriangleExceptFirst(ax, ay, bx, by, cx, cy, P.x[p], P.y[p]) &&
            earArea(P, P.prev[p], p, P.next[p]) >= 0.0) {
            return false;
        }
        p = P.next[p];
    }
    return true;
}

function earHashedHit(P: EarPool, p: int, a: int, c: int, ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
    x0: number, y0: number, x1: number, y1: number): boolean {
    return P.x[p] >= x0 && P.x[p] <= x1 && P.y[p] >= y0 && P.y[p] <= y1 && p != a && p != c &&
        earPointInTriangleExceptFirst(ax, ay, bx, by, cx, cy, P.x[p], P.y[p]) && earArea(P, P.prev[p], p, P.next[p]) >= 0.0;
}

function earIsEarHashed(P: EarPool, ear: int, minX: number, minY: number, invSize: number): boolean {
    const a: int = P.prev[ear];
    const b: int = ear;
    const c: int = P.next[ear];
    if (earArea(P, a, b, c) >= 0.0) {
        return false;
    }
    const ax = P.x[a];
    const bx = P.x[b];
    const cx = P.x[c];
    const ay = P.y[a];
    const by = P.y[b];
    const cy = P.y[c];
    const x0 = extrMin(ax, extrMin(bx, cx));
    const y0 = extrMin(ay, extrMin(by, cy));
    const x1 = extrMax(ax, extrMax(bx, cx));
    const y1 = extrMax(ay, extrMax(by, cy));
    const minZ = earZOrder(x0, y0, minX, minY, invSize);
    const maxZ = earZOrder(x1, y1, minX, minY, invSize);
    let p: int = P.prevZ[ear];
    let n: int = P.nextZ[ear];
    // look for points inside the triangle in both directions
    while (p != -1 && n != -1) {
        if (!(P.z[p] >= minZ && P.z[n] <= maxZ)) {
            break;
        }
        if (earHashedHit(P, p, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        p = P.prevZ[p];
        if (earHashedHit(P, n, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        n = P.nextZ[n];
    }
    // look for remaining points in decreasing z-order
    while (p != -1) {
        if (!(P.z[p] >= minZ)) {
            break;
        }
        if (earHashedHit(P, p, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        p = P.prevZ[p];
    }
    // look for remaining points in increasing z-order
    while (n != -1) {
        if (!(P.z[n] <= maxZ)) {
            break;
        }
        if (earHashedHit(P, n, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        n = P.nextZ[n];
    }
    return true;
}

function earSign(num: number): int {
    return num > 0.0 ? 1 : num < 0.0 ? -1 : 0;
}

// for collinear points p, q, r, check if point q lies on segment pr
function earOnSegment(P: EarPool, p: int, q: int, r: int): boolean {
    return P.x[q] <= extrMax(P.x[p], P.x[r]) && P.x[q] >= extrMin(P.x[p], P.x[r]) &&
        P.y[q] <= extrMax(P.y[p], P.y[r]) && P.y[q] >= extrMin(P.y[p], P.y[r]);
}

// check if two segments intersect
function earIntersects(P: EarPool, p1: int, q1: int, p2: int, q2: int): boolean {
    const o1 = earSign(earArea(P, p1, q1, p2));
    const o2 = earSign(earArea(P, p1, q1, q2));
    const o3 = earSign(earArea(P, p2, q2, p1));
    const o4 = earSign(earArea(P, p2, q2, q1));
    if (o1 != o2 && o3 != o4) {
        return true;
    }
    if (o1 == 0 && earOnSegment(P, p1, p2, q1)) {
        return true;
    }
    if (o2 == 0 && earOnSegment(P, p1, q2, q1)) {
        return true;
    }
    if (o3 == 0 && earOnSegment(P, p2, p1, q2)) {
        return true;
    }
    if (o4 == 0 && earOnSegment(P, p2, q1, q2)) {
        return true;
    }
    return false;
}

// check if a polygon diagonal intersects any polygon segments
function earIntersectsPolygon(P: EarPool, a: int, b: int): boolean {
    let p: int = a;
    do {
        const pn: int = P.next[p];
        if (P.i[p] != P.i[a] && P.i[pn] != P.i[a] && P.i[p] != P.i[b] && P.i[pn] != P.i[b] && earIntersects(P, p, pn, a, b)) {
            return true;
        }
        p = pn;
    } while (p != a);
    return false;
}

// check if a polygon diagonal is locally inside the polygon
function earLocallyInside(P: EarPool, a: int, b: int): boolean {
    return earArea(P, P.prev[a], a, P.next[a]) < 0.0 ?
        earArea(P, a, b, P.next[a]) >= 0.0 && earArea(P, a, P.prev[a], b) >= 0.0 :
        earArea(P, a, b, P.prev[a]) < 0.0 || earArea(P, a, P.next[a], b) < 0.0;
}

// check if the middle point of a polygon diagonal is inside the polygon
function earMiddleInside(P: EarPool, a: int, b: int): boolean {
    let p: int = a;
    let inside = false;
    const px = (P.x[a] + P.x[b]) / 2.0;
    const py = (P.y[a] + P.y[b]) / 2.0;
    do {
        const pn: int = P.next[p];
        if (((P.y[p] > py) != (P.y[pn] > py)) && P.y[pn] != P.y[p] &&
            (px < (P.x[pn] - P.x[p]) * (py - P.y[p]) / (P.y[pn] - P.y[p]) + P.x[p])) {
            inside = !inside;
        }
        p = pn;
    } while (p != a);
    return inside;
}

function earTruthy(v: number): boolean {
    return v != 0.0 && v == v;
}

// check if a diagonal between two polygon nodes is valid (lies in polygon interior)
function earIsValidDiagonal(P: EarPool, a: int, b: int): boolean {
    if (!(P.i[P.next[a]] != P.i[b] && P.i[P.prev[a]] != P.i[b] && !earIntersectsPolygon(P, a, b))) {
        return false;
    }
    if (earLocallyInside(P, a, b) && earLocallyInside(P, b, a) && earMiddleInside(P, a, b) &&
        (earTruthy(earArea(P, P.prev[a], a, P.prev[b])) || earTruthy(earArea(P, a, P.prev[b], b)))) {
        return true;
    }
    return earEquals(P, a, b) && earArea(P, P.prev[a], a, P.next[a]) > 0.0 && earArea(P, P.prev[b], b, P.next[b]) > 0.0;
}

// link two polygon vertices with a bridge; splits a ring in two or merges a hole into the outer ring
function earSplitPolygon(P: EarPool, a: int, b: int): int {
    const a2 = earNewNode(P, P.i[a], P.x[a], P.y[a]);
    const b2 = earNewNode(P, P.i[b], P.x[b], P.y[b]);
    const an: int = P.next[a];
    const bp: int = P.prev[b];
    P.next[a] = b;
    P.prev[b] = a;
    P.next[a2] = an;
    P.prev[an] = a2;
    P.next[b2] = a2;
    P.prev[a2] = b2;
    P.next[bp] = b2;
    P.prev[b2] = bp;
    return b2;
}

// go through all polygon nodes and cure small local self-intersections
function earCureLocalIntersections(P: EarPool, startIn: int, triangles: int[]): int {
    let start: int = startIn;
    let p: int = start;
    do {
        const a: int = P.prev[p];
        const b: int = P.next[P.next[p]];
        if (!earEquals(P, a, b) && earIntersects(P, a, p, P.next[p], b) && earLocallyInside(P, a, b) && earLocallyInside(P, b, a)) {
            triangles.push(P.i[a]);
            triangles.push(P.i[p]);
            triangles.push(P.i[b]);
            earRemoveNode(P, p);
            earRemoveNode(P, P.next[p]);
            p = b;
            start = b;
        }
        p = P.next[p];
    } while (p != start);
    return earFilterPoints(P, p, p);
}

// try splitting polygon into two and triangulate them independently
function earSplitEarcut(P: EarPool, start: int, triangles: int[], minX: number, minY: number, invSize: number) {
    let a: int = start;
    do {
        let b: int = P.next[P.next[a]];
        while (b != P.prev[a]) {
            if (P.i[a] != P.i[b] && earIsValidDiagonal(P, a, b)) {
                let c: int = earSplitPolygon(P, a, b);
                a = earFilterPoints(P, a, P.next[a]);
                c = earFilterPoints(P, c, P.next[c]);
                earcutLinked(P, a, triangles, minX, minY, invSize, 0);
                earcutLinked(P, c, triangles, minX, minY, invSize, 0);
                return;
            }
            b = P.next[b];
        }
        a = P.next[a];
    } while (a != start);
}

// Simon Tatham's linked list merge sort algorithm
function earSortLinked(P: EarPool, listIn: int) {
    let list: int = listIn;
    let numMerges: int = 0;
    let inSize: int = 1;
    do {
        let p: int = list;
        list = -1;
        let tail: int = -1;
        numMerges = 0;
        while (p != -1) {
            numMerges++;
            let q: int = p;
            let pSize: int = 0;
            for (let i: int = 0; i < inSize; i++) {
                pSize++;
                q = P.nextZ[q];
                if (q == -1) {
                    break;
                }
            }
            let qSize: int = inSize;
            while (pSize > 0 || (qSize > 0 && q != -1)) {
                let e: int = p;
                let takeP = false;
                if (pSize != 0) {
                    if (qSize == 0 || q == -1) {
                        takeP = true;
                    } else if (P.z[p] <= P.z[q]) {
                        takeP = true;
                    }
                }
                if (takeP) {
                    e = p;
                    p = P.nextZ[p];
                    pSize--;
                } else {
                    e = q;
                    q = P.nextZ[q];
                    qSize--;
                }
                if (tail != -1) {
                    P.nextZ[tail] = e;
                } else {
                    list = e;
                }
                P.prevZ[e] = tail;
                tail = e;
            }
            p = q;
        }
        P.nextZ[tail] = -1;
        inSize *= 2;
    } while (numMerges > 1);
}

// interlink polygon nodes in z-order
function earIndexCurve(P: EarPool, start: int, minX: number, minY: number, invSize: number) {
    let p: int = start;
    do {
        if (P.z[p] == 0) {
            P.z[p] = earZOrder(P.x[p], P.y[p], minX, minY, invSize);
        }
        P.prevZ[p] = P.prev[p];
        P.nextZ[p] = P.next[p];
        p = P.next[p];
    } while (p != start);
    P.nextZ[P.prevZ[p]] = -1;
    P.prevZ[p] = -1;
    earSortLinked(P, p);
}

// main ear slicing loop which triangulates a polygon (given as a linked list)
function earcutLinked(P: EarPool, earIn: int, triangles: int[], minX: number, minY: number, invSize: number, pass: int) {
    if (earIn == -1) {
        return;
    }
    let ear: int = earIn;
    if (pass == 0 && invSize != 0.0) {
        earIndexCurve(P, ear, minX, minY, invSize);
    }
    let stop: int = ear;
    while (P.prev[ear] != P.next[ear]) {
        const prev: int = P.prev[ear];
        const next: int = P.next[ear];
        const isEar = invSize != 0.0 ? earIsEarHashed(P, ear, minX, minY, invSize) : earIsEar(P, ear);
        if (isEar) {
            triangles.push(P.i[prev]);
            triangles.push(P.i[ear]);
            triangles.push(P.i[next]);
            earRemoveNode(P, ear);
            ear = P.next[next];
            stop = P.next[next];
            continue;
        }
        ear = next;
        if (ear == stop) {
            if (pass == 0) {
                earcutLinked(P, earFilterPoints(P, ear, ear), triangles, minX, minY, invSize, 1);
            } else if (pass == 1) {
                const cured = earCureLocalIntersections(P, earFilterPoints(P, ear, ear), triangles);
                earcutLinked(P, cured, triangles, minX, minY, invSize, 2);
            } else if (pass == 2) {
                earSplitEarcut(P, ear, triangles, minX, minY, invSize);
            }
            break;
        }
    }
}

// find the leftmost node of a polygon ring
function earGetLeftmost(P: EarPool, start: int): int {
    let p: int = start;
    let leftmost: int = start;
    do {
        if (P.x[p] < P.x[leftmost] || (P.x[p] == P.x[leftmost] && P.y[p] < P.y[leftmost])) {
            leftmost = p;
        }
        p = P.next[p];
    } while (p != start);
    return leftmost;
}

function earCompareXYSlope(P: EarPool, a: int, b: int): number {
    let result = P.x[a] - P.x[b];
    if (result == 0.0) {
        result = P.y[a] - P.y[b];
        if (result == 0.0) {
            const an: int = P.next[a];
            const bn: int = P.next[b];
            const aSlope = (P.y[an] - P.y[a]) / (P.x[an] - P.x[a]);
            const bSlope = (P.y[bn] - P.y[b]) / (P.x[bn] - P.x[b]);
            result = aSlope - bSlope;
        }
    }
    return result;
}

// whether sector in vertex m contains sector in vertex p in the same coordinates
function earSectorContainsSector(P: EarPool, m: int, p: int): boolean {
    return earArea(P, P.prev[m], m, P.prev[p]) < 0.0 && earArea(P, P.next[p], m, P.next[m]) < 0.0;
}

// David Eberly's algorithm for finding a bridge between hole and outer polygon
function earFindHoleBridge(P: EarPool, hole: int, outerNode: int): int {
    let p: int = outerNode;
    const hx = P.x[hole];
    const hy = P.y[hole];
    let qx: number = -Infinity;
    let m: int = -1;
    if (earEquals(P, hole, p)) {
        return p;
    }
    do {
        const pn: int = P.next[p];
        if (earEquals(P, hole, pn)) {
            return pn;
        } else if (hy <= P.y[p] && hy >= P.y[pn] && P.y[pn] != P.y[p]) {
            const x = P.x[p] + (hy - P.y[p]) * (P.x[pn] - P.x[p]) / (P.y[pn] - P.y[p]);
            if (x <= hx && x > qx) {
                qx = x;
                m = P.x[p] < P.x[pn] ? p : pn;
                if (x == hx) {
                    return m;
                }
            }
        }
        p = pn;
    } while (p != outerNode);
    if (m == -1) {
        return -1;
    }
    let mm: int = m;
    const stop: int = mm;
    const mx = P.x[mm];
    const my = P.y[mm];
    let tanMin: number = Infinity;
    p = mm;
    do {
        if (hx >= P.x[p] && P.x[p] >= mx && hx != P.x[p] &&
            earPointInTriangle(hy < my ? hx : qx, hy, mx, my, hy < my ? qx : hx, hy, P.x[p], P.y[p])) {
            const tan = Math.abs(hy - P.y[p]) / (hx - P.x[p]);
            if (earLocallyInside(P, p, hole) &&
                (tan < tanMin || (tan == tanMin && (P.x[p] > P.x[mm] || (P.x[p] == P.x[mm] && earSectorContainsSector(P, mm, p)))))) {
                mm = p;
                tanMin = tan;
            }
        }
        p = P.next[p];
    } while (p != stop);
    return mm;
}

// find a bridge between vertices that connects hole with an outer ring and link it
function earEliminateHole(P: EarPool, hole: int, outerNode: int): int {
    const bridge = earFindHoleBridge(P, hole, outerNode);
    if (bridge == -1) {
        return outerNode;
    }
    const bridgeReverse = earSplitPolygon(P, bridge, hole);
    earFilterPoints(P, bridgeReverse, P.next[bridgeReverse]);
    return earFilterPoints(P, bridge, P.next[bridge]);
}

// link every hole into the outer loop, producing a single-ring polygon without holes
function earEliminateHoles(P: EarPool, data: number[], holeIndices: int[], outerNodeIn: int): int {
    let outerNode: int = outerNodeIn;
    const queue: int[] = [];
    const len: int = holeIndices.length;
    for (let i: int = 0; i < len; i++) {
        const start: int = holeIndices[i] * 2;
        const end: int = i < len - 1 ? holeIndices[i + 1] * 2 : data.length;
        const list = earLinkedList(P, data, start, end, false);
        if (list == P.next[list]) {
            P.steiner[list] = 1;
        }
        queue.push(earGetLeftmost(P, list));
    }
    // Array.prototype.sort is stable: a stable insertion sort with the same comparator gives the same order
    for (let i: int = 1; i < queue.length; i++) {
        const item: int = queue[i];
        let j: int = i - 1;
        while (j >= 0 && earCompareXYSlope(P, queue[j], item) > 0.0) {
            queue[j + 1] = queue[j];
            j--;
        }
        queue[j + 1] = item;
    }
    for (let i: int = 0; i < queue.length; i++) {
        outerNode = earEliminateHole(P, queue[i], outerNode);
    }
    return outerNode;
}

// earcut(data, holeIndices, 2): flat [x0,y0, x1,y1, ...] input, flat triangle vertex indices out
export function earcut(data: number[], holeIndices: int[]): int[] {
    const P = new EarPool();
    const hasHoles = holeIndices.length > 0;
    const outerLen: int = hasHoles ? holeIndices[0] * 2 : data.length;
    const outer = earLinkedList(P, data, 0, outerLen, true);
    const triangles: int[] = [];
    if (outer == -1) {
        return triangles;
    }
    let outerNode: int = outer;
    if (P.next[outerNode] == P.prev[outerNode]) {
        return triangles;
    }
    let minX: number = 0.0;
    let minY: number = 0.0;
    let invSize: number = 0.0;
    if (hasHoles) {
        outerNode = earEliminateHoles(P, data, holeIndices, outerNode);
    }
    // if the shape is not too simple, use the z-order curve hash; calculate polygon bbox
    if (data.length > 80 * 2) {
        minX = data[0];
        minY = data[1];
        let maxX = minX;
        let maxY = minY;
        for (let i: int = 2; i < outerLen; i += 2) {
            const x = data[i];
            const y = data[i + 1];
            if (x < minX) {
                minX = x;
            }
            if (y < minY) {
                minY = y;
            }
            if (x > maxX) {
                maxX = x;
            }
            if (y > maxY) {
                maxY = y;
            }
        }
        invSize = extrMax(maxX - minX, maxY - minY);
        invSize = invSize != 0.0 ? 32767.0 / invSize : 0.0;
    }
    earcutLinked(P, outerNode, triangles, minX, minY, invSize, 0);
    return triangles;
}

// --- ShapeUtils ---------------------------------------------------------------------------------------

class ExtrVec2 {
    constructor(public x: number, public y: number) {
    }
}

function extrArea(contour: ExtrVec2[]): number {
    const n: int = contour.length;
    let a: number = 0.0;
    let p: int = n - 1;
    for (let q: int = 0; q < n; q++) {
        a += contour[p].x * contour[q].y - contour[q].x * contour[p].y;
        p = q;
    }
    return a * 0.5;
}

function extrIsClockWise(pts: ExtrVec2[]): boolean {
    return extrArea(pts) < 0.0;
}

function extrRemoveDupEndPts(points: ExtrVec2[]) {
    const l: int = points.length;
    if (l > 2 && points[l - 1].x == points[0].x && points[l - 1].y == points[0].y) {
        points.pop();
    }
}

// ShapeUtils.triangulateShape on point objects (mutates like three: drops a duplicated end point); flat faces
function extrTriangulate(contour: ExtrVec2[], holes: ExtrVec2[][]): int[] {
    const vertices: number[] = [];
    const holeIndices: int[] = [];
    extrRemoveDupEndPts(contour);
    for (let i: int = 0; i < contour.length; i++) {
        vertices.push(contour[i].x);
        vertices.push(contour[i].y);
    }
    let holeIndex: int = contour.length;
    for (let h: int = 0; h < holes.length; h++) {
        extrRemoveDupEndPts(holes[h]);
    }
    for (let h: int = 0; h < holes.length; h++) {
        holeIndices.push(holeIndex);
        const hole = holes[h];
        holeIndex += hole.length;
        for (let i: int = 0; i < hole.length; i++) {
            vertices.push(hole[i].x);
            vertices.push(hole[i].y);
        }
    }
    return earcut(vertices, holeIndices);
}

function extrToVec2(points: number[][]): ExtrVec2[] {
    const out: ExtrVec2[] = [];
    for (let i: int = 0; i < points.length; i++) {
        out.push(new ExtrVec2(points[i][0], points[i][1]));
    }
    return out;
}

// == THREE.ShapeUtils.triangulateShape(contour, holes) on [x, y] points: faces [a, b, c]
export function triangulateShape(contour: number[][], holes: number[][][]): number[][] {
    const hv: ExtrVec2[][] = [];
    for (let h: int = 0; h < holes.length; h++) {
        hv.push(extrToVec2(holes[h]));
    }
    const tris = extrTriangulate(extrToVec2(contour), hv);
    const faces: number[][] = [];
    for (let i: int = 0; i < tris.length; i += 3) {
        const a: number = tris[i];
        const b: number = tris[i + 1];
        const c: number = tris[i + 2];
        faces.push([a, b, c]);
    }
    return faces;
}

// --- CatmullRomCurve3 (centripetal) with Curve's arc-length helpers ---------------------------------------

function extrNonuniformCatmullRom(x0: number, x1: number, x2: number, x3: number, dt0: number, dt1: number, dt2: number, w: number): number {
    // CubicPoly.initNonuniformCatmullRom + calc
    let t1 = (x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1;
    let t2 = (x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2;
    t1 *= dt1;
    t2 *= dt1;
    const c0 = x1;
    const c1 = t1;
    const c2 = -3.0 * x1 + 3.0 * x2 - 2.0 * t1 - t2;
    const c3 = 2.0 * x1 - 2.0 * x2 + t1 + t2;
    const w2 = w * w;
    const w3 = w2 * w;
    return c0 + c1 * w + c2 * w2 + c3 * w3;
}

function extrDistSq(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    const dx = ax - bx;
    const dy = ay - by;
    const dz = az - bz;
    return dx * dx + dy * dy + dz * dz;
}

// Vector3.normalize: divideScalar(length || 1) == multiplyScalar(1 / (length || 1))
function extrNormalize3(v: number[]) {
    const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    const s = 1.0 / (earTruthy(len) ? len : 1.0);
    v[0] = v[0] * s;
    v[1] = v[1] * s;
    v[2] = v[2] * s;
}

function extrCross3(a: number[], b: number[]): number[] {
    const ax = a[0];
    const ay = a[1];
    const az = a[2];
    const bx = b[0];
    const by = b[1];
    const bz = b[2];
    return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function extrDot3(a: number[], b: number[]): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// v.applyMatrix4(new Matrix4().makeRotationAxis(axis, angle))
function extrRotateAxis(v: number[], axis: number[], angle: number) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const t = 1.0 - c;
    const x = axis[0];
    const y = axis[1];
    const z = axis[2];
    const tx = t * x;
    const ty = t * y;
    const e0 = tx * x + c;
    const e4 = tx * y - s * z;
    const e8 = tx * z + s * y;
    const e1 = tx * y + s * z;
    const e5 = ty * y + c;
    const e9 = ty * z - s * x;
    const e2 = tx * z - s * y;
    const e6 = ty * z + s * x;
    const e10 = t * z * z + c;
    const vx = v[0];
    const vy = v[1];
    const vz = v[2];
    const w = 1.0 / (0.0 * vx + 0.0 * vy + 0.0 * vz + 1.0);
    v[0] = (e0 * vx + e4 * vy + e8 * vz + 0.0) * w;
    v[1] = (e1 * vx + e5 * vy + e9 * vz + 0.0) * w;
    v[2] = (e2 * vx + e6 * vy + e10 * vz + 0.0) * w;
}

export class FrenetFrames {
    tangents: number[][] = [];
    normals: number[][] = [];
    binormals: number[][] = [];
}

export class CatmullRomCurve3 {
    px: number[] = [];
    py: number[] = [];
    pz: number[] = [];
    closed: boolean;
    arcLengthDivisions: int = 200;
    private arcLengths: number[] = [];

    // centripetal, tension 0.5 (unused by centripetal)
    constructor(points: number[][], closed: boolean) {
        for (let i: int = 0; i < points.length; i++) {
            this.px.push(points[i][0]);
            this.py.push(points[i][1]);
            this.pz.push(points[i][2]);
        }
        this.closed = closed;
    }

    getPoint(t: number): number[] {
        const l: int = this.px.length;
        const span: number = this.closed ? l : l - 1;
        const p: number = span * t;
        let intPoint: int = Math.floor(p);
        const ipf: number = intPoint;
        let weight: number = p - ipf;
        if (this.closed) {
            if (intPoint <= 0) {
                const ai: int = intPoint < 0 ? -intPoint : intPoint;
                intPoint += (ai / l + 1) * l;
            }
        } else if (weight == 0.0 && intPoint == l - 1) {
            intPoint = l - 2;
            weight = 1.0;
        }
        const px = this.px;
        const py = this.py;
        const pz = this.pz;
        let p0x: number = 0.0;
        let p0y: number = 0.0;
        let p0z: number = 0.0;
        let p3x: number = 0.0;
        let p3y: number = 0.0;
        let p3z: number = 0.0;
        if (this.closed || intPoint > 0) {
            const k: int = (intPoint - 1) % l;
            p0x = px[k];
            p0y = py[k];
            p0z = pz[k];
        } else {
            // extrapolate first point
            p0x = (px[0] - px[1]) + px[0];
            p0y = (py[0] - py[1]) + py[0];
            p0z = (pz[0] - pz[1]) + pz[0];
        }
        const k1: int = intPoint % l;
        const k2: int = (intPoint + 1) % l;
        const p1x = px[k1];
        const p1y = py[k1];
        const p1z = pz[k1];
        const p2x = px[k2];
        const p2y = py[k2];
        const p2z = pz[k2];
        if (this.closed || intPoint + 2 < l) {
            const k3: int = (intPoint + 2) % l;
            p3x = px[k3];
            p3y = py[k3];
            p3z = pz[k3];
        } else {
            // extrapolate last point
            p3x = (px[l - 1] - px[l - 2]) + px[l - 1];
            p3y = (py[l - 1] - py[l - 2]) + py[l - 1];
            p3z = (pz[l - 1] - pz[l - 2]) + pz[l - 1];
        }
        let dt0 = Math.pow(extrDistSq(p0x, p0y, p0z, p1x, p1y, p1z), 0.25);
        let dt1 = Math.pow(extrDistSq(p1x, p1y, p1z, p2x, p2y, p2z), 0.25);
        let dt2 = Math.pow(extrDistSq(p2x, p2y, p2z, p3x, p3y, p3z), 0.25);
        // safety check for repeated points
        if (dt1 < 1e-4) {
            dt1 = 1.0;
        }
        if (dt0 < 1e-4) {
            dt0 = dt1;
        }
        if (dt2 < 1e-4) {
            dt2 = dt1;
        }
        return [
            extrNonuniformCatmullRom(p0x, p1x, p2x, p3x, dt0, dt1, dt2, weight),
            extrNonuniformCatmullRom(p0y, p1y, p2y, p3y, dt0, dt1, dt2, weight),
            extrNonuniformCatmullRom(p0z, p1z, p2z, p3z, dt0, dt1, dt2, weight),
        ];
    }

    // fills the arc-length cache (Curve.getLengths); the class reads it in place, getLengths hands out a copy
    private updateLengths() {
        const divisions: int = this.arcLengthDivisions;
        if (this.arcLengths.length == divisions + 1) {
            return;
        }
        const cache: number[] = [];
        let last = this.getPoint(0.0);
        let sum: number = 0.0;
        cache.push(0.0);
        const df: number = divisions;
        for (let p: int = 1; p <= divisions; p++) {
            const pf: number = p;
            const current = this.getPoint(pf / df);
            sum += Math.sqrt(extrDistSq(current[0], current[1], current[2], last[0], last[1], last[2]));
            cache.push(sum);
            last = current;
        }
        this.arcLengths = cache;
    }

    getLengths(): number[] {
        this.updateLengths();
        const out: number[] = [];
        for (let k: int = 0; k < this.arcLengths.length; k++) {
            out.push(this.arcLengths[k]);
        }
        return out;
    }

    getLength(): number {
        this.updateLengths();
        return this.arcLengths[this.arcLengths.length - 1];
    }

    getUtoTmapping(u: number): number {
        this.updateLengths();
        const arcLengths = this.arcLengths;
        let i: int = 0;
        const il: int = arcLengths.length;
        const targetArcLength = u * arcLengths[il - 1];
        // binary search for the index with largest value smaller than target u distance
        let low: int = 0;
        let high: int = il - 1;
        while (low <= high) {
            i = low + (high - low) / 2;
            const comparison = arcLengths[i] - targetArcLength;
            if (comparison < 0.0) {
                low = i + 1;
            } else if (comparison > 0.0) {
                high = i - 1;
            } else {
                high = i;
                break;
            }
        }
        i = high;
        const ilf: number = il - 1;
        const fi: number = i;
        if (arcLengths[i] == targetArcLength) {
            return fi / ilf;
        }
        const lengthBefore = arcLengths[i];
        const lengthAfter = arcLengths[i + 1];
        const segmentLength = lengthAfter - lengthBefore;
        const segmentFraction = (targetArcLength - lengthBefore) / segmentLength;
        return (fi + segmentFraction) / ilf;
    }

    getPointAt(u: number): number[] {
        return this.getPoint(this.getUtoTmapping(u));
    }

    getTangent(t: number): number[] {
        const delta: number = 0.0001;
        let t1 = t - delta;
        let t2 = t + delta;
        if (t1 < 0.0) {
            t1 = 0.0;
        }
        if (t2 > 1.0) {
            t2 = 1.0;
        }
        const pt1 = this.getPoint(t1);
        const pt2 = this.getPoint(t2);
        const tangent = [pt2[0] - pt1[0], pt2[1] - pt1[1], pt2[2] - pt1[2]];
        extrNormalize3(tangent);
        return tangent;
    }

    getTangentAt(u: number): number[] {
        return this.getTangent(this.getUtoTmapping(u));
    }

    computeFrenetFrames(segments: int, closed: boolean): FrenetFrames {
        const frames = new FrenetFrames();
        const tangents = frames.tangents;
        const normals = frames.normals;
        const binormals = frames.binormals;
        const sf: number = segments;
        for (let i: int = 0; i <= segments; i++) {
            const fi: number = i;
            tangents.push(this.getTangentAt(fi / sf));
        }
        // initial normal: perpendicular to the first tangent, in the direction of its minimum component
        let min: number = Number.MAX_VALUE;
        const tx = Math.abs(tangents[0][0]);
        const ty = Math.abs(tangents[0][1]);
        const tz = Math.abs(tangents[0][2]);
        let normal: number[] = [0.0, 0.0, 0.0];
        if (tx <= min) {
            min = tx;
            normal = [1.0, 0.0, 0.0];
        }
        if (ty <= min) {
            min = ty;
            normal = [0.0, 1.0, 0.0];
        }
        if (tz <= min) {
            normal = [0.0, 0.0, 1.0];
        }
        let vec = extrCross3(tangents[0], normal);
        extrNormalize3(vec);
        normals.push(extrCross3(tangents[0], vec));
        binormals.push(extrCross3(tangents[0], normals[0]));
        // slowly-varying normal and binormal vectors for each segment
        for (let i: int = 1; i <= segments; i++) {
            const prevN = normals[i - 1];
            const ni: number[] = [prevN[0], prevN[1], prevN[2]];
            vec = extrCross3(tangents[i - 1], tangents[i]);
            const vlen = Math.sqrt(vec[0] * vec[0] + vec[1] * vec[1] + vec[2] * vec[2]);
            if (vlen > Number.EPSILON) {
                extrNormalize3(vec);
                const theta = Math.acos(extrClamp(extrDot3(tangents[i - 1], tangents[i]), -1.0, 1.0));
                extrRotateAxis(ni, vec, theta);
            }
            const bi = extrCross3(tangents[i], ni);
            normals.push(ni);
            binormals.push(bi);
        }
        // closed curve: twist so the first and last normals match
        if (closed) {
            let theta = Math.acos(extrClamp(extrDot3(normals[0], normals[segments]), -1.0, 1.0));
            theta /= sf;
            if (extrDot3(tangents[0], extrCross3(normals[0], normals[segments])) > 0.0) {
                theta = -theta;
            }
            for (let i: int = 1; i <= segments; i++) {
                const fi: number = i;
                extrRotateAxis(normals[i], tangents[i], theta * fi);
                binormals[i] = extrCross3(tangents[i], normals[i]);
            }
        }
        return frames;
    }
}

// --- TubeGeometry -----------------------------------------------------------------------------------------

// == new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, closed): indexed, float32 data
export function tubeGeometry(curve: CatmullRomCurve3, tubularSegments: int, radius: number, radialSegments: int, closed: boolean): RawGeometry {
    const g = new RawGeometry();
    const frames = curve.computeFrenetFrames(tubularSegments, closed);
    const ts: number = tubularSegments;
    const rs: number = radialSegments;
    const segmentCount: int = tubularSegments + 1;
    for (let s: int = 0; s < segmentCount; s++) {
        // the last row repeats row 0 on a closed tube (uvs differ)
        const i: int = s < tubularSegments ? s : (closed ? 0 : tubularSegments);
        const fi: number = i;
        const P = curve.getPointAt(fi / ts);
        const N = frames.normals[i];
        const B = frames.binormals[i];
        for (let j: int = 0; j <= radialSegments; j++) {
            const fj: number = j;
            const v = fj / rs * Math.PI * 2.0;
            const sin = Math.sin(v);
            const cos = -Math.cos(v);
            const normal = [cos * N[0] + sin * B[0], cos * N[1] + sin * B[1], cos * N[2] + sin * B[2]];
            extrNormalize3(normal);
            g.n.push(extrF32(normal[0]));
            g.n.push(extrF32(normal[1]));
            g.n.push(extrF32(normal[2]));
            g.p.push(extrF32(P[0] + radius * normal[0]));
            g.p.push(extrF32(P[1] + radius * normal[1]));
            g.p.push(extrF32(P[2] + radius * normal[2]));
        }
    }
    for (let i: int = 0; i <= tubularSegments; i++) {
        for (let j: int = 0; j <= radialSegments; j++) {
            const fi: number = i;
            const fj: number = j;
            g.t.push(extrF32(fi / ts));
            g.t.push(extrF32(fj / rs));
        }
    }
    for (let j: int = 1; j <= tubularSegments; j++) {
        for (let i: int = 1; i <= radialSegments; i++) {
            const a: number = (radialSegments + 1) * (j - 1) + (i - 1);
            const b: number = (radialSegments + 1) * j + (i - 1);
            const c: number = (radialSegments + 1) * j + i;
            const d: number = (radialSegments + 1) * (j - 1) + i;
            g.i.push(a);
            g.i.push(b);
            g.i.push(d);
            g.i.push(b);
            g.i.push(c);
            g.i.push(d);
        }
    }
    return g;
}

// --- ExtrudeGeometry ----------------------------------------------------------------------------------------

// Shape/Path from points: moveTo + lineTo segments; CurvePath.getPoints drops consecutive duplicates
function extrPathPoints(points: number[][]): ExtrVec2[] {
    const out: ExtrVec2[] = [];
    if (points.length < 2) {
        return out;
    }
    for (let i: int = 0; i < points.length; i++) {
        const x = points[i][0];
        const y = points[i][1];
        const n: int = out.length;
        if (n > 0 && out[n - 1].x == x && out[n - 1].y == y) {
            continue;
        }
        out.push(new ExtrVec2(x, y));
    }
    return out;
}

function extrReverse(points: ExtrVec2[]) {
    let a: int = 0;
    let b: int = points.length - 1;
    while (a < b) {
        // swap the coordinates (the points are plain x, y pairs nothing else refers to)
        const tx = points[a].x;
        const ty = points[a].y;
        points[a].x = points[b].x;
        points[a].y = points[b].y;
        points[b].x = tx;
        points[b].y = ty;
        a++;
        b--;
    }
}

function extrMergeOverlappingPoints(points: ExtrVec2[]) {
    const THRESHOLD: number = 1e-10;
    const THRESHOLD_SQ = THRESHOLD * THRESHOLD;
    let prevX = points[0].x;
    let prevY = points[0].y;
    let i: int = 1;
    while (i <= points.length) {
        const currentIndex: int = i % points.length;
        const curX = points[currentIndex].x;
        const curY = points[currentIndex].y;
        const dx = curX - prevX;
        const dy = curY - prevY;
        const distSq = dx * dx + dy * dy;
        const scalingFactorSqrt = extrMax(extrMax(Math.abs(curX), Math.abs(curY)),
            extrMax(Math.abs(prevX), Math.abs(prevY)));
        const thresholdSqScaled = THRESHOLD_SQ * scalingFactorSqrt * scalingFactorSqrt;
        if (distSq <= thresholdSqScaled) {
            points.splice(currentIndex, 1);
            continue;
        }
        prevX = curX;
        prevY = curY;
        i++;
    }
}

function extrMathSign(v: number): number {
    return v > 0.0 ? 1.0 : v < 0.0 ? -1.0 : v;
}

// for inPt, the shift towards the point on a contour moved by 1 unit to the left (outward when clockwise)
function extrGetBevelVec(inPt: ExtrVec2, inPrev: ExtrVec2, inNext: ExtrVec2): ExtrVec2 {
    let v_trans_x: number = 0.0;
    let v_trans_y: number = 0.0;
    let shrink_by: number = 0.0;
    const v_prev_x = inPt.x - inPrev.x;
    const v_prev_y = inPt.y - inPrev.y;
    const v_next_x = inNext.x - inPt.x;
    const v_next_y = inNext.y - inPt.y;
    const v_prev_lensq = (v_prev_x * v_prev_x + v_prev_y * v_prev_y);
    const collinear0 = (v_prev_x * v_next_y - v_prev_y * v_next_x);
    if (Math.abs(collinear0) > Number.EPSILON) {
        const v_prev_len = Math.sqrt(v_prev_lensq);
        const v_next_len = Math.sqrt(v_next_x * v_next_x + v_next_y * v_next_y);
        const ptPrevShift_x = (inPrev.x - v_prev_y / v_prev_len);
        const ptPrevShift_y = (inPrev.y + v_prev_x / v_prev_len);
        const ptNextShift_x = (inNext.x - v_next_y / v_next_len);
        const ptNextShift_y = (inNext.y + v_next_x / v_next_len);
        const sf = ((ptNextShift_x - ptPrevShift_x) * v_next_y -
            (ptNextShift_y - ptPrevShift_y) * v_next_x) /
            (v_prev_x * v_next_y - v_prev_y * v_next_x);
        v_trans_x = (ptPrevShift_x + v_prev_x * sf - inPt.x);
        v_trans_y = (ptPrevShift_y + v_prev_y * sf - inPt.y);
        const v_trans_lensq = (v_trans_x * v_trans_x + v_trans_y * v_trans_y);
        if (v_trans_lensq <= 2.0) {
            return new ExtrVec2(v_trans_x, v_trans_y);
        } else {
            shrink_by = Math.sqrt(v_trans_lensq / 2.0);
        }
    } else {
        let direction_eq = false;
        if (v_prev_x > Number.EPSILON) {
            if (v_next_x > Number.EPSILON) {
                direction_eq = true;
            }
        } else {
            if (v_prev_x < -Number.EPSILON) {
                if (v_next_x < -Number.EPSILON) {
                    direction_eq = true;
                }
            } else {
                if (extrMathSign(v_prev_y) == extrMathSign(v_next_y)) {
                    direction_eq = true;
                }
            }
        }
        if (direction_eq) {
            v_trans_x = -v_prev_y;
            v_trans_y = v_prev_x;
            shrink_by = Math.sqrt(v_prev_lensq);
        } else {
            v_trans_x = v_prev_x;
            v_trans_y = v_prev_y;
            shrink_by = Math.sqrt(v_prev_lensq / 2.0);
        }
    }
    return new ExtrVec2(v_trans_x / shrink_by, v_trans_y / shrink_by);
}

function extrScalePt2(pt: ExtrVec2, vec: ExtrVec2, size: number): ExtrVec2 {
    return new ExtrVec2(pt.x + vec.x * size, pt.y + vec.y * size);
}

function extrMovements(points: ExtrVec2[]): ExtrVec2[] {
    const out: ExtrVec2[] = [];
    const il: int = points.length;
    let j: int = il - 1;
    let k: int = 1;
    for (let i: int = 0; i < il; i++) {
        if (j == il) {
            j = 0;
        }
        if (k == il) {
            k = 0;
        }
        out.push(extrGetBevelVec(points[i], points[j], points[k]));
        j++;
        k++;
    }
    return out;
}

class ExtrBuilder {
    placeholder: number[] = [];
    verticesArray: number[] = [];
    uvArray: number[] = [];

    v(x: number, y: number, z: number) {
        this.placeholder.push(x);
        this.placeholder.push(y);
        this.placeholder.push(z);
    }

    addVertex(index: int) {
        this.verticesArray.push(this.placeholder[index * 3 + 0]);
        this.verticesArray.push(this.placeholder[index * 3 + 1]);
        this.verticesArray.push(this.placeholder[index * 3 + 2]);
    }

    addUV(x: number, y: number) {
        this.uvArray.push(x);
        this.uvArray.push(y);
    }

    f3(a: int, b: int, c: int) {
        this.addVertex(a);
        this.addVertex(b);
        this.addVertex(c);
        // WorldUVGenerator.generateTopUV: (x, y) of each vertex
        const vs = this.verticesArray;
        const nextIndex: int = vs.length / 3;
        for (let k: int = 3; k >= 1; k--) {
            const idx: int = nextIndex - k;
            this.addUV(vs[idx * 3], vs[idx * 3 + 1]);
        }
    }

    f4(a: int, b: int, c: int, d: int) {
        this.addVertex(a);
        this.addVertex(b);
        this.addVertex(d);
        this.addVertex(b);
        this.addVertex(c);
        this.addVertex(d);
        // WorldUVGenerator.generateSideWallUV on (a, b, c, d) = vertices nextIndex - 6, -3, -2, -1
        const vs = this.verticesArray;
        const nextIndex: int = vs.length / 3;
        const ia: int = nextIndex - 6;
        const ib: int = nextIndex - 3;
        const ic: int = nextIndex - 2;
        const id: int = nextIndex - 1;
        const a_x = vs[ia * 3];
        const a_y = vs[ia * 3 + 1];
        const a_z = vs[ia * 3 + 2];
        const b_x = vs[ib * 3];
        const b_y = vs[ib * 3 + 1];
        const b_z = vs[ib * 3 + 2];
        const c_x = vs[ic * 3];
        const c_y = vs[ic * 3 + 1];
        const c_z = vs[ic * 3 + 2];
        const d_x = vs[id * 3];
        const d_y = vs[id * 3 + 1];
        const d_z = vs[id * 3 + 2];
        let u0: number = 0.0;
        let u1: number = 0.0;
        let u2: number = 0.0;
        let u3: number = 0.0;
        if (Math.abs(a_y - b_y) < Math.abs(a_x - b_x)) {
            u0 = a_x;
            u1 = b_x;
            u2 = c_x;
            u3 = d_x;
        } else {
            u0 = a_y;
            u1 = b_y;
            u2 = c_y;
            u3 = d_y;
        }
        const v0 = 1.0 - a_z;
        const v1 = 1.0 - b_z;
        const v2 = 1.0 - c_z;
        const v3 = 1.0 - d_z;
        this.addUV(u0, v0);
        this.addUV(u1, v1);
        this.addUV(u3, v3);
        this.addUV(u1, v1);
        this.addUV(u2, v2);
        this.addUV(u3, v3);
    }
}

// BufferGeometry.computeVertexNormals for non-indexed float32 positions (including its float32 round trips)
function extrComputeVertexNormals(pos: number[]): number[] {
    const normals: number[] = [];
    for (let i: int = 0; i < pos.length; i += 9) {
        const pAx = pos[i];
        const pAy = pos[i + 1];
        const pAz = pos[i + 2];
        const pBx = pos[i + 3];
        const pBy = pos[i + 4];
        const pBz = pos[i + 5];
        const pCx = pos[i + 6];
        const pCy = pos[i + 7];
        const pCz = pos[i + 8];
        const cb = [pCx - pBx, pCy - pBy, pCz - pBz];
        const ab = [pAx - pBx, pAy - pBy, pAz - pBz];
        const n = extrCross3(cb, ab);
        // stored as float32, then normalizeNormals reads it back, normalizes and stores float32 again
        const f = [extrF32(n[0]), extrF32(n[1]), extrF32(n[2])];
        extrNormalize3(f);
        const nx = extrF32(f[0]);
        const ny = extrF32(f[1]);
        const nz = extrF32(f[2]);
        for (let k: int = 0; k < 3; k++) {
            normals.push(nx);
            normals.push(ny);
            normals.push(nz);
        }
    }
    return normals;
}

// == new THREE.ExtrudeGeometry(new THREE.Shape(points) with holes as new THREE.Path(hole), { depth, bevelEnabled,
// bevelThickness, bevelSize, bevelOffset, bevelSegments, curveSegments, steps }): non-indexed, WorldUVGenerator
// uvs, computeVertexNormals normals, float32 data. curveSegments does not matter for straight segments.
export function extrudeGeometry(points: number[][], holesIn: number[][][], depth: number, bevelEnabledIn: boolean,
    bevelThicknessIn: number, bevelSizeIn: number, bevelOffsetIn: number, bevelSegmentsIn: int,
    curveSegments: int, steps: int): RawGeometry {
    const bevelEnabled = bevelEnabledIn;
    let bevelThickness = bevelThicknessIn;
    let bevelSize = bevelSizeIn;
    let bevelOffset = bevelOffsetIn;
    let bevelSegments: int = bevelSegmentsIn;
    if (!bevelEnabled) {
        bevelSegments = 0;
        bevelThickness = 0.0;
        bevelSize = 0.0;
        bevelOffset = 0.0;
    }
    const contour = extrPathPoints(points);   // the outline
    const holes: ExtrVec2[][] = [];
    for (let h: int = 0; h < holesIn.length; h++) {
        holes.push(extrPathPoints(holesIn[h]));
    }
    const reverse = !extrIsClockWise(contour);
    if (reverse) {
        extrReverse(contour);
        for (let h: int = 0; h < holes.length; h++) {
            if (extrIsClockWise(holes[h])) {
                extrReverse(holes[h]);
            }
        }
    }
    extrMergeOverlappingPoints(contour);
    for (let h: int = 0; h < holes.length; h++) {
        extrMergeOverlappingPoints(holes[h]);
    }
    const numHoles: int = holes.length;
    // vertices: the outline, then the hole points (copies; three concatenates the same points)
    const vertices: ExtrVec2[] = [];
    for (let i: int = 0; i < contour.length; i++) {
        vertices.push(new ExtrVec2(contour[i].x, contour[i].y));
    }
    for (let h: int = 0; h < numHoles; h++) {
        const ahole = holes[h];
        for (let i: int = 0; i < ahole.length; i++) {
            vertices.push(new ExtrVec2(ahole[i].x, ahole[i].y));
        }
    }
    const vlen: int = vertices.length;

    const contourMovements = extrMovements(contour);
    const holesMovements: ExtrVec2[][] = [];
    const verticesMovements: ExtrVec2[] = [];
    for (let i: int = 0; i < contourMovements.length; i++) {
        verticesMovements.push(new ExtrVec2(contourMovements[i].x, contourMovements[i].y));
    }
    for (let h: int = 0; h < numHoles; h++) {
        const oneHoleMovements = extrMovements(holes[h]);
        for (let i: int = 0; i < oneHoleMovements.length; i++) {
            verticesMovements.push(new ExtrVec2(oneHoleMovements[i].x, oneHoleMovements[i].y));
        }
        holesMovements.push(oneHoleMovements);
    }

    const bld = new ExtrBuilder();
    const bsf: number = bevelSegments;
    let faces: int[] = [];
    if (bevelSegments == 0) {
        faces = extrTriangulate(contour, holes);
    } else {
        const contractedContourVertices: ExtrVec2[] = [];
        const expandedHoleVertices: ExtrVec2[][] = [];
        for (let b: int = 0; b < bevelSegments; b++) {
            const fb: number = b;
            const t = fb / bsf;
            const z = bevelThickness * Math.cos(t * Math.PI / 2.0);
            const bs = bevelSize * Math.sin(t * Math.PI / 2.0) + bevelOffset;
            for (let i: int = 0; i < contour.length; i++) {
                const vert = extrScalePt2(contour[i], contourMovements[i], bs);
                bld.v(vert.x, vert.y, -z);
                if (t == 0.0) {
                    contractedContourVertices.push(vert);
                }
            }
            for (let h: int = 0; h < numHoles; h++) {
                const ahole = holes[h];
                const oneHoleMovements = holesMovements[h];
                const oneHoleVertices: ExtrVec2[] = [];
                for (let i: int = 0; i < ahole.length; i++) {
                    const vert = extrScalePt2(ahole[i], oneHoleMovements[i], bs);
                    bld.v(vert.x, vert.y, -z);
                    if (t == 0.0) {
                        oneHoleVertices.push(vert);
                    }
                }
                if (t == 0.0) {
                    expandedHoleVertices.push(oneHoleVertices);
                }
            }
        }
        faces = extrTriangulate(contractedContourVertices, expandedHoleVertices);
    }
    const flen: int = faces.length / 3;
    const bs0 = bevelSize + bevelOffset;

    // back facing vertices
    for (let i: int = 0; i < vlen; i++) {
        let vx = vertices[i].x;
        let vy = vertices[i].y;
        if (bevelEnabled) {
            const vert = extrScalePt2(vertices[i], verticesMovements[i], bs0);
            vx = vert.x;
            vy = vert.y;
        }
        bld.v(vx, vy, 0.0);
    }
    // stepped vertices, including front facing vertices
    const stf: number = steps;
    for (let s: int = 1; s <= steps; s++) {
        const fs: number = s;
        for (let i: int = 0; i < vlen; i++) {
            let vx = vertices[i].x;
            let vy = vertices[i].y;
            if (bevelEnabled) {
                const vert = extrScalePt2(vertices[i], verticesMovements[i], bs0);
                vx = vert.x;
                vy = vert.y;
            }
            bld.v(vx, vy, depth / stf * fs);
        }
    }
    // bevel segment planes
    for (let b: int = bevelSegments - 1; b >= 0; b--) {
        const fb: number = b;
        const t = fb / bsf;
        const z = bevelThickness * Math.cos(t * Math.PI / 2.0);
        const bs = bevelSize * Math.sin(t * Math.PI / 2.0) + bevelOffset;
        for (let i: int = 0; i < contour.length; i++) {
            const vert = extrScalePt2(contour[i], contourMovements[i], bs);
            bld.v(vert.x, vert.y, depth + z);
        }
        for (let h: int = 0; h < holes.length; h++) {
            const ahole = holes[h];
            const oneHoleMovements = holesMovements[h];
            for (let i: int = 0; i < ahole.length; i++) {
                const vert = extrScalePt2(ahole[i], oneHoleMovements[i], bs);
                bld.v(vert.x, vert.y, depth + z);
            }
        }
    }

    // lids
    if (bevelEnabled) {
        let offset: int = 0;
        for (let i: int = 0; i < flen; i++) {
            bld.f3(faces[i * 3 + 2] + offset, faces[i * 3 + 1] + offset, faces[i * 3] + offset);
        }
        offset = vlen * (steps + bevelSegments * 2);
        for (let i: int = 0; i < flen; i++) {
            bld.f3(faces[i * 3] + offset, faces[i * 3 + 1] + offset, faces[i * 3 + 2] + offset);
        }
    } else {
        for (let i: int = 0; i < flen; i++) {
            bld.f3(faces[i * 3 + 2], faces[i * 3 + 1], faces[i * 3]);
        }
        const offset: int = vlen * steps;
        for (let i: int = 0; i < flen; i++) {
            bld.f3(faces[i * 3] + offset, faces[i * 3 + 1] + offset, faces[i * 3 + 2] + offset);
        }
    }
    // side walls
    let layeroffset: int = 0;
    const layers: int = steps + bevelSegments * 2;
    for (let w: int = 0; w <= holes.length; w++) {
        const wallLength: int = w == 0 ? contour.length : holes[w - 1].length;
        let i: int = wallLength - 1;
        while (i >= 0) {
            const j: int = i;
            let k: int = i - 1;
            if (k < 0) {
                k = wallLength - 1;
            }
            for (let s: int = 0; s < layers; s++) {
                const slen1: int = vlen * s;
                const slen2: int = vlen * (s + 1);
                bld.f4(layeroffset + j + slen1, layeroffset + k + slen1, layeroffset + k + slen2, layeroffset + j + slen2);
            }
            i--;
        }
        layeroffset += wallLength;
    }

    const g = new RawGeometry();
    for (let i: int = 0; i < bld.verticesArray.length; i++) {
        g.p.push(extrF32(bld.verticesArray[i]));
    }
    for (let i: int = 0; i < bld.uvArray.length; i++) {
        g.t.push(extrF32(bld.uvArray[i]));
    }
    g.n = extrComputeVertexNormals(g.p);
    return g;
}
