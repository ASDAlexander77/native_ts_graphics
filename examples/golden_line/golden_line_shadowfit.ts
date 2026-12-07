// The Golden Line's sun shadows: a port of golden-line's src/render/lighting.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)) and of what it uses of three.js r187 (MIT): the
// CSMShadowNode's four cascades (splits at 17, 62, 200 and 650 m, fitted to the view, pinned to texels, a
// 750 m margin toward the sun for the long low-sun shadows) fitted to the view (the maths alone;
// golden_line_shadows.ts holds the depth maps).


export const SH_CASCADES: int = 4;
export const SH_SIZE: int = 2048;
export const SH_FLOATS: int = 92;           // golden_line_shadow.hlsli's ShadowConstants

const SH_MAX_FAR = 650.0;
const SH_SPLITS: number[] = [17.0, 62.0, 200.0, 650.0];
const SH_MARGIN = 750.0;                     // lightMargin: at a low sun a tree casts about ten times its height
const SH_NEAR = 1.0;                         // the cascades' cameras
const SH_FAR = 3200.0;
const SH_BIAS = -0.000018;                   // times the cascade's number
const SH_RADII: number[] = [1.6, 2.9, 2.4, 2.5];

/** The cascades fitted to a view: their cameras and the constants the shaders read. */
@final
export class ShadowFit {
    // the constants as the shaders read them
    constants: f32[] = [];
    // per cascade: its camera's worldToClip (by rows) and position (render space), for drawing into it
    clip: number[] = [];
    position: number[] = [];
    // per cascade: half its square's side (m)
    halves: number[] = [0.0, 0.0, 0.0, 0.0];
    // the maps' side in texels (SH_SIZE; smaller on a phone): the cascades are pinned to its texels
    size: int = SH_SIZE;

    constructor() {
        for (let k = 0; k < SH_FLOATS; k++) {
            this.constants.push(0.0);
        }
        for (let k = 0; k < SH_CASCADES * 16; k++) {
            this.clip.push(0.0);
        }
        for (let k = 0; k < SH_CASCADES * 3; k++) {
            this.position.push(0.0);
        }
    }

    /**
     * Fits the cascades to the view (CSMShadowNode's updateFrustums and updateBefore). eye: render space;
     * forward, right, up: the view's unit axes; fov: vertical, degrees; far: the camera's far plane; light:
     * the unit direction toward the key light.
     */
    fit(eye: number[], forward: number[], right: number[], up: number[], fov: number, aspect: number, near: number,
        far: number, light: number[]): void {
        const c = this.constants;
        // CSMFrustum: the view's frustum in camera space, its far end pulled in to maxFar
        const tanY = Math.tan(fov * Math.PI / 180.0 / 2.0);
        const tanX = tanY * aspect;
        const shadowFar = Math.min(far, SH_MAX_FAR);
        const signX: number[] = [1.0, 1.0, -1.0, -1.0];
        const signY: number[] = [1.0, -1.0, -1.0, 1.0];
        const mainNear: number[] = [];
        const mainFar: number[] = [];
        for (let j = 0; j < 4; j++) {
            mainNear.push(signX[j] * near * tanX);
            mainNear.push(signY[j] * near * tanY);
            mainNear.push(-near);
            // (the far plane's corner scaled by maxFar / |z| when beyond it)
            const s = Math.min(SH_MAX_FAR / far, 1.0);
            mainFar.push(signX[j] * far * tanX * s);
            mainFar.push(signY[j] * far * tanY * s);
            mainFar.push(-far * s);
        }
        const nz = mainNear[2], fz = mainFar[2];
        // the light's orientation (Matrix4.lookAt from the sun toward the origin, y up)
        const lx = light[0], ly = light[1], lz = light[2];
        let ax = 1.0 * lz - 0.0 * ly, ay = 0.0 * lx - 0.0 * lz, az = 0.0 * ly - 1.0 * lx;   // up x z
        const al = Math.sqrt(ax * ax + ay * ay + az * az);
        ax /= al;
        ay /= al;
        az /= al;
        const bx = ly * az - lz * ay, by = lz * ax - lx * az, bz = lx * ay - ly * ax;      // z x x
        const fadeFar = Math.max(far, SH_MAX_FAR);
        let prev = 0.0;
        for (let i = 0; i < SH_CASCADES; i++) {
            const brk = Math.min(1.0, SH_SPLITS[i] / shadowFar);
            const a0 = i == 0 ? 0.0 : (prev * fz - nz) / (fz - nz);
            const a1 = i == SH_CASCADES - 1 ? 1.0 : (brk * fz - nz) / (fz - nz);
            // the cascade's corners in camera space: near 0..3, far 0..3
            const corners: number[] = [];
            for (let e = 0; e < 2; e++) {
                const t = e == 0 ? a0 : a1;
                for (let j = 0; j < 4; j++) {
                    for (let q = 0; q < 3; q++) {
                        corners.push(mainNear[j * 3 + q] + (mainFar[j * 3 + q] - mainNear[j * 3 + q]) * t);
                    }
                }
            }
            // _updateShadowBounds: the square that holds the cascade's longest diagonal, widened by the fade's margin
            const d02 = shDistance(corners, 12, 18);
            const d0n2 = shDistance(corners, 12, 6);
            let width = d02 > d0n2 ? d02 : d0n2;
            const linearDepth = corners[14] / (fadeFar - near);
            width += 0.25 * linearDepth * linearDepth * (fadeFar - near);
            const half = width / 2.0;
            this.halves[i] = half;
            // updateBefore: the corners in the light's frame (camera space -> world -> light)
            let minX = 1e30, minY = 1e30, maxX = -1e30, maxY = -1e30, maxZ = -1e30;
            for (let k = 0; k < 8; k++) {
                const cx = corners[k * 3], cy = corners[k * 3 + 1], cz = corners[k * 3 + 2];
                const wx = eye[0] + right[0] * cx + up[0] * cy - forward[0] * cz;
                const wy = eye[1] + right[1] * cx + up[1] * cy - forward[1] * cz;
                const wz = eye[2] + right[2] * cx + up[2] * cy - forward[2] * cz;
                const px = ax * wx + ay * wy + az * wz;
                const py = bx * wx + by * wy + bz * wz;
                const pz = lx * wx + ly * wy + lz * wz;
                minX = Math.min(minX, px);
                maxX = Math.max(maxX, px);
                minY = Math.min(minY, py);
                maxY = Math.max(maxY, py);
                maxZ = Math.max(maxZ, pz);
            }
            const texel = width / this.size;
            const ox = Math.floor((minX + maxX) / 2.0 / texel) * texel;
            const oy = Math.floor((minY + maxY) / 2.0 / texel) * texel;
            const oz = maxZ + SH_MARGIN;
            // its camera: at the light-space centre, looking down -light; orthographic, near 1, far 3200
            const rows: number[] = [
                ax / half, ay / half, az / half, -ox / half,
                bx / half, by / half, bz / half, -oy / half,
                -lx / (SH_FAR - SH_NEAR), -ly / (SH_FAR - SH_NEAR), -lz / (SH_FAR - SH_NEAR), (oz - SH_NEAR) / (SH_FAR - SH_NEAR),
                0.0, 0.0, 0.0, 1.0,
            ];
            for (let k = 0; k < 16; k++) {
                this.clip[i * 16 + k] = rows[k];
                c[i * 16 + k] = <f32>rows[k];
            }
            this.position[i * 3] = ax * ox + bx * oy + lx * oz;
            this.position[i * 3 + 1] = ay * ox + by * oy + ly * oz;
            this.position[i * 3 + 2] = az * ox + bz * oy + lz * oz;
            c[64 + i * 4] = <f32>prev;
            c[64 + i * 4 + 1] = <f32>brk;
            c[64 + i * 4 + 2] = <f32>(SH_BIAS * (i + 1));
            c[64 + i * 4 + 3] = <f32>SH_RADII[i];
            prev = brk;
        }
        c[80] = <f32>eye[0];
        c[81] = <f32>eye[1];
        c[82] = <f32>eye[2];
        c[83] = <f32>near;
        c[84] = <f32>forward[0];
        c[85] = <f32>forward[1];
        c[86] = <f32>forward[2];
        c[87] = <f32>shadowFar;
        c[88] = 1.0;
        c[89] = <f32>this.size;
        c[90] = 0.0;
        c[91] = 0.0;
    }
}

/** The distance between two corners (three floats each, at offsets a and b). */
function shDistance(p: number[], a: int, b: int): number {
    const dx = p[a] - p[b], dy = p[a + 1] - p[b + 1], dz = p[a + 2] - p[b + 2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
