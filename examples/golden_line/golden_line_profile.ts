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
const PROFILE_SPANS: int = 4;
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
                this.sums[k] += app.getTimerQueryTime(this.queries[i]) * 1000.0;
                this.counts[k]++;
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

    /** The frame's end: the next set, and every PROFILE_LOG_FRAMES frames the averages logged. */
    endFrame(width: int, height: int) {
        this.set = (this.set + 1) % PROFILE_SETS;
        this.frames++;
        if (this.frames % PROFILE_LOG_FRAMES != 0 || this.counts[PROFILE_FRAME] == 0) {
            return;
        }
        const ms: string[] = [];
        for (let k = 0; k < PROFILE_SPANS; k++) {
            ms.push(this.counts[k] > 0 ? (this.sums[k] / this.counts[k]).toFixed(3) : "-");
        }
        console.log(`Profile ${width}x${height}: frame ${ms[PROFILE_FRAME]} ms; RTX terrain clusters ${ms[PROFILE_TERRAIN]} ms, grass ${ms[PROFILE_GRASS]} ms, TLAS ${ms[PROFILE_TLAS]} ms (${this.counts[PROFILE_FRAME]} frames)`);
        for (let k = 0; k < PROFILE_SPANS; k++) {
            this.sums[k] = 0.0;
            this.counts[k] = 0;
        }
    }
}
