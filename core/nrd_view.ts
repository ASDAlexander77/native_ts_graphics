// The view a scene is denoised with (Nrd in core/nrd.ts), and the previous frame's, which NRD finds its history by.
//
// Imported with `import { NrdView } from "../../core/nrd_view";` (from examples/<name>/), and listed with
// core/nrd.ts and core/nrd.cpp in the example's add_tslang_example sources.

/// <reference path="donut_interop.d.ts" />
import { Nrd } from "./nrd";

const MATRIX_SIZE: int = 16;

function zeros(count: int): f32[] {
    const values: f32[] = [];
    for (let i = 0; i < count; i++) {
        values.push(0.0);
    }
    return values;
}

@final
export class NrdView {
    // (worldToView and viewToClip, Donut's row-vector matrices; the jitter in render pixels)
    private worldToViewPrevious: f32[] = zeros(MATRIX_SIZE);
    private viewToClipPrevious: f32[] = zeros(MATRIX_SIZE);
    private jitter: f32[] = zeros(2);
    private jitterPrevious: f32[] = zeros(2);
    private hasPrevious: boolean = false;

    /** Forgets the previous frame: the next one is its own (new textures, a cut). */
    forget() {
        this.hasPrevious = false;
    }

    /**
     * The world's origin moved by (x, y, z) since the last set (a floating origin's step): the previous view is put
     * in the new coordinates (a point's new coordinates are its old ones minus the step), so the history carries on.
     */
    shiftOrigin(x: number, y: number, z: number) {
        // (row vectors: [p + step, 1] M = [p, 1] M + step's rows 0..2 into row 3; in float, as the shaders' matrices)
        const m = this.worldToViewPrevious;
        const stepX = Math.fround(x);
        const stepY = Math.fround(y);
        const stepZ = Math.fround(z);
        for (let j = 0; j < 4; j++) {
            const xy = Math.fround(Math.fround(stepX * m[j]) + Math.fround(stepY * m[4 + j]));
            const step = Math.fround(xy + Math.fround(stepZ * m[8 + j]));
            m[12 + j] = <f32>Math.fround(m[12 + j] + step);
        }
    }

    /**
     * Gives the denoiser the frame's view, and the previous one's (the same without one, or with reset): worldToView
     * and the unjittered viewToClip, the jitter the scene was drawn with (render pixels), the render size, the
     * frame's index (one more every frame), reset (no history), the distance past which nothing is denoised and the
     * scene's milliseconds since the last frame (0: the wall clock's).
     */
    set(denoiser: Nrd, worldToView: f32[], viewToClip: f32[], jitterX: number, jitterY: number, width: int, height: int,
        frameIndex: int, reset: boolean, denoisingRange: number, frameMilliseconds: number) {
        this.jitter[0] = <f32>jitterX;
        this.jitter[1] = <f32>jitterY;
        if (!this.hasPrevious || reset) {
            this.keep(worldToView, viewToClip);
        }
        denoiser.setCommon(Ref(worldToView[0]), Ref(viewToClip[0]), Ref(this.jitter[0]), Ref(this.worldToViewPrevious[0]),
            Ref(this.viewToClipPrevious[0]), Ref(this.jitterPrevious[0]), width, height, frameIndex, reset ? 1 : 0, denoisingRange,
            frameMilliseconds);
        this.keep(worldToView, viewToClip);
    }

    // The frame's view as the previous one.
    private keep(worldToView: f32[], viewToClip: f32[]) {
        for (let i = 0; i < MATRIX_SIZE; i++) {
            this.worldToViewPrevious[i] = worldToView[i];
            this.viewToClipPrevious[i] = viewToClip[i];
        }
        this.jitterPrevious[0] = this.jitter[0];
        this.jitterPrevious[1] = this.jitter[1];
        this.hasPrevious = true;
    }
}
