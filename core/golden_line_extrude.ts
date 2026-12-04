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

class EarNode {
    i: int;
    x: number;
    y: number;
    prev: EarNode;
    next: EarNode;
    z: int = 0;
    prevZ: EarNode | null = null;
    nextZ: EarNode | null = null;
    steiner: boolean = false;

    constructor(i: int, x: number, y: number) {
        this.i = i;
        this.x = x;
        this.y = y;
        this.prev = this;
        this.next = this;
    }
}

function earNN(n: EarNode | null): EarNode {
    return n!;
}

// Null checks through a call: a loop condition `p !== null` narrows p, and tslang (pre-alpha145) then drops
// assignments to p made in nested blocks of the loop body (earSortLinked never advanced).
function earIsNull(n: EarNode | null): boolean {
    return n === null;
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

function earInsertNode(i: int, x: number, y: number, last: EarNode | null): EarNode {
    const p = new EarNode(i, x, y);
    if (last !== null) {
        p.next = last.next;
        p.prev = last;
        last.next.prev = p;
        last.next = p;
    }
    return p;
}

function earRemoveNode(p: EarNode) {
    p.next.prev = p.prev;
    p.prev.next = p.next;
    const pz = p.prevZ;
    if (pz !== null) {
        pz.nextZ = p.nextZ;
    }
    const nz = p.nextZ;
    if (nz !== null) {
        nz.prevZ = p.prevZ;
    }
}

function earEquals(p1: EarNode, p2: EarNode): boolean {
    return p1.x == p2.x && p1.y == p2.y;
}

function earArea(p: EarNode, q: EarNode, r: EarNode): number {
    return (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);
}

// create a circular doubly linked list from polygon points in the specified winding order
function earLinkedList(data: number[], start: int, end: int, clockwise: boolean): EarNode | null {
    let last: EarNode | null = null;
    if (clockwise == (earSignedArea(data, start, end) > 0.0)) {
        for (let i: int = start; i < end; i += 2) {
            last = earInsertNode(i / 2, data[i], data[i + 1], last);
        }
    } else {
        for (let i: int = end - 2; i >= start; i -= 2) {
            last = earInsertNode(i / 2, data[i], data[i + 1], last);
        }
    }
    if (last !== null) {
        const l = earNN(last);
        if (earEquals(l, l.next)) {
            earRemoveNode(l);
            last = l.next;
        }
    }
    return last;
}

// eliminate colinear or duplicate points
function earFilterPoints(start: EarNode, endIn: EarNode): EarNode {
    let end = endIn;
    let p = start;
    let again = false;
    do {
        again = false;
        if (!p.steiner && (earEquals(p, p.next) || earArea(p.prev, p, p.next) == 0.0)) {
            earRemoveNode(p);
            p = p.prev;
            end = p;
            if (p === p.next) {
                break;
            }
            again = true;
        } else {
            p = p.next;
        }
    } while (again || p !== end);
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
function earIsEar(ear: EarNode): boolean {
    const a = ear.prev;
    const b = ear;
    const c = ear.next;
    if (earArea(a, b, c) >= 0.0) {
        return false;
    }
    const ax = a.x;
    const bx = b.x;
    const cx = c.x;
    const ay = a.y;
    const by = b.y;
    const cy = c.y;
    const x0 = extrMin(ax, extrMin(bx, cx));
    const y0 = extrMin(ay, extrMin(by, cy));
    const x1 = extrMax(ax, extrMax(bx, cx));
    const y1 = extrMax(ay, extrMax(by, cy));
    let p = c.next;
    while (p !== a) {
        if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 &&
            earPointInTriangleExceptFirst(ax, ay, bx, by, cx, cy, p.x, p.y) &&
            earArea(p.prev, p, p.next) >= 0.0) {
            return false;
        }
        p = p.next;
    }
    return true;
}

function earHashedHit(p: EarNode, a: EarNode, c: EarNode, ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
    x0: number, y0: number, x1: number, y1: number): boolean {
    return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && p !== a && p !== c &&
        earPointInTriangleExceptFirst(ax, ay, bx, by, cx, cy, p.x, p.y) && earArea(p.prev, p, p.next) >= 0.0;
}

function earIsEarHashed(ear: EarNode, minX: number, minY: number, invSize: number): boolean {
    const a = ear.prev;
    const b = ear;
    const c = ear.next;
    if (earArea(a, b, c) >= 0.0) {
        return false;
    }
    const ax = a.x;
    const bx = b.x;
    const cx = c.x;
    const ay = a.y;
    const by = b.y;
    const cy = c.y;
    const x0 = extrMin(ax, extrMin(bx, cx));
    const y0 = extrMin(ay, extrMin(by, cy));
    const x1 = extrMax(ax, extrMax(bx, cx));
    const y1 = extrMax(ay, extrMax(by, cy));
    const minZ = earZOrder(x0, y0, minX, minY, invSize);
    const maxZ = earZOrder(x1, y1, minX, minY, invSize);
    let p = ear.prevZ;
    let n = ear.nextZ;
    // look for points inside the triangle in both directions
    while (!earIsNull(p) && !earIsNull(n)) {
        const pp = earNN(p);
        const nn = earNN(n);
        if (!(pp.z >= minZ && nn.z <= maxZ)) {
            break;
        }
        if (earHashedHit(pp, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        p = pp.prevZ;
        if (earHashedHit(nn, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        n = nn.nextZ;
    }
    // look for remaining points in decreasing z-order
    while (!earIsNull(p)) {
        const pp = earNN(p);
        if (!(pp.z >= minZ)) {
            break;
        }
        if (earHashedHit(pp, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        p = pp.prevZ;
    }
    // look for remaining points in increasing z-order
    while (!earIsNull(n)) {
        const nn = earNN(n);
        if (!(nn.z <= maxZ)) {
            break;
        }
        if (earHashedHit(nn, a, c, ax, ay, bx, by, cx, cy, x0, y0, x1, y1)) {
            return false;
        }
        n = nn.nextZ;
    }
    return true;
}

function earSign(num: number): int {
    return num > 0.0 ? 1 : num < 0.0 ? -1 : 0;
}

// for collinear points p, q, r, check if point q lies on segment pr
function earOnSegment(p: EarNode, q: EarNode, r: EarNode): boolean {
    return q.x <= extrMax(p.x, r.x) && q.x >= extrMin(p.x, r.x) && q.y <= extrMax(p.y, r.y) && q.y >= extrMin(p.y, r.y);
}

// check if two segments intersect
function earIntersects(p1: EarNode, q1: EarNode, p2: EarNode, q2: EarNode): boolean {
    const o1 = earSign(earArea(p1, q1, p2));
    const o2 = earSign(earArea(p1, q1, q2));
    const o3 = earSign(earArea(p2, q2, p1));
    const o4 = earSign(earArea(p2, q2, q1));
    if (o1 != o2 && o3 != o4) {
        return true;
    }
    if (o1 == 0 && earOnSegment(p1, p2, q1)) {
        return true;
    }
    if (o2 == 0 && earOnSegment(p1, q2, q1)) {
        return true;
    }
    if (o3 == 0 && earOnSegment(p2, p1, q2)) {
        return true;
    }
    if (o4 == 0 && earOnSegment(p2, q1, q2)) {
        return true;
    }
    return false;
}

// check if a polygon diagonal intersects any polygon segments
function earIntersectsPolygon(a: EarNode, b: EarNode): boolean {
    let p = a;
    do {
        if (p.i != a.i && p.next.i != a.i && p.i != b.i && p.next.i != b.i && earIntersects(p, p.next, a, b)) {
            return true;
        }
        p = p.next;
    } while (p !== a);
    return false;
}

// check if a polygon diagonal is locally inside the polygon
function earLocallyInside(a: EarNode, b: EarNode): boolean {
    return earArea(a.prev, a, a.next) < 0.0 ?
        earArea(a, b, a.next) >= 0.0 && earArea(a, a.prev, b) >= 0.0 :
        earArea(a, b, a.prev) < 0.0 || earArea(a, a.next, b) < 0.0;
}

// check if the middle point of a polygon diagonal is inside the polygon
function earMiddleInside(a: EarNode, b: EarNode): boolean {
    let p = a;
    let inside = false;
    const px = (a.x + b.x) / 2.0;
    const py = (a.y + b.y) / 2.0;
    do {
        if (((p.y > py) != (p.next.y > py)) && p.next.y != p.y &&
            (px < (p.next.x - p.x) * (py - p.y) / (p.next.y - p.y) + p.x)) {
            inside = !inside;
        }
        p = p.next;
    } while (p !== a);
    return inside;
}

function earTruthy(v: number): boolean {
    return v != 0.0 && v == v;
}

// check if a diagonal between two polygon nodes is valid (lies in polygon interior)
function earIsValidDiagonal(a: EarNode, b: EarNode): boolean {
    if (!(a.next.i != b.i && a.prev.i != b.i && !earIntersectsPolygon(a, b))) {
        return false;
    }
    if (earLocallyInside(a, b) && earLocallyInside(b, a) && earMiddleInside(a, b) &&
        (earTruthy(earArea(a.prev, a, b.prev)) || earTruthy(earArea(a, b.prev, b)))) {
        return true;
    }
    return earEquals(a, b) && earArea(a.prev, a, a.next) > 0.0 && earArea(b.prev, b, b.next) > 0.0;
}

// link two polygon vertices with a bridge; splits a ring in two or merges a hole into the outer ring
function earSplitPolygon(a: EarNode, b: EarNode): EarNode {
    const a2 = new EarNode(a.i, a.x, a.y);
    const b2 = new EarNode(b.i, b.x, b.y);
    const an = a.next;
    const bp = b.prev;
    a.next = b;
    b.prev = a;
    a2.next = an;
    an.prev = a2;
    b2.next = a2;
    a2.prev = b2;
    bp.next = b2;
    b2.prev = bp;
    return b2;
}

// go through all polygon nodes and cure small local self-intersections
function earCureLocalIntersections(startIn: EarNode, triangles: int[]): EarNode {
    let start = startIn;
    let p = start;
    do {
        const a = p.prev;
        const b = p.next.next;
        if (!earEquals(a, b) && earIntersects(a, p, p.next, b) && earLocallyInside(a, b) && earLocallyInside(b, a)) {
            triangles.push(a.i);
            triangles.push(p.i);
            triangles.push(b.i);
            earRemoveNode(p);
            earRemoveNode(p.next);
            p = b;
            start = b;
        }
        p = p.next;
    } while (p !== start);
    return earFilterPoints(p, p);
}

// try splitting polygon into two and triangulate them independently
function earSplitEarcut(start: EarNode, triangles: int[], minX: number, minY: number, invSize: number) {
    let a = start;
    do {
        let b = a.next.next;
        while (b !== a.prev) {
            if (a.i != b.i && earIsValidDiagonal(a, b)) {
                let c = earSplitPolygon(a, b);
                a = earFilterPoints(a, a.next);
                c = earFilterPoints(c, c.next);
                earcutLinked(a, triangles, minX, minY, invSize, 0);
                earcutLinked(c, triangles, minX, minY, invSize, 0);
                return;
            }
            b = b.next;
        }
        a = a.next;
    } while (a !== start);
}

// Simon Tatham's linked list merge sort algorithm
function earSortLinked(listIn: EarNode) {
    let list: EarNode | null = listIn;
    let numMerges: int = 0;
    let inSize: int = 1;
    do {
        let p: EarNode | null = list;
        list = null;
        let tail: EarNode | null = null;
        numMerges = 0;
        while (!earIsNull(p)) {
            numMerges++;
            let q: EarNode | null = p;
            let pSize: int = 0;
            for (let i: int = 0; i < inSize; i++) {
                pSize++;
                q = earNN(q).nextZ;
                if (earIsNull(q)) {
                    break;
                }
            }
            let qSize: int = inSize;
            while (pSize > 0 || (qSize > 0 && !earIsNull(q))) {
                let e: EarNode = earNN(p);
                let takeP = false;
                if (pSize != 0) {
                    if (qSize == 0 || earIsNull(q)) {
                        takeP = true;
                    } else if (earNN(p).z <= earNN(q).z) {
                        takeP = true;
                    }
                }
                if (takeP) {
                    e = earNN(p);
                    p = e.nextZ;
                    pSize--;
                } else {
                    e = earNN(q);
                    q = e.nextZ;
                    qSize--;
                }
                if (!earIsNull(tail)) {
                    earNN(tail).nextZ = e;
                } else {
                    list = e;
                }
                e.prevZ = tail;
                tail = e;
            }
            p = q;
        }
        earNN(tail).nextZ = null;
        inSize *= 2;
    } while (numMerges > 1);
}

// interlink polygon nodes in z-order
function earIndexCurve(start: EarNode, minX: number, minY: number, invSize: number) {
    let p = start;
    do {
        if (p.z == 0) {
            p.z = earZOrder(p.x, p.y, minX, minY, invSize);
        }
        p.prevZ = p.prev;
        p.nextZ = p.next;
        p = p.next;
    } while (p !== start);
    earNN(p.prevZ).nextZ = null;
    p.prevZ = null;
    earSortLinked(p);
}

// main ear slicing loop which triangulates a polygon (given as a linked list)
function earcutLinked(earIn: EarNode | null, triangles: int[], minX: number, minY: number, invSize: number, pass: int) {
    if (earIn === null) {
        return;
    }
    let ear = earNN(earIn);
    if (pass == 0 && invSize != 0.0) {
        earIndexCurve(ear, minX, minY, invSize);
    }
    let stop = ear;
    while (ear.prev !== ear.next) {
        const prev = ear.prev;
        const next = ear.next;
        const isEar = invSize != 0.0 ? earIsEarHashed(ear, minX, minY, invSize) : earIsEar(ear);
        if (isEar) {
            triangles.push(prev.i);
            triangles.push(ear.i);
            triangles.push(next.i);
            earRemoveNode(ear);
            ear = next.next;
            stop = next.next;
            continue;
        }
        ear = next;
        if (ear === stop) {
            if (pass == 0) {
                earcutLinked(earFilterPoints(ear, ear), triangles, minX, minY, invSize, 1);
            } else if (pass == 1) {
                const cured = earCureLocalIntersections(earFilterPoints(ear, ear), triangles);
                earcutLinked(cured, triangles, minX, minY, invSize, 2);
            } else if (pass == 2) {
                earSplitEarcut(ear, triangles, minX, minY, invSize);
            }
            break;
        }
    }
}

// find the leftmost node of a polygon ring
function earGetLeftmost(start: EarNode): EarNode {
    let p = start;
    let leftmost = start;
    do {
        if (p.x < leftmost.x || (p.x == leftmost.x && p.y < leftmost.y)) {
            leftmost = p;
        }
        p = p.next;
    } while (p !== start);
    return leftmost;
}

function earCompareXYSlope(a: EarNode, b: EarNode): number {
    let result = a.x - b.x;
    if (result == 0.0) {
        result = a.y - b.y;
        if (result == 0.0) {
            const aSlope = (a.next.y - a.y) / (a.next.x - a.x);
            const bSlope = (b.next.y - b.y) / (b.next.x - b.x);
            result = aSlope - bSlope;
        }
    }
    return result;
}

// whether sector in vertex m contains sector in vertex p in the same coordinates
function earSectorContainsSector(m: EarNode, p: EarNode): boolean {
    return earArea(m.prev, m, p.prev) < 0.0 && earArea(p.next, m, m.next) < 0.0;
}

// David Eberly's algorithm for finding a bridge between hole and outer polygon
function earFindHoleBridge(hole: EarNode, outerNode: EarNode): EarNode | null {
    let p = outerNode;
    const hx = hole.x;
    const hy = hole.y;
    let qx: number = -Infinity;
    let m: EarNode | null = null;
    if (earEquals(hole, p)) {
        return p;
    }
    do {
        if (earEquals(hole, p.next)) {
            return p.next;
        } else if (hy <= p.y && hy >= p.next.y && p.next.y != p.y) {
            const x = p.x + (hy - p.y) * (p.next.x - p.x) / (p.next.y - p.y);
            if (x <= hx && x > qx) {
                qx = x;
                m = p.x < p.next.x ? p : p.next;
                if (x == hx) {
                    return m;
                }
            }
        }
        p = p.next;
    } while (p !== outerNode);
    if (m === null) {
        return null;
    }
    let mm = earNN(m);
    const stop = mm;
    const mx = mm.x;
    const my = mm.y;
    let tanMin: number = Infinity;
    p = mm;
    do {
        if (hx >= p.x && p.x >= mx && hx != p.x &&
            earPointInTriangle(hy < my ? hx : qx, hy, mx, my, hy < my ? qx : hx, hy, p.x, p.y)) {
            const tan = Math.abs(hy - p.y) / (hx - p.x);
            if (earLocallyInside(p, hole) &&
                (tan < tanMin || (tan == tanMin && (p.x > mm.x || (p.x == mm.x && earSectorContainsSector(mm, p)))))) {
                mm = p;
                tanMin = tan;
            }
        }
        p = p.next;
    } while (p !== stop);
    return mm;
}

// find a bridge between vertices that connects hole with an outer ring and link it
function earEliminateHole(hole: EarNode, outerNode: EarNode): EarNode {
    const bridge = earFindHoleBridge(hole, outerNode);
    if (bridge === null) {
        return outerNode;
    }
    const br = earNN(bridge);
    const bridgeReverse = earSplitPolygon(br, hole);
    earFilterPoints(bridgeReverse, bridgeReverse.next);
    return earFilterPoints(br, br.next);
}

// link every hole into the outer loop, producing a single-ring polygon without holes
function earEliminateHoles(data: number[], holeIndices: int[], outerNodeIn: EarNode): EarNode {
    let outerNode = outerNodeIn;
    const queue: EarNode[] = [];
    const len: int = holeIndices.length;
    for (let i: int = 0; i < len; i++) {
        const start: int = holeIndices[i] * 2;
        const end: int = i < len - 1 ? holeIndices[i + 1] * 2 : data.length;
        const list = earNN(earLinkedList(data, start, end, false));
        if (list === list.next) {
            list.steiner = true;
        }
        queue.push(earGetLeftmost(list));
    }
    // Array.prototype.sort is stable: a stable insertion sort with the same comparator gives the same order
    for (let i: int = 1; i < queue.length; i++) {
        const item = queue[i];
        let j: int = i - 1;
        while (j >= 0 && earCompareXYSlope(queue[j], item) > 0.0) {
            queue[j + 1] = queue[j];
            j--;
        }
        queue[j + 1] = item;
    }
    for (let i: int = 0; i < queue.length; i++) {
        outerNode = earEliminateHole(queue[i], outerNode);
    }
    return outerNode;
}

// earcut(data, holeIndices, 2): flat [x0,y0, x1,y1, ...] input, flat triangle vertex indices out
export function earcut(data: number[], holeIndices: int[]): int[] {
    const hasHoles = holeIndices.length > 0;
    const outerLen: int = hasHoles ? holeIndices[0] * 2 : data.length;
    const outer = earLinkedList(data, 0, outerLen, true);
    const triangles: int[] = [];
    if (outer === null) {
        return triangles;
    }
    let outerNode = earNN(outer);
    if (outerNode.next === outerNode.prev) {
        return triangles;
    }
    let minX: number = 0.0;
    let minY: number = 0.0;
    let invSize: number = 0.0;
    if (hasHoles) {
        outerNode = earEliminateHoles(data, holeIndices, outerNode);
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
    earcutLinked(outerNode, triangles, minX, minY, invSize, 0);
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

    getLengths(): number[] {
        const divisions: int = this.arcLengthDivisions;
        if (this.arcLengths.length == divisions + 1) {
            return this.arcLengths;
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
        return cache;
    }

    getLength(): number {
        const lengths = this.getLengths();
        return lengths[lengths.length - 1];
    }

    getUtoTmapping(u: number): number {
        const arcLengths = this.getLengths();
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
            normals.push(ni);
            binormals.push(extrCross3(tangents[i], ni));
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
        const t = points[a];
        points[a] = points[b];
        points[b] = t;
        a++;
        b--;
    }
}

function extrMergeOverlappingPoints(points: ExtrVec2[]) {
    const THRESHOLD: number = 1e-10;
    const THRESHOLD_SQ = THRESHOLD * THRESHOLD;
    let prevPos = points[0];
    let i: int = 1;
    while (i <= points.length) {
        const currentIndex: int = i % points.length;
        const currentPos = points[currentIndex];
        const dx = currentPos.x - prevPos.x;
        const dy = currentPos.y - prevPos.y;
        const distSq = dx * dx + dy * dy;
        const scalingFactorSqrt = extrMax(extrMax(Math.abs(currentPos.x), Math.abs(currentPos.y)),
            extrMax(Math.abs(prevPos.x), Math.abs(prevPos.y)));
        const thresholdSqScaled = THRESHOLD_SQ * scalingFactorSqrt * scalingFactorSqrt;
        if (distSq <= thresholdSqScaled) {
            points.splice(currentIndex, 1);
            continue;
        }
        prevPos = currentPos;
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
    let vertices = extrPathPoints(points);
    const holes: ExtrVec2[][] = [];
    for (let h: int = 0; h < holesIn.length; h++) {
        holes.push(extrPathPoints(holesIn[h]));
    }
    const reverse = !extrIsClockWise(vertices);
    if (reverse) {
        extrReverse(vertices);
        for (let h: int = 0; h < holes.length; h++) {
            if (extrIsClockWise(holes[h])) {
                extrReverse(holes[h]);
            }
        }
    }
    extrMergeOverlappingPoints(vertices);
    for (let h: int = 0; h < holes.length; h++) {
        extrMergeOverlappingPoints(holes[h]);
    }
    const numHoles: int = holes.length;
    const contour = vertices;   // vertices gets the hole points too; contour only the outline
    if (numHoles > 0) {
        const all: ExtrVec2[] = [];
        for (let i: int = 0; i < contour.length; i++) {
            all.push(contour[i]);
        }
        for (let h: int = 0; h < numHoles; h++) {
            const ahole = holes[h];
            for (let i: int = 0; i < ahole.length; i++) {
                all.push(ahole[i]);
            }
        }
        vertices = all;
    }
    const vlen: int = vertices.length;

    const contourMovements = extrMovements(contour);
    const holesMovements: ExtrVec2[][] = [];
    const verticesMovements: ExtrVec2[] = [];
    for (let i: int = 0; i < contourMovements.length; i++) {
        verticesMovements.push(contourMovements[i]);
    }
    for (let h: int = 0; h < numHoles; h++) {
        const oneHoleMovements = extrMovements(holes[h]);
        holesMovements.push(oneHoleMovements);
        for (let i: int = 0; i < oneHoleMovements.length; i++) {
            verticesMovements.push(oneHoleMovements[i]);
        }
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
        const vert = bevelEnabled ? extrScalePt2(vertices[i], verticesMovements[i], bs0) : vertices[i];
        bld.v(vert.x, vert.y, 0.0);
    }
    // stepped vertices, including front facing vertices
    const stf: number = steps;
    for (let s: int = 1; s <= steps; s++) {
        const fs: number = s;
        for (let i: int = 0; i < vlen; i++) {
            const vert = bevelEnabled ? extrScalePt2(vertices[i], verticesMovements[i], bs0) : vertices[i];
            bld.v(vert.x, vert.y, depth / stf * fs);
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
        const wall = w == 0 ? contour : holes[w - 1];
        let i: int = wall.length - 1;
        while (i >= 0) {
            const j: int = i;
            let k: int = i - 1;
            if (k < 0) {
                k = wall.length - 1;
            }
            for (let s: int = 0; s < layers; s++) {
                const slen1: int = vlen * s;
                const slen2: int = vlen * (s + 1);
                bld.f4(layeroffset + j + slen1, layeroffset + k + slen1, layeroffset + k + slen2, layeroffset + j + slen2);
            }
            i--;
        }
        layeroffset += wall.length;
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
