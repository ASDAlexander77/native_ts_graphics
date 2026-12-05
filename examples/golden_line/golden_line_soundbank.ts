// The Golden Line's sound bank (the original's src/audio/dsp.js, bank-train.js, bank-nature.js and
// impulses.js): every sample, loop and impulse response the soundtrack plays, rendered in code (no audio
// files), from the same seeds, in Float32Array precision (f32 stores, double arithmetic) as the page
// renders them. Built a piece at a time (SoundBankBuilder.step), as the page builds it off the main thread.
import { Rng, hashFloat } from "./golden_line_world";

export const SB_TRAIN_SR = 48000;
export const SB_NATURE_SR = 32000;
export const SB_IMPULSE_RATE = 48000;
const SB_TAU: number = Math.PI * 2.0;

// ---- the DSP kit (dsp.js)

function sbBi(r: Rng): number {
    return r.next() * 2.0 - 1.0;
}

export function sbZeros(n: int): f32[] {
    const x: f32[] = [];
    for (let i = 0; i < n; i++) {
        x.push(<f32>0.0);
    }
    return x;
}

function sbWhite(n: int, r: Rng): f32[] {
    const x: f32[] = [];
    for (let i = 0; i < n; i++) {
        x.push(<f32>sbBi(r));
    }
    return x;
}

// Paul Kellet's economy pink filter
function sbPink(n: int, r: Rng): f32[] {
    const x: f32[] = [];
    let b0 = 0.0;
    let b1 = 0.0;
    let b2 = 0.0;
    for (let i = 0; i < n; i++) {
        const w = sbBi(r);
        b0 = 0.99765 * b0 + w * 0.099046;
        b1 = 0.963 * b1 + w * 0.2965164;
        b2 = 0.57 * b2 + w * 1.0526913;
        x.push(<f32>((b0 + b1 + b2 + w * 0.1848) * 0.2));
    }
    return x;
}

// leaky integrated noise (-6 dB per octave)
function sbBrown(n: int, r: Rng): f32[] {
    const x: f32[] = [];
    let y = 0.0;
    for (let i = 0; i < n; i++) {
        y = (y + 0.02 * sbBi(r)) / 1.004;
        x.push(<f32>(y * 3.5));
    }
    return x;
}

const SB_LOWPASS = 0;
const SB_HIGHPASS = 1;
const SB_BANDPASS = 2;

// RBJ biquad, applied to a copy (bandpass: 0 dB peak)
function sbFiltered(input: f32[], sr: number, type: int, f: number, q: number): f32[] {
    const w = (SB_TAU * Math.min(f, sr * 0.47)) / sr;
    const cs = Math.cos(w);
    const alpha = Math.sin(w) / (2.0 * q);
    let b0 = 0.0;
    let b1 = 0.0;
    let b2 = 0.0;
    if (type == SB_LOWPASS) {
        b0 = (1.0 - cs) / 2.0;
        b1 = 1.0 - cs;
        b2 = b0;
    } else if (type == SB_HIGHPASS) {
        b0 = (1.0 + cs) / 2.0;
        b1 = -1.0 - cs;
        b2 = b0;
    } else {
        b0 = alpha;
        b1 = 0.0;
        b2 = -alpha;
    }
    const a0 = 1.0 + alpha;
    const a1 = -2.0 * cs;
    const a2 = 1.0 - alpha;
    const out: f32[] = [];
    let z1 = 0.0;
    let z2 = 0.0;
    const n = input.length;
    for (let i = 0; i < n; i++) {
        const x: number = input[i];
        const y = (b0 / a0) * x + z1;
        z1 = (b1 / a0) * x - (a1 / a0) * y + z2;
        z2 = (b2 / a0) * x - (a2 / a0) * y;
        out.push(<f32>y);
    }
    return out;
}

function sbMixInto(target: f32[], source: f32[], gain: number, offset: int): f32[] {
    const n = Math.min(source.length, target.length - offset);
    for (let i = 0; i < n; i++) {
        const t: number = target[offset + i];
        const s: number = source[i];
        target[offset + i] = <f32>(t + s * gain);
    }
    return target;
}

function sbPeakOf(x: f32[]): number {
    let p = 0.0;
    for (let i = 0; i < x.length; i++) {
        const v: number = x[i];
        const a = Math.abs(v);
        if (a > p) {
            p = a;
        }
    }
    return p;
}

function sbRmsOf(x: f32[]): number {
    let s = 0.0;
    for (let i = 0; i < x.length; i++) {
        const v: number = x[i];
        s += v * v;
    }
    return Math.sqrt(s / Math.max(1, x.length));
}

function sbScale(x: f32[], k: number): void {
    for (let i = 0; i < x.length; i++) {
        const v: number = x[i];
        x[i] = <f32>(v * k);
    }
}

function sbToPeak(x: f32[], peak: number): void {
    sbScale(x, peak / Math.max(1e-9, sbPeakOf(x)));
}

function sbToRms(x: f32[], rms: number): void {
    sbScale(x, rms / Math.max(1e-9, sbRmsOf(x)));
}

// fades the first and last milliseconds so a one-shot can never click
function sbDeclick(x: f32[], sr: number, inMs: number, outMs: number): void {
    const a: int = Math.max(1, Math.floor((sr * inMs) / 1000.0));
    const b: int = Math.max(1, Math.floor((sr * outMs) / 1000.0));
    const n = x.length;
    for (let i = 0; i < a && i < n; i++) {
        const v: number = x[i];
        x[i] = <f32>(v * (i / a));
    }
    for (let i = 0; i < b && i < n; i++) {
        const v: number = x[n - 1 - i];
        x[n - 1 - i] = <f32>(v * (i / b));
    }
}

// `source` (length n + fade) as a seamless loop of length n: what would follow the end cross-faded into
// the beginning
function sbSeamless(source: f32[], n: int): f32[] {
    const fade = source.length - n;
    const out: f32[] = [];
    for (let i = 0; i < n; i++) {
        out.push(source[i]);
    }
    for (let i = 0; i < fade; i++) {
        const t = ((i + 0.5) / fade) * (Math.PI / 2.0);
        const a: number = source[i];
        const b: number = source[n + i];
        out[i] = <f32>(a * Math.sin(t) + b * Math.cos(t));
    }
    return out;
}

// a smooth random control signal in [-1, 1], `rate` new values a second
function sbWobble(n: int, sr: number, rate: number, r: Rng): f32[] {
    const out: f32[] = [];
    const step = Math.max(1.0, sr / rate);
    let a = sbBi(r);
    let b = sbBi(r);
    let next = step;
    let last = 0.0;
    for (let i = 0; i < n; i++) {
        if (i >= next) {
            a = b;
            b = sbBi(r);
            last = next;
            next += step;
        }
        const t = (i - last) / step;
        out.push(<f32>(a + (b - a) * t * t * (3.0 - 2.0 * t)));
    }
    return out;
}

// adds a decaying sine partial from sample `at`
function sbPartial(out: f32[], sr: number, at: int, freq: number, amp: number, tau: number, phase: number): void {
    const end: int = Math.min(out.length, at + Math.floor(tau * 7.0 * sr));
    const w = (SB_TAU * freq) / sr;
    const k = Math.exp(-1.0 / (tau * sr));
    const turn = 2.0 * Math.cos(w);
    let y1 = Math.sin(phase - w);
    let y2 = Math.sin(phase - 2.0 * w);
    let env = amp;
    for (let i = at; i < end; i++) {
        const y = turn * y1 - y2;
        y2 = y1;
        y1 = y;
        const v: number = out[i];
        out[i] = <f32>(v + y * env * Math.min(1.0, (i - at) / (sr * 0.0004)));
        env *= k;
    }
}

// a noise burst with a linear attack and an exponential decay, no longer than it can be heard
function sbBurst(n: int, sr: number, r: Rng, attack: number, tau: number): f32[] {
    const a: int = Math.max(1, Math.floor(attack * sr));
    const len: int = Math.min(n, a + Math.ceil(tau * 8.0 * sr) + 256);
    const k = Math.exp(-1.0 / (tau * sr));
    const x: f32[] = [];
    let env = 1.0;
    for (let i = 0; i < len; i++) {
        if (i < a) {
            x.push(<f32>(sbBi(r) * (i / a)));
        } else {
            x.push(<f32>(sbBi(r) * env));
            env *= k;
        }
    }
    return x;
}

// ---- the train (bank-train.js)

// a wheel dropping across a rail joint
function sbClack(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const n: int = Math.floor(sr * 0.42);
    const out = sbZeros(n);
    const thudF = r.range(74.0, 118.0);
    const hitT: number[] = [0.0, r.range(0.0095, 0.017)];
    const hitA: number[] = [1.0, r.range(0.42, 0.7)];
    const MODES: number[] = [437.0, 0.11, 0.05, 792.0, 0.11, 0.04, 1236.0, 0.1, 0.034, 1893.0, 0.075, 0.024, 2762.0, 0.05, 0.018, 3944.0, 0.028, 0.012];
    const modes: number[] = [];
    for (let m = 0; m < 6; m++) {
        modes.push(MODES[m * 3] * r.range(0.82, 1.2));
        modes.push(MODES[m * 3 + 1] * r.range(0.45, 1.4));
        modes.push(MODES[m * 3 + 2] * r.range(0.65, 1.3));
    }
    for (let h = 0; h < 2; h++) {
        const ha = hitA[h];
        const at: int = Math.floor(hitT[h] * sr);
        const len = n - at;
        const b1 = sbBurst(len, sr, r, 0.00025, 0.0032);
        sbMixInto(out, sbFiltered(b1, sr, SB_BANDPASS, r.range(1900.0, 3300.0), 1.0), 1.5 * ha, at);
        const b2 = sbBurst(len, sr, r, 0.0006, 0.014);
        sbMixInto(out, sbFiltered(b2, sr, SB_LOWPASS, r.range(560.0, 900.0), 0.8), 1.15 * ha, at);
        // thump with a quick downward pitch bend
        let phase = 0.0;
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            phase += (SB_TAU * thudF * (1.0 + 0.7 * Math.exp(-t / 0.011))) / sr;
            const v: number = out[at + i];
            out[at + i] = <f32>(v + Math.sin(phase) * Math.exp(-t / 0.043) * Math.min(1.0, t / 0.0012) * 0.72 * ha);
        }
        const b3 = sbBurst(len, sr, r, 0.0004, 0.022);
        sbMixInto(out, sbFiltered(b3, sr, SB_BANDPASS, r.range(620.0, 950.0), 3.2), 1.25 * ha, at);
        const b4 = sbBurst(len, sr, r, 0.0004, 0.013);
        sbMixInto(out, sbFiltered(b4, sr, SB_BANDPASS, r.range(1200.0, 1750.0), 3.6), 0.85 * ha, at);
        for (let m = 0; m < 6; m++) {
            const f = modes[m * 3] * r.range(0.99, 1.01);
            sbPartial(out, sr, at, f, modes[m * 3 + 1] * ha, modes[m * 3 + 2], r.range(0.0, SB_TAU));
        }
    }
    sbDeclick(out, sr, 0.15, 20.0);
    sbToPeak(out, 0.9);
    return out;
}

// the same joint through the carriage floor
function sbFloorClack(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const n: int = Math.floor(sr * 0.36);
    let out = sbZeros(n);
    const thudF = r.range(52.0, 76.0);
    const hitT: number[] = [0.0, r.range(0.012, 0.021)];
    const hitA: number[] = [1.0, r.range(0.5, 0.78)];
    for (let h = 0; h < 2; h++) {
        const ha = hitA[h];
        const at: int = Math.floor(hitT[h] * sr);
        const len = n - at;
        let phase = 0.0;
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            phase += (SB_TAU * thudF * (1.0 + 0.45 * Math.exp(-t / 0.016))) / sr;
            const v: number = out[at + i];
            out[at + i] = <f32>(v + Math.sin(phase) * Math.exp(-t / 0.05) * Math.min(1.0, t / 0.003) * 0.95 * ha);
        }
        const b1 = sbBurst(len, sr, r, 0.001, 0.02);
        sbMixInto(out, sbFiltered(b1, sr, SB_LOWPASS, r.range(260.0, 400.0), 1.0), 1.7 * ha, at);
        const f1 = r.range(165.0, 205.0);
        sbPartial(out, sr, at, f1, 0.34 * ha, 0.036, r.range(0.0, SB_TAU));
        const f2 = r.range(290.0, 350.0);
        sbPartial(out, sr, at, f2, 0.2 * ha, 0.026, r.range(0.0, SB_TAU));
        const b2 = sbBurst(len, sr, r, 0.0003, 0.004);
        sbMixInto(out, sbFiltered(b2, sr, SB_BANDPASS, r.range(850.0, 1300.0), 1.4), 0.32 * ha, at);
    }
    out = sbFiltered(out, sr, SB_LOWPASS, 1900.0, 0.6);
    sbDeclick(out, sr, 0.5, 25.0);
    sbToPeak(out, 0.9);
    return out;
}

// one exhaust beat
function sbChuff(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const n: int = Math.floor(sr * 0.5);
    const attack = r.range(0.007, 0.015);
    const bodyTau = r.range(0.072, 0.1);
    const body = sbBurst(n, sr, r, attack, bodyTau);
    const airTau = r.range(0.11, 0.15);
    const air = sbBurst(n, sr, r, attack * 1.8, airTau);
    const out = sbZeros(n);
    sbMixInto(out, sbFiltered(body, sr, SB_BANDPASS, r.range(290.0, 370.0), 0.85), 1.25, 0);
    sbMixInto(out, sbFiltered(body, sr, SB_BANDPASS, r.range(820.0, 1120.0), 0.9), 0.72, 0);
    sbMixInto(out, sbFiltered(body, sr, SB_BANDPASS, r.range(118.0, 150.0), 2.6), 1.9, 0);
    sbMixInto(out, sbFiltered(air, sr, SB_HIGHPASS, 2500.0, 0.7), 0.15, 0);
    const thumpF = r.range(56.0, 70.0);
    for (let i = 0; i < n; i++) {
        const t = i / sr;
        const v: number = out[i];
        out[i] = <f32>(v + Math.sin(SB_TAU * thumpF * t) * Math.exp(-t / 0.035) * Math.min(1.0, t / 0.006) * 0.28);
    }
    sbToPeak(out, 1.0);
    for (let i = 0; i < n; i++) {
        const v: number = out[i];
        out[i] = <f32>Math.tanh(v * 1.6);
    }
    sbDeclick(out, sr, 1.0, 40.0);
    sbToPeak(out, 0.85);
    return out;
}

// stick-slip of old joinery
function sbCreak(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const dur = r.range(0.28, 0.85);
    const n: int = Math.floor(sr * (dur + 0.12));
    const hits = sbZeros(n);
    const r0 = r.range(14.0, 38.0);
    const r1 = r.range(48.0, 125.0);
    const rising = r.next() < 0.6;
    let t = 0.0;
    while (t < dur) {
        const u = t / dur;
        const rate = rising ? r0 + (r1 - r0) * u : r1 + (r0 - r1) * u;
        const i: int = Math.floor(t * sr);
        const amp = Math.pow(Math.sin(Math.PI * Math.min(1.0, u * 0.92 + 0.04)), 0.8) * r.range(0.55, 1.0);
        for (let k = 0; k < 26 && i + k < n; k++) {
            const v: number = hits[i + k];
            hits[i + k] = <f32>(v + sbBi(r) * amp * Math.exp(-k / 7.0));
        }
        t += (1.0 / rate) * r.range(0.9, 1.1);
    }
    const out = sbZeros(n);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(210.0, 360.0), 14.0), 1.5, 0);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(540.0, 860.0), 17.0), 1.1, 0);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(1150.0, 1650.0), 11.0), 0.55, 0);
    sbDeclick(out, sr, 2.0, 30.0);
    sbToPeak(out, 0.8);
    return out;
}

// a loose window light buzzing for a moment
function sbRattle(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const dur = r.range(0.16, 0.5);
    const n: int = Math.floor(sr * (dur + 0.14));
    const hits = sbZeros(n);
    const rate = r.range(22.0, 44.0);
    let t = 0.0;
    let k = 0;
    while (t < dur) {
        const i: int = Math.floor(t * sr);
        const level = k % 2 != 0 ? r.range(0.35, 0.7) : r.range(0.7, 1.0);
        const amp = Math.pow(1.0 - t / dur, 1.3) * level;
        for (let j = 0; j < 40 && i + j < n; j++) {
            const v: number = hits[i + j];
            hits[i + j] = <f32>(v + sbBi(r) * amp * Math.exp(-j / 11.0));
        }
        t += (1.0 / rate) * r.range(0.75, 1.25);
        k++;
    }
    const out = sbZeros(n);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(1500.0, 2500.0), 20.0), 1.3, 0);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(2900.0, 3900.0), 24.0), 0.8, 0);
    sbMixInto(out, sbFiltered(hits, sr, SB_BANDPASS, r.range(480.0, 720.0), 8.0), 0.6, 0);
    sbDeclick(out, sr, 0.5, 25.0);
    sbToPeak(out, 0.75);
    return out;
}

// one small bright tink of brass or glass
function sbTink(r: Rng): f32[] {
    const sr: number = SB_TRAIN_SR;
    const n: int = Math.floor(sr * 0.5);
    const out = sbZeros(n);
    const base = r.range(2300.0, 3600.0);
    sbPartial(out, sr, 0, base, 0.6, 0.09, 0.0);
    sbPartial(out, sr, 0, base * 1.52, 0.28, 0.05, 1.0);
    sbPartial(out, sr, 0, base * 2.31, 0.14, 0.03, 2.0);
    sbMixInto(out, sbFiltered(sbBurst(n, sr, r, 0.0002, 0.002), sr, SB_HIGHPASS, 3000.0, 0.7), 0.5, 0);
    sbDeclick(out, sr, 0.2, 30.0);
    sbToPeak(out, 0.6);
    return out;
}

const SB_NOISE_WHITE = 0;
const SB_NOISE_PINK = 1;
const SB_NOISE_BROWN = 2;
const SB_SHAPE_NONE = 0;
const SB_SHAPE_RUMBLE = 1;
const SB_SHAPE_GRAIN = 2;

// a seamless loop of noise, `seconds` long, shaped, at an RMS of 0.25
function sbLoop(noise: int, seconds: number, r: Rng, shape: int): f32[] {
    const n: int = Math.floor(SB_TRAIN_SR * seconds);
    const fade: int = Math.floor(SB_TRAIN_SR * 0.35);
    let x: f32[] = noise == SB_NOISE_WHITE ? sbWhite(n + fade, r) : noise == SB_NOISE_PINK ? sbPink(n + fade, r) : sbBrown(n + fade, r);
    if (shape == SB_SHAPE_RUMBLE) {
        x = sbFiltered(x, SB_TRAIN_SR, SB_HIGHPASS, 22.0, 0.7);
    } else if (shape == SB_SHAPE_GRAIN) {
        // rolling noise is never steady: roughness on rail and tyre gives it a restless grain
        const fast = sbWobble(x.length, SB_TRAIN_SR, 17.0, r);
        const slow = sbWobble(x.length, SB_TRAIN_SR, 3.1, r);
        for (let i = 0; i < x.length; i++) {
            const v: number = x[i];
            const a: number = fast[i];
            const b: number = slow[i];
            x[i] = <f32>(v * (1.0 + 0.28 * a + 0.16 * b));
        }
    }
    const looped = sbSeamless(x, n);
    sbToRms(looped, 0.25);
    return looped;
}

// ---- the countryside (bank-nature.js)

// a whistled syllable (sing's note)
class SbNote {
    t = 0.0;
    d = 0.0;
    f0 = 0.0;
    f1 = 0.0;
    amp = 1.0;
    curve = 1.0;
    bend = 0.0;
    vibRate = 0.0;
    vibCents = 0.0;
    hasVib = false;
    tremRate = 0.0;
    tremDepth = 0.0;
    hasTrem = false;
    h2 = 0.06;
    h3 = 0.015;
    attack = 0.012;
    release = 0.025;
}

function sbNote(t: number, d: number, f0: number, f1: number, amp: number): SbNote {
    const s = new SbNote();
    s.t = t;
    s.d = d;
    s.f0 = f0;
    s.f1 = f1;
    s.amp = amp;
    return s;
}

function sbVib(s: SbNote, rate: number, cents: number): void {
    s.hasVib = true;
    s.vibRate = rate;
    s.vibCents = cents;
}

function sbEnvelope(s: SbNote, attack: number, release: number): void {
    s.attack = attack;
    s.release = release;
}

// renders whistled syllables
function sbSing(notes: SbNote[], r: Rng, breath: number, tail: number): f32[] {
    const SR: number = SB_NATURE_SR;
    let end = 0.0;
    for (let k = 0; k < notes.length; k++) {
        end = Math.max(end, notes[k].t + notes[k].d);
    }
    const out = sbZeros(Math.ceil((end + tail) * SR));
    for (let k = 0; k < notes.length; k++) {
        const s = notes[k];
        const start: int = Math.floor(s.t * SR);
        const len: int = Math.floor(s.d * SR);
        const attack = s.attack * SR;
        const release = s.release * SR;
        let phase = r.range(0.0, SB_TAU);
        const h2 = s.h2;
        const h3 = s.h3;
        let f = s.f0;
        let trem = 1.0;
        for (let i = 0; i < len && start + i < out.length; i++) {
            if ((i & 7) == 0) {
                // pitch and tremolo move slowly enough for 4 kHz
                const u = i / len;
                f = s.f0 * Math.pow(s.f1 / s.f0, Math.pow(u, s.curve));
                if (s.bend != 0.0) {
                    f *= 1.0 + s.bend * Math.sin(Math.PI * u);
                }
                if (s.hasVib) {
                    f *= Math.pow(2.0, (s.vibCents / 1200.0) * Math.sin(SB_TAU * s.vibRate * (i / SR)));
                }
                if (s.hasTrem) {
                    trem = 1.0 - s.tremDepth * (0.5 + 0.5 * Math.sin(SB_TAU * s.tremRate * (i / SR)));
                }
            }
            phase += (SB_TAU * f) / SR;
            let env = Math.min(1.0, Math.min(i / attack, (len - i) / release));
            env = env * env * (3.0 - 2.0 * env) * trem;
            const a = Math.sin(phase);
            const c = Math.cos(phase);
            const v: number = out[start + i];
            out[start + i] = <f32>(v + (a + h2 * 2.0 * a * c + h3 * a * (3.0 - 4.0 * a * a)) * env * s.amp);
        }
        if (breath > 0.0) {
            const noise = sbFiltered(sbBurst(len, SR, r, s.d * 0.3, s.d * 0.35), SR, SB_BANDPASS, (s.f0 + s.f1) / 2.0, 3.0);
            sbMixInto(out, noise, breath * s.amp, start);
        }
    }
    sbDeclick(out, SR, 1.0, 20.0);
    sbToPeak(out, 0.7);
    return out;
}

// blackbird: unhurried fluted notes, a thin scratchy flourish
function sbBlackbird(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    const count = r.int(4, 7);
    let f = r.range(1700.0, 2300.0);
    for (let i = 0; i < count; i++) {
        const d = r.range(0.09, 0.27);
        const f0 = f * r.range(0.9, 1.14);
        const f1 = f0 * r.range(0.82, 1.24);
        const s = sbNote(t, d, f0, f1, r.range(0.6, 1.0));
        s.curve = r.range(0.6, 1.7);
        s.bend = r.range(-0.07, 0.09);
        if (r.next() < 0.35) {
            const rate = r.range(18.0, 34.0);
            sbVib(s, rate, r.range(25.0, 90.0));
        }
        s.h2 = 0.1;
        sbEnvelope(s, 0.02, 0.035);
        notes.push(s);
        t += d + r.range(0.025, 0.11);
        f = Math.min(2900.0, Math.max(1500.0, f1 * r.range(0.86, 1.18)));
    }
    const twitter = r.int(3, 6);
    for (let i = 0; i < twitter; i++) {
        const d = r.range(0.028, 0.065);
        const f0 = r.range(3300.0, 5400.0);
        const f1 = f0 * r.range(0.72, 1.35);
        const s = sbNote(t, d, f0, f1, r.range(0.18, 0.42));
        const rate = r.range(55.0, 110.0);
        sbVib(s, rate, r.range(80.0, 220.0));
        sbEnvelope(s, 0.004, 0.008);
        notes.push(s);
        t += d + r.range(0.008, 0.03);
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// chiffchaff: two alternating dry notes
function sbChiffchaff(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    const n = r.int(6, 11);
    const high = r.range(4900.0, 5400.0);
    const low = r.range(4100.0, 4400.0);
    let top = true;
    for (let i = 0; i < n; i++) {
        const f = top ? high : low;
        const s = sbNote(t, 0.072, f, f * 0.7, 1.0);
        s.curve = 0.6;
        s.amp = r.range(0.6, 0.95);
        s.h2 = 0.03;
        sbEnvelope(s, 0.006, 0.02);
        notes.push(s);
        t += r.range(0.27, 0.34);
        if (r.next() < 0.78) {
            top = !top;
        }
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// great tit: "tea-cher, tea-cher"
function sbTit(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    const hi = r.range(4300.0, 4900.0);
    const lo = hi * r.range(0.7, 0.76);
    const n = r.int(3, 5);
    for (let i = 0; i < n; i++) {
        const a = sbNote(t, 0.085, hi, hi * 1.03, 0.8);
        a.h2 = 0.05;
        notes.push(a);
        const b = sbNote(t + 0.13, 0.12, lo, lo * 0.97, 0.95);
        b.h2 = 0.08;
        notes.push(b);
        t += r.range(0.36, 0.4);
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// wood pigeon: "coo COOO coo, coo-coo"
function sbPigeonPhrase(notes: SbNote[], r: Rng, f: number, at: number, quiet: number): void {
    const P: number[] = [0.0, 0.27, 0.96, 1.02, 0.55, 0.38, 0.56, 1.1, 0.98, 1.0, 1.06, 0.33, 1.0, 0.97, 0.66, 1.62, 0.2, 0.98, 1.02, 0.62, 1.93, 0.38, 1.04, 0.92, 0.72];
    for (let k = 0; k < 5; k++) {
        const s = sbNote(at + P[k * 5], P[k * 5 + 1], f * P[k * 5 + 2], f * P[k * 5 + 3], P[k * 5 + 4] * quiet);
        s.bend = 0.035;
        s.hasTrem = true;
        s.tremRate = r.range(19.0, 25.0);
        s.tremDepth = 0.28;
        s.h2 = 0.13;
        s.h3 = 0.03;
        sbEnvelope(s, 0.07, 0.09);
        notes.push(s);
    }
}

function sbPigeon(r: Rng): f32[] {
    const notes: SbNote[] = [];
    const f = r.range(455.0, 515.0);
    sbPigeonPhrase(notes, r, f, 0.0, 1.0);
    const at = r.range(2.75, 3.0);
    sbPigeonPhrase(notes, r, f, at, 0.9);
    return sbSing(notes, r, 0.1, 0.2);
}

// skylark: a ceaseless bubbling stream from high above
function sbSkylark(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    let f = r.range(3000.0, 4200.0);
    const dur = r.range(2.8, 4.4);
    while (t < dur) {
        const d = r.range(0.022, 0.075);
        const reps = r.next() < 0.3 ? r.int(3, 6) : 1;
        const f0 = f * r.range(0.8, 1.2);
        const f1 = f0 * r.range(0.75, 1.3);
        for (let k = 0; k < reps && t < dur; k++) {
            const fadeEnv = Math.min(1.0, Math.min(t / 0.5, (dur - t) / 0.7));
            const s = sbNote(t, d, f0, f1, r.range(0.35, 0.85) * Math.max(0.15, fadeEnv));
            sbEnvelope(s, 0.004, 0.008);
            if (r.next() < 0.25) {
                const rate = r.range(60.0, 130.0);
                sbVib(s, rate, r.range(60.0, 190.0));
            }
            notes.push(s);
            t += d + r.range(0.004, 0.022);
        }
        f = Math.min(5200.0, Math.max(2600.0, f * r.range(0.82, 1.2)));
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// rooks going to roost: harsh nasal caws
function sbRook(r: Rng): f32[] {
    const SR: number = SB_NATURE_SR;
    const caws = r.int(1, 3);
    const f = r.range(390.0, 480.0);
    const partT: number[] = [];
    const partD: number[] = [];
    let t = 0.0;
    for (let c = 0; c < caws; c++) {
        const d = r.range(0.2, 0.34);
        partT.push(t);
        partD.push(d);
        t += d + r.range(0.12, 0.28);
    }
    const src = sbZeros(Math.ceil((t + 0.1) * SR));
    for (let p = 0; p < partT.length; p++) {
        const start: int = Math.floor(partT[p] * SR);
        const len: int = Math.floor(partD[p] * SR);
        let phase = 0.0;
        for (let i = 0; i < len; i++) {
            const u = i / len;
            phase += (f * (1.0 + 0.14 * Math.sin(Math.PI * u) - 0.1 * u) * (1.0 + 0.025 * sbBi(r))) / SR;
            const saw = 2.0 * (phase % 1.0) - 1.0;
            const env = Math.min(1.0, i / (0.02 * SR)) * Math.min(1.0, (len - i) / (0.07 * SR));
            src[start + i] = <f32>((saw * 0.8 + sbBi(r) * 0.45) * env);
        }
    }
    const out = sbZeros(src.length);
    sbMixInto(out, sbFiltered(src, SR, SB_BANDPASS, r.range(1050.0, 1250.0), 3.2), 1.3, 0);
    sbMixInto(out, sbFiltered(src, SR, SB_BANDPASS, r.range(1950.0, 2350.0), 4.5), 0.8, 0);
    sbDeclick(out, SR, 2.0, 30.0);
    sbToPeak(out, 0.65);
    return out;
}

// tawny owl at blue hour: one long hoot, a pause, the quavering reply
function sbOwl(r: Rng): f32[] {
    const f = r.range(390.0, 430.0);
    const gap = r.range(2.0, 2.8);
    const notes: SbNote[] = [];
    const a = sbNote(0.0, 0.95, f * 1.01, f * 0.95, 0.9);
    a.bend = 0.02;
    a.h2 = 0.07;
    sbEnvelope(a, 0.12, 0.3);
    notes.push(a);
    const b = sbNote(gap, 0.13, f * 0.96, f * 0.98, 0.5);
    sbEnvelope(b, 0.03, 0.05);
    notes.push(b);
    const c = sbNote(gap + 0.36, 0.12, f * 0.98, f, 0.55);
    sbEnvelope(c, 0.03, 0.05);
    notes.push(c);
    const d = sbNote(gap + 0.55, 1.2, f * 1.03, f * 0.94, 1.0);
    d.bend = 0.025;
    d.hasTrem = true;
    d.tremRate = 8.2;
    d.tremDepth = 0.55;
    d.h2 = 0.07;
    sbEnvelope(d, 0.1, 0.35);
    notes.push(d);
    return sbSing(notes, r, 0.14, 0.3);
}

// curlew over the water: slow rising whistles breaking into a bubbling trill
function sbCurlew(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    const base = r.range(1350.0, 1550.0);
    for (let i = 0; i < 3; i++) {
        const s = sbNote(t, 0.42 - i * 0.05, base * (1.0 + i * 0.03), base * (1.42 + i * 0.05), 0.55 + i * 0.15);
        s.curve = 0.55;
        s.h2 = 0.05;
        sbEnvelope(s, 0.06, 0.08);
        notes.push(s);
        t += 0.55 - i * 0.07;
    }
    let gap = 0.17;
    for (let i = 0; i < 9; i++) {
        const s = sbNote(t, gap * 0.78, base * 1.3, base * 1.62, 0.95 - i * 0.04);
        s.bend = 0.1;
        sbEnvelope(s, 0.02, 0.03);
        notes.push(s);
        t += gap;
        gap = Math.max(0.075, gap * 0.9);
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// sparrows chattering about the roofs of a town
function sbSparrow(r: Rng): f32[] {
    const notes: SbNote[] = [];
    let t = 0.0;
    const n = r.int(3, 9);
    for (let i = 0; i < n; i++) {
        const f = r.range(3100.0, 4600.0);
        const d = r.range(0.045, 0.09);
        const f1 = f * r.range(0.7, 0.9);
        const bend = r.range(0.08, 0.2);
        const s = sbNote(t, d, f, f1, r.range(0.45, 0.9));
        s.bend = bend;
        s.h2 = 0.18;
        s.h3 = 0.06;
        sbEnvelope(s, 0.005, 0.02);
        const rate = r.range(90.0, 160.0);
        sbVib(s, rate, r.range(50.0, 160.0));
        notes.push(s);
        t += r.range(0.12, 0.34);
    }
    return sbSing(notes, r, 0.0, 0.08);
}

// a seamless stereo loop of several field crickets (left, right)
function sbCrickets(r: Rng, seconds: number, voices: int): f32[][] {
    const SR: number = SB_NATURE_SR;
    const n: int = Math.floor(SR * seconds);
    const left = sbZeros(n);
    const right = sbZeros(n);
    for (let v = 0; v < voices; v++) {
        const f = r.range(3900.0, 5100.0);
        const chirps: int = Math.round(seconds * r.range(1.5, 2.9));
        const period = n / chirps;
        const pulses = r.int(3, 4);
        const spacing = r.range(0.027, 0.036) * SR;
        const len: int = Math.floor(r.range(0.014, 0.019) * SR);
        const pan = r.range(-0.95, 0.95);
        const near = v == 0 ? 1.0 : r.range(0.16, 0.7);
        const gl = near * Math.cos(((pan + 1.0) * Math.PI) / 4.0);
        const gr = near * Math.sin(((pan + 1.0) * Math.PI) / 4.0);
        const offset = r.range(0.0, period);
        const restAt = r.int(0, chirps - 1);
        const restFor = r.int(1, Math.max(2, Math.floor(chirps * 0.3)));
        for (let c = 0; c < chirps; c++) {
            if ((c - restAt + chirps) % chirps < restFor) {
                continue;
            }
            const at = offset + c * period + r.range(-0.012, 0.012) * SR;
            const strength = r.range(0.75, 1.0);
            for (let p = 0; p < pulses; p++) {
                const s: int = Math.floor(at + p * spacing);
                const a = strength * (p == 0 ? 0.65 : 1.0);
                for (let i = 0; i < len; i++) {
                    const env = Math.pow(Math.sin((Math.PI * i) / len), 2.0);
                    const y = Math.sin((SB_TAU * f * i) / SR + 0.6 * Math.sin((SB_TAU * 90.0 * i) / SR)) * env * a;
                    const k: int = (((s + i) % n) + n) % n;
                    const lv: number = left[k];
                    const rv: number = right[k];
                    left[k] = <f32>(lv + y * gl);
                    right[k] = <f32>(rv + y * gr);
                }
            }
        }
    }
    // a faint, dry grasshopper hiss pulsing underneath
    const trillCycles: int = Math.round(seconds * 36.0);
    let swellCycles: int = Math.round(seconds * 0.23);
    if (swellCycles == 0) {
        swellCycles = 1;
    }
    const src: f32[] = [];
    for (let i = 0; i < n; i++) {
        src.push(<f32>sbBi(r));
    }
    const thin = sbFiltered(src, SR, SB_BANDPASS, 7100.0, 7.0);
    let am = 0.0;
    let swell = 0.0;
    for (let i = 0; i < n; i++) {
        if ((i & 15) == 0) {
            am = Math.pow(Math.max(0.0, Math.sin((SB_TAU * trillCycles * i) / n)), 3.0);
            swell = Math.pow(Math.max(0.0, Math.sin((SB_TAU * swellCycles * i) / n)), 2.0);
        }
        const th: number = thin[i];
        const y = th * am * swell * 0.55;
        const lv: number = left[i];
        const rv: number = right[i];
        left[i] = <f32>(lv + y * 0.8);
        right[i] = <f32>(rv + y * 0.55);
    }
    let p = 0.0;
    for (let i = 0; i < n; i++) {
        const lv: number = left[i];
        const rv: number = right[i];
        p = Math.max(p, Math.max(Math.abs(lv), Math.abs(rv)));
    }
    for (let i = 0; i < n; i++) {
        const lv: number = left[i];
        const rv: number = right[i];
        left[i] = <f32>(lv * (0.7 / p));
        right[i] = <f32>(rv * (0.7 / p));
    }
    const pair: f32[][] = [left, right];
    return pair;
}

// ---- the impulse responses (impulses.js)

function sbUnityInBand(x: f32[], sr: number): void {
    let power = 0.0;
    for (let p = 0; p < 22; p++) {
        const f = 262.0 * Math.pow(1500.0 / 262.0, p / 21.0);
        const k = 2.0 * Math.cos((2.0 * Math.PI * f) / sr);
        let s1 = 0.0;
        let s2 = 0.0;
        for (let i = 0; i < x.length; i++) {
            const v: number = x[i];
            const s0 = v + k * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        power += s1 * s1 + s2 * s2 - k * s1 * s2;
    }
    const gain = 1.0 / Math.sqrt(Math.max(1e-12, power / 22.0));
    for (let i = 0; i < x.length; i++) {
        const v: number = x[i];
        x[i] = <f32>(v * gain);
    }
}

// noise with a one-pole low-pass whose cutoff slides from f0 to f1
function sbAddTail(out: f32[], sr: number, r: Rng, from: number, to: number, amp: number, t60: number, onset: number, f0: number, f1: number): void {
    let y = 0.0;
    let k = 1.0;
    const a: int = Math.floor(from * sr);
    const b: int = Math.min(out.length, Math.floor(to * sr));
    for (let i = a; i < b; i++) {
        const t = (i - a) / sr;
        if (((i - a) & 63) == 0) {
            k = 1.0 - Math.exp((-2.0 * Math.PI * f0 * Math.pow(f1 / f0, Math.min(1.0, t / t60))) / sr);
        }
        y += k * (sbBi(r) - y);
        const v: number = out[i];
        out[i] = <f32>(v + y * amp * Math.exp((-6.9 * t) / t60) * Math.min(1.0, t / onset));
    }
}

// a smeared slap off a distant hillside or a stand of trees
function sbAddSlap(out: f32[], sr: number, r: Rng, at: number, amp: number, cutoff: number, spread: number): void {
    const start: int = Math.floor(at * sr);
    const len: int = Math.floor(spread * 4.0 * sr);
    const k = 1.0 - Math.exp((-2.0 * Math.PI * cutoff) / sr);
    let y = 0.0;
    let y2 = 0.0;
    const grain = amp / Math.sqrt(spread * sr);
    for (let i = 0; i < len && start + i < out.length; i++) {
        const t = i / sr;
        y += k * (sbBi(r) - y);
        y2 += k * (y - y2);
        const v: number = out[start + i];
        out[start + i] = <f32>(v + y2 * grain * Math.exp(-t / spread) * Math.min(1.0, t / 0.006) * 6.0);
    }
}

// wide open valley: separate echoes from the far sides, then a long thin wash
export function sbValleyImpulse(sr: number, ch: int): f32[] {
    const length: int = Math.floor(sr * 3.8);
    const r = new Rng(0x7a11 + ch * 97);
    const out = sbZeros(length);
    const E: number[] = [0.33, 1.0, 3400.0, 0.018, 0.61, 0.78, 2500.0, 0.024, 0.97, 0.66, 2000.0, 0.03,
        1.46, 0.46, 1500.0, 0.045, 2.11, 0.31, 1150.0, 0.06, 2.84, 0.19, 900.0, 0.08];
    for (let e = 0; e < 6; e++) {
        const at = E[e * 4];
        const amp = E[e * 4 + 1];
        const cutoff = E[e * 4 + 2];
        const spread = E[e * 4 + 3];
        const at1 = at + r.range(-0.035, 0.035);
        sbAddSlap(out, sr, r, at1, amp, cutoff, spread);
        // each hillside answers more than once
        const at2 = at + r.range(0.07, 0.17);
        sbAddSlap(out, sr, r, at2, amp * 0.4, cutoff * 0.75, spread * 1.5);
    }
    sbAddTail(out, sr, r, 0.09, 3.8, 0.043, 3.4, 0.45, 2600.0, 600.0);
    const fade: int = Math.floor(sr * 0.5);
    for (let i = 0; i < fade; i++) {
        const v: number = out[length - 1 - i];
        out[length - 1 - i] = <f32>(v * (i / fade));
    }
    sbUnityInBand(out, sr);
    return out;
}

// stone bore ten metres wide: tight early reflections, a flutter between the walls, a dark tail
export function sbTunnelImpulse(sr: number, ch: int): f32[] {
    const length: int = Math.floor(sr * 2.5);
    const r = new Rng(0x7e11 + ch * 131);
    const out = sbZeros(length);
    for (let i = 0; i < 18; i++) {
        const at = 0.004 + 0.07 * (i / 18.0) + r.range(0.0, 0.004);
        sbAddSlap(out, sr, r, at, 0.75 * (1.0 - i / 26.0), 5200.0 - i * 150.0, 0.0015);
    }
    // round trip wall to wall: about 29 ms
    for (let i = 1; i < 14; i++) {
        const at = i * 0.0291 + r.range(-0.0012, 0.0012);
        sbAddSlap(out, sr, r, at, 0.55 * Math.pow(0.8, i), 3600.0, 0.002);
    }
    sbAddTail(out, sr, r, 0.018, 2.5, 0.2, 2.1, 0.04, 3400.0, 750.0);
    const fade: int = Math.floor(sr * 0.25);
    for (let i = 0; i < fade; i++) {
        const v: number = out[length - 1 - i];
        out[length - 1 - i] = <f32>(v * (i / fade));
    }
    sbUnityInBand(out, sr);
    return out;
}

// ---- the bank (bank.js)

export const SB_BIRDS: string[] = ["blackbird", "chiffchaff", "tit", "pigeon", "skylark", "rook", "owl", "curlew", "sparrow"];
const SB_BIRD_COUNTS: int[] = [6, 3, 3, 3, 3, 4, 2, 2, 4];

@final
export class SoundBank {
    clacks: f32[][] = [];
    floorClacks: f32[][] = [];
    chuffs: f32[][] = [];
    creaks: f32[][] = [];
    rattles: f32[][] = [];
    tinks: f32[][] = [];
    rumble: f32[] = [];
    roarA: f32[] = [];
    roarB: f32[] = [];
    hiss: f32[] = [];
    windA: f32[] = [];
    windB: f32[] = [];
    jitter: f32[] = [];
    // birds[species index (SB_BIRDS)] = its calls
    birds: f32[][][] = [];
    // crickets[meadow] = [left, right]
    crickets: f32[][][] = [];
    valley: f32[][] = [];
    tunnel: f32[][] = [];
}

// Builds the bank a piece a step, in the original's order (its RNG streams run on from piece to piece).
@final
export class SoundBankBuilder {
    readonly bank = new SoundBank();
    private stage = 0;
    private index = 0;
    private train = new Rng(0x51ea4);
    private nature = new Rng(0xb12d);

    get done(): boolean {
        return this.stage >= 22;
    }

    // one piece; true once the bank is complete
    step(): boolean {
        const b = this.bank;
        const r = this.train;
        switch (this.stage) {
        case 0:
            b.clacks.push(sbClack(r));
            this.next(9);
            break;
        case 1:
            b.floorClacks.push(sbFloorClack(r));
            this.next(6);
            break;
        case 2:
            b.chuffs.push(sbChuff(r));
            this.next(8);
            break;
        case 3:
            for (let i = 0; i < 7; i++) {
                b.creaks.push(sbCreak(r));
            }
            for (let j = 0; j < 6; j++) {
                b.rattles.push(sbRattle(r));
            }
            for (let k = 0; k < 3; k++) {
                b.tinks.push(sbTink(r));
            }
            this.stage++;
            break;
        case 4:
            b.rumble = sbLoop(SB_NOISE_BROWN, 9.7, r, SB_SHAPE_RUMBLE);
            this.stage++;
            break;
        case 5:
            b.roarA = sbLoop(SB_NOISE_PINK, 11.3, r, SB_SHAPE_GRAIN);
            this.stage++;
            break;
        case 6:
            b.roarB = sbLoop(SB_NOISE_PINK, 8.9, r, SB_SHAPE_GRAIN);
            this.stage++;
            break;
        case 7:
            b.hiss = sbLoop(SB_NOISE_WHITE, 5.3, r, SB_SHAPE_NONE);
            this.stage++;
            break;
        case 8:
            b.windA = sbLoop(SB_NOISE_PINK, 13.9, r, SB_SHAPE_NONE);
            this.stage++;
            break;
        case 9:
            b.windB = sbLoop(SB_NOISE_PINK, 12.1, r, SB_SHAPE_NONE);
            this.stage++;
            break;
        case 10:
            // a slow random control signal: the whistle's pitch wavers like real steam pressure
            const wobble = sbWobble(SB_TRAIN_SR * 4 + 4800, SB_TRAIN_SR, 13.0, r);
            sbScale(wobble, 1.0);
            b.jitter = sbSeamless(wobble, SB_TRAIN_SR * 4);
            this.stage++;
            break;
        default:
            if (this.stage <= 18) {
                this.stepNature(this.stage - 11);
            } else if (this.stage == 19) {
                b.crickets.push(sbCrickets(this.nature, 9.2, 5));
                this.stage++;
            } else if (this.stage == 20) {
                b.crickets.push(sbCrickets(this.nature, 12.7, 6));
                this.stage++;
            } else if (this.stage == 21) {
                b.valley = [sbValleyImpulse(SB_IMPULSE_RATE, 0), sbValleyImpulse(SB_IMPULSE_RATE, 1)];
                b.tunnel = [sbTunnelImpulse(SB_IMPULSE_RATE, 0), sbTunnelImpulse(SB_IMPULSE_RATE, 1)];
                this.stage++;
            }
            break;
        }
        return this.done;
    }

    private next(count: int): void {
        this.index++;
        if (this.index >= count) {
            this.index = 0;
            this.stage++;
        }
    }

    // the birds: stages 11..18 make a species a step (curlew and sparrow share the last)
    private stepNature(k: int): void {
        const b = this.bank;
        const species = k < 7 ? k : 7;
        const last = k < 7 ? k : 8;
        for (let s = species; s <= last; s++) {
            const calls: f32[][] = [];
            for (let i = 0; i < SB_BIRD_COUNTS[s]; i++) {
                calls.push(this.call(s));
            }
            b.birds.push(calls);
        }
        this.stage++;
    }

    private call(species: int): f32[] {
        const r = this.nature;
        switch (species) {
        case 0:
            return sbBlackbird(r);
        case 1:
            return sbChiffchaff(r);
        case 2:
            return sbTit(r);
        case 3:
            return sbPigeon(r);
        case 4:
            return sbSkylark(r);
        case 5:
            return sbRook(r);
        case 6:
            return sbOwl(r);
        case 7:
            return sbCurlew(r);
        default:
            return sbSparrow(r);
        }
    }
}

// the ambience's smooth value noise needs it too
export function sbDrift(t: number, seed: int): number {
    const i: int = Math.floor(t);
    const f = t - i;
    const a = hashFloat(i, seed, 5);
    const b = hashFloat(i + 1, seed, 5);
    return a + (b - a) * f * f * (3.0 - 2.0 * f);
}
