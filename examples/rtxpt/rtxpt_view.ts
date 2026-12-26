// The view a frame of rtxpt is path traced from, as the sample's Sample.cpp and camera make it: the camera's
// matrix, its jitter and the textures' level bias where DLSS upscales. In float32 where the sample computes in
// float, so the results match its bit for bit.
//
// Imported with `import { RtxptView } from "./rtxpt_view";`, and listed in the example's add_tslang_example sources.

/// <reference path="../../core/donut_interop.d.ts" />
import { App } from "../../core/donut";

// Donut's TemporalAntiAliasingJitter.
export enum JitterSequence {
    Msaa = 0,
    Halton = 1,
    R2 = 2,
    WhiteNoise = 3
}

// D3D's standard 16-sample pattern, x and y in 1/16 pixels.
const MSAA_SAMPLES: int = 16;
const MSAA_PATTERN: number[] = [
    1, 1, -1, -3, -3, 2, 4, -1, -5, -2, 2, 5, 5, 3, 3, -5,
    -2, 6, 0, -7, -4, -6, -6, 4, -8, 0, 7, -4, 6, 7, -7, -8,
];
// Halton's phases: 8 to a display pixel's area (DLSS guide 3.7.1.1), at least 32 (DLSS-RR guide 3.6).
const HALTON_PHASES_PER_PIXEL = 8.0;
const HALTON_MIN_PHASES: int = 32;
// The plastic number, R2's.
const R2_BASE = 1.32471795724474602596;

// The index-th number of base's van der Corput sequence.
function vanDerCorput(base: int, index: int): number {
    let result = 0.0;
    let denominator = Math.fround(base);
    let rest = index;
    while (rest > 0) {
        result = Math.fround(result + Math.fround(Math.fround(rest % base) / denominator));
        rest = (rest - rest % base) / base;
        denominator = Math.fround(denominator * base);
    }
    return result;
}

function dotF32(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    return Math.fround(Math.fround(Math.fround(ax * bx) + Math.fround(ay * by)) + Math.fround(az * bz));
}

// a * b - c * d
function differenceF32(a: number, b: number, c: number, d: number): number {
    return Math.fround(Math.fround(a * b) - Math.fround(c * d));
}

@final
export class RtxptView {
    // In render pixels, -0.5 to 0.5.
    jitterX: number = 0.0;
    jitterY: number = 0.0;
    // Added to the textures' level: sharper where DLSS upscales.
    textureLevelBias: number = 0.0;
    // Donut's affine transform for row vectors: a 3 x 3 matrix by rows, then the translation.
    worldToView: f32[] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];

    /** No jitter: the reference mode, or no anti-aliasing. (TAA's is its own pass'.) */
    clearJitter() {
        this.jitterX = 0.0;
        this.jitterY = 0.0;
    }

    /** The frame's jitter (Sample::ComputeCameraJitter): displayPixels and renderPixels the pixels shown and traced. */
    setJitter(app: App, sequence: JitterSequence, frameIndex: int, displayPixels: int, renderPixels: int) {
        if (sequence == JitterSequence.Halton) {
            const areaRatio = Math.fround(Math.fround(displayPixels) / Math.fround(renderPixels));
            const phases = Math.max(HALTON_MIN_PHASES, <int>Math.ceil(Math.fround(HALTON_PHASES_PER_PIXEL * areaRatio)));
            const index = frameIndex % phases + 1;
            this.jitterX = Math.fround(vanDerCorput(2, index) - 0.5);
            this.jitterY = Math.fround(vanDerCorput(3, index) - 0.5);
        } else if (sequence == JitterSequence.R2) {
            this.jitterX = Math.fround(Math.fround((frameIndex / R2_BASE) % 1.0) - 0.5);
            this.jitterY = Math.fround(Math.fround((frameIndex / (R2_BASE * R2_BASE)) % 1.0) - 0.5);
        } else if (sequence == JitterSequence.WhiteNoise) {
            // (two numbers of a generator seeded with the frame)
            const random = app.createRandomEngine(frameIndex);
            this.jitterX = random.uniformFloat(-0.5, 0.5);
            this.jitterY = random.uniformFloat(-0.5, 0.5);
            app.releaseObject(random.handle);
        } else {
            const sample = frameIndex % MSAA_SAMPLES;
            this.jitterX = MSAA_PATTERN[sample * 2] / 16.0;
            this.jitterY = MSAA_PATTERN[sample * 2 + 1] / 16.0;
        }
    }

    /** The textures' level bias for the pixels shown and traced: -log2 of the linear upscale. */
    setUpscale(displayPixels: int, renderPixels: int) {
        const areaRatio = Math.fround(Math.fround(displayPixels) / Math.fround(renderPixels));
        this.textureLevelBias = -Donut_Log2f(Math.fround(Math.sqrt(areaRatio)));
    }

    /**
     * The camera's transform (BaseCamera::BaseLookAt and UpdateWorldToView): camera is its position, direction (of
     * length 1) and up direction, three numbers each.
     */
    setCamera(camera: f32[]) {
        const x = camera[0];
        const y = camera[1];
        const z = camera[2];
        const dirX = camera[3];
        const dirY = camera[4];
        const dirZ = camera[5];
        let rightX = differenceF32(dirY, camera[8], dirZ, camera[7]);
        let rightY = differenceF32(dirZ, camera[6], dirX, camera[8]);
        let rightZ = differenceF32(dirX, camera[7], dirY, camera[6]);
        const rightLength = Math.fround(Math.sqrt(dotF32(rightX, rightY, rightZ, rightX, rightY, rightZ)));
        rightX = Math.fround(rightX / rightLength);
        rightY = Math.fround(rightY / rightLength);
        rightZ = Math.fround(rightZ / rightLength);
        let upX = differenceF32(rightY, dirZ, rightZ, dirY);
        let upY = differenceF32(rightZ, dirX, rightX, dirZ);
        let upZ = differenceF32(rightX, dirY, rightY, dirX);
        const upLength = Math.fround(Math.sqrt(dotF32(upX, upY, upZ, upX, upY, upZ)));
        upX = Math.fround(upX / upLength);
        upY = Math.fround(upY / upLength);
        upZ = Math.fround(upZ / upLength);
        // (right, up and the direction are the matrix's columns)
        const m = this.worldToView;
        m[0] = <f32>rightX;
        m[1] = <f32>upX;
        m[2] = <f32>dirX;
        m[3] = <f32>rightY;
        m[4] = <f32>upY;
        m[5] = <f32>dirY;
        m[6] = <f32>rightZ;
        m[7] = <f32>upZ;
        m[8] = <f32>dirZ;
        m[9] = <f32>dotF32(-x, -y, -z, rightX, rightY, rightZ);
        m[10] = <f32>dotF32(-x, -y, -z, upX, upY, upZ);
        m[11] = <f32>dotF32(-x, -y, -z, dirX, dirY, dirZ);
    }
}
