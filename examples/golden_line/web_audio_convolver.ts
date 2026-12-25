// Web Audio's ConvolverNode (web_audio.ts): uniformly partitioned convolution in two stages, the head in
// quantum-sized blocks (no latency) and the tail in larger ones, each block's spectrum multiplied by the
// response's.
import { silence } from "./web_audio_param";

const Q = 128;                      // QUANTUM, as this module's own: an imported constant is read from memory in every loop
// the C library's 32-bit sine and cosine
@nodrops declare function cosf(x: f32): f32;
@nodrops declare function sinf(x: f32): f32;

/** Complex numbers, the real parts and the imaginary ones. */
@final
class Spectrum {
    readonly re: f32[];
    readonly im: f32[];

    constructor(length: int) {
        this.re = silence(length);
        this.im = silence(length);
    }

    clear() {
        const re = this.re;
        const im = this.im;
        for (let i = 0; i < re.length; i++) {
            re[i] = <f32>0.0;
            im[i] = <f32>0.0;
        }
    }
}

@final
class Fft {
    // every pass's twiddles, one after the other: the pass of `len` points has len / 2, from len / 2 - 1 on
    private twiddles: Spectrum;
    private reversed: int[] = [];

    constructor(private n: int) {
        const twiddles = new Spectrum(n);
        for (let len = 2; len <= n; len <<= 1) {
            const half = len >> 1;
            const step = n / len;
            for (let j = 0; j < half; j++) {
                const angle: number = <f32>(-2.0 * Math.PI * (j * step) / n);
                twiddles.re[half - 1 + j] = cosf(<f32>angle);
                twiddles.im[half - 1 + j] = sinf(<f32>angle);
            }
        }
        this.twiddles = twiddles;
        let bits = 0;
        while ((1 << bits) < n) {
            bits++;
        }
        for (let i = 0; i < n; i++) {
            let r = 0;
            for (let b = 0; b < bits; b++) {
                r |= ((i >> b) & 1) << (bits - 1 - b);
            }
            this.reversed.push(r);
        }
    }

    /** In place; inverse leaves the result n times too large. */
    transform(x: Spectrum, inverse: boolean) {
        const re = x.re;
        const im = x.im;
        const n = this.n;
        const reversed = this.reversed;
        for (let i = 0; i < n; i++) {
            const r = reversed[i];
            if (i < r) {
                const a = re[i];
                const b = im[i];
                re[i] = re[r];
                im[i] = im[r];
                re[r] = a;
                im[r] = b;
            }
        }
        const twRe = this.twiddles.re;
        const twIm = this.twiddles.im;
        const sign = inverse ? <f32>-1.0 : <f32>1.0;
        for (let len = 2; len <= n; len <<= 1) {
            const half = len >> 1;
            for (let i = 0; i < n; i += len) {
                for (let j = 0; j < half; j++) {
                    const wr = twRe[half - 1 + j];
                    const wi = twIm[half - 1 + j] * sign;
                    const p = i + j;
                    const q = p + half;
                    const xr = re[q];
                    const xi = im[q];
                    const vr = xr * wr - xi * wi;
                    const vi = xr * wi + xi * wr;
                    const ur = re[p];
                    const ui = im[p];
                    re[p] = ur + vr;
                    im[p] = ui + vi;
                    re[q] = ur - vr;
                    im[q] = ui - vi;
                }
            }
        }
    }
}

// into[k] += a[from + k] * b[at + k], for k in [0, count)
function addProduct(into: Spectrum, a: Spectrum, from: int, b: Spectrum, at: int, count: int) {
    const re = into.re;
    const im = into.im;
    const ar = a.re;
    const ai = a.im;
    const br = b.re;
    const bi = b.im;
    for (let k = 0; k < count; k++) {
        const hr = ar[from + k];
        const hi = ai[from + k];
        const xr = br[at + k];
        const xi = bi[at + k];
        re[k] += hr * xr - hi * xi;
        im[k] += hr * xi + hi * xr;
    }
}

/**
 * One stage: the response's taps [offset, to), in blocks of `block` (offset is 0 or a multiple of block no
 * smaller than it, so a finished input block's result is due at once).
 */
@final
class ConvolverStage {
    private partitions: int;
    private bins: int;
    private fft: Fft;
    private response: Spectrum;             // partitions x bins
    private history: Spectrum;              // the input's spectra, newest at `head`
    private head = 0;
    private input: f32[];                   // the last 2 * block input samples
    private filled = 0;                     // samples of the current block taken in
    private output: f32[];                  // the result for the block being played
    private scratch: Spectrum;
    // the tail: the older blocks' part of the next result, summed a share at a time while a block fills
    private older: Spectrum;
    private olderDone = 1;                  // partitions summed into `older` so far (from 1)

    constructor(taps: f32[], private block: int, private offset: int, to: int) {
        const bins = block + 1;
        const partitions = Math.floor((to - offset + block - 1) / block);
        const fft = new Fft(2 * block);
        const scratch = new Spectrum(2 * block);
        const response = new Spectrum(partitions * bins);
        for (let p = 0; p < partitions; p++) {
            scratch.clear();
            for (let i = 0; i < block; i++) {
                const k = offset + p * block + i;
                if (k < to) {
                    scratch.re[i] = taps[k];
                }
            }
            fft.transform(scratch, false);
            for (let k = 0; k < bins; k++) {
                response.re[p * bins + k] = scratch.re[k];
                response.im[p * bins + k] = scratch.im[k];
            }
        }
        this.partitions = partitions;
        this.bins = bins;
        this.fft = fft;
        this.scratch = scratch;
        this.response = response;
        this.history = new Spectrum(partitions * bins);
        this.input = silence(2 * block);
        this.output = silence(block);
        this.older = new Spectrum(bins);
    }

    // partitions [olderDone, upTo) of the older blocks into `older` (partition p meets the block p back from
    // the one being filled: history[(head + p - 1) % partitions], head the newest finished block)
    private sumOlder(upTo: int) {
        const bins = this.bins;
        for (let p = this.olderDone; p < upTo; p++) {
            addProduct(this.older, this.response, p * bins, this.history, ((this.head + p - 1) % this.partitions) * bins, bins);
        }
        if (upTo > this.olderDone) {
            this.olderDone = upTo;
        }
    }

    // the scratch spectrum is the newest block's
    private keepSpectrum() {
        const bins = this.bins;
        this.head = (this.head + this.partitions - 1) % this.partitions;
        const at = this.head * bins;
        const re = this.history.re;
        const im = this.history.im;
        const fromRe = this.scratch.re;
        const fromIm = this.scratch.im;
        for (let k = 0; k < bins; k++) {
            re[at + k] = fromRe[k];
            im[at + k] = fromIm[k];
        }
    }

    private runBlock() {
        const block = this.block;
        const bins = this.bins;
        const re = this.scratch.re;
        const im = this.scratch.im;
        const input = this.input;
        for (let i = 0; i < 2 * block; i++) {
            re[i] = input[i];
            im[i] = <f32>0.0;
        }
        this.fft.transform(this.scratch, false);
        if (this.offset != 0) {
            // the tail: the older blocks' share is summed already (what is left of it, now); this block's last
            this.sumOlder(this.partitions);
            this.keepSpectrum();
            const older = this.older;
            const hr = this.response.re;
            const hi = this.response.im;
            const or = older.re;
            const oi = older.im;
            for (let k = 0; k < bins; k++) {
                const xr = re[k];
                const xi = im[k];
                re[k] = or[k] + (hr[k] * xr - hi[k] * xi);
                im[k] = oi[k] + (hr[k] * xi + hi[k] * xr);
            }
            older.clear();
            this.olderDone = 1;
        } else {
            this.keepSpectrum();
            this.scratch.clear();
            for (let p = 0; p < this.partitions; p++) {
                addProduct(this.scratch, this.response, p * bins, this.history, ((this.head + p) % this.partitions) * bins, bins);
            }
        }
        // the spectrum of a real signal: its upper half mirrors the lower
        for (let k = 1; k < block; k++) {
            re[2 * block - k] = re[k];
            im[2 * block - k] = -im[k];
        }
        this.fft.transform(this.scratch, true);
        const scale = <f32>(1.0 / (2 * block));
        const output = this.output;
        for (let i = 0; i < block; i++) {
            output[i] = re[block + i] * scale;
        }
    }

    // the input moves up a block
    private shiftInput() {
        const block = this.block;
        const input = this.input;
        for (let i = 0; i < block; i++) {
            input[i] = input[block + i];
        }
    }

    /** Takes a quantum of input and adds this stage's output for it. */
    process(x: f32[], out: f32[]) {
        const block = this.block;
        const input = this.input;
        const output = this.output;
        if (this.offset == 0) {
            // the head: the block is the quantum itself, its result due now
            this.shiftInput();
            for (let i = 0; i < Q; i++) {
                input[block + i] = x[i];
            }
            this.runBlock();
            for (let i = 0; i < Q; i++) {
                out[i] += output[i];
            }
            return;
        }
        const filled = this.filled;
        for (let i = 0; i < Q; i++) {
            out[i] += output[filled + i];
            input[block + filled + i] = x[i];
        }
        this.filled += Q;
        // a share of the older blocks' sum each call, so that the block's end has only its own to do
        this.sumOlder(1 + Math.floor((this.partitions - 1) * (this.filled / Q) / (block / Q)));
        if (this.filled == block) {
            this.runBlock();
            this.shiftInput();
            this.filled = 0;
        }
    }

    /** A quantum of silence after silence: every buffer is zero, and only the place in the block moves. */
    skip() {
        if (this.offset != 0) {
            this.filled += Q;
            if (this.filled == this.block) {
                this.filled = 0;
                this.olderDone = 1;
            }
        }
    }
}

const HEAD = 2048;
const TAIL_BLOCK = 2048;

/** A channel's convolution with a response. */
@final
export class ConvolverChannel {
    private stages: ConvolverStage[] = [];
    // Silent input for longer than the response (and the blocks in flight): every buffer and spectrum is
    // zero, so is the output, and only the tail's place in its block is kept (as Chrome stops rendering a
    // convolver whose input has been silent for its tail time).
    private silentFor = 0;
    private silentEnough: int;

    constructor(taps: f32[]) {
        const length = taps.length;
        this.silentEnough = length + 4 * TAIL_BLOCK + 4 * Q;
        this.stages.push(new ConvolverStage(taps, Q, 0, Math.min(length, HEAD)));
        if (length > HEAD) {
            this.stages.push(new ConvolverStage(taps, TAIL_BLOCK, HEAD, length));
        }
    }

    process(x: f32[], out: f32[]) {
        let silent = true;
        for (let i = 0; i < Q; i++) {
            out[i] = <f32>0.0;
        }
        for (let i = 0; i < Q && silent; i++) {
            silent = x[i] == <f32>0.0;
        }
        if (!silent) {
            this.silentFor = 0;
        } else if (this.silentFor <= this.silentEnough) {
            this.silentFor += Q;
        }
        const skip = this.silentFor > this.silentEnough;
        for (let s = 0; s < this.stages.length; s++) {
            const stage = this.stages[s];
            if (skip) {
                stage.skip();
            } else {
                stage.process(x, out);
            }
        }
    }
}
