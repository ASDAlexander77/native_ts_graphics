// The Golden Line's -profile (not part of the original page): the GPU's milliseconds for the whole frame and, with
// -rtx, for the parts of the ray-tracing scene's build (the terrain's cluster builds, the grass' passes and cluster
// operations, the TLAS build), by timer queries; averaged and logged every PROFILE_LOG_FRAMES frames.
//
// Imported with `import { GpuProfile } from "./golden_line_profile";` (from examples/golden_line/).

import { App, CommandList } from "../../core/donut";

// the spans measured
export const PROFILE_FRAME: int = 0;
export const PROFILE_TERRAIN: int = 1;
export const PROFILE_GRASS: int = 2;
export const PROFILE_TLAS: int = 3;
export const PROFILE_DLSS5: int = 4;
// -rtx's upscaler (DLSS-RR, or FSR on the portable path)
export const PROFILE_UPSCALE: int = 5;
// -rtx's portable path: the sun's shadow denoised (NRD's SIGMA, its prep) and put back (the composite)
export const PROFILE_DENOISE: int = 6;
const PROFILE_SPANS: int = 7;
// the ride's summary leaves out the first frames (shaders, pipelines and the first chunks made)
const PROFILE_WARMUP: int = 120;
// a frame longer than two of a 60 Hz display's: a hitch
const PROFILE_HITCH_MS = 33.3;
// query sets in flight (a set is read back when its frame comes round again: the GPU is done with it by then)
const PROFILE_SETS: int = 4;
const PROFILE_LOG_FRAMES: int = 120;

/** GPU timer queries per frame and span, averaged and logged. */
@final
export class GpuProfile {
    private app: App;
    private queries: TimerQueryHandle[] = [];
    // per query: begun in its set's last frame (read and reset before the set is used again)
    private begun: boolean[] = [];
    private set: int = 0;
    private sums: number[] = [];
    private counts: int[] = [];
    private frames: int = 0;
    // the ride's totals after PROFILE_WARMUP frames: the GPU's frame and DLSS 5's span (by the frame their queries
    // were read in), the wall clock's frames (onAnimate's elapsed), and the last frame's size
    private rideGpuSum = 0.0;
    private rideGpuCount: int = 0;
    private rideGpuWorst = 0.0;
    private rideNrSum = 0.0;
    private rideNrCount: int = 0;
    private rideUpscaleSum = 0.0;
    private rideUpscaleCount: int = 0;
    private rideDenoiseSum = 0.0;
    private rideDenoiseCount: int = 0;
    private wallFrames: int = 0;
    private wallSum = 0.0;
    private wallCount: int = 0;
    private wallWorst = 0.0;
    private hitches: int = 0;
    private lastWidth: int = 0;
    private lastHeight: int = 0;

    constructor(app: App) {
        this.app = app;
        for (let i = 0; i < PROFILE_SETS * PROFILE_SPANS; i++) {
            this.queries.push(app.createTimerQuery());
            this.begun.push(false);
        }
        for (let k = 0; k < PROFILE_SPANS; k++) {
            this.sums.push(0.0);
            this.counts.push(0);
        }
    }

    /** The frame's start: the set this frame reuses read (its frame finished long ago) and reset. */
    beginFrame() {
        const app = this.app;
        for (let k = 0; k < PROFILE_SPANS; k++) {
            const i = this.set * PROFILE_SPANS + k;
            if (this.begun[i]) {
                const ms = app.getTimerQueryTime(this.queries[i]) * 1000.0;
                this.sums[k] += ms;
                this.counts[k]++;
                if (this.frames >= PROFILE_WARMUP && k == PROFILE_FRAME) {
                    this.rideGpuSum += ms;
                    this.rideGpuCount++;
                    this.rideGpuWorst = Math.max(this.rideGpuWorst, ms);
                } else if (this.frames >= PROFILE_WARMUP && k == PROFILE_DLSS5) {
                    this.rideNrSum += ms;
                    this.rideNrCount++;
                } else if (this.frames >= PROFILE_WARMUP && k == PROFILE_UPSCALE) {
                    this.rideUpscaleSum += ms;
                    this.rideUpscaleCount++;
                } else if (this.frames >= PROFILE_WARMUP && k == PROFILE_DENOISE) {
                    this.rideDenoiseSum += ms;
                    this.rideDenoiseCount++;
                }
                app.resetTimerQuery(this.queries[i]);
                this.begun[i] = false;
            }
        }
    }

    begin(commandList: CommandList, span: int) {
        const i = this.set * PROFILE_SPANS + span;
        commandList.beginTimerQuery(this.queries[i]);
        this.begun[i] = true;
    }

    end(commandList: CommandList, span: int) {
        commandList.endTimerQuery(this.queries[this.set * PROFILE_SPANS + span]);
    }

    /** A frame's wall-clock time (onAnimate's elapsed, in seconds). */
    wall(seconds: number) {
        this.wallFrames++;
        if (this.wallFrames <= PROFILE_WARMUP) {
            return;
        }
        const ms = seconds * 1000.0;
        this.wallSum += ms;
        this.wallCount++;
        this.wallWorst = Math.max(this.wallWorst, ms);
        if (ms > PROFILE_HITCH_MS) {
            this.hitches++;
        }
    }

    /** The ride's summary (-profile, at exit): the GPU's and the wall clock's frames after the first PROFILE_WARMUP. */
    rideLine(): string {
        const gpuAverage = this.rideGpuCount > 0 ? (this.rideGpuSum / this.rideGpuCount).toFixed(3) : "-";
        const gpuWorst = this.rideGpuCount > 0 ? this.rideGpuWorst.toFixed(3) : "-";
        const wallAverage = this.wallCount > 0 ? (this.wallSum / this.wallCount).toFixed(3) : "-";
        const wallWorst = this.wallCount > 0 ? this.wallWorst.toFixed(3) : "-";
        const nr = this.rideNrCount > 0 ? (this.rideNrSum / this.rideNrCount).toFixed(3) : "-";
        const upscale = this.rideUpscaleCount > 0 ? (this.rideUpscaleSum / this.rideUpscaleCount).toFixed(3) : "-";
        const denoise = this.rideDenoiseCount > 0 ? (this.rideDenoiseSum / this.rideDenoiseCount).toFixed(3) : "-";
        return `Profile ride ${this.lastWidth}x${this.lastHeight}: ${this.wallCount} frames, GPU frame ${gpuAverage} ms average, ${gpuWorst} ms worst; wall ${wallAverage} ms average, ${wallWorst} ms worst, ${this.hitches} over ${PROFILE_HITCH_MS} ms; DLSS 5 ${nr} ms, upscale ${upscale} ms, denoise ${denoise} ms`;
    }

    /** The frame's end: the next set, and every PROFILE_LOG_FRAMES frames the averages logged. */
    endFrame(width: int, height: int) {
        this.set = (this.set + 1) % PROFILE_SETS;
        this.frames++;
        this.lastWidth = width;
        this.lastHeight = height;
        if (this.frames % PROFILE_LOG_FRAMES != 0 || this.counts[PROFILE_FRAME] == 0) {
            return;
        }
        const ms: string[] = [];
        for (let k = 0; k < PROFILE_SPANS; k++) {
            ms.push(this.counts[k] > 0 ? (this.sums[k] / this.counts[k]).toFixed(3) : "-");
        }
        console.log(`Profile ${width}x${height}: frame ${ms[PROFILE_FRAME]} ms; RTX terrain clusters ${ms[PROFILE_TERRAIN]} ms, grass ${ms[PROFILE_GRASS]} ms, TLAS ${ms[PROFILE_TLAS]} ms, DLSS 5 ${ms[PROFILE_DLSS5]} ms, upscale ${ms[PROFILE_UPSCALE]} ms, denoise ${ms[PROFILE_DENOISE]} ms (${this.counts[PROFILE_FRAME]} frames)`);
        for (let k = 0; k < PROFILE_SPANS; k++) {
            this.sums[k] = 0.0;
            this.counts[k] = 0;
        }
    }
}
