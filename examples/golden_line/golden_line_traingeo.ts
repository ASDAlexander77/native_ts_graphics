// The Golden Line's train geometry toolkit: a port of golden-line's src/train/geo.js and livery.js
// (github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)), with the
// three.js r187 primitives it leans on (BoxGeometry, RoundedBoxGeometry, SphereGeometry, TorusGeometry,
// MIT License, Copyright (c) 2010-2025 three.js authors) ported alongside so the meshes come out the same.
// Extrusions, tubes and polygon triangulation live in examples/golden_line/golden_line_extrude.ts.
//
// Parts are raw indexed triangles (CCW seen from outside); buckets merge parts with per-vertex material data.

import { RawGeometry, CatmullRomCurve3, tubeGeometry, extrudeGeometry, triangulateShape } from "./golden_line_extrude";

export type VFn = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number) => number[];
export type PFn = (x: number, y: number, z: number) => number[];
export type UVFn = (u: number, v: number) => number[];
export type MapFn = (a: number, b: number) => number[];

export function geoSign(x: number): number {
    if (x > 0.0) return 1.0;
    if (x < 0.0) return -1.0;
    return 0.0;
}

export function geoHypot3(x: number, y: number, z: number): number {
    return Math.sqrt(x * x + y * y + z * z);
}

// ---------------------------------------------------------------- affine transforms (3x4, row major)

export function mTranslate(x: number, y: number, z: number): number[] {
    return [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z];
}
export function mRotX(a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    return [1.0, 0.0, 0.0, 0.0, 0.0, c, -s, 0.0, 0.0, s, c, 0.0];
}
export function mRotY(a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0];
}
export function mRotZ(a: number): number[] {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, -s, 0.0, 0.0, s, c, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
}
export function mScale(x: number, y: number, z: number): number[] {
    return [x, 0.0, 0.0, 0.0, 0.0, y, 0.0, 0.0, 0.0, 0.0, z, 0.0];
}
/** Rotation matrix of a quaternion (x, y, z, w), as Matrix4.makeRotationFromQuaternion. */
export function mQuat(x: number, y: number, z: number, w: number): number[] {
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    return [
        1.0 - (yy + zz), xy - wz, xz + wy, 0.0,
        xy + wz, 1.0 - (xx + zz), yz - wx, 0.0,
        xz - wy, yz + wx, 1.0 - (xx + yy), 0.0,
    ];
}
/** Quaternion turning +Y onto the unit vector d (Quaternion.setFromUnitVectors). */
export function quatFromUp(dx: number, dy: number, dz: number): number[] {
    let r = dy + 1.0;
    let x = 0.0, y = 0.0, z = 0.0;
    if (r < 2.220446049250313e-16) {
        r = 0.0;
        x = 0.0; y = 0.0; z = 1.0;
    } else {
        x = dz; y = 0.0; z = -dx;
    }
    const l = Math.sqrt(x * x + y * y + z * z + r * r);
    if (l === 0.0) return [0.0, 0.0, 0.0, 1.0];
    return [x / l, y / l, z / l, r / l];
}
/** The rotation from +Y onto the unit vector d. */
export function mFromUp(dx: number, dy: number, dz: number): number[] {
    const q = quatFromUp(dx, dy, dz);
    return mQuat(q[0], q[1], q[2], q[3]);
}

// ---------------------------------------------------------------- parts

/**
 * Copies the first n numbers of a callback's result into dst. (Under -mm=own a callback's result
 * cannot be held in a local here: given straight to this function it is read at once.)
 */
export function geoTake(dst: number[], r: number[], n: int): void {
    for (let q = 0; q < n; q++) dst[q] = r[q];
}

/** Appends the 2D points of a callback's result to dst, flattened. */
function geoTakePoints(dst: number[], pts: number[][]): void {
    for (let q = 0; q < pts.length; q++) { dst.push(pts[q][0]); dst.push(pts[q][1]); }
}

@final
export class Part {
    p: number[] = [];
    n: number[] = [];
    t: number[] = [];
    i: number[] = [];

    count(): int { return this.p.length / 3; }

    vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): int {
        this.p.push(x); this.p.push(y); this.p.push(z);
        this.n.push(nx); this.n.push(ny); this.n.push(nz);
        this.t.push(u); this.t.push(v);
        return this.p.length / 3 - 1;
    }
    vertA(q: number[], u: number, v: number): int {
        return this.vert(q[0], q[1], q[2], 0.0, 1.0, 0.0, u, v);
    }
    tri(a: int, b: int, c: int): this {
        this.i.push(a); this.i.push(b); this.i.push(c);
        return this;
    }
    quad(a: int, b: int, c: int, d: int): this {
        this.i.push(a); this.i.push(b); this.i.push(c);
        this.i.push(a); this.i.push(c); this.i.push(d);
        return this;
    }
    clone(): Part {
        const q = new Part();
        for (let k = 0; k < this.p.length; k++) { q.p.push(this.p[k]); q.n.push(this.n[k]); }
        for (let k = 0; k < this.t.length; k++) q.t.push(this.t[k]);
        for (let k = 0; k < this.i.length; k++) q.i.push(this.i[k]);
        return q;
    }
    append(other: Part): this {
        const base = this.count();
        for (let k = 0; k < other.p.length; k++) { this.p.push(other.p[k]); this.n.push(other.n[k]); }
        for (let k = 0; k < other.t.length; k++) this.t.push(other.t[k]);
        for (let k = 0; k < other.i.length; k++) this.i.push(other.i[k] + base);
        return this;
    }
    apply(m: number[]): this {
        // normal matrix: inverse transpose of the linear part = cofactors / det
        const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], k = m[10];
        const c00 = e * k - f * h, c01 = f * g - d * k, c02 = d * h - e * g;
        const c10 = c * h - b * k, c11 = a * k - c * g, c12 = b * g - a * h;
        const c20 = b * f - c * e, c21 = c * d - a * f, c22 = a * e - b * d;
        const det = a * c00 + b * c01 + c * c02;
        const p = this.p, n = this.n;
        for (let q = 0; q < p.length; q += 3) {
            const x = p[q], y = p[q + 1], z = p[q + 2];
            p[q] = a * x + b * y + c * z + m[3];
            p[q + 1] = d * x + e * y + f * z + m[7];
            p[q + 2] = g * x + h * y + k * z + m[11];
            const nx = n[q], ny = n[q + 1], nz = n[q + 2];
            let ox = c00 * nx + c01 * ny + c02 * nz;
            let oy = c10 * nx + c11 * ny + c12 * nz;
            let oz = c20 * nx + c21 * ny + c22 * nz;
            if (det < 0.0) { ox = -ox; oy = -oy; oz = -oz; }
            const l = geoHypot3(ox, oy, oz);
            if (l > 0.0) { ox /= l; oy /= l; oz /= l; }
            n[q] = ox; n[q + 1] = oy; n[q + 2] = oz;
        }
        if (det < 0.0) this.flipWinding();
        return this;
    }
    flipWinding(): this {
        const ix = this.i;
        for (let k = 0; k < ix.length; k += 3) { const t = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = t; }
        return this;
    }
    /** Turn the surface inside out. */
    flip(): this {
        for (let k = 0; k < this.n.length; k++) this.n[k] = -this.n[k];
        this.flipWinding();
        return this;
    }
    at(x: number, y: number, z: number): this { this.apply(mTranslate(x, y, z)); return this; }
    rx(a: number): this { this.apply(mRotX(a)); return this; }
    ry(a: number): this { this.apply(mRotY(a)); return this; }
    rz(a: number): this { this.apply(mRotZ(a)); return this; }
    scale(x: number, y: number, z: number): this { this.apply(mScale(x, y, z)); return this; }
    /** Turn a +Y-axis part so its axis lies along AX_X, AX_Y or AX_Z (toAxis as a method). */
    axis(axis: int): this {
        if (axis === AX_Z) this.rx(Math.PI / 2.0);
        else if (axis === AX_X) this.rz(-Math.PI / 2.0);
        return this;
    }
    /** A copy reflected through the x = 0 plane. */
    mirrorX(): Part { return this.clone().apply(mScale(-1.0, 1.0, 1.0)); }
    /** Move every vertex through fn(x, y, z) -> [x, y, z], then rebuild smooth normals if asked. */
    warp(fn: PFn, recompute: boolean): this {
        const r: number[] = [0.0, 0.0, 0.0];
        for (let k = 0; k < this.p.length; k += 3) {
            geoTake(r, fn(this.p[k], this.p[k + 1], this.p[k + 2]), 3);
            this.p[k] = r[0]; this.p[k + 1] = r[1]; this.p[k + 2] = r[2];
        }
        if (recompute) this.computeNormals();
        return this;
    }
    computeNormals(): this {
        const p = this.p, n = this.n, ix = this.i;
        for (let k = 0; k < n.length; k++) n[k] = 0.0;
        for (let k = 0; k < ix.length; k += 3) {
            const a = ix[k] * 3, b = ix[k + 1] * 3, c = ix[k + 2] * 3;
            const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
            const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
            const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
            n[a] += x; n[a + 1] += y; n[a + 2] += z;
            n[b] += x; n[b + 1] += y; n[b + 2] += z;
            n[c] += x; n[c + 1] += y; n[c + 2] += z;
        }
        for (let k = 0; k < n.length; k += 3) {
            let l = geoHypot3(n[k], n[k + 1], n[k + 2]);
            if (l === 0.0) l = 1.0;
            n[k] /= l; n[k + 1] /= l; n[k + 2] /= l;
            if (n[k] === 0.0 && n[k + 1] === 0.0 && n[k + 2] === 0.0) n[k + 1] = 1.0;
        }
        return this;
    }
    /** Split into flat-shaded triangles. */
    faceted(): Part {
        const q = new Part();
        for (let k = 0; k < this.i.length; k += 3) {
            const base = q.count();
            for (let j = 0; j < 3; j++) {
                const v = this.i[k + j];
                q.vert(this.p[v * 3], this.p[v * 3 + 1], this.p[v * 3 + 2], 0.0, 1.0, 0.0, this.t[v * 2], this.t[v * 2 + 1]);
            }
            q.tri(base, base + 1, base + 2);
        }
        q.computeNormals();
        return q;
    }
}

/** A part from three-style attribute arrays, rounded to float32 the way a BufferAttribute stores them. */
export function fromRaw(g: RawGeometry): Part {
    const part = new Part();
    const count: int = g.p.length / 3;
    for (let k = 0; k < count; k++) {
        part.vert(Math.fround(g.p[k * 3]), Math.fround(g.p[k * 3 + 1]), Math.fround(g.p[k * 3 + 2]),
            Math.fround(g.n[k * 3]), Math.fround(g.n[k * 3 + 1]), Math.fround(g.n[k * 3 + 2]),
            Math.fround(g.t[k * 2]), Math.fround(g.t[k * 2 + 1]));
    }
    if (g.i.length > 0) { for (let k = 0; k < g.i.length; k++) part.i.push(g.i[k]); }
    else { for (let k = 0; k < count; k++) part.i.push(k); }
    return part;
}

// ---------------------------------------------------------------- three.js primitives

function boxPlane(g: RawGeometry, u: int, v: int, w: int, udir: number, vdir: number, width: number, height: number, depth: number, gridX: int, gridY: int): void {
    const segW = width / gridX, segH = height / gridY;
    const base: int = g.p.length / 3;
    const gridX1 = gridX + 1, gridY1 = gridY + 1;
    const vec: number[] = [0.0, 0.0, 0.0];
    for (let iy = 0; iy < gridY1; iy++) {
        const y = iy * segH - height / 2.0;
        for (let ix = 0; ix < gridX1; ix++) {
            const x = ix * segW - width / 2.0;
            vec[u] = x * udir; vec[v] = y * vdir; vec[w] = depth / 2.0;
            g.p.push(vec[0]); g.p.push(vec[1]); g.p.push(vec[2]);
            vec[u] = 0.0; vec[v] = 0.0; vec[w] = depth > 0.0 ? 1.0 : -1.0;
            g.n.push(vec[0]); g.n.push(vec[1]); g.n.push(vec[2]);
            g.t.push(ix / gridX); g.t.push(1.0 - iy / gridY);
        }
    }
    for (let iy = 0; iy < gridY; iy++) {
        for (let ix = 0; ix < gridX; ix++) {
            const a = base + ix + gridX1 * iy;
            const b = base + ix + gridX1 * (iy + 1);
            const c = base + (ix + 1) + gridX1 * (iy + 1);
            const d = base + (ix + 1) + gridX1 * iy;
            g.i.push(a); g.i.push(b); g.i.push(d);
            g.i.push(b); g.i.push(c); g.i.push(d);
        }
    }
}

export function boxGeometry(width: number, height: number, depth: number, sx: int, sy: int, sz: int): RawGeometry {
    const g = new RawGeometry();
    boxPlane(g, 2, 1, 0, -1.0, -1.0, depth, height, width, sz, sy);
    boxPlane(g, 2, 1, 0, 1.0, -1.0, depth, height, -width, sz, sy);
    boxPlane(g, 0, 2, 1, 1.0, 1.0, width, depth, height, sx, sz);
    boxPlane(g, 0, 2, 1, 1.0, -1.0, width, depth, -height, sx, sz);
    boxPlane(g, 0, 1, 2, 1.0, -1.0, width, height, depth, sx, sy);
    boxPlane(g, 0, 1, 2, -1.0, -1.0, width, height, -depth, sx, sy);
    return g;
}

function roundUv(fx: number, fy: number, fz: number, nx: number, ny: number, nz: number, uvAxis: int, projAxis: int, radius: number, side: number): number {
    const totArc = 2.0 * Math.PI * radius / 4.0;
    const centre = Math.max(side - 2.0 * radius, 0.0);
    const halfArc = Math.PI / 4.0;
    const t: number[] = [nx, ny, nz];
    t[projAxis] = 0.0;
    let l = geoHypot3(t[0], t[1], t[2]);
    if (l === 0.0) l = 1.0;
    t[0] /= l; t[1] /= l; t[2] /= l;
    const arcUv = 0.5 * totArc / (totArc + centre);
    // angleTo(faceDir): both unit (or t zero)
    const denom = Math.sqrt((t[0] * t[0] + t[1] * t[1] + t[2] * t[2]) * (fx * fx + fy * fy + fz * fz));
    let angle = Math.PI / 2.0;
    if (denom !== 0.0) {
        const th = (t[0] * fx + t[1] * fy + t[2] * fz) / denom;
        angle = Math.acos(Math.min(1.0, Math.max(-1.0, th)));
    }
    const arcAngle = 1.0 - angle / halfArc;
    if (geoSign(t[uvAxis]) === 1.0) return arcAngle * arcUv;
    const lenUv = centre / (totArc + centre);
    return lenUv + arcUv + arcUv * (1.0 - arcAngle);
}

export function roundedBoxGeometry(width: number, height: number, depth: number, segments: int, radiusIn: number): RawGeometry {
    const total = segments * 2 + 1;
    const radius = Math.min(Math.min(width / 2.0, height / 2.0), Math.min(depth / 2.0, radiusIn));
    const unit = boxGeometry(1.0, 1.0, 1.0, total, total, total);
    const g = new RawGeometry();
    // toNonIndexed, positions as float32
    for (let k = 0; k < unit.i.length; k++) {
        const v = unit.i[k];
        g.p.push(Math.fround(unit.p[v * 3])); g.p.push(Math.fround(unit.p[v * 3 + 1])); g.p.push(Math.fround(unit.p[v * 3 + 2]));
        g.n.push(0.0); g.n.push(0.0); g.n.push(0.0);
        g.t.push(0.0); g.t.push(0.0);
    }
    const bx = width / 2.0 - radius, by = height / 2.0 - radius, bz = depth / 2.0 - radius;
    const faceTris: number = g.p.length / 6;
    const half = 0.5 / total;
    for (let i = 0, j = 0; i < g.p.length; i += 3, j += 2) {
        const px = g.p[i], py = g.p[i + 1], pz = g.p[i + 2];
        let nx = px - geoSign(px) * half, ny = py - geoSign(py) * half, nz = pz - geoSign(pz) * half;
        let l = geoHypot3(nx, ny, nz);
        if (l === 0.0) l = 1.0;
        nx /= l; ny /= l; nz /= l;
        g.p[i] = bx * geoSign(px) + nx * radius;
        g.p[i + 1] = by * geoSign(py) + ny * radius;
        g.p[i + 2] = bz * geoSign(pz) + nz * radius;
        g.n[i] = nx; g.n[i + 1] = ny; g.n[i + 2] = nz;
        const side: int = Math.floor(i / faceTris);
        if (side === 0) {
            g.t[j] = roundUv(1.0, 0.0, 0.0, nx, ny, nz, 2, 1, radius, depth);
            g.t[j + 1] = 1.0 - roundUv(1.0, 0.0, 0.0, nx, ny, nz, 1, 2, radius, height);
        } else if (side === 1) {
            g.t[j] = 1.0 - roundUv(-1.0, 0.0, 0.0, nx, ny, nz, 2, 1, radius, depth);
            g.t[j + 1] = 1.0 - roundUv(-1.0, 0.0, 0.0, nx, ny, nz, 1, 2, radius, height);
        } else if (side === 2) {
            g.t[j] = 1.0 - roundUv(0.0, 1.0, 0.0, nx, ny, nz, 0, 2, radius, width);
            g.t[j + 1] = roundUv(0.0, 1.0, 0.0, nx, ny, nz, 2, 0, radius, depth);
        } else if (side === 3) {
            g.t[j] = 1.0 - roundUv(0.0, -1.0, 0.0, nx, ny, nz, 0, 2, radius, width);
            g.t[j + 1] = 1.0 - roundUv(0.0, -1.0, 0.0, nx, ny, nz, 2, 0, radius, depth);
        } else if (side === 4) {
            g.t[j] = 1.0 - roundUv(0.0, 0.0, 1.0, nx, ny, nz, 0, 1, radius, width);
            g.t[j + 1] = 1.0 - roundUv(0.0, 0.0, 1.0, nx, ny, nz, 1, 0, radius, height);
        } else {
            g.t[j] = roundUv(0.0, 0.0, -1.0, nx, ny, nz, 0, 1, radius, width);
            g.t[j + 1] = 1.0 - roundUv(0.0, 0.0, -1.0, nx, ny, nz, 1, 0, radius, height);
        }
    }
    return g;
}

export function sphereGeometry(radius: number, widthSeg: int, heightSeg: int): RawGeometry {
    const ws: int = Math.max(3, widthSeg), hs: int = Math.max(2, heightSeg);
    const g = new RawGeometry();
    const rowStart: int[] = [];
    let index: int = 0;
    for (let iy = 0; iy <= hs; iy++) {
        const v = iy / hs;
        const theta = v * Math.PI;
        const y = radius * Math.cos(theta);
        const ring = Math.sqrt(radius * radius - y * y);
        let uOff = 0.0;
        if (iy === 0) uOff = 0.5 / ws;
        else if (iy === hs) uOff = -0.5 / ws;
        rowStart.push(index);
        for (let ix = 0; ix <= ws; ix++) {
            const u = ix / ws;
            const phi = u * Math.PI * 2.0;
            const x = -ring * Math.cos(phi), z = ring * Math.sin(phi);
            g.p.push(x); g.p.push(y); g.p.push(z);
            let l = geoHypot3(x, y, z);
            if (l === 0.0) l = 1.0;
            g.n.push(x / l); g.n.push(y / l); g.n.push(z / l);
            g.t.push(u + uOff); g.t.push(1.0 - v);
            index++;
        }
    }
    for (let iy = 0; iy < hs; iy++) {
        for (let ix = 0; ix < ws; ix++) {
            const a = rowStart[iy] + ix + 1, b = rowStart[iy] + ix;
            const c = rowStart[iy + 1] + ix, d = rowStart[iy + 1] + ix + 1;
            if (iy !== 0) { g.i.push(a); g.i.push(b); g.i.push(d); }
            if (iy !== hs - 1) { g.i.push(b); g.i.push(c); g.i.push(d); }
        }
    }
    return g;
}

export function torusGeometry(R: number, r: number, radial: int, tubular: int, arc: number): RawGeometry {
    const g = new RawGeometry();
    for (let j = 0; j <= radial; j++) {
        const v = (j / radial) * Math.PI * 2.0;
        for (let i = 0; i <= tubular; i++) {
            const u = i / tubular * arc;
            const x = (R + r * Math.cos(v)) * Math.cos(u);
            const y = (R + r * Math.cos(v)) * Math.sin(u);
            const z = r * Math.sin(v);
            g.p.push(x); g.p.push(y); g.p.push(z);
            const nx = x - R * Math.cos(u), ny = y - R * Math.sin(u);
            let l = geoHypot3(nx, ny, z);
            if (l === 0.0) l = 1.0;
            g.n.push(nx / l); g.n.push(ny / l); g.n.push(z / l);
            g.t.push(i / tubular); g.t.push(j / radial);
        }
    }
    for (let j = 1; j <= radial; j++) {
        for (let i = 1; i <= tubular; i++) {
            const a = (tubular + 1) * j + i - 1;
            const b = (tubular + 1) * (j - 1) + i - 1;
            const c = (tubular + 1) * (j - 1) + i;
            const d = (tubular + 1) * j + i;
            g.i.push(a); g.i.push(b); g.i.push(d);
            g.i.push(b); g.i.push(c); g.i.push(d);
        }
    }
    return g;
}

// ---------------------------------------------------------------- geo.js

/** Box centred on the origin; r > 0 rounds every edge. */
export function box(w: number, h: number, d: number, r: number, seg: int): Part {
    const radius = Math.min(r, Math.min(Math.min(w, h), d) * 0.49);
    if (radius > 0.0) return fromRaw(roundedBoxGeometry(w, h, d, seg, radius));
    return fromRaw(boxGeometry(w, h, d, 1, 1, 1));
}
export function boxS(w: number, h: number, d: number): Part { return box(w, h, d, 0.0, 2); }
export function boxR(w: number, h: number, d: number, r: number): Part { return box(w, h, d, r, 2); }

/** Box from min/max corners. */
export function slab(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, r: number, seg: int): Part {
    return box(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), r, seg).at((x0 + x1) / 2.0, (y0 + y1) / 2.0, (z0 + z1) / 2.0);
}
export function slabS(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Part {
    return slab(x0, x1, y0, y1, z0, z1, 0.0, 2);
}

function denseSteps(v: number, step: number): int {
    return Math.max(1, Math.ceil(v / step));
}
export function boxDense(w: number, h: number, d: number, step: number): Part {
    return fromRaw(boxGeometry(w, h, d, denseSteps(w, step), denseSteps(h, step), denseSteps(d, step)));
}
export function slabDense(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, step: number): Part {
    return boxDense(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), step).at((x0 + x1) / 2.0, (y0 + y1) / 2.0, (z0 + z1) / 2.0);
}

function latheRing(part: Part, seg: int, a0: number, a1: number, r: number, y: number, nr: number, ny: number, v: number): int {
    const start = part.count();
    for (let j = 0; j <= seg; j++) {
        const a = a0 + ((a1 - a0) * j) / seg;
        const s = Math.sin(a), c = Math.cos(a);
        part.vert(r * s, y, r * c, nr * s, ny, nr * c, j / seg, v);
    }
    return start;
}

const LATHE_NONE: number[] = [];

function latheBlend(nk: number[], other: number[], crease: number): number[] {
    if (other.length === 0) return [nk[0], nk[1]];
    const dot = nk[0] * other[0] + nk[1] * other[1];
    if (dot < Math.cos(crease)) return [nk[0], nk[1]];
    const x = nk[0] + other[0], y = nk[1] + other[1];
    let l = Math.sqrt(x * x + y * y);
    if (l === 0.0) l = 1.0;
    return [x / l, y / l];
}

/**
 * Revolve a profile [[radius, height], ...] about +Y. Going "up" the profile, the surface faces outward.
 * Corners sharper than `crease` get split normals.
 */
export function latheFull(profile: number[][], seg: int, crease: number, a0: number, a1: number): Part {
    const part = new Part();
    const norms: number[][] = [];
    for (let k = 0; k < profile.length - 1; k++) {
        const dr = profile[k + 1][0] - profile[k][0], dy = profile[k + 1][1] - profile[k][1];
        const l = Math.sqrt(dr * dr + dy * dy);
        if (l < 1e-7) norms.push([]);
        else norms.push([dy / l, -dr / l]);
    }
    let vAccum = 0.0;
    for (let k = 0; k < profile.length - 1; k++) {
        if (norms[k].length === 0) continue;
        let prev = -1;
        for (let q = k - 1; q >= 0; q--) { if (norms[q].length > 0) { prev = q; break; } }
        let next = -1;
        for (let q = k + 1; q < norms.length; q++) { if (norms[q].length > 0) { next = q; break; } }
        const na = latheBlend(norms[k], prev >= 0 ? norms[prev] : LATHE_NONE, crease);
        const nb = latheBlend(norms[k], next >= 0 ? norms[next] : LATHE_NONE, crease);
        const dr = profile[k + 1][0] - profile[k][0], dy = profile[k + 1][1] - profile[k][1];
        const len = Math.sqrt(dr * dr + dy * dy);
        const lo = latheRing(part, seg, a0, a1, profile[k][0], profile[k][1], na[0], na[1], vAccum);
        vAccum += len;
        const hi = latheRing(part, seg, a0, a1, profile[k + 1][0], profile[k + 1][1], nb[0], nb[1], vAccum);
        for (let j = 0; j < seg; j++) part.quad(lo + j, lo + j + 1, hi + j + 1, hi + j);
    }
    return part;
}
export function lathe(profile: number[][], seg: int, crease: number): Part {
    return latheFull(profile, seg, crease, 0.0, Math.PI * 2.0);
}
export function lathe7(profile: number[][], seg: int): Part {
    return latheFull(profile, seg, 0.7, 0.0, Math.PI * 2.0);
}

/** Turn a +Y-axis part so its axis lies along 'x', 'y' or 'z' (0, 1, 2). */
export const AX_X: int = 0;
export const AX_Y: int = 1;
export const AX_Z: int = 2;
@lends("part")
export function toAxis(part: Part, axis: int): Part {
    if (axis === AX_Z) part.rx(Math.PI / 2.0);
    else if (axis === AX_X) part.rz(-Math.PI / 2.0);
    return part;
}

/** Capped cylinder (or cone: r at -len/2, r2 at +len/2) centred on the origin. */
export function cone(r: number, len: number, seg: int, axis: int, r2: number): Part {
    const h = len / 2.0;
    return lathe([[0.0, -h], [r, -h], [r2, h], [0.0, h]], seg, 0.5).axis(axis);
}
export function cyl(r: number, len: number, seg: int, axis: int): Part {
    return cone(r, len, seg, axis, r);
}

/** Cylinder (or cone) from point a to point b. */
export function rodBetween2(a: number[], b: number[], r: number, seg: int, r2: number): Part {
    let dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = geoHypot3(dx, dy, dz);
    const part = cone(r, len, seg, AX_Y, r2);
    if (len > 0.0) { dx /= len; dy /= len; dz /= len; }
    part.apply(mFromUp(dx, dy, dz));
    part.at((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0);
    return part;
}
export function rodBetween(a: number[], b: number[], r: number, seg: int): Part {
    return rodBetween2(a, b, r, seg, r);
}

export function tubeFull(points: number[][], r: number, radial: int, tubular: int, closed: boolean): Part {
    const curve = new CatmullRomCurve3(points, closed);
    let n = tubular;
    if (n <= 0) n = Math.max(8, Math.ceil(curve.getLength() / 0.06));
    const part = fromRaw(tubeGeometry(curve, n, r, radial, closed));
    if (!closed) {
        for (let e = 0; e < 2; e++) {
            const t = e === 0 ? 0.0 : 1.0, sign = e === 0 ? -1.0 : 1.0;
            const c = curve.getPointAt(t), d = curve.getTangentAt(t);
            const cap = lathe([[r, 0.0], [0.0, 0.0]], radial, 0.7);
            cap.apply(mFromUp(d[0] * sign, d[1] * sign, d[2] * sign));
            part.append(cap.at(c[0], c[1], c[2]));
        }
    }
    return part;
}
export function tube(points: number[][], r: number, radial: int): Part {
    return tubeFull(points, r, radial, 0, false);
}

export function torus(R: number, r: number, radial: int, tubular: int, arc: number): Part {
    return fromRaw(torusGeometry(R, r, radial, tubular, arc));
}

export function sphere(r: number, w: int, h: int): Part {
    return fromRaw(sphereGeometry(r, w, h));
}

/** Flip the whole part if its faces mostly disagree with hint(x, y, z) -> [nx, ny, nz]. */
@lends("part")
export function orient(part: Part, hint: PFn): Part {
    let score = 0.0;
    const h: number[] = [0.0, 0.0, 0.0];
    for (let k = 0; k < part.i.length; k += 3) {
        const p = part.p, ix = part.i;
        const a = ix[k] * 3, b = ix[k + 1] * 3, c = ix[k + 2] * 3;
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const cx = (p[a] + p[b] + p[c]) / 3.0, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3.0, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3.0;
        geoTake(h, hint(cx, cy, cz), 3);
        score += nx * h[0] + ny * h[1] + nz * h[2];
    }
    if (score < 0.0) part.flip();
    return part;
}

/**
 * Grid surface fn(u, v) -> [x, y, z] for u, v in [0, 1], facing hint(x, y, z) when given.
 * Texture coordinates are (u, v).
 */
export function surfaceRaw(fn: UVFn, nu: int, nv: int): Part {
    const part = new Part();
    const r: number[] = [0.0, 0.0, 0.0];
    for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
            geoTake(r, fn(i / nu, j / nv), 3);
            part.vert(r[0], r[1], r[2], 0.0, 1.0, 0.0, i / nu, j / nv);
        }
    }
    const w = nu + 1;
    for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
            const a = j * w + i;
            part.quad(a, a + 1, a + w + 1, a + w);
        }
    }
    part.computeNormals();
    return part;
}
export function surface(fn: UVFn, nu: int, nv: int, hint: PFn): Part {
    const part = surfaceRaw(fn, nu, nv);
    orient(part, hint);
    return part;
}

/** Flat polygon with holes. 2D points [a, b] are mapped by map(a, b) -> [x, y, z]; every face gets `normal`. */
export function polygon(outer: number[][], holes: number[][][], map: MapFn, normal: number[]): Part {
    const contour: number[][] = [];
    for (let k = 0; k < outer.length; k++) contour.push([outer[k][0], outer[k][1]]);
    const holeV: number[][][] = [];
    for (let h = 0; h < holes.length; h++) {
        const one: number[][] = [];
        for (let k = 0; k < holes[h].length; k++) one.push([holes[h][k][0], holes[h][k][1]]);
        holeV.push(one);
    }
    const faces = triangulateShape(contour, holeV);
    const part = new Part();
    const nx = normal[0], ny = normal[1], nz = normal[2];
    const flat: number[] = [];
    for (let k = 0; k < outer.length; k++) { flat.push(outer[k][0]); flat.push(outer[k][1]); }
    for (let h = 0; h < holes.length; h++) for (let k = 0; k < holes[h].length; k++) { flat.push(holes[h][k][0]); flat.push(holes[h][k][1]); }
    const r: number[] = [0.0, 0.0, 0.0];
    for (let k = 0; k < flat.length; k += 2) {
        const qa = flat[k], qb = flat[k + 1];
        geoTake(r, map(qa, qb), 3);
        part.vert(r[0], r[1], r[2], nx, ny, nz, qa, qb);
    }
    const p = part.p;
    for (let f = 0; f < faces.length; f++) {
        const fa: int = faces[f][0], fb: int = faces[f][1], fc: int = faces[f][2];
        const a = fa * 3, b = fb * 3, c = fc * 3;
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
        if (dot >= 0.0) part.tri(fa, fb, fc);
        else part.tri(fa, fc, fb);
    }
    return part;
}

/** Band between two 3D loops of equal length, flat shaded per quad (or smooth), facing hint(centroid). */
export function stripFull(loopA: number[][], loopB: number[][], hint: PFn, closed: boolean, smooth: boolean): Part {
    const part = new Part();
    const n = loopA.length;
    const last = closed ? n : n - 1;
    if (smooth) {
        for (let k = 0; k < n; k++) {
            part.vertA(loopA[k], k / n, 0.0);
            part.vertA(loopB[k], k / n, 1.0);
        }
        for (let k = 0; k < last; k++) {
            const a = k * 2, b = ((k + 1) % n) * 2;
            part.quad(a, b, b + 1, a + 1);
        }
        part.computeNormals();
        orient(part, hint);
        return part;
    }
    // The loops are read before the first hint call, which -mm=own takes as able to free them.
    const fa: number[] = [], fb: number[] = [];
    for (let k = 0; k < n; k++) {
        fa.push(loopA[k][0]); fa.push(loopA[k][1]); fa.push(loopA[k][2]);
        fb.push(loopB[k][0]); fb.push(loopB[k][1]); fb.push(loopB[k][2]);
    }
    for (let k = 0; k < last; k++) {
        const m = (k + 1) % n;
        const q = new Part();
        q.vert(fa[k * 3], fa[k * 3 + 1], fa[k * 3 + 2], 0.0, 1.0, 0.0, k / n, 0.0);
        q.vert(fa[m * 3], fa[m * 3 + 1], fa[m * 3 + 2], 0.0, 1.0, 0.0, (k + 1) / n, 0.0);
        q.vert(fb[m * 3], fb[m * 3 + 1], fb[m * 3 + 2], 0.0, 1.0, 0.0, (k + 1) / n, 1.0);
        q.vert(fb[k * 3], fb[k * 3 + 1], fb[k * 3 + 2], 0.0, 1.0, 0.0, k / n, 1.0);
        q.quad(0, 1, 2, 3);
        q.computeNormals();
        orient(q, hint);
        part.append(q);
    }
    return part;
}
export function strip(loopA: number[][], loopB: number[][], hint: PFn): Part {
    return stripFull(loopA, loopB, hint, true, false);
}

/** Rounded rectangle outline, counter-clockwise, with a fixed point count so loops can be bridged. */
export function roundedRect(cx: number, cy: number, w: number, h: number, r: number, cs: int): number[][] {
    const rad = Math.max(0.001, Math.min(r, Math.min(w / 2.0 - 0.0005, h / 2.0 - 0.0005)));
    const hw = w / 2.0 - rad, hh = h / 2.0 - rad;
    const pts: number[][] = [];
    const corners: number[][] = [[hw, -hh, -Math.PI / 2.0], [hw, hh, 0.0], [-hw, hh, Math.PI / 2.0], [-hw, -hh, Math.PI]];
    for (let c = 0; c < 4; c++) {
        const ox = corners[c][0], oy = corners[c][1], start = corners[c][2];
        for (let k = 0; k <= cs; k++) {
            const a = start + (Math.PI / 2.0) * (k / cs);
            pts.push([cx + ox + Math.cos(a) * rad, cy + oy + Math.sin(a) * rad]);
        }
    }
    return pts;
}

export function ellipsePts(cx: number, cy: number, rx: number, ry: number, n: int): number[][] {
    const pts: number[][] = [];
    for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2.0;
        pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
    return pts;
}

export type OutlineFn = (offset: number) => number[][];
export type Map3Fn = (a: number, b: number, h: number) => number[];

/**
 * A moulding swept round an outline. `outline(offset)` returns the loop grown by `offset`; `profile` is
 * [[offset, height], ...] from outside to inside; map(a, b, height) places it; `up` is the +height direction.
 */
export function moulding(outline: OutlineFn, profile: number[][], map: Map3Fn, up: number[]): Part {
    const part = new Part();
    const loops: number[][][] = [];
    for (let k = 0; k < profile.length; k++) {
        const height = profile[k][1];
        const flat: number[] = [];
        geoTakePoints(flat, outline(profile[k][0]));
        const loop: number[][] = [];
        const m: number[] = [0.0, 0.0, 0.0];
        for (let q = 0; q < flat.length; q += 2) {
            geoTake(m, map(flat[q], flat[q + 1], height), 3);
            loop.push([m[0], m[1], m[2]]);
        }
        loops.push(loop);
    }
    let cx = 0.0, cy = 0.0, cz = 0.0;
    const l0 = loops[0];
    for (let q = 0; q < l0.length; q++) { cx += l0[q][0] / l0.length; cy += l0[q][1] / l0.length; cz += l0[q][2] / l0.length; }
    const ux = up[0], uy = up[1], uz = up[2];
    for (let k = 0; k < loops.length - 1; k++) {
        // Profile runs inward, so the visible face is the segment direction turned toward +height.
        const radial = profile[k + 1][1] - profile[k][1];
        const along = -(profile[k + 1][0] - profile[k][0]);
        const loopA = geoCopyLoop(loops[k]), loopB = geoCopyLoop(loops[k + 1]);
        part.append(stripFull(loopA, loopB, (x: number, y: number, z: number): number[] => {
            const ox = x - cx, oy = y - cy, oz = z - cz;
            const d = ox * ux + oy * uy + oz * uz;
            const rx = ox - d * ux, ry = oy - d * uy, rz = oz - d * uz;
            let l = geoHypot3(rx, ry, rz);
            if (l === 0.0) l = 1.0;
            return [ux * along + (rx / l) * radial, uy * along + (ry / l) * radial, uz * along + (rz / l) * radial];
        }, true, false));
    }
    return part;
}

function geoCopyLoop(loop: number[][]): number[][] {
    const out: number[][] = [];
    for (let q = 0; q < loop.length; q++) out.push([loop[q][0], loop[q][1], loop[q][2]]);
    return out;
}

/** Extrude a 2D outline (in XY) from z = -depth/2 to +depth/2, with an optional rounded bevel. */
export function extrudeFull(points: number[][], depth: number, bevel: number, bevelSeg: int, holes: number[][][], curve: int): Part {
    const inner = Math.max(0.001, depth - bevel * 2.0);
    const g = extrudeGeometry(points, holes, inner, bevel > 0.0, bevel, bevel, -bevel, bevelSeg, curve, 1);
    return fromRaw(g).at(0.0, 0.0, -inner / 2.0);
}
export function extrude(points: number[][], depth: number, bevel: number, bevelSeg: int): Part {
    return extrudeFull(points, depth, bevel, bevelSeg, [], 8);
}

/** Extrude a (z, y) outline across x from x0 to x1. */
export function extrudeSideFull(points: number[][], x0: number, x1: number, bevel: number, bevelSeg: int, holes: number[][][]): Part {
    // Build in XY with X = z, then swing so local X becomes world +Z and local Z becomes world -X.
    const part = extrudeFull(points, Math.abs(x1 - x0), bevel, bevelSeg, holes, 8);
    part.ry(-Math.PI / 2.0);
    part.at((x0 + x1) / 2.0, 0.0, 0.0);
    return part;
}
export function extrudeSide(points: number[][], x0: number, x1: number, bevel: number, bevelSeg: int): Part {
    return extrudeSideFull(points, x0, x1, bevel, bevelSeg, []);
}

// ---------------------------------------------------------------- styles and buckets (livery.js)

/** Vertex channels of the train's buckets. */
export const CH_COLOR: int = 0;
export const CH_SURF: int = 1;
export const CH_PANEL: int = 2;
export const CH_UV: int = 3;
export const CH_GL: int = 4;

/**
 * Per-vertex material data for a part: a constant per channel (empty = the bucket's default) or a
 * function of the vertex fn(x, y, z, nx, ny, nz, u, v).
 */
@final
export class Style {
    vals: number[][] = [[], [], [], [], []];
    fn0: Shared<VFn> | null = null;
    fn1: Shared<VFn> | null = null;
    fn2: Shared<VFn> | null = null;
    fn3: Shared<VFn> | null = null;
    fn4: Shared<VFn> | null = null;

    clone(): Style {
        const s = new Style();
        for (let c = 0; c < 5; c++) s.vals[c] = styleCopy(this.vals[c]);
        s.fn0 = this.fn0; s.fn1 = this.fn1; s.fn2 = this.fn2; s.fn3 = this.fn3; s.fn4 = this.fn4;
        return s;
    }
    fnOf(ch: int): Shared<VFn> | null {
        if (ch === 0) return this.fn0;
        if (ch === 1) return this.fn1;
        if (ch === 2) return this.fn2;
        if (ch === 3) return this.fn3;
        return this.fn4;
    }
    /** A copy with channel ch set to a constant. */
    with(ch: int, value: number[]): Style {
        const s = this.clone();
        s.vals[ch] = styleCopy(value);
        if (ch === 0) s.fn0 = null;
        else if (ch === 1) s.fn1 = null;
        else if (ch === 2) s.fn2 = null;
        else if (ch === 3) s.fn3 = null;
        else s.fn4 = null;
        return s;
    }
    /** A copy with channel ch computed per vertex. */
    @keeps("fn")
    withFn(ch: int, fn: VFn): Style {
        const s = this.clone();
        s.vals[ch] = [];
        if (ch === 0) s.fn0 = new Shared(fn);
        else if (ch === 1) s.fn1 = new Shared(fn);
        else if (ch === 2) s.fn2 = new Shared(fn);
        else if (ch === 3) s.fn3 = new Shared(fn);
        else s.fn4 = new Shared(fn);
        return s;
    }
    @lends("this")
    color(): number[] { return this.vals[CH_COLOR]; }
    @lends("this")
    surf(): number[] { return this.vals[CH_SURF]; }
}

function styleCopy(v: number[]): number[] {
    const out: number[] = [];
    for (let k = 0; k < v.length; k++) out.push(v[k]);
    return out;
}

export function recipe(color: number[], rough: number, metal: number, clear: number): Style {
    const s = new Style();
    s.vals[CH_COLOR] = styleCopy(color);
    s.vals[CH_SURF] = [rough, metal, 0.0, clear];
    return s;
}

/** Collects parts into flat vertex arrays with extra per-vertex channels. */
@final
export class Bucket {
    chans: int[] = [];
    sizes: int[] = [];
    defs: number[][] = [];
    pos: number[] = [];
    nor: number[] = [];
    idx: number[] = [];
    extra: number[][] = [];

    channel(ch: int, size: int, def: number[]): this {
        this.chans.push(ch); this.sizes.push(size); this.defs.push(styleCopy(def)); this.extra.push([]);
        return this;
    }
    count(): int { return this.pos.length / 3; }
    triangles(): int { return this.idx.length / 3; }
    /** The data of channel ch (empty if the bucket has none). */
    @lends("this")
    data(ch: int): number[] {
        for (let k = 0; k < this.chans.length; k++) if (this.chans[k] === ch) return this.extra[k];
        return [];
    }
    add(part: Part, style: Style): this {
        const base = this.count();
        const p = part.p, n = part.n, t = part.t;
        const verts = part.count();
        for (let k = 0; k < p.length; k++) { this.pos.push(p[k]); this.nor.push(n[k]); }
        for (let c = 0; c < this.chans.length; c++) {
            const ch = this.chans[c], size = this.sizes[c];
            const f = style.fnOf(ch);
            if (f) {
                const fn = f.value;
                const r: number[] = [];
                for (let q = 0; q < size; q++) r.push(0.0);
                for (let v = 0; v < verts; v++) {
                    geoTake(r, fn(part.p[v * 3], part.p[v * 3 + 1], part.p[v * 3 + 2], part.n[v * 3], part.n[v * 3 + 1], part.n[v * 3 + 2], part.t[v * 2], part.t[v * 2 + 1]), size);
                    for (let q = 0; q < size; q++) this.extra[c].push(r[q]);
                }
            } else {
                const out = this.extra[c];
                let value = style.vals[ch];
                if (value.length === 0) value = this.defs[c];
                for (let v = 0; v < verts; v++) for (let q = 0; q < size; q++) out.push(value[q]);
            }
        }
        for (let k = 0; k < part.i.length; k++) this.idx.push(part.i[k] + base);
        return this;
    }
    /** Add the part and its mirror image. */
    pair(part: Part, style: Style): this {
        this.add(part, style);
        this.add(part.mirrorX(), style);
        return this;
    }
    pair2(part: Part, style: Style, mirrorStyle: Style): this {
        this.add(part, style);
        this.add(part.mirrorX(), mirrorStyle);
        return this;
    }
}

export function paintBucket(): Bucket {
    return new Bucket()
        .channel(CH_COLOR, 3, [0.011, 0.011, 0.012])
        .channel(CH_SURF, 4, [0.46, 0.0, 0.0, 0.3])    // roughness, metalness, firebox glow (+) or lamp spill (-), clearcoat
        .channel(CH_PANEL, 4, [0.0, 0.0, 0.0, 0.0])    // lining: u, v, half width, half height (negative height = coach style)
        .channel(CH_UV, 2, [-1.0, 1.0]);               // lettering atlas; x < 0 means none, and y is then the baked occlusion
}
export function lampBucket(): Bucket {
    return new Bucket().channel(CH_COLOR, 3, [1.0, 1.0, 1.0]);
}

/** Paint and metal recipes (linear colour). */
@final
export class Paints {
    // Getters: each use is a new Style the caller owns (under -mm=own a style borrowed from a global
    // cannot be lent to Bucket.add, whose per-vertex callbacks may free anything).
    get green(): Style { return recipe([0.005, 0.036, 0.0155], 0.37, 0.0, 0.62); }     // Brunswick green
    get black(): Style { return recipe([0.0095, 0.0095, 0.0102], 0.42, 0.0, 0.3); }
    get satin(): Style { return recipe([0.0085, 0.0086, 0.0092], 0.52, 0.0, 0.2); }    // smokebox
    get matte(): Style { return recipe([0.0045, 0.0045, 0.0048], 0.82, 0.0, 0.0); }
    get gear(): Style { return recipe([0.017, 0.0135, 0.011], 0.55, 0.15, 0.15); }     // oily, dusty running gear
    get brass(): Style { return recipe([0.7, 0.47, 0.18], 0.31, 1.0, 0.0); }
    get agedBrass(): Style { return recipe([0.27, 0.19, 0.083], 0.47, 0.95, 0.0); }
    get copper(): Style { return recipe([0.3, 0.145, 0.078], 0.45, 0.95, 0.0); }
    get capCopper(): Style { return recipe([0.152, 0.088, 0.058], 0.5, 0.92, 0.0); }
    get rail(): Style { return recipe([0.26, 0.235, 0.2], 0.55, 0.85, 0.0); }
    get steel(): Style { return recipe([0.55, 0.53, 0.49], 0.29, 1.0, 0.0); }
    get tread(): Style { return recipe([0.2, 0.19, 0.178], 0.36, 1.0, 0.0); }
    get bead2(): Style { return recipe([0.085, 0.062, 0.03], 0.66, 0.75, -1.0); }
    get grab(): Style { return recipe([0.12, 0.104, 0.084], 0.62, 0.8, -1.0); }
    get tyre(): Style { return recipe([0.026, 0.023, 0.02], 0.6, 0.45, 0.0); }
    get spring(): Style { return recipe([0.019, 0.016, 0.0135], 0.72, 0.15, 0.0); }
    get iron(): Style { return recipe([0.12, 0.1, 0.085], 0.46, 0.8, 0.0); }
    get red(): Style { return recipe([0.38, 0.009, 0.006], 0.4, 0.0, 0.55); }
    // A clearcoat of -1 marks a big flat face: no lacquer and dull lining and numerals.
    get beam(): Style { return recipe([0.23, 0.0074, 0.0048], 0.64, 0.0, -1.0); }
    get plate(): Style { return recipe([0.0085, 0.0082, 0.0078], 0.86, 0.0, -1.0); }
    get boards(): Style { return recipe([0.034, 0.017, 0.008], 0.84, 0.0, -1.0); }
    get dull(): Style { return recipe([0.021, 0.02, 0.019], 0.64, 0.12, -1.0); }
    get buffer(): Style { return recipe([0.026, 0.023, 0.021], 0.66, 0.3, -1.0); }
    get bufferWorn(): Style { return recipe([0.036, 0.031, 0.027], 0.55, 0.45, -1.0); }
    get crimson(): Style { return recipe([0.158, 0.0052, 0.0142], 0.35, 0.0, 0.7); }   // crimson lake
    get crimsonDark(): Style { return recipe([0.07, 0.003, 0.008], 0.36, 0.0, 0.8); }
    get cream(): Style { return recipe([0.56, 0.43, 0.215], 0.4, 0.0, 0.5); }
    get gold(): Style { return recipe([0.74, 0.42, 0.075], 0.3, 0.75, 0.0); }
    get bead(): Style { return recipe([0.52, 0.29, 0.055], 0.72, 0.25, -1.0); }
    // weathered roof paint (the -0.2 marks it for the streaked gloss)
    get roof(): Style { return recipe([0.082, 0.085, 0.092], 0.56, 0.18, -0.2); }
    get roofDark(): Style { return recipe([0.026, 0.027, 0.03], 0.45, 0.0, 0.0); }
    get strip(): Style { return recipe([0.022, 0.023, 0.026], 0.78, 0.0, -1.0); }
    get glass(): Style { return recipe([0.0035, 0.0055, 0.007], 0.045, 0.0, 1.0); }
    get coal(): Style { return recipe([0.0128, 0.0118, 0.0108], 0.5, 0.0, -1.0); }
    get shade(): Style { return recipe([0.0036, 0.0034, 0.0032], 0.9, 0.0, -1.0); }
    get timber(): Style { return recipe([0.075, 0.032, 0.013], 0.42, 0.0, 0.5); }
}
export const PAINT: Paints = new Paints();

/** Surface coordinates for lined(): [z, y] or [x, y]. */
export const coordZY: int = 0;
export const coordXY: int = 1;

/** Lining outline centred on (cu, cv), where coords(x, y, z) -> [u, v] on that surface. */
export function lined(base: Style, coords: int, cu: number, cv: number, halfW: number, halfH: number): Style {
    if (coords === coordZY) {
        return base.withFn(CH_PANEL, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] =>
            [z - cu, y - cv, halfW, halfH]);
    }
    return base.withFn(CH_PANEL, (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number[] =>
        [x - cu, y - cv, halfW, halfH]);
}
