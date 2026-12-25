// Web Audio's AudioParam (web_audio.ts), as Chrome computes it: a value, its automation events, and the
// values of a quantum worked out from them.

/** The frames rendered at a time. */
export const QUANTUM = 128;
const Q = 128;                      // the same, for the loops here: an exported constant is read from memory in every one

// AudioParam calls, as WebAudio.setParam takes them
export const OP_VALUE = 0;          // the value setter
export const OP_SET_AT = 1;         // setValueAtTime
export const OP_LINEAR = 2;         // linearRampToValueAtTime
export const OP_TARGET = 3;         // setTargetAtTime
export const OP_CANCEL = 4;         // cancelScheduledValues

const EVENT_SET = 0;
const EVENT_LINEAR = 1;
const EVENT_TARGET = 2;

export const NO_LIMIT = 3.4028235e38;

/** `length` samples of silence. */
export function silence(length: int): f32[] {
    const x: f32[] = [];
    x.length = length;
    for (let i = 0; i < length; i++) {
        x[i] = <f32>0.0;
    }
    return x;
}

// Of two numbers, the first unless the other is really larger (smaller): the order matters for -0.
export function larger(a: number, b: number): number {
    return a < b ? b : a;
}

export function smaller(a: number, b: number): number {
    return b < a ? b : a;
}

@value
class AutomationEvent {
    // frame: the first frame it is in force at, ceil(time * sampleRate), as Chrome counts; origin: where a
    // target's curve starts (a k-rate parameter's: its quantum's start, as Chrome)
    constructor(public readonly type: int, public readonly time: number, public readonly value: number,
        public readonly tau: number, public readonly frame: number, public readonly origin: number) {}
}

// Frames from quantum to quantum of a k-rate target, in floats: 1 - exp(-128 / (rate * tau)).
function quantumStep(sampleRate: number, tau: number): number {
    return <f32>(1.0 - Math.exp(-128.0 / (sampleRate * tau)));
}

function frameStep(sampleRate: number, tau: number): number {
    return <f32>(1.0 - Math.exp(-1.0 / (sampleRate * tau)));
}

/**
 * An AudioParam: its value (the intrinsic value before any event), its automation events and the nodes
 * connected to it (their slots in the graph), summed in, down-mixed to mono.
 */
@final
export class AudioParam {
    readonly inputs: int[] = [];
    readonly values: f32[] = silence(Q);
    // the connected nodes' sum
    readonly sum: f32[] = silence(Q);
    // the value last computed (Chrome's a-rate target curve steps on from it, and stands still while the
    // parameter's node isn't rendered)
    last: number;

    // events[0] is the event in force (once `started`), and startValue the value at its time
    private events: AutomationEvent[] = [];
    private started = false;
    private startValue = 0.0;
    private lastFrame = -2.0;
    private targetStart = -1.0;         // where the a-rate target in force started (-1: not rendered yet)
    private converged = false;
    private quantumTime = 0.0;
    // the a-rate target's step for the last tau seen (an exp a frame otherwise)
    private stepTau = -1.0;
    private stepK = 0.0;

    constructor(private value: number, private minValue: number, private maxValue: number,
        private kRate: boolean, private sampleRate: number) {
        this.last = value;
    }

    /** One of AudioParam's calls (OP_*), at `now`: a time before it is it, as the specification has it. */
    call(op: int, value: number, time: number, tau: number, now: number) {
        switch (op) {
            case OP_VALUE:
                if (this.events.length == 0) {
                    this.value = value;
                    this.last = value;
                } else {
                    this.insert(EVENT_SET, time, value, 0.0);
                }
                break;
            case OP_SET_AT:
                this.insert(EVENT_SET, larger(time, now), value, 0.0);
                break;
            case OP_LINEAR:
                this.insert(EVENT_LINEAR, larger(time, now), value, 0.0);
                break;
            case OP_TARGET:
                this.insert(EVENT_TARGET, larger(time, now), value, larger(tau, 1e-9));
                break;
            case OP_CANCEL:
                this.cancel(time);
                break;
        }
    }

    private insert(type: int, time: number, value: number, tau: number) {
        const events = this.events;
        const rate = this.sampleRate;
        const frame = Math.ceil(time * rate);
        const e = new AutomationEvent(type, time, value, tau, frame,
            this.kRate ? Math.floor(frame / 128.0) * 128.0 / rate : time);
        let at = this.started && events.length > 0 ? 1 : 0;     // the event in force stays first
        while (at < events.length && events[at].time <= time) {
            if (events[at].time == time && events[at].type == type) {
                events[at] = e;         // one event of a type at a time: the later call replaces it
                return;
            }
            at++;
        }
        events.push(e);
        for (let i = events.length - 1; i > at; i--) {
            events[i] = events[i - 1];
        }
        events[at] = e;
    }

    // every event at or after `time` goes (a ramp that would end after it too)
    private cancel(time: number) {
        const events = this.events;
        let keep = 0;
        while (keep < events.length && events[keep].time < time) {
            keep++;
        }
        events.length = keep;
        if (keep == 0) {
            this.started = false;
        }
    }

    /**
     * Chrome's "sample-accurate values" for the quantum from frame q: anything connected, or automation that
     * reaches into it (not a value set before and simply standing).
     */
    perSample(q: number): boolean {
        if (this.inputs.length > 0) {
            return true;
        }
        const events = this.events;
        if (events.length == 0) {
            return false;
        }
        if (this.started) {
            return events.length > 1 || events[0].type != EVENT_SET;
        }
        return events[0].frame < q + 128.0;
    }

    /** The quantum's values from frame q (at `now`) without what is connected; true if there is automation. */
    automate(q: number, now: number): boolean {
        const values = this.values;
        if (this.events.length == 0) {
            const v = <f32>this.value;
            for (let i = 0; i < Q; i++) {
                values[i] = v;
            }
            return false;
        }
        this.quantumTime = now;
        this.converged = false;
        const count = this.kRate ? 1 : Q;     // k-rate: one value for the quantum, at its start
        for (let i = 0; i < count; i++) {
            const v = this.at(q + i, now + i / this.sampleRate);
            values[i] = <f32>v;
            this.last = v;
            this.lastFrame = q + i;
        }
        if (this.kRate) {
            const v = values[0];
            for (let i = 1; i < Q; i++) {
                values[i] = v;
            }
        }
        return true;
    }

    /** Adds what is connected, if anything is, and keeps the values in the parameter's range. */
    finish(connected: boolean) {
        const values = this.values;
        if (connected) {
            const sum = this.sum;
            for (let i = 0; i < Q; i++) {
                values[i] += sum[i];
            }
        }
        const lo = <f32>this.minValue;
        const hi = <f32>this.maxValue;
        for (let i = 0; i < Q; i++) {
            const v = values[i];
            const above = lo < v ? v : lo;
            values[i] = above < hi ? above : hi;
        }
    }

    // the value the event in force gives at time t
    private curve(t: number): number {
        const e = this.events[0];
        if (e.type == EVENT_TARGET) {
            return e.value + (this.startValue - e.value) * Math.exp(-(t - e.origin) / e.tau);
        }
        return e.value;
    }

    // the automation's value at frame f, time t (increasing from call to call)
    private at(f: number, t: number): number {
        const events = this.events;
        const rate = this.sampleRate;
        let came = false;           // an event came into force in this call
        let afterTarget = false;
        let oldTarget = 0.0;
        let oldTau = 1.0;
        while (events.length > 0) {
            const next = this.started ? 1 : 0;
            if (next >= events.length || events[next].frame > f) {
                break;
            }
            came = true;
            const old = events[0];
            const coming = events[next];
            afterTarget = this.started && old.type == EVENT_TARGET;
            if (afterTarget) {
                oldTarget = old.value;
                oldTau = old.tau;
            }
            // `coming` comes into force: the value just before it starts it off
            let before = 0.0;
            if (!this.kRate && coming.type == EVENT_TARGET && (!this.started || old.type == EVENT_TARGET)) {
                // (Chrome's a-rate target after another, or after none, starts from the value last computed, the
                // one before taking a last step if this one starts right on the frame; after a value set or a
                // ramp, from that)
                before = this.last;
                if (this.started && coming.time * rate == coming.frame) {
                    before = this.last + (old.value - this.last) * frameStep(rate, old.tau);
                }
            } else if (!this.started) {
                before = this.value;
            } else if (coming.type == EVENT_LINEAR) {
                before = coming.value;
            } else {
                before = this.curve(coming.time);
            }
            if (this.started) {
                for (let i = 1; i < events.length; i++) {
                    events[i - 1] = events[i];
                }
                events.length = events.length - 1;
            }
            this.started = true;
            this.startValue = coming.type == EVENT_TARGET ? before : coming.value;
            this.targetStart = -1.0;
        }
        if (events.length == 0) {
            return this.value;
        }
        const e = events[0];
        const next = this.started ? 1 : 0;
        if (next < events.length && events[next].type == EVENT_LINEAR) {
            // a ramp from the event in force (or from now, with none) to the next event
            const ramp = events[next];
            const t0 = this.started ? e.time : t;
            const v0 = !this.started ? this.value : e.type == EVENT_TARGET ? this.startValue : e.value;
            if (ramp.time <= t0) {
                return ramp.value;
            }
            return v0 + (ramp.value - v0) * (t - t0) / (ramp.time - t0);
        }
        if (!this.started) {
            return this.value;
        }
        if (e.type != EVENT_TARGET) {
            return e.value;
        }
        return this.kRate ? this.targetByQuantum(f, t, came, afterTarget, oldTarget, oldTau) : this.targetByFrame(f);
    }

    // k-rate: Chrome's recursion in floats, a step a quantum. The quantum a target comes into force in, the
    // one before it (if a target) takes its step first; then, if the target starts within a frame before
    // this quantum, the curve itself, otherwise its first step.
    private targetByQuantum(f: number, t: number, came: boolean, afterTarget: boolean, oldTarget: number, oldTau: number): number {
        const e = this.events[0];
        const rate = this.sampleRate;
        const target = <f32>e.value;
        const k = <f32>quantumStep(rate, e.tau);
        const prev = <f32>this.last;
        if (!came) {
            const done = t > e.time + 10.0 * e.tau
                || (target == <f32>0.0 ? Math.abs(prev) < <f32>1e-20 : <f32>Math.abs(target - prev) < <f32>1.5e-6 * <f32>Math.abs(prev));
            return done ? target : prev + (target - prev) * k;
        }
        let base = prev;
        const start = e.time * rate;
        // (the target before is stale, and skipped, unless this one starts right on the frame)
        if (afterTarget && start == f) {
            base = prev + (<f32>oldTarget - prev) * <f32>quantumStep(rate, oldTau);
        } else if (!afterTarget) {
            base = <f32>this.startValue;
        }
        if (start <= f && f < start + 1.0) {
            return <f32>(e.value + (<number>base - e.value) * Math.exp(-(f / rate - e.time) / e.tau));
        }
        return base + (target - base) * k;
    }

    // a-rate: Chrome's recursion (the value kept in double, handed out in floats), stepping on from the value
    // last computed. Rendered from its first frame, the curve starts there (between frames, from the curve
    // itself); first rendered later (its node unheard till then), it starts where it is first rendered, from
    // the value it stood at. After quanta it isn't rendered in, it picks up again at the value it stopped
    // at. Converged (ten time constants from where it started, or within 1.5e-6 of the target) at a
    // quantum's start: the target.
    private targetByFrame(f: number): number {
        const e = this.events[0];
        const rate = this.sampleRate;
        const target: number = <f32>e.value;
        const begins = this.targetStart < 0.0;
        if (begins && f == e.frame) {
            this.targetStart = e.time;
            return e.value + (this.startValue - e.value) * Math.exp(-(f / rate - e.time) / e.tau);
        }
        const quantumFrame = Math.round(this.quantumTime * rate);
        if (begins) {
            this.targetStart = quantumFrame / rate;
        }
        const last = this.last;
        if (f == quantumFrame) {
            this.converged = this.quantumTime > this.targetStart + 10.0 * e.tau
                || (target == 0.0 ? Math.abs(last) < 1e-20 : Math.abs(target - last) < 1.5e-6 * Math.abs(last));
        }
        if (e.tau != this.stepTau) {
            this.stepTau = e.tau;
            this.stepK = frameStep(rate, e.tau);
        }
        if (this.converged) {
            return target;
        }
        return begins || f != this.lastFrame + 1.0 ? last : last + (target - last) * this.stepK;
    }
}
