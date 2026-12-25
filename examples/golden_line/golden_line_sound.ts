// The Golden Line's soundtrack (the original's src/audio: index.js, engine.js, graph.js, spatial.js and
// layers/*.js), synthesised from the sound bank (golden_line_soundbank.ts) through Web Audio's nodes
// (web_audio.ts, which renders them as Chrome does): the wheels on the rail joints, the engine's
// exhaust beats and steam, the rolling roar of the train, the chime whistle, the wind, birds and
// crickets, and what the window seat adds. Made of the same calls in the same order as the page makes
// (a node's number is its place in that order); every frame turns the ride's state into parameter
// automation and sources scheduled a little ahead on the audio clock.
import { World, Biome, Rng, hashFloat, smoothstep, SEG_TOWN, SEG_TUNNEL, SEG_VIADUCT, LINE_TUNNEL, LINE_BRIDGE } from "./golden_line_world";
import { trackFrameAt, TrackFrame } from "./golden_line_traincore";
import { SoundBank, SoundBankBuilder, SB_TRAIN_SR, SB_NATURE_SR, SB_IMPULSE_RATE } from "./golden_line_soundbank";
import { WebAudio } from "./web_audio";

// ---- Web Audio, as the page calls it

const SN_GAIN = 1;
const SN_BIQUAD = 2;
const SN_PANNER = 3;
const SN_DELAY = 4;
const SN_COMPRESSOR = 5;
const SN_SHAPER = 6;
const SN_CONVOLVER = 7;
const SN_SOURCE = 8;
const SN_OSCILLATOR = 9;
const SN_CONSTANT = 10;

export const SN_LOWPASS = 0;
export const SN_HIGHPASS = 1;
export const SN_BANDPASS = 2;

// parameters, by their place in their node's list
const P_GAIN = 0;           // GainNode.gain
const P_FREQUENCY = 0;      // BiquadFilterNode.frequency, OscillatorNode.frequency
const P_Q = 1;              // BiquadFilterNode.Q
const P_PAN = 0;            // StereoPannerNode.pan
const P_DELAY = 0;          // DelayNode.delayTime
const P_RATE = 0;           // AudioBufferSourceNode.playbackRate
const P_DETUNE = 1;         // OscillatorNode.detune
const P_OFFSET = 0;         // ConstantSourceNode.offset

/** A node's destination: the context's (a node's number), or none yet. */
const SN_DESTINATION = 0;
const SN_NONE = -1;

const OP_VALUE = 0;
const OP_SET_AT = 1;
const OP_LINEAR = 2;
const OP_TARGET = 3;
const OP_CANCEL = 4;

/**
 * The page's AudioContext: nodes and buffers by number (the destination is 0). Over a WebAudio context
 * (realtime or offline), and/or a log of the calls, in the shape of the Web Audio call log the page's
 * harness records (for comparing the two).
 */
@final
export class SnDesk {
    audio: WebAudio | null = null;
    log: string[] | null = null;
    private nextNode = 1;
    private nextBuffer = 1;
    private clock = 0.0;            // the time a logged call is made at (the audio's, when there is audio)
    private held: number[] = [];    // spatial.js's param.heldTarget, by node * 4 + parameter
    private heldSet: boolean[] = [];

    get now(): number {
        const audio = this.audio;
        return audio != null ? audio.getTime() : this.clock;
    }

    /** The time logged calls are made at, without audio (the page's suspend times). */
    setClock(t: number) {
        this.clock = t;
    }

    private record(line: string) {
        const log = this.log;
        if (log != null) {
            log.push(`${line},"t":${this.fmt(this.now)}}`);
        }
    }

    fmt(v: number): string {
        return `${v}`;
    }

    node(kind: int, a: number): int {
        const id = this.nextNode;
        this.nextNode++;
        const audio = this.audio;
        if (audio != null) {
            audio.createNode(kind, a);
        }
        if (this.log != null) {
            this.record(`{"op":"node","id":${id},"kind":${kind},"a":${kind == SN_DELAY ? this.fmt(a) : "0"}`);
            if (kind == SN_BIQUAD) {
                this.record(`{"op":"biquadType","id":${id},"type":${a}`);
            }
        }
        return id;
    }

    connect(from: int, to: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.connect(from, to, -1);
        }
        this.record(`{"op":"connect","from":${from},"to":${to},"param":-1`);
    }

    connectParam(from: int, to: int, param: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.connect(from, to, param);
        }
        this.record(`{"op":"connect","from":${from},"to":${to},"param":${param}`);
    }

    disconnect(from: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.disconnect(from, -1, -1);
        }
        this.record(`{"op":"disconnect","from":${from},"to":-1,"param":-1`);
    }

    disconnectParam(from: int, to: int, param: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.disconnect(from, to, param);
        }
        this.record(`{"op":"disconnect","from":${from},"to":${to},"param":${param}`);
    }

    /** A node no longer needed: disconnected and let go. */
    free(node: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.freeNode(node);
        }
    }

    /** `source.onended = () => node.disconnect()`: both go when the source ends. */
    freeOnEnd(source: int, node: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.freeNodeOnEnd(source, node);
        }
    }

    private paramOp(node: int, param: int, op: int, value: number, time: number, tau: number) {
        const audio = this.audio;
        if (audio != null) {
            audio.setParam(node, param, op, value, time, tau);
        }
        this.record(`{"op":"param","node":${node},"param":${param},"kind":${op},"value":${this.fmt(value)},"time":${this.fmt(time)},"tau":${this.fmt(tau)}`);
    }

    value(node: int, param: int, v: number) {
        this.paramOp(node, param, OP_VALUE, v, this.now, 0.0);
    }

    setValueAtTime(node: int, param: int, v: number, time: number) {
        this.paramOp(node, param, OP_SET_AT, v, time, 0.0);
    }

    linearRamp(node: int, param: int, v: number, time: number) {
        this.paramOp(node, param, OP_LINEAR, v, time, 0.0);
    }

    setTarget(node: int, param: int, v: number, time: number, tau: number) {
        this.paramOp(node, param, OP_TARGET, v, time, tau);
    }

    cancel(node: int, param: int, time: number) {
        this.paramOp(node, param, OP_CANCEL, 0.0, time, 0.0);
    }

    /** spatial.js's ramp: towards a value, skipping changes too small to hear. */
    ramp(node: int, param: int, v: number, now: number, tau: number) {
        const k = node * 4 + param;
        while (this.held.length <= k) {
            this.held.push(0.0);
            this.heldSet.push(false);
        }
        const last = this.held[k];
        if (this.heldSet[k] && Math.abs(v - last) <= Math.max(2e-4, Math.abs(last) * 0.012)) {
            return;
        }
        this.held[k] = v;
        this.heldSet[k] = true;
        this.setTarget(node, param, v, now, tau);
    }

    buffer(channels: f32[][], rate: number): int {
        const id = this.openBuffer(channels.length, channels[0].length, rate);
        const audio = this.audio;
        if (audio != null) {
            for (let c = 0; c < channels.length; c++) {
                audio.setBufferData(id, c, channels[c]);
            }
        }
        return id;
    }

    /** A one-channel buffer of `x`. */
    mono(x: f32[], rate: number): int {
        const id = this.openBuffer(1, x.length, rate);
        const audio = this.audio;
        if (audio != null) {
            audio.setBufferData(id, 0, x);
        }
        return id;
    }

    private openBuffer(channels: int, length: int, rate: number): int {
        const id = this.nextBuffer;
        this.nextBuffer++;
        const audio = this.audio;
        if (audio != null) {
            audio.createBuffer(channels, length, rate);
        }
        this.record(`{"op":"buffer","id":${id},"channels":${channels},"length":${length},"rate":${rate}`);
        return id;
    }

    /** `convolver.normalize = false` (the engine's convolvers never normalize: only logged). */
    normalizeOff(node: int) {
        this.record(`{"op":"normalize","id":${node},"value":0`);
    }

    setBuffer(node: int, buffer: int) {
        const audio = this.audio;
        if (audio != null) {
            audio.setNodeBuffer(node, buffer);
        }
        this.record(`{"op":"setBuffer","id":${node},"buffer":${buffer}`);
    }

    /** A convolver's impulse response. */
    impulse(node: int, channels: f32[][], rate: number) {
        const id = this.openBuffer(channels.length, channels[0].length, rate);
        const audio = this.audio;
        if (audio != null) {
            audio.setImpulse(node, channels);
        }
        this.record(`{"op":"setBuffer","id":${node},"buffer":${id}`);
    }

    setLoop(node: int, loop: boolean) {
        const audio = this.audio;
        if (audio != null) {
            audio.setLoop(node, loop);
        }
        this.record(`{"op":"loop","id":${node},"loop":${loop ? 1 : 0}`);
    }

    setCurve(node: int, curve: f32[]) {
        const audio = this.audio;
        if (audio != null) {
            audio.setCurve(node, curve);
        }
        this.record(`{"op":"curve","id":${node}`);
    }

    setWave(node: int, imag: f32[]) {
        const audio = this.audio;
        if (audio != null) {
            audio.setPeriodicWave(node, imag);
        }
        this.record(`{"op":"wave","id":${node}`);
    }

    start(node: int, when: number, offset: number) {
        const audio = this.audio;
        if (audio != null) {
            audio.startSource(node, when, offset);
        }
        this.record(`{"op":"start","id":${node},"when":${this.fmt(when)},"offset":${this.fmt(offset)}`);
    }

    stop(node: int, when: number) {
        const audio = this.audio;
        if (audio != null) {
            audio.stopSource(node, when);
        }
        this.record(`{"op":"stop","id":${node},"when":${this.fmt(when)}`);
    }
}

// ---- the mixing desk (graph.js)

// fixed layer trims: the balance of the whole soundtrack
const SN_TRIM_CLACKS = 1.6;
const SN_TRIM_ROLLING = 1.0;
const SN_TRIM_LOCO = 0.9;
const SN_TRIM_WHISTLE = 1.0;
const SN_TRIM_WIND = 1.0;
const SN_TRIM_BIRDS = 1.0;
const SN_TRIM_CRICKETS = 1.0;
const SN_TRIM_CABIN = 1.0;

// Chrome's compressor adds a make-up gain of 0.6 x the reduction it would apply at full scale: cancel it
function snUnMakeup(threshold: number, ratio: number): number {
    return Math.pow(10.0, ((threshold - threshold / ratio) * 0.6) / 20.0);
}

function snSoftCeiling(): f32[] {
    const n = 4097;
    const curve: f32[] = [];
    for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2.0 - 1.0;
        const a = Math.abs(x);
        const y = a < 0.8 ? a : 0.8 + 0.16 * Math.tanh((a - 0.8) / 0.16);
        curve.push(<f32>(Math.sign(x) * y));
    }
    return curve;
}

/** A sample of the bank as a buffer: its number and its duration. */
@final
export class SnBuffer {
    constructor(public id: int, public duration: number) {
    }
}

/** The desk: the master chain, the exterior and ambience chains, the layer buses and the reflections. */
@final
export class SnGraph {
    readonly desk: Shared<SnDesk>;
    master: int;
    mix: int;
    extPre: int;
    extLP: int;
    extGain: int;
    ambLP: int;
    ambGain: int;
    wildGain: int;
    busClacks: int;
    busRolling: int;
    busLoco: int;
    busWhistle: int;
    busWind: int;
    busBirds: int;
    busCrickets: int;
    busCabin: int;
    tunnelSend: int;
    tunnelReturn: int;
    valleySend: int;
    valleyReturn: int;
    whistleValley: int;
    whistleEcho: int;
    trainValley: int;
    private tunnelConv: int;
    private valleyConv: int;
    clacks: SnBuffer[] = [];
    floorClacks: SnBuffer[] = [];
    chuffs: SnBuffer[] = [];
    creaks: SnBuffer[] = [];
    rattles: SnBuffer[] = [];
    tinks: SnBuffer[] = [];
    rumble: SnBuffer;
    roarA: SnBuffer;
    roarB: SnBuffer;
    hiss: SnBuffer;
    windA: SnBuffer;
    windB: SnBuffer;
    jitter: SnBuffer;
    birds: SnBuffer[][] = [];
    crickets: SnBuffer[] = [];

    constructor(shared: Shared<SnDesk>, bank: SoundBank) {
        this.desk = shared;
        const desk = shared.value;
        // ---- sample buffers
        this.addAll(this.clacks, bank.clacks, SB_TRAIN_SR);
        this.addAll(this.floorClacks, bank.floorClacks, SB_TRAIN_SR);
        this.addAll(this.chuffs, bank.chuffs, SB_TRAIN_SR);
        this.addAll(this.creaks, bank.creaks, SB_TRAIN_SR);
        this.addAll(this.rattles, bank.rattles, SB_TRAIN_SR);
        this.addAll(this.tinks, bank.tinks, SB_TRAIN_SR);
        this.rumble = this.mono(bank.rumble, SB_TRAIN_SR);
        this.roarA = this.mono(bank.roarA, SB_TRAIN_SR);
        this.roarB = this.mono(bank.roarB, SB_TRAIN_SR);
        this.hiss = this.mono(bank.hiss, SB_TRAIN_SR);
        this.windA = this.mono(bank.windA, SB_TRAIN_SR);
        this.windB = this.mono(bank.windB, SB_TRAIN_SR);
        this.jitter = this.mono(bank.jitter, SB_TRAIN_SR);
        for (let s = 0; s < bank.birds.length; s++) {
            const list: SnBuffer[] = [];
            this.addAll(list, bank.birds[s], SB_NATURE_SR);
            this.birds.push(list);
        }
        for (let m = 0; m < bank.crickets.length; m++) {
            const pair = bank.crickets[m];
            this.crickets.push(new SnBuffer(desk.buffer(pair, SB_NATURE_SR), pair[0].length / SB_NATURE_SR));
        }

        // ---- master: mute and fades, a soft ceiling, a limiter, a glue compressor
        this.master = this.gain(0.0, SN_DESTINATION);
        const ceiling = desk.node(SN_SHAPER, 0.0);
        desk.setCurve(ceiling, snSoftCeiling());
        desk.connect(ceiling, this.master);
        const limiterTrim = this.gain(snUnMakeup(-5.0, 20.0), ceiling);
        const limiter = this.compressor(-5.0, 0.0, 20.0, 0.002, 0.14, limiterTrim);
        const glueTrim = this.gain(snUnMakeup(-20.0, 2.2) * 1.5, limiter);
        const glue = this.compressor(-20.0, 9.0, 2.2, 0.018, 0.28, glueTrim);
        const rumbleCut = this.filter(SN_HIGHPASS, 27.0, 0.7, glue);
        this.mix = this.gain(1.0, rumbleCut);

        // ---- exterior chain: everything outside the glass
        this.extGain = this.gain(1.0, this.mix);
        this.extLP = this.filter(SN_LOWPASS, 19000.0, 0.6, this.extGain);
        this.extPre = this.gain(1.0, this.extLP);

        // ---- ambience chain
        this.ambGain = this.gain(1.0, this.mix);
        this.ambLP = this.filter(SN_LOWPASS, 18000.0, 0.6, this.ambGain);
        this.wildGain = this.gain(1.0, this.ambGain);      // birds and crickets: walls and tunnels silence them

        const trainSum = this.gain(1.0, this.extPre);
        this.busClacks = this.gain(SN_TRIM_CLACKS, trainSum);
        this.busRolling = this.gain(SN_TRIM_ROLLING, trainSum);
        this.busLoco = this.gain(SN_TRIM_LOCO, trainSum);
        this.busWhistle = this.gain(SN_TRIM_WHISTLE, this.extPre);
        this.busWind = this.gain(SN_TRIM_WIND, this.ambLP);
        this.busBirds = this.gain(SN_TRIM_BIRDS, this.wildGain);
        this.busCrickets = this.gain(SN_TRIM_CRICKETS, this.wildGain);
        this.busCabin = this.gain(SN_TRIM_CABIN, this.mix);

        // ---- reflections
        const reverb = this.gain(1.0, this.extPre);
        this.tunnelReturn = this.gain(0.0, reverb);
        this.tunnelSend = this.gain(0.0, SN_NONE);
        this.tunnelConv = this.convolver(this.tunnelReturn);
        desk.connect(this.tunnelSend, this.tunnelConv);
        desk.connect(trainSum, this.tunnelSend);
        desk.connect(this.busWhistle, this.tunnelSend);

        this.valleyReturn = this.gain(0.9, reverb);
        this.valleySend = this.gain(1.0, SN_NONE);
        this.valleyConv = this.convolver(this.valleyReturn);
        desk.connect(this.valleySend, this.valleyConv);
        this.whistleValley = this.gain(0.6, this.valleySend);
        desk.connect(this.busWhistle, this.whistleValley);
        this.trainValley = this.gain(0.0, this.valleySend);       // the train itself drumming across a viaduct
        desk.connect(trainSum, this.trainValley);
        const birdValley = this.gain(0.34, this.valleySend);
        desk.connect(this.busBirds, birdValley);

        // two cross-fed slap-backs: the clear "...hoo ...hoo" that comes back off the far side
        this.whistleEcho = this.gain(0.2, SN_NONE);
        desk.connect(this.busWhistle, this.whistleEcho);
        const legLDelay = desk.node(SN_DELAY, 2.0);
        const legLAir = this.echoLeg(legLDelay, 0.93, -0.66, reverb);
        const legRDelay = desk.node(SN_DELAY, 2.0);
        const legRAir = this.echoLeg(legRDelay, 1.52, 0.7, reverb);
        desk.connect(this.whistleEcho, legLDelay);
        desk.connect(this.whistleEcho, this.gain(0.55, legRDelay));
        desk.connect(legLAir, this.gain(0.26, legRDelay));
        desk.connect(legRAir, this.gain(0.2, legLDelay));
    }

    /** The two convolvers' responses (the page's impulse jobs). */
    impulses(bank: SoundBank) {
        const desk = this.desk.value;
        desk.impulse(this.tunnelConv, bank.tunnel, SB_IMPULSE_RATE);
        desk.impulse(this.valleyConv, bank.valley, SB_IMPULSE_RATE);
    }

    private addAll(list: SnBuffer[], samples: f32[][], rate: number) {
        for (let i = 0; i < samples.length; i++) {
            list.push(this.mono(samples[i], rate));
        }
    }

    private mono(x: f32[], rate: number): SnBuffer {
        return new SnBuffer(this.desk.value.mono(x, rate), x.length / rate);
    }

    private echoLeg(delay: int, time: number, pan: number, reverb: int): int {
        const desk = this.desk.value;
        desk.value(delay, P_DELAY, time);
        const tone = this.filter(SN_LOWPASS, 1750.0, 0.6, SN_NONE);
        const air = this.filter(SN_HIGHPASS, 240.0, 0.6, SN_NONE);
        desk.connect(delay, tone);
        desk.connect(tone, air);
        const out = this.panner(reverb, pan);
        desk.connect(air, out);
        return air;
    }

    /** A gain of `value`, into `to` (SN_NONE: nowhere yet). */
    gain(value: number, to: int): int {
        const desk = this.desk.value;
        const node = desk.node(SN_GAIN, 0.0);
        desk.value(node, P_GAIN, value);
        if (to != SN_NONE) {
            desk.connect(node, to);
        }
        return node;
    }

    /** A gain into a parameter. */
    gainToParam(value: number, to: int, param: int): int {
        const desk = this.desk.value;
        const node = desk.node(SN_GAIN, 0.0);
        desk.value(node, P_GAIN, value);
        desk.connectParam(node, to, param);
        return node;
    }

    /** A biquad; Web Audio reads Q in dB for low- and high-passes: a linear Q everywhere here. */
    filter(type: int, frequency: number, q: number, to: int): int {
        const desk = this.desk.value;
        const node = desk.node(SN_BIQUAD, type);
        desk.value(node, P_FREQUENCY, frequency);
        desk.value(node, P_Q, type == SN_LOWPASS || type == SN_HIGHPASS ? 20.0 * Math.log10(q) : q);
        if (to != SN_NONE) {
            desk.connect(node, to);
        }
        return node;
    }

    panner(to: int, pan: number): int {
        const desk = this.desk.value;
        const node = desk.node(SN_PANNER, 0.0);
        desk.value(node, P_PAN, pan);
        if (to != SN_NONE) {
            desk.connect(node, to);
        }
        return node;
    }

    private compressor(threshold: number, knee: number, ratio: number, attack: number, release: number, to: int): int {
        const desk = this.desk.value;
        const node = desk.node(SN_COMPRESSOR, 0.0);
        desk.value(node, 0, threshold);
        desk.value(node, 1, knee);
        desk.value(node, 2, ratio);
        desk.value(node, 3, attack);
        desk.value(node, 4, release);
        desk.connect(node, to);
        return node;
    }

    private convolver(to: int): int {
        const desk = this.desk.value;
        const node = desk.node(SN_CONVOLVER, 0.0);
        desk.normalizeOff(node);
        desk.connect(node, to);
        return node;
    }

    /** A forever-looping source; `offset` keeps two users of one buffer from sounding identical. */
    loop(buffer: SnBuffer, to: int, offset: number, rate: number): int {
        const desk = this.desk.value;
        const source = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(source, buffer.id);
        desk.setLoop(source, true);
        desk.value(source, P_RATE, rate);
        desk.connect(source, to);
        desk.start(source, 0.0, offset % buffer.duration);
        return source;
    }
}

// ---- the train (consist.js), as the sound sees it

const SN_LOCO = 0;
const SN_TENDER = 1;
const SN_COACH = 2;
// [type, length, pivotFront, pivotRear] of each vehicle, front to back
const SN_CONSIST: number[] = [SN_LOCO, 13.6, 2.9, 10.2, SN_TENDER, 7.4, 1.6, 5.8,
    SN_COACH, 20.0, 3.4, 16.6, SN_COACH, 20.0, 3.4, 16.6, SN_COACH, 20.0, 3.4, 16.6, SN_COACH, 20.0, 3.4, 16.6, SN_COACH, 20.0, 3.4, 16.6];
const SN_GAP = 0.5;
export const SN_CAMERA_COACH = 3;
const SN_RAIL_JOINT = 18.3;
const SN_DRIVER_RADIUS = 0.97;
const SN_BOGIE_WHEEL_RADIUS = 0.48;
const SN_TUNNEL_CROWN = 8.0;
// the engine's chimney and whistle, in its own frame
const SN_CHIMNEY: number[] = [0.0, 4.12, 4.85];
const SN_WHISTLE: number[] = [0.3, 3.95, -2.35];

@final
export class SnVehicle {
    index = 0;
    type = 0;
    front = 0.0;
    length = 0.0;
    pivotFront = 0.0;
    pivotRear = 0.0;
    x = 0.0;
    y = 0.0;
    z = 0.0;
    fx = 0.0;
    fy = 0.0;
    fz = 1.0;
    curvature = 0.0;
    // the pose's rotation, by rows (columns: its x, y and z axes)
    m: number[] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
}

/** Every vehicle placed for the train's front buffer at arc length sFront (consist.js's update). */
@final
export class SnConsist {
    vehicles: SnVehicle[] = [];
    readonly length: number;

    constructor() {
        let offset = 0.0;
        for (let k = 0; k < SN_CONSIST.length / 4; k++) {
            const v = new SnVehicle();
            v.index = k;
            v.type = SN_CONSIST[k * 4];
            v.front = offset;
            v.length = SN_CONSIST[k * 4 + 1];
            v.pivotFront = SN_CONSIST[k * 4 + 2];
            v.pivotRear = SN_CONSIST[k * 4 + 3];
            offset += v.length + SN_GAP;
            this.vehicles.push(v);
        }
        this.length = offset - SN_GAP;
    }

    update(world: World, sFront: number, time: number, speed: number) {
        const track = world.track;
        const a = new TrackFrame();
        const b = new TrackFrame();
        const life = Math.min(1.0, speed / 14.0);
        for (let k = 0; k < this.vehicles.length; k++) {
            const v = this.vehicles[k];
            trackFrameAt(track, sFront - v.front - v.pivotFront, a);
            trackFrameAt(track, sFront - v.front - v.pivotRear, b);
            const t = (v.length / 2.0 - v.pivotFront) / (v.pivotRear - v.pivotFront);
            v.x = a.x + (b.x - a.x) * t;
            v.y = a.y + (b.y - a.y) * t;
            v.z = a.z + (b.z - a.z) * t;
            let zx = a.x - b.x;
            let zy = a.y - b.y;
            let zz = a.z - b.z;
            const zl = Math.sqrt(zx * zx + zy * zy + zz * zz);
            zx /= zl;
            zy /= zl;
            zz /= zl;
            // x = up x z, y = z x x
            let xx = zz;
            let xz = -zx;
            const xl = Math.sqrt(xx * xx + xz * xz);
            xx /= xl;
            xz /= xl;
            const yx = zy * xz;
            const yy = zz * xx - zx * xz;
            const yz = -zy * xx;
            v.fx = zx;
            v.fy = zy;
            v.fz = zz;
            v.curvature = (a.curvature + b.curvature) / 2.0;
            // carriages never ride perfectly still: a slow roll, a quicker shudder and a little bounce
            const phase = k * 2.37;
            const roll = life * (0.0042 * Math.sin(time * 2.1 + phase) + 0.0017 * Math.sin(time * 7.3 + phase * 3.0))
                - v.curvature * Math.min(speed * speed, 600.0) * 0.012;
            const c = Math.cos(roll);
            const s = Math.sin(roll);
            v.m = [xx * c + yx * s, -xx * s + yx * c, zx, yy * s, yy * c, zy, xz * c + yz * s, -xz * s + yz * c, zz];
            v.y += life * (0.007 * Math.sin(time * 9.4 + phase) + 0.004 * Math.sin(time * 15.7 + phase * 5.0));
        }
    }

    /** World position of a point in a vehicle's own frame. */
    localToWorld(index: int, lx: number, ly: number, lz: number): number[] {
        const v = this.vehicles[index];
        const m = v.m;
        return [m[0] * lx + m[1] * ly + m[2] * lz + v.x, m[3] * lx + m[4] * ly + m[5] * lz + v.y, m[6] * lx + m[7] * ly + m[8] * lz + v.z];
    }
}

// ---- where the ears are (spatial.js)

/** What the engine needs of a frame (the page's frame record). */
@final
export class SoundFrame {
    dt = 0.0;
    time = 0.0;
    sFront = 0.0;
    speed = 0.0;
    interior = false;
    tunnelFactor = 0.0;
    t = 0.0;                    // the hour (tod.params.t)
    // the camera: true world position, right and forward
    x = 0.0;
    y = 0.0;
    z = 0.0;
    rx = 1.0;
    ry = 0.0;
    rz = 0.0;
    fx = 0.0;
    fy = 0.0;
    fz = 1.0;
}

@final
export class SnListener {
    x = 0.0;
    y = 0.0;
    z = 0.0;
    vx = 0.0;
    vy = 0.0;
    vz = 0.0;
    rx = 1.0;
    ry = 0.0;
    rz = 0.0;
    fx = 0.0;
    fy = 0.0;
    fz = 1.0;
    speed = 0.0;
    primed = false;

    /** Forget the velocity: the camera is about to be somewhere else. */
    cut() {
        this.primed = false;
        this.vx = 0.0;
        this.vy = 0.0;
        this.vz = 0.0;
        this.speed = 0.0;
    }

    update(frame: SoundFrame) {
        const dt = frame.dt;
        if (this.primed && dt > 1e-4) {
            const k = 1.0 - Math.exp(-dt / 0.12);
            const vx = (frame.x - this.x) / dt;
            const vy = (frame.y - this.y) / dt;
            const vz = (frame.z - this.z) / dt;
            // a move faster than any camera can fly is a cut we were not told about
            if (snHypot(vx, vy, vz) < 90.0) {
                this.vx += (vx - this.vx) * k;
                this.vy += (vy - this.vy) * k;
                this.vz += (vz - this.vz) * k;
            } else {
                this.vx = 0.0;
                this.vy = 0.0;
                this.vz = 0.0;
            }
        }
        this.x = frame.x;
        this.y = frame.y;
        this.z = frame.z;
        if (dt > 1e-4) {
            this.primed = true;
        }
        this.speed = snHypot(this.vx, this.vy, this.vz);
        this.rx = frame.rx;
        this.ry = frame.ry;
        this.rz = frame.rz;
        this.fx = frame.fx;
        this.fy = frame.fy;
        this.fz = frame.fz;
    }
}

/** A point as heard from the listener (relate's out). */
@final
export class SnRelation {
    d = 0.0;
    ux = 0.0;
    uy = 0.0;
    uz = 0.0;
    pan = 0.0;
    front = 0.0;
}

// Math.hypot (V8's: scaled by the largest, summed from the first)
function snHypot(a: number, b: number, c: number): number {
    const x = Math.abs(a);
    const y = Math.abs(b);
    const z = Math.abs(c);
    const m = Math.max(x, Math.max(y, z));
    if (m == 0.0) {
        return 0.0;
    }
    const p = x / m;
    const q = y / m;
    const r = z / m;
    let sum = 0.0;
    let comp = 0.0;
    for (let i = 0; i < 3; i++) {
        const n = i == 0 ? p : i == 1 ? q : r;
        const summand = n * n - comp;
        const prelim = sum + summand;
        comp = (prelim - sum) - summand;
        sum = prelim;
    }
    return Math.sqrt(sum) * m;
}

/** Distance, stereo position and "in front" factor of a point; `lead` predicts the listener's place. */
function snRelate(L: SnListener, x: number, y: number, z: number, out: SnRelation, lead: number): void {
    const dx = x - (L.x + L.vx * lead);
    const dy = y - (L.y + L.vy * lead);
    const dz = z - (L.z + L.vz * lead);
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const inv = 1.0 / Math.max(d, 0.001);
    out.d = d;
    out.ux = dx * inv;
    out.uy = dy * inv;
    out.uz = dz * inv;
    // sources right beside the head still keep a little of both ears
    out.pan = (dx * L.rx + dy * L.ry + dz * L.rz) / Math.max(d, 2.5) * 0.88;
    out.front = (dx * L.fx + dy * L.fy + dz * L.fz) * inv;
}

/** 1 at the source, 0.5 at `ref` metres, then falling as distance^-power. */
function snAttenuate(d: number, ref: number, power: number): number {
    return 1.0 / (1.0 + Math.pow(d / ref, power));
}

/** Air and ground soak up the highs: the low-pass cut-off for a source `d` metres away. */
function snAirCutoff(d: number, front: number, half: number, floor: number): number {
    const f = 17000.0 / (1.0 + d / half);
    return Math.max(floor, f * (0.78 + 0.22 * Math.max(0.0, Math.min(1.0, front + 0.6))));
}

/** Low-pass for a source partly behind rock: `h` from 1 (in the open) down to about 0.22. */
function snOcclusionCutoff(h: number): number {
    return 600.0 * Math.pow(17000.0 / 600.0, Math.max(0.0, Math.min(1.0, (h - 0.24) / 0.76)));
}

/** Pitch factor for a source closing on the listener at `approach` m/s. */
function snDoppler(approach: number): number {
    return 343.0 / (343.0 - Math.max(-30.0, Math.min(30.0, approach)));
}

function snClamp(v: number, a: number, b: number): number {
    return v < a ? a : v > b ? b : v;
}

/** The engine's state, shared by the layers (engine.js's S). */
@final
export class SnState {
    now = 0.0;
    T = 0.0;
    bias = -0.012;
    dt = 0.0;
    sFront = 0.0;
    v = 0.0;
    accel = 0.0;
    grade = 0.0;
    curvature = 0.0;
    lastCurvature = 0.0;
    hasLastCurvature = false;
    listener = new SnListener();
    interior = false;
    cameraBack = 0.0;
    tunnel = 0.0;
    bridge = 0.0;
    hidden: number[] = [];
    t = 0.0;
    biome = new Biome();
    forest = 0.2;
    openFields = 1.0;
    height = 6.0;
    stationNear = 0.0;
    tau = 0.06;
    fresh = true;
    running = false;
}

// ---- wheels on rail joints (layers/rails.js)

const SN_LOOKAHEAD = 0.16;

/** Seconds until `gap` metres are covered, allowing for the regulator or the brakes. */
function snArrival(gap: number, S: SnState): number {
    const v = S.v + 0.5 * S.accel * (gap / S.v);
    return gap / Math.max(S.v * 0.6, v);
}

@final
class SnBogie {
    constructor(public vehicle: int, public local: number, public weight: number, public rate: number) {
    }
}

@final
class SnAxle {
    constructor(public vehicle: int, public bogie: int, public back: number) {
    }
}

/** A strike or beat queued on the audio clock. */
@final
class SnShot {
    constructor(public source: int, public gain: int, public when: number, public axle: int, public k: int, public end: number) {
    }
}

@final
class SnRails {
    private bogies: SnBogie[] = [];
    private axles: SnAxle[] = [];
    private next: int[] = [];
    private live: SnShot[] = [];
    private rel = new SnRelation();
    private count = 0;
    private outsideIn: int[] = [];      // each bogie's filter (input) and panner
    private outsideTone: int[] = [];
    private outsidePan: int[] = [];
    private doppler: number[] = [];
    private insideOut: int[] = [];
    private cabBack = 0.0;
    private focusBack = 0.0;         // metres behind the front buffer of the train's point nearest the camera

    constructor(private graph: Shared<SnGraph>, consist: SnConsist, private random: Shared<Rng>) {
        // where the wheels are, grouped as they are heard: the 4-6-0's bogie and drivers, the tender's
        // six wheels and the coaches' bogies, so every strike sounds as a visible wheel crosses a joint
        for (let k = 0; k < consist.vehicles.length; k++) {
            const v = consist.vehicles[k];
            if (v.type == SN_LOCO) {
                this.group(v, [v.pivotFront - 1.02, v.pivotFront + 1.02], 0.82, 1.03);
                this.group(v, [v.length / 2.0 - 1.25, v.length / 2.0 + 0.95, v.length / 2.0 + 3.15], 1.22, 0.8);
            } else if (v.type == SN_TENDER) {
                this.group(v, [v.length / 2.0 - 2.25, v.length / 2.0 - 0.0, v.length / 2.0 + 2.25], 1.0, 0.92);
            } else {
                this.group(v, [v.pivotFront - 1.2, v.pivotFront + 1.2], 0.95, 1.0);
                this.group(v, [v.pivotRear - 1.2, v.pivotRear + 1.2], 0.95, 1.0);
            }
        }
        for (let i = 0; i < this.axles.length; i++) {
            this.next.push(0);
        }
        // one continuously steered filter and panner per bogie; each strike only adds a source and a gain
        for (let b = 0; b < this.bogies.length; b++) {
            const out = graph.value.panner(graph.value.busClacks, 0.0);
            const tone = graph.value.filter(SN_LOWPASS, 8000.0, 0.6, out);
            this.outsideIn.push(tone);
            this.outsideTone.push(tone);
            this.outsidePan.push(out);
            this.doppler.push(1.0);
        }
        for (let b = 0; b < this.bogies.length; b++) {
            this.insideOut.push(graph.value.panner(graph.value.busCabin, 0.0));
        }
    }

    private group(v: SnVehicle, at: number[], weight: number, rate: number) {
        let sum = 0.0;
        for (let i = 0; i < at.length; i++) {
            sum += at[i];
        }
        const centre = sum / at.length;
        this.bogies.push(new SnBogie(v.index, v.length / 2.0 - centre, weight, rate));
        for (let i = 0; i < at.length; i++) {
            this.axles.push(new SnAxle(v.index, this.bogies.length - 1, v.front + at[i]));
        }
    }

    reset(sFront: number) {
        for (let i = 0; i < this.axles.length; i++) {
            this.next[i] = Math.floor((sFront - this.axles[i].back) / SN_RAIL_JOINT) + 1;
        }
    }

    /** Silence everything already queued (cut, teleport or clock resync), without a click. */
    cancel(now: number) {
        const desk = this.graph.value.desk.value;
        for (let j = 0; j < this.live.length; j++) {
            const e = this.live[j];
            if (e.end < now) {
                continue;
            }
            desk.cancel(e.gain, P_GAIN, now);
            desk.setTarget(e.gain, P_GAIN, 0.0, now, 0.012);
            desk.stop(e.source, now + 0.09);
        }
        this.live = [];
    }

    /** The clock was corrected: take back every strike that has not sounded yet, to queue it again. */
    requeue(now: number) {
        const desk = this.graph.value.desk.value;
        for (let j = this.live.length - 1; j >= 0; j--) {
            const e = this.live[j];
            if (e.when <= now + 0.004) {
                continue;
            }
            desk.stop(e.source, now);
            this.live.splice(j, 1);
            if (e.k < this.next[e.axle]) {
                this.next[e.axle] = e.k;
            }
            this.count--;
        }
    }

    private play(buffer: SnBuffer, when: number, level: number, rate: number, destination: int, axle: int, k: int) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const source = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(source, buffer.id);
        desk.value(source, P_RATE, rate);
        const gain = graph.gain(level, destination);
        desk.connect(source, gain);
        desk.freeOnEnd(source, gain);
        desk.start(source, when, 0.0);
        this.live.push(new SnShot(source, gain, when, axle, k, when + buffer.duration / rate));
        this.count++;
    }

    private fire(world: World, i: int, k: int, eta: number, S: SnState, cabin: SnCabin) {
        const graph = this.graph.value;
        const random = this.random.value;
        const axle = this.axles[i];
        const bogie = this.bogies[axle.bogie];
        const when = Math.max(S.now + 0.002, S.T + eta + S.bias);
        const speedGain = Math.min(1.1, 0.3 + 0.7 * (S.v / 18.0));
        // the same joint always sounds much the same; each wheel strikes it a little differently
        const n = graph.clacks.length;
        const voice: int = (((k * 7 + (i & 1) * 3) % n) + n) % n;
        const human = 0.86 + random.next() * 0.28;
        if (S.interior) {
            // through the floor: the geometry is fixed to the carriage, so measure along it
            const along = Math.abs(axle.back - this.cabBack);
            const own = axle.vehicle == SN_CAMERA_COACH;
            const apart = Math.abs(axle.vehicle - SN_CAMERA_COACH);
            const level = (own ? 1.0 : apart == 1 ? 0.5 : apart == 2 ? 0.16 : 0.0) / (1.0 + Math.pow(along / 7.5, 2.0));
            if (level > 0.012) {
                const floor = graph.floorClacks[voice % graph.floorClacks.length];
                const heard = level * bogie.weight * speedGain * human;
                const rate = (own ? 1.0 : 0.9) * (0.96 + random.next() * 0.08);
                this.play(floor, when, heard * 0.72, rate, this.insideOut[axle.bogie], i, k);
                if (own) {
                    cabin.onJoint(when, level, S.v);
                }
            }
        }
        const joint = new TrackFrame();
        trackFrameAt(world.track, k * SN_RAIL_JOINT, joint);
        const rel = this.rel;
        snRelate(S.listener, joint.x, joint.y, joint.z, rel, Math.max(0.0, eta));
        // close by, distance does the work; further off the bogies at the train's nearest point are
        // brought forward, as a film's sound editor would: that is the familiar rhythm
        const close = 1.0 / (1.0 + Math.pow(rel.d / 5.6, 2.1));
        const featured = 0.34 * snAttenuate(rel.d, 34.0, 1.35) / (1.0 + Math.pow((axle.back - this.focusBack) / 6.6, 4.0));
        let level = Math.max(close, featured) * S.hidden[axle.vehicle] * bogie.weight * speedGain * human;
        // from the saloon the airborne sound of one's own wheels is mostly the floor's job
        if (S.interior) {
            level *= axle.vehicle == SN_CAMERA_COACH ? 0.35 : 0.7;
        }
        if (level > 0.0035) {
            const rate = bogie.rate * (0.955 + random.next() * 0.09) * this.doppler[axle.bogie];
            this.play(graph.clacks[voice], when, level, rate, this.outsideIn[axle.bogie], i, k);
        }
    }

    private findFocus(consist: SnConsist, L: SnListener) {
        let best = 1e18;
        for (let k = 0; k < consist.vehicles.length; k++) {
            const v = consist.vehicles[k];
            const dx = L.x - v.x;
            const dy = L.y - v.y;
            const dz = L.z - v.z;
            const half = v.length / 2.0;
            const along = Math.max(-half, Math.min(half, dx * v.fx + dy * v.fy + dz * v.fz));
            const ex = dx - v.fx * along;
            const ey = dy - v.fy * along;
            const ez = dz - v.fz * along;
            const d = ex * ex + ey * ey + ez * ez;
            if (d < best) {
                best = d;
                this.focusBack = v.front + half - along;
            }
        }
    }

    update(world: World, consist: SnConsist, S: SnState, cabin: SnCabin) {
        const desk = this.graph.value.desk.value;
        const L = S.listener;
        const rel = this.rel;
        for (let b = 0; b < this.bogies.length; b++) {
            const bogie = this.bogies[b];
            const v = consist.vehicles[bogie.vehicle];
            const x = v.x + v.fx * bogie.local;
            const y = v.y + v.fy * bogie.local + 0.4;
            const z = v.z + v.fz * bogie.local;
            snRelate(L, x, y, z, rel, 0.0);
            desk.ramp(this.outsideTone[b], P_FREQUENCY, Math.min(snOcclusionCutoff(S.hidden[bogie.vehicle]), snAirCutoff(rel.d, rel.front, 34.0, 900.0)), S.now, S.tau);
            desk.ramp(this.outsidePan[b], P_PAN, S.interior ? rel.pan * 0.6 : rel.pan, S.now, S.tau);
            const vx = v.fx * S.v - L.vx;
            const vy = v.fy * S.v - L.vy;
            const vz = v.fz * S.v - L.vz;
            this.doppler[b] = S.interior ? 1.0 : snDoppler(-(vx * rel.ux + vy * rel.uy + vz * rel.uz));
            desk.ramp(this.insideOut[b], P_PAN, S.interior ? rel.pan * 0.45 : 0.0, S.now, S.tau);
        }

        while (this.live.length > 0 && this.live[0].end < S.now) {
            this.live.shift();
        }
        if (!S.running) {
            return;
        }
        if (S.interior) {
            this.cabBack = S.cameraBack;
        }
        this.findFocus(consist, L);
        for (let i = 0; i < this.axles.length; i++) {
            const s = S.sFront - this.axles[i].back;
            const first: int = Math.floor(s / SN_RAIL_JOINT) + 1;
            let k = this.next[i];
            if (k < first - 1 || k > first + 1) {
                k = first;
            }
            for (;;) {
                const eta = snArrival(k * SN_RAIL_JOINT - s, S);
                if (eta > SN_LOOKAHEAD) {
                    break;
                }
                if (eta > -0.035) {
                    this.fire(world, i, k, eta, S, cabin);
                }
                k++;
            }
            this.next[i] = k;
        }
    }
}

// ---- the engine's voice (layers/loco.js)

/** Metres of travel between exhaust beats: a quarter turn of a driver. */
const SN_BEAT = (Math.PI / 2.0) * SN_DRIVER_RADIUS;
// valve events are never quite even: one beat in four leads the bar
const SN_ACCENT: number[] = [1.0, 0.7, 0.86, 0.66];

function snMod(a: int, n: int): int {
    return ((a % n) + n) % n;
}

@final
class SnLoco {
    private pan: int;
    private tone: int;
    private level: int;
    private chuffIn: int;
    private cocksIn: int;
    private hissGain: int;
    private cocksTone: int;
    private valveGain: int;
    private live: SnShot[] = [];
    private rel = new SnRelation();
    private next = 0;
    private stopped = 0.0;
    private valveUntil = 0.0;
    private count = 0;
    effort = 0.7;
    private doppler = 1.0;

    constructor(private graph: Shared<SnGraph>, private random: Shared<Rng>) {
        const bus = graph.value.busLoco;
        this.pan = graph.value.panner(bus, 0.0);
        this.tone = graph.value.filter(SN_LOWPASS, 5000.0, 0.6, this.pan);
        this.level = graph.value.gain(0.0, this.tone);
        this.chuffIn = graph.value.gain(1.0, this.level);
        this.cocksIn = graph.value.gain(1.0, this.level);
        // a steady leak of steam, brighter and louder the slower she goes
        this.hissGain = graph.value.gain(0.0, this.level);
        const hissBody = graph.value.filter(SN_HIGHPASS, 2300.0, 0.7, this.hissGain);
        graph.value.loop(graph.value.hiss, hissBody, 1.7, 1.0);
        this.cocksTone = graph.value.filter(SN_BANDPASS, 3100.0, 0.7, this.cocksIn);
        // the safety valve blowing off while she stands
        this.valveGain = graph.value.gain(0.0, this.level);
        const valveTone = graph.value.filter(SN_BANDPASS, 1900.0, 0.9, this.valveGain);
        const valveAir = graph.value.filter(SN_HIGHPASS, 800.0, 0.7, valveTone);
        graph.value.loop(graph.value.hiss, valveAir, 3.1, 0.9);
    }

    reset(sFront: number) {
        this.next = Math.floor(sFront / SN_BEAT) + 1;
    }

    cancel(now: number) {
        const desk = this.graph.value.desk.value;
        for (let j = 0; j < this.live.length; j++) {
            const e = this.live[j];
            if (e.end < now) {
                continue;
            }
            desk.cancel(e.gain, P_GAIN, now);
            desk.setTarget(e.gain, P_GAIN, 0.0, now, 0.012);
            desk.stop(e.source, now + 0.09);
        }
        this.live = [];
    }

    /** The clock was corrected: take back every beat that has not sounded yet, to queue it again. */
    requeue(now: number) {
        const desk = this.graph.value.desk.value;
        for (let j = this.live.length - 1; j >= 0; j--) {
            const e = this.live[j];
            if (e.when <= now + 0.004) {
                continue;
            }
            desk.stop(e.source, now);
            this.live.splice(j, 1);
            if (e.k < this.next) {
                this.next = e.k;
            }
        }
    }

    // a stretch of a buffer from `offset`, its envelope's gain still to shape
    private shot(beat: int, buffer: SnBuffer, when: number, stopAt: number, destination: int, rate: number, offset: number): int {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const source = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(source, buffer.id);
        desk.value(source, P_RATE, rate);
        const gain = graph.gain(0.0, destination);
        this.shotSource = source;
        this.live.push(new SnShot(source, gain, when, 0, beat, stopAt));
        return gain;
    }

    private shotSource = 0;

    // the shot's source wired, started and stopped once its envelope is written
    private release(gain: int, when: number, offset: number, stopAt: number) {
        const desk = this.graph.value.desk.value;
        const source = this.shotSource;
        desk.connect(source, gain);
        desk.freeOnEnd(source, gain);
        desk.start(source, when, offset);
        desk.stop(source, stopAt);
    }

    private fire(k: int, eta: number, S: SnState) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const random = this.random.value;
        const when = Math.max(S.now + 0.002, S.T + eta + S.bias);
        const period = Math.min(0.55, SN_BEAT / S.v);
        const effort = this.effort;
        const start = Math.min(1.0, (S.v - 0.35) / 1.2);
        const crowd = Math.max(0.68, Math.min(1.1, 1.14 - S.v / 85.0));
        const amp = (0.1 + 0.9 * Math.pow(effort, 1.5)) * SN_ACCENT[snMod(k, 4)] * start * crowd * (0.9 + random.next() * 0.2);
        const voice = snMod(k, 4) + (random.next() < 0.3 ? 4 : 0);
        const rate = (0.94 + S.v * 0.0045 + random.next() * 0.05) * this.doppler;
        const stopAt = when + Math.min(0.55, period * 2.0 + 0.09);
        const g = this.shot(k, graph.chuffs[voice], when, stopAt, this.chuffIn, rate, 0.0);
        desk.setValueAtTime(g, P_GAIN, amp, when);
        desk.setTarget(g, P_GAIN, 0.0, when + period * (0.34 + 0.2 * effort), period * 0.2);
        this.release(g, when, 0.0, stopAt);
        this.count++;

        // open cylinder cocks while getting under way: "chuff-shhh"
        if (S.v < 7.0) {
            const open = Math.min(1.0, (7.0 - S.v) / 4.0) * start;
            const len = Math.min(0.8, period * 0.95);
            const offset = random.next() * 3.5;
            const g2 = this.shot(k, graph.hiss, when, when + len + 0.15, this.cocksTone, 1.0, offset);
            desk.setValueAtTime(g2, P_GAIN, 0.0, when);
            desk.linearRamp(g2, P_GAIN, 0.4 * open, when + 0.06);
            desk.setTarget(g2, P_GAIN, 0.0, when + len * 0.55, len * 0.18);
            this.release(g2, when, offset, when + len + 0.15);
        }

        // coasting: with little steam to cover it, the motion can be heard knocking twice a turn
        if (effort < 0.42 && S.v > 3.0 && snMod(k, 2) == 0) {
            const knock = (0.42 - effort) * 0.34;
            const at = when + period * 0.2;
            const rate3 = 1.55 + random.next() * 0.08;
            const g3 = this.shot(k, graph.clacks[snMod(k, graph.clacks.length)], at, at + 0.3, this.chuffIn, rate3, 0.0);
            desk.setValueAtTime(g3, P_GAIN, knock, at);
            this.release(g3, at, 0.0, at + 0.3);
        }
    }

    update(consist: SnConsist, S: SnState) {
        const desk = this.graph.value.desk.value;
        const random = this.random.value;
        // how hard is she working? Pulling hard when gaining speed or climbing, shut off when slowing,
        // running down a grade or drifting into a station
        let target = 0.66 + S.accel * 0.17 + S.grade * 26.0 + 0.13 * Math.sin(S.now * 0.083) + 0.07 * Math.sin(S.now * 0.21 + 2.0);
        if (S.stationNear != 0.0) {
            target -= 0.42 * S.stationNear;
        }
        if (S.accel < -0.6) {
            target = 0.14;
        }
        target = Math.max(0.12, Math.min(1.0, target));
        this.effort += (target - this.effort) * (S.fresh ? 1.0 : 1.0 - Math.exp(-S.dt / 0.9));

        const anchor = consist.localToWorld(0, SN_CHIMNEY[0], SN_CHIMNEY[1], SN_CHIMNEY[2]);
        const rel = this.rel;
        snRelate(S.listener, anchor[0], anchor[1], anchor[2], rel, 0.0);
        const L = S.listener;
        const f = consist.vehicles[0];
        this.doppler = S.interior ? 1.0 : snDoppler(-((f.fx * S.v - L.vx) * rel.ux + (f.fy * S.v - L.vy) * rel.uy + (f.fz * S.v - L.vz) * rel.uz));

        const gain = (S.interior ? 0.4 : snAttenuate(rel.d, 20.0, 1.16) * 1.3 + 0.045) * S.hidden[0] * (1.0 + 0.22 * S.tunnel);
        const cutoff = Math.min(snOcclusionCutoff(S.hidden[0]), snAirCutoff(rel.d, rel.front, 42.0, 750.0) * (0.34 + 0.66 * this.effort));
        desk.ramp(this.level, P_GAIN, gain, S.now, S.tau);
        desk.ramp(this.tone, P_FREQUENCY, Math.max(800.0, cutoff), S.now, S.tau);
        desk.ramp(this.pan, P_PAN, S.interior ? rel.pan * 0.5 : rel.pan, S.now, S.tau);

        const slow = Math.max(0.0, 1.0 - S.v / 9.0);
        desk.ramp(this.hissGain, P_GAIN, 0.028 + 0.12 * slow + 0.02 * this.effort * Math.min(1.0, S.v / 12.0), S.now, 0.2);

        this.stopped = S.v < 1.2 ? this.stopped + S.dt : 0.0;
        if (this.stopped > 4.0 && S.now > this.valveUntil + 9.0 && random.next() < S.dt * 0.12) {
            const len = 2.5 + random.next() * 3.5;
            this.valveUntil = S.now + len;
            desk.setTarget(this.valveGain, P_GAIN, 0.42, S.now, 0.22);
            desk.setTarget(this.valveGain, P_GAIN, 0.0, S.now + len, 0.5);
        }

        while (this.live.length > 0 && this.live[0].end < S.now) {
            this.live.shift();
        }
        if (!S.running) {
            return;
        }
        const first: int = Math.floor(S.sFront / SN_BEAT) + 1;
        if (this.next < first - 1 || this.next > first + 8) {
            this.next = first;
        }
        for (;;) {
            const eta = snArrival(this.next * SN_BEAT - S.sFront, S);
            if (eta > SN_LOOKAHEAD) {
                break;
            }
            if (eta > -0.03) {
                this.fire(this.next, eta, S);
            }
            this.next++;
        }
    }
}

// ---- the train's continuous voice (layers/rolling.js)

@final
class SnRolling {
    private air: int;
    private level: int;
    private centre: int;
    private rumbleGain: int;
    private rumbleTone: int;
    private rumble: int;
    private bridgeGain: int;
    private leftPan: int;
    private leftGain: int;
    private leftSource: int;
    private rightPan: int;
    private rightGain: int;
    private rightSource: int;
    private sizzleGain: int;
    private singGain: int;
    private turn: int;
    private depthLeft: int;
    private depthRight: int;
    private rel = new SnRelation();

    constructor(private graph: Shared<SnGraph>) {
        const desk = graph.value.desk.value;
        const bus = graph.value.busRolling;
        this.air = graph.value.filter(SN_LOWPASS, 9000.0, 0.6, bus);
        this.level = graph.value.gain(0.0, this.air);
        this.centre = graph.value.panner(this.level, 0.0);

        this.rumbleGain = graph.value.gain(0.0, this.centre);
        this.rumbleTone = graph.value.filter(SN_LOWPASS, 150.0, 0.8, this.rumbleGain);
        this.rumble = graph.value.loop(graph.value.rumble, this.rumbleTone, 0.4, 1.0);

        // a stone viaduct or an iron span booms under the wheels
        this.bridgeGain = graph.value.gain(0.0, this.centre);
        const bridgeTone = graph.value.filter(SN_BANDPASS, 104.0, 3.4, this.bridgeGain);
        graph.value.loop(graph.value.rumble, bridgeTone, 4.9, 1.07);

        this.leftPan = graph.value.panner(this.level, 0.0);
        this.leftGain = graph.value.gain(0.0, this.leftPan);
        const leftTone = graph.value.filter(SN_BANDPASS, 470.0, 0.55, this.leftGain);
        this.leftSource = graph.value.loop(graph.value.roarA, leftTone, 0.2, 1.0);
        this.rightPan = graph.value.panner(this.level, 0.0);
        this.rightGain = graph.value.gain(0.0, this.rightPan);
        const rightTone = graph.value.filter(SN_BANDPASS, 840.0, 0.62, this.rightGain);
        this.rightSource = graph.value.loop(graph.value.roarB, rightTone, 2.6, 1.0);

        this.sizzleGain = graph.value.gain(0.0, this.rightPan);
        const sizzleLP = graph.value.filter(SN_LOWPASS, 7200.0, 0.7, this.sizzleGain);
        const sizzleHP = graph.value.filter(SN_HIGHPASS, 2500.0, 0.7, sizzleLP);
        graph.value.loop(graph.value.hiss, sizzleHP, 0.9, 1.0);

        this.singGain = graph.value.gain(0.0, this.leftPan);
        const singTone = graph.value.filter(SN_BANDPASS, 1180.0, 15.0, this.singGain);
        graph.value.loop(graph.value.roarB, singTone, 5.3, 1.13);

        // wheels are never perfectly round: the roar swells once per turn
        this.turn = desk.node(SN_OSCILLATOR, 0.0);
        desk.value(this.turn, P_FREQUENCY, 5.0);
        this.depthLeft = graph.value.gainToParam(0.0, this.leftGain, P_GAIN);
        this.depthRight = graph.value.gainToParam(0.0, this.rightGain, P_GAIN);
        desk.connect(this.turn, this.depthLeft);
        desk.connect(this.turn, this.depthRight);
        desk.start(this.turn, 0.0, 0.0);
    }

    update(consist: SnConsist, S: SnState) {
        const desk = this.graph.value.desk.value;
        const L = S.listener;
        const rel = this.rel;
        let energy = 0.0;
        let wd = 0.0;
        let wp = 0.0;
        let wf = 0.0;
        let wvr = 0.0;
        let hiddenMix = 0.0;
        for (let k = 0; k < consist.vehicles.length; k++) {
            const v = consist.vehicles[k];
            snRelate(L, v.x, v.y + 0.7, v.z, rel, 0.0);
            const hide = S.hidden[v.index];
            // the small floor is what carries across a quiet valley long after the detail has gone
            const w = Math.pow((snAttenuate(rel.d, 14.0, 1.24) + 0.017) * hide, 2.0);
            energy += w;
            wd += w * rel.d;
            wp += w * rel.pan;
            wf += w * rel.front;
            wvr -= w * ((v.fx * S.v - L.vx) * rel.ux + (v.fy * S.v - L.vy) * rel.uy + (v.fz * S.v - L.vz) * rel.uz);
            hiddenMix += w * hide;
        }
        const norm = 1.0 / Math.max(1e-9, energy);
        const d = wd * norm;
        // close up, the roar gives way a little so that each wheel strike stands clear of it
        const near = Math.sqrt(energy);
        let gain = near < 0.3 ? near : Math.min(0.72, 0.3 + (near - 0.3) * 0.36);
        let pan = wp * norm;
        let cutoff = Math.min(snOcclusionCutoff(hiddenMix * norm), snAirCutoff(d, wf * norm, 26.0, 700.0));
        let spread = Math.max(0.16, Math.min(0.72, 26.0 / (d + 12.0)));
        let doppler = snDoppler(wvr * norm);
        if (S.interior) {
            gain = 0.48;
            pan = 0.0;
            cutoff = 9000.0;
            spread = 0.7;
            doppler = 1.0;
        }
        // in the bore the noise has nowhere to go
        gain *= 1.0 + 0.45 * S.tunnel;

        const v18 = S.v / 18.0;
        const speed = S.v < 0.3 ? 0.0 : Math.min(1.55, Math.pow(v18, 1.3));
        desk.ramp(this.level, P_GAIN, gain, S.now, S.tau);
        desk.ramp(this.centre, P_PAN, pan * 0.8, S.now, S.tau);
        desk.ramp(this.air, P_FREQUENCY, cutoff, S.now, S.tau);
        desk.ramp(this.leftPan, P_PAN, Math.max(-1.0, Math.min(1.0, pan - spread)), S.now, S.tau);
        desk.ramp(this.rightPan, P_PAN, Math.max(-1.0, Math.min(1.0, pan + spread)), S.now, S.tau);

        const moving = S.tau < 0.05 ? S.tau : 0.12;
        desk.ramp(this.rumbleGain, P_GAIN, 0.82 * speed, S.now, moving);
        desk.ramp(this.rumbleTone, P_FREQUENCY, 105.0 + 75.0 * v18, S.now, 0.2);
        desk.ramp(this.leftGain, P_GAIN, 0.5 * speed, S.now, moving);
        desk.ramp(this.rightGain, P_GAIN, 0.34 * speed, S.now, moving);
        desk.ramp(this.depthLeft, P_GAIN, 0.06 * speed, S.now, moving);
        desk.ramp(this.depthRight, P_GAIN, 0.04 * speed, S.now, moving);
        desk.ramp(this.sizzleGain, P_GAIN, 0.062 * speed * speed * (1.0 + 0.5 * S.tunnel), S.now, moving);
        desk.ramp(this.singGain, P_GAIN, 0.16 * speed * (0.55 + 0.45 * Math.sin(S.now * 0.47) * Math.sin(S.now * 0.19 + 1.0)), S.now, 0.25);
        desk.ramp(this.bridgeGain, P_GAIN, 2.4 * speed * S.bridge, S.now, 0.25);
        desk.ramp(this.turn, P_FREQUENCY, Math.max(0.4, S.v / (2.0 * Math.PI * SN_BOGIE_WHEEL_RADIUS)), S.now, 0.2);

        const rate = (0.76 + 0.26 * Math.min(2.0, v18)) * doppler;
        desk.ramp(this.leftSource, P_RATE, rate, S.now, 0.08);
        desk.ramp(this.rightSource, P_RATE, rate * 1.015, S.now, 0.08);
        desk.ramp(this.rumble, P_RATE, (0.85 + 0.17 * Math.min(2.0, v18)) * doppler, S.now, 0.1);
    }
}

// ---- the chime whistle (layers/whistle.js)

// a wistful C sharp minor sixth; the low bells speak a little after the high ones: [f, amp, late]
const SN_CHIME: number[] = [277.18, 1.0, 0.028, 329.63, 0.86, 0.014, 415.3, 0.78, 0.0, 466.16, 0.52, 0.008];
// each call's pulls on the cord: [start, length], ...
const SN_CALL_WELCOME = 0;
const SN_CALL_VIADUCT = 1;
const SN_CALL_TUNNEL = 2;
const SN_CALL_STATION = 3;
const SN_CALL_RANDOM = 4;
const SN_CALL_PAIR = 5;
const SN_CALLS: number[][] = [[0.0, 2.1], [0.0, 0.6, 0.98, 2.35], [0.0, 2.15], [0.0, 0.85, 1.22, 1.55], [0.0, 1.5], [0.0, 0.42, 0.7, 1.35]];
/** Silence demanded between two calls. */
const SN_MIN_GAP = 24.0;
const SN_HARMONICS: number[] = [0.0, 1.0, 0.42, 0.3, 0.13, 0.085, 0.04, 0.026, 0.012];

@final
class SnVoice {
    out = 0;
    steam = 0;
    sources: int[] = [];
    nodes: int[] = [];
    tuned: int[] = [];          // the oscillators whose detune the bend drives
    end = 0.0;
}

@final
class SnWhistle {
    private pan: int;
    private tone: int;
    private dry: int;
    private bend: int;
    private wave: f32[] = [];
    private done: string[] = [];
    private rel = new SnRelation();
    private voices: SnVoice[] = [];
    private busyUntil = -1e9;
    private randomAt = 0.0;
    private hasRandomAt = false;
    calls = 0;
    private nextCheck = 0.0;
    private lastJump = -1e9;

    constructor(private graph: Shared<SnGraph>, private random: Shared<Rng>) {
        const desk = graph.value.desk.value;
        this.pan = graph.value.panner(graph.value.busWhistle, 0.0);
        this.tone = graph.value.filter(SN_LOWPASS, 5200.0, 0.7, this.pan);
        this.dry = graph.value.gain(0.5, this.tone);
        for (let i = 0; i < SN_HARMONICS.length; i++) {
            this.wave.push(<f32>SN_HARMONICS[i]);
        }
        // Doppler, in cents, shared by every pipe
        this.bend = desk.node(SN_CONSTANT, 0.0);
        desk.value(this.bend, P_OFFSET, 0.0);
        desk.start(this.bend, 0.0, 0.0);
    }

    private keep(voice: SnVoice, node: int): int {
        voice.nodes.push(node);
        return node;
    }

    private source(voice: SnVoice, buffer: SnBuffer, to: int, offset: number, rate: number, when: number, end: number) {
        const desk = this.graph.value.desk.value;
        const node = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(node, buffer.id);
        desk.setLoop(node, true);
        desk.value(node, P_RATE, rate);
        desk.connect(node, to);
        desk.start(node, when, offset % buffer.duration);
        desk.stop(node, end);
        voice.sources.push(node);
    }

    /** One pull on the cord, from `when` for `length` seconds. */
    private blast(when: number, length: number, force: number) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const random = this.random.value;
        const voice = new SnVoice();
        const out = this.keep(voice, graph.gain(0.0, this.dry));
        desk.setValueAtTime(out, P_GAIN, 0.0, when);
        desk.linearRamp(out, P_GAIN, 0.78 * force, when + 0.085);
        desk.setTarget(out, P_GAIN, force, when + 0.085, 0.3);
        desk.setTarget(out, P_GAIN, 0.0, when + length, 0.095);
        const end = when + length + 1.3;

        for (let index = 0; index < 4; index++) {
            const bf = SN_CHIME[index * 3];
            const bamp = SN_CHIME[index * 3 + 1];
            const late = SN_CHIME[index * 3 + 2];
            const bellGain = this.keep(voice, graph.gain(0.0, out));
            desk.setValueAtTime(bellGain, P_GAIN, 0.0, when);
            desk.setTarget(bellGain, P_GAIN, bamp * 0.15, when + late, 0.035);

            // pressure wavers: a slow random drift of a few cents, different for every bell
            const waver = this.keep(voice, graph.gain(3.5 + random.next() * 3.0, SN_NONE));
            const jitterOffset = random.next() * 4.0;
            this.source(voice, graph.jitter, waver, jitterOffset, 0.8 + random.next() * 0.5, when, end);

            for (let side = 0; side < 2; side++) {
                const sign = side == 0 ? -1.0 : 1.0;
                const share = side == 0 ? 0.74 : 0.34;
                const osc = desk.node(SN_OSCILLATOR, 0.0);
                desk.setWave(osc, this.wave);
                desk.value(osc, P_FREQUENCY, bf * (1.0 + sign * (0.0016 + random.next() * 0.0013)));
                desk.setValueAtTime(osc, P_DETUNE, -105.0 - index * 14.0 - random.next() * 25.0, when);
                desk.setTarget(osc, P_DETUNE, 7.0, when + late, 0.062 + index * 0.012);
                desk.setTarget(osc, P_DETUNE, 0.0, when + 0.45, 0.35);
                desk.setTarget(osc, P_DETUNE, -62.0 - random.next() * 20.0, when + length - 0.02, 0.17);
                desk.connectParam(this.bend, osc, P_DETUNE);
                voice.tuned.push(osc);
                desk.connectParam(waver, osc, P_DETUNE);
                const half = this.keep(voice, graph.gain(share, bellGain));
                desk.connect(osc, half);
                desk.start(osc, when, 0.0);
                desk.stop(osc, end);
                voice.sources.push(osc);
            }

            // breath: noise ringing at the mouth of each pipe and its octave
            for (let b = 0; b < 2; b++) {
                const multiple = b == 0 ? 1.0 : 2.01;
                const q = b == 0 ? 26.0 : 20.0;
                const amount = b == 0 ? 2.6 : 1.5;
                const ring = this.keep(voice, graph.filter(SN_BANDPASS, bf * multiple, q, SN_NONE));
                const amountGain = this.keep(voice, graph.gain(amount, bellGain));
                desk.connect(ring, amountGain);
                this.source(voice, graph.hiss, ring, random.next() * 5.0, 1.0, when, end);
            }
        }

        // the rush of steam itself: a spit as the valve cracks open, hiss throughout, a venting tail
        const steam = this.keep(voice, graph.gain(0.0, this.dry));
        desk.setValueAtTime(steam, P_GAIN, 0.0, when);
        desk.linearRamp(steam, P_GAIN, 0.2 * force, when + 0.025);
        desk.setTarget(steam, P_GAIN, 0.052 * force, when + 0.05, 0.1);
        desk.setTarget(steam, P_GAIN, 0.075 * force, when + length - 0.03, 0.03);
        desk.setTarget(steam, P_GAIN, 0.0, when + length + 0.12, 0.22);
        const hissLP = this.keep(voice, graph.filter(SN_LOWPASS, 6500.0, 0.7, steam));
        const hissHP = this.keep(voice, graph.filter(SN_HIGHPASS, 900.0, 0.7, hissLP));
        this.source(voice, graph.hiss, hissHP, random.next() * 5.0, 1.0, when, end);

        voice.out = out;
        voice.steam = steam;
        voice.end = end;
        this.voices.push(voice);
    }

    /** How open and echoing the country is around the engine. */
    private echoes(S: SnState): number {
        const b = S.biome;
        return Math.max(Math.max(0.26, b.viaduct), Math.max(Math.max(b.lake * 0.55, b.tunnel * 0.6), Math.max(b.pine * 0.45, b.town * 0.32)));
    }

    play(kind: int, delay: number, S: SnState) {
        const graph = this.graph.value;
        const call = SN_CALLS[kind];
        const when = S.now + delay;
        const open = this.echoes(S);
        graph.desk.value.ramp(graph.whistleValley, P_GAIN, 0.2 + 0.52 * open, S.now, 0.05);
        graph.desk.value.ramp(graph.whistleEcho, P_GAIN, 0.07 + 0.3 * open, S.now, 0.05);
        const force = kind == SN_CALL_RANDOM || kind == SN_CALL_PAIR ? 0.72 : 1.0;
        let length = 0.0;
        for (let p = 0; p < call.length / 2; p++) {
            const start = call[p * 2];
            const dur = call[p * 2 + 1];
            const stretch = 0.94 + this.random.value.next() * 0.12;
            this.blast(when + start, dur * stretch, force);
            length = Math.max(length, start + dur * stretch);
        }
        this.busyUntil = when + length;
        this.randomAt = this.busyUntil + 70.0 + this.random.value.next() * 80.0;
        this.hasRandomAt = true;
        this.calls++;
    }

    private request(key: string, kind: int, S: SnState) {
        for (let i = 0; i < this.done.length; i++) {
            if (this.done[i] == key) {
                return;
            }
        }
        this.done.push(key);
        if (S.now - this.busyUntil < SN_MIN_GAP) {
            return;
        }
        // never on top of a picture cut: let the new view settle first
        this.play(kind, Math.max(0.15, this.lastJump + 1.5 - S.now), S);
    }

    /** Look along the line for the places a driver would whistle. */
    private lookAhead(world: World, S: SnState) {
        const track = world.track;
        const terrain = world.terrain;
        const layout = world.layout;
        const s = S.sFront;
        const z = track.zOfS(s);
        const list = layout.inRange(z - 450.0, z + 600.0);
        for (let i = 0; i < list.length; i++) {
            const seg = layout.segments[list[i]];
            if (seg.type == SEG_TUNNEL) {
                const ahead = track.sOfZ(terrain.tunnelSpan(seg).spanA) - s;
                if (ahead > S.v * 2.4 && ahead < S.v * 5.4) {
                    this.request(`t${seg.index}`, SN_CALL_TUNNEL, S);
                }
            } else if (seg.type == SEG_VIADUCT) {
                const past = s - track.sOfZ(terrain.bridgeSpan(seg).spanA);
                if (past > 30.0 && past < 30.0 + S.v * 4.0) {
                    this.request(`v${seg.index}`, SN_CALL_VIADUCT, S);
                }
            } else if (seg.type == SEG_TOWN) {
                const plan = terrain.features(seg).plan;
                if (plan != null) {
                    const ahead = track.sOfZ(plan.zc - SN_PLATFORM_LEN / 2.0) - s;
                    if (ahead > 90.0 && ahead < 90.0 + S.v * 5.5) {
                        this.request(`s${seg.index}`, SN_CALL_STATION, S);
                    }
                }
            }
        }
        if (!this.hasRandomAt) {
            this.randomAt = S.now + 55.0 + this.random.value.next() * 60.0;
            this.hasRandomAt = true;
        }
        if (S.now > this.randomAt) {
            this.randomAt = S.now + 70.0 + this.random.value.next() * 80.0;
            if (S.now - this.busyUntil >= SN_MIN_GAP) {
                this.play(this.random.value.next() < 0.4 ? SN_CALL_PAIR : SN_CALL_RANDOM, 0.1, S);
            }
        }
    }

    /** A greeting a few seconds after the sound comes on: the film's first note. */
    welcome(S: SnState) {
        if (this.calls == 0 && S.v > 2.0 && S.tunnel < 0.5) {
            this.play(SN_CALL_WELCOME, 3.6, S);
        }
    }

    private silence(now: number, tau: number) {
        const desk = this.graph.value.desk.value;
        for (let i = 0; i < this.voices.length; i++) {
            const voice = this.voices[i];
            desk.cancel(voice.out, P_GAIN, now);
            desk.setTarget(voice.out, P_GAIN, 0.0, now, tau);
            desk.cancel(voice.steam, P_GAIN, now);
            desk.setTarget(voice.steam, P_GAIN, 0.0, now, tau);
            for (let k = 0; k < voice.sources.length; k++) {
                desk.stop(voice.sources[k], now + tau * 6.0);
            }
            voice.end = now + tau * 6.0;
        }
    }

    teleport(now: number) {
        this.lastJump = now;
        this.silence(now, 0.05);
        this.busyUntil = Math.min(this.busyUntil, now);
    }

    /** The viaduct shot is the one place a whistle belongs by right. */
    cut(id: string, S: SnState) {
        if (id == "bridge" && S.now - this.busyUntil > 18.0 && S.v > 2.0) {
            this.play(SN_CALL_VIADUCT, 1.5, S);
        }
    }

    update(world: World, consist: SnConsist, S: SnState) {
        const desk = this.graph.value.desk.value;
        for (let i = 0; i < this.voices.length; i++) {
            const voice = this.voices[i];
            if (voice.end + 0.2 > S.now) {
                continue;
            }
            for (let k = 0; k < voice.nodes.length; k++) {
                desk.disconnect(voice.nodes[k]);
            }
            for (let k = 0; k < voice.sources.length; k++) {
                desk.disconnect(voice.sources[k]);
            }
            for (let k = 0; k < voice.tuned.length; k++) {
                desk.disconnectParam(this.bend, voice.tuned[k], P_DETUNE);
            }
            for (let k = 0; k < voice.nodes.length; k++) {
                desk.free(voice.nodes[k]);
            }
            for (let k = 0; k < voice.sources.length; k++) {
                desk.free(voice.sources[k]);
            }
        }
        for (let i = this.voices.length - 1; i >= 0; i--) {
            if (this.voices[i].end + 0.2 <= S.now) {
                this.voices.splice(i, 1);
            }
        }

        const anchor = consist.localToWorld(0, SN_WHISTLE[0], SN_WHISTLE[1], SN_WHISTLE[2]);
        const rel = this.rel;
        snRelate(S.listener, anchor[0], anchor[1], anchor[2], rel, 0.0);
        if (this.voices.length > 0) {
            // a whistle carries: it never fades to nothing, it only grows softer and rounder with distance
            let gain = S.interior ? 0.62 : 0.2 + 0.52 * snAttenuate(rel.d, 75.0, 1.1);
            gain *= 0.5 + 0.5 * S.hidden[0];
            desk.ramp(this.dry, P_GAIN, gain, S.now, S.tau);
            desk.ramp(this.tone, P_FREQUENCY, S.interior ? 5000.0 : Math.max(2100.0, Math.min(6200.0, snAirCutoff(rel.d, rel.front, 130.0, 2100.0) * 0.5)), S.now, S.tau);
            desk.ramp(this.pan, P_PAN, rel.pan * (S.interior ? 0.3 : 0.75), S.now, S.tau);
            const L = S.listener;
            const f = consist.vehicles[0];
            const factor = S.interior ? 1.0 : snDoppler(-((f.fx * S.v - L.vx) * rel.ux + (f.fy * S.v - L.vy) * rel.uy + (f.fz * S.v - L.vz) * rel.uz));
            desk.ramp(this.bend, P_OFFSET, 1200.0 * Math.log2(factor), S.now, 0.09);
        }

        if (S.now >= this.nextCheck && S.v > 2.0) {
            this.nextCheck = S.now + 0.2;
            this.lookAhead(world, S);
        }
    }
}

const SN_PLATFORM_LEN = 92.0;

// ---- the country (layers/ambience.js)

/** Smooth value noise in [0, 1]. */
function snDrift(t: number, seed: int): number {
    const i: int = Math.floor(t);
    const f = t - i;
    const a = hashFloat(i, seed, 5);
    const b = hashFloat(i + 1, seed, 5);
    return a + (b - a) * f * f * (3.0 - 2.0 * f);
}

function snGust(t: number, seed: int): number {
    return 0.55 * snDrift(t * 0.17, seed) + 0.3 * snDrift(t * 0.47, seed + 1) + 0.15 * snDrift(t * 1.3, seed + 2);
}

const SN_OWL = 6;
// each voice's loudness, by species (golden_line_soundbank's SB_BIRDS)
const SN_LOUDNESS: number[] = [0.15, 0.088, 0.082, 0.18, 0.064, 0.135, 0.19, 0.14, 0.075];

@final
class SnAmbience {
    private windGain: int[] = [];
    private windBody: int[] = [];
    private windTop: int[] = [];
    private keenGain: int;
    private keen: int;
    private leafGain: int;
    private cricketGain: int;
    private nextBird = 0.0;
    private hasNextBird = false;
    private nextOwl = 0.0;
    private hasNextOwl = false;
    private last: int[] = [-1, -1, -1, -1, -1, -1, -1, -1, -1];
    private cast: number[] = [];

    constructor(private graph: Shared<SnGraph>, private random: Shared<Rng>) {
        // wind: two uncorrelated sheets, one in each ear
        this.sheet(graph.value.windA, -0.72, 0.6);
        this.sheet(graph.value.windB, 0.72, 3.9);
        // a thin whistle of air past an edge, only in the strongest gusts
        this.keenGain = graph.value.gain(0.0, graph.value.busWind);
        this.keen = graph.value.filter(SN_BANDPASS, 760.0, 7.0, this.keenGain);
        graph.value.loop(graph.value.windA, this.keen, 7.3, 1.08);

        const leafPan = graph.value.panner(graph.value.busWind, 0.2);
        this.leafGain = graph.value.gain(0.0, leafPan);
        const leafLP = graph.value.filter(SN_LOWPASS, 8200.0, 0.7, this.leafGain);
        const leafHP = graph.value.filter(SN_HIGHPASS, 3300.0, 0.7, leafLP);
        graph.value.loop(graph.value.roarA, leafHP, 6.2, 2.3);

        // crickets: two meadows of different lengths, so the pattern never visibly repeats
        this.cricketGain = graph.value.gain(0.0, graph.value.busCrickets);
        const meadowB = graph.value.gain(0.75, this.cricketGain);
        graph.value.loop(graph.value.crickets[0], this.cricketGain, 0.3, 1.0);
        graph.value.loop(graph.value.crickets[1], meadowB, 5.1, 0.985);
    }

    private sheet(buffer: SnBuffer, pan: number, offset: number) {
        const graph = this.graph.value;
        const out = graph.panner(graph.busWind, pan);
        const gain = graph.gain(0.0, out);
        const top = graph.filter(SN_LOWPASS, 1500.0, 0.6, gain);
        const body = graph.filter(SN_BANDPASS, 330.0, 0.62, top);
        graph.loop(buffer, body, offset, 0.92);
        this.windGain.push(gain);
        this.windBody.push(body);
        this.windTop.push(top);
    }

    /** Relative likelihood of each voice, given the hour and the surroundings (birdCast). */
    private birdCast(t: number, biome: Biome, openFields: number) {
        const day = 1.0 - smoothstep(0.3, 0.6, t);
        const roost = smoothstep(0.14, 0.4, t) * (1.0 - smoothstep(0.52, 0.66, t));
        const lateSong = 1.0 - smoothstep(0.5, 0.66, t);         // blackbirds sing on into dusk
        this.cast = [
            Math.max(day, lateSong * 0.5),
            day * (0.4 + 0.5 * biome.pine),
            day * (0.34 + 0.4 * biome.pine + 0.2 * biome.town),
            day * 0.5 + roost * 0.3,
            day * 0.6 * openFields,
            roost * (0.6 + 0.3 * openFields),
            smoothstep(0.66, 0.82, t) * 0.5,
            Math.max(day, roost * 0.6) * biome.lake * 0.8,
            day * biome.town * 2.2,
        ];
    }

    // the cast's order is the page's (blackbird, chiffchaff, tit, pigeon, skylark, rook, sparrow, curlew,
    // owl); the bank's is by SB_BIRDS
    private static readonly CAST_ORDER: int[] = [0, 1, 2, 3, 4, 5, 8, 7, 6];

    sing(species: int, S: SnState, delay: number) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const random = this.random.value;
        const list = graph.birds[species];
        let pick: int = Math.floor(random.next() * list.length);
        if (pick == this.last[species]) {
            pick = (pick + 1) % list.length;
        }
        this.last[species] = pick;
        const near = random.next() < 0.18;
        const reach = near ? 0.9 : 0.25 + random.next() * 0.42;        // how close this one happens to be
        const source = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(source, list[pick].id);
        desk.value(source, P_RATE, 0.955 + random.next() * 0.09);
        const side = graph.panner(graph.busBirds, snClamp(random.next() * 1.7 - 0.85, -0.85, 0.85));
        const gain = graph.gain(SN_LOUDNESS[species] * reach, side);
        const far = graph.filter(SN_LOWPASS, near ? 9000.0 : 2400.0 + reach * 6000.0, 0.6, gain);
        desk.connect(source, far);
        desk.freeOnEnd(source, far);
        desk.freeOnEnd(source, gain);
        desk.freeOnEnd(source, side);
        desk.start(source, S.now + delay, 0.0);
    }

    update(S: SnState) {
        const desk = this.graph.value.desk.value;
        const random = this.random.value;
        // ---- wind
        const inside = S.interior;
        const lift = smoothstep(2.0, 45.0, S.height);
        const rush = snClamp(S.listener.speed / 26.0, 0.0, 1.25);
        const base = 0.075 + 0.1 * lift;
        for (let i = 0; i < 2; i++) {
            const g = snGust(S.now, 11 + i * 20) * 0.7 + snGust(S.now, 71) * 0.3;
            const blow = smoothstep(0.28, 0.8, g);
            let level = base * (0.45 + 1.7 * blow * blow) + 0.17 * Math.pow(rush, 1.6) * (0.75 + 0.5 * blow);
            // behind the glass only the slipstream is left
            if (inside) {
                level = 0.05 + 0.07 * Math.min(1.4, S.v / 18.0) * (0.7 + 0.6 * blow);
            }
            level *= 1.0 - 0.55 * S.tunnel;
            desk.ramp(this.windGain[i], P_GAIN, level * 1.5, S.now, inside ? 0.08 : 0.25);
            desk.ramp(this.windBody[i], P_FREQUENCY, 210.0 + 330.0 * blow + 190.0 * rush, S.now, 0.3);
            desk.ramp(this.windTop[i], P_FREQUENCY, 750.0 + 1900.0 * blow + 900.0 * rush, S.now, 0.3);
        }
        const g = snGust(S.now, 71);
        const keenBlow = smoothstep(0.62, 0.86, g) * (0.35 + 0.65 * Math.max(lift, rush));
        desk.ramp(this.keenGain, P_GAIN, inside ? 0.0 : 0.07 * keenBlow * (1.0 - S.tunnel), S.now, 0.35);
        desk.ramp(this.keen, P_FREQUENCY, 560.0 + 520.0 * snDrift(S.now * 0.37, 91), S.now, 0.3);
        const leaves = inside ? 0.0 : S.forest * (1.0 - lift * 0.65) * (1.0 - S.tunnel);
        desk.ramp(this.leafGain, P_GAIN, 0.085 * leaves * (0.15 + Math.pow(smoothstep(0.3, 0.8, g), 2.0) + 0.25 * rush), S.now, 0.3);

        // ---- crickets
        const dusk = smoothstep(0.33, 0.68, S.t);
        const swell = 0.82 + 0.18 * snDrift(S.now * 0.21, 33);
        desk.ramp(this.cricketGain, P_GAIN, 0.19 * dusk * swell * (inside ? 0.7 : 1.0), S.now, 0.4);

        // ---- birds
        const openAir = 1.0 - S.tunnel;
        desk.ramp(this.graph.value.wildGain, P_GAIN, openAir * openAir * (inside ? 0.8 : 1.0), S.now, S.tau < 0.05 ? S.tau : 0.2);
        this.birdCast(S.t, S.biome, S.openFields);
        const order = SnAmbience.CAST_ORDER;
        if (!this.hasNextBird) {
            this.nextBird = S.now + 0.8;
            this.hasNextBird = true;
        }
        if (S.now >= this.nextBird) {
            let total = 0.0;
            for (let k = 0; k < 9; k++) {
                if (order[k] != SN_OWL) {
                    total += this.cast[order[k]];
                }
            }
            const busy = snClamp(total / 2.6 + 0.25 * S.biome.pine, 0.0, 1.2);
            this.nextBird = S.now + (0.5 - Math.log(1.0 - random.next() * 0.98) * 1.5) / Math.max(0.15, busy);
            if (total > 0.04 && S.tunnel < 0.4) {
                let roll = random.next() * total;
                for (let k = 0; k < 9; k++) {
                    const species = order[k];
                    if (species == SN_OWL) {
                        continue;
                    }
                    roll -= this.cast[species];
                    if (roll <= 0.0) {
                        this.sing(species, S, 0.02);
                        break;
                    }
                }
            }
        }
        if (this.cast[SN_OWL] > 0.05) {
            if (!this.hasNextOwl) {
                this.nextOwl = S.now + 3.0 + random.next() * 7.0;
                this.hasNextOwl = true;
            }
            if (S.now >= this.nextOwl) {
                this.nextOwl = S.now + 17.0 + random.next() * 22.0;
                if (S.tunnel < 0.3) {
                    this.sing(SN_OWL, S, 0.02);
                }
            }
        } else {
            this.hasNextOwl = false;
        }
    }
}

// ---- the window seat (layers/cabin.js)

@final
class SnCabin {
    private room: int;
    private floor: int;
    private box: int;
    private seep: int;
    private hush: int;
    private nextCreak = 0.0;
    private lastRattle = -1.0;
    private sway = 0.0;
    private started = false;                    // once the engine's first frame has run

    constructor(private graph: Shared<SnGraph>, private random: Shared<Rng>) {
        // everything in the room goes through one gate, so a cut to outside takes it all away at once
        this.room = graph.value.gain(0.0, graph.value.busCabin);
        this.floor = this.bed(graph.value.rumble, SN_LOWPASS, 190.0, 0.9, 2.2, 1.12);
        this.box = this.bed(graph.value.roarB, SN_BANDPASS, 255.0, 1.3, 4.4, 0.82);
        this.seep = this.bed(graph.value.hiss, SN_BANDPASS, 1450.0, 0.55, 2.9, 1.0);
        this.hush = this.bed(graph.value.windB, SN_LOWPASS, 520.0, 0.7, 8.2, 1.0);
    }

    private bed(buffer: SnBuffer, type: int, frequency: number, q: number, offset: number, rate: number): int {
        const graph = this.graph.value;
        const gain = graph.gain(0.0, this.room);
        const tone = graph.filter(type, frequency, q, gain);
        graph.loop(buffer, tone, offset, rate);
        return gain;
    }

    private oneShot(list: SnBuffer[], when: number, level: number, pan: number, rate: number) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const source = desk.node(SN_SOURCE, 0.0);
        desk.setBuffer(source, list[Math.floor(this.random.value.next() * list.length)].id);
        desk.value(source, P_RATE, rate);
        const side = graph.panner(this.room, pan);
        const gain = graph.gain(level, side);
        desk.connect(source, gain);
        desk.freeOnEnd(source, gain);
        desk.freeOnEnd(source, side);
        desk.start(source, when, 0.0);
    }

    /** A wheel under this carriage struck a joint: something loose may answer. */
    onJoint(when: number, strength: number, v: number) {
        if (!this.started) {
            return;
        }
        const graph = this.graph.value;
        const random = this.random.value;
        const speed = Math.min(1.3, v / 18.0);
        if (random.next() < 0.13 * strength && when > this.lastRattle + 0.5) {
            this.lastRattle = when;
            const at = when + 0.015 + random.next() * 0.04;
            const level = (0.035 + random.next() * 0.055) * speed;
            const pan = random.next() * 1.2 - 0.6;
            this.oneShot(graph.rattles, at, level, pan, 0.9 + random.next() * 0.2);
        } else if (random.next() < 0.035 * strength) {
            const at = when + 0.03 + random.next() * 0.05;
            const level = 0.012 + random.next() * 0.018;
            const pan = random.next() * 1.1 - 0.55;
            this.oneShot(graph.tinks, at, level, pan, 0.92 + random.next() * 0.16);
        }
    }

    update(S: SnState) {
        const desk = this.graph.value.desk.value;
        const random = this.random.value;
        this.started = true;
        desk.ramp(this.room, P_GAIN, S.interior ? 1.0 : 0.0, S.now, S.tau < 0.05 ? S.tau : 0.03);
        const v18 = Math.min(1.7, S.v / 18.0);
        const speed = Math.pow(v18, 1.15);
        const bore = 1.0 + 0.45 * S.tunnel;
        desk.ramp(this.floor, P_GAIN, 0.25 * speed * bore, S.now, 0.12);
        desk.ramp(this.box, P_GAIN, 0.11 * speed * bore, S.now, 0.12);
        desk.ramp(this.seep, P_GAIN, (0.01 + 0.022 * speed * speed) * (1.0 + 0.8 * S.tunnel), S.now, 0.2);
        desk.ramp(this.hush, P_GAIN, 0.04, S.now, 0.3);

        // the body creaks more when it is working: curves, speed changes and rough going
        const lastCurvature = S.hasLastCurvature ? S.lastCurvature : S.curvature;
        this.sway += ((Math.abs(S.curvature - lastCurvature) / Math.max(S.dt, 0.008)) * 900.0 - this.sway) * Math.min(1.0, S.dt * 2.0);
        if (!S.interior || S.v < 0.5) {
            this.nextCreak = S.now + 0.6;
            return;
        }
        if (S.now >= this.nextCreak) {
            const work = 0.35 + 0.45 * v18 + Math.min(1.0, Math.abs(S.curvature) * 220.0) + Math.min(0.8, this.sway) + Math.min(0.6, Math.abs(S.accel) * 0.2);
            this.nextCreak = S.now + (0.4 + random.next() * 3.2) / work;
            const when = S.now + 0.02;
            const level = 0.028 + random.next() * random.next() * 0.1;
            const pan = random.next() * 1.6 - 0.8;
            const rate = 0.8 + random.next() * 0.38;
            this.oneShot(this.graph.value.creaks, when, level, pan, rate);
        }
    }
}

// ---- the engine (engine.js)

const SN_MASTER_LEVEL = 0.92;
// how far the audio clock may run ahead of the ride's clock (stalls) or behind it
const SN_CATCH_UP = 0.035;      // a stalled frame: step straight to the audio clock
const SN_LOST = 0.25;           // a long freeze: drop what was queued and start again
const SN_RACING = -0.06;        // tools stepping the ride without letting time pass

/** Turns the ride's frames into sound (engine.js's createEngine). */
@final
export class SoundEngine {
    readonly graph: Shared<SnGraph>;
    readonly consist = new SnConsist();
    private random = new Shared(new Rng(7));
    private rails: SnRails;
    private loco: SnLoco;
    private rolling: SnRolling;
    private whistle: SnWhistle;
    private ambience: SnAmbience;
    private cabin: SnCabin;
    readonly S = new SnState();
    private gameClock = 0.0;
    private hasGameClock = false;
    private hasPrevious = false;
    private prevSFront = 0.0;
    private prevSpeed = 0.0;
    private prevCurvature = 0.0;
    private pendingJump = false;
    private pendingCut = false;
    private pendingCutId = "";
    private hold = 0.0;
    private fastUntil = 0.0;
    private nextSurvey = 0.0;
    private welcomed = false;
    resyncs = 0;

    constructor(desk: Shared<SnDesk>, bank: SoundBank, deferImpulses: boolean) {
        this.graph = new Shared(new SnGraph(desk, bank));
        if (!deferImpulses) {
            this.graph.value.impulses(bank);
        }
        this.rails = new SnRails(this.graph, this.consist, this.random);
        this.loco = new SnLoco(this.graph, this.random);
        this.rolling = new SnRolling(this.graph);
        this.whistle = new SnWhistle(this.graph, this.random);
        this.ambience = new SnAmbience(this.graph, this.random);
        this.cabin = new SnCabin(this.graph, this.random);
        for (let k = 0; k < this.consist.vehicles.length; k++) {
            this.S.hidden.push(1.0);
        }
    }

    /** The slower questions about the surroundings, asked a few times a second. */
    private survey(world: World) {
        const S = this.S;
        const L = S.listener;
        const terrain = world.terrain;
        const track = world.track;
        const layout = world.layout;
        const camZ = L.z;
        const biome = terrain.biomeAt(camZ);
        S.biome.viaduct = biome.viaduct;
        S.biome.lake = biome.lake;
        S.biome.tunnel = biome.tunnel;
        S.biome.pine = biome.pine;
        S.biome.town = biome.town;
        S.forest = snClamp(Math.max(biome.pine, Math.max(biome.tunnel * 0.85, 0.28 * (1.0 - biome.viaduct))), 0.0, 1.0);
        S.openFields = 1.0 - snClamp(Math.max(Math.max(biome.pine, biome.tunnel), Math.max(biome.town, biome.viaduct * 0.5)), 0.0, 1.0);
        S.height = snClamp(L.y - terrain.height(L.x, camZ, false), 0.0, 200.0);

        S.stationNear = 0.0;
        const z = track.zOfS(S.sFront);
        const list = layout.inRange(z - 400.0, z + 450.0);
        for (let i = 0; i < list.length; i++) {
            const seg = layout.segments[list[i]];
            if (seg.type != SEG_TOWN) {
                continue;
            }
            const plan = terrain.features(seg).plan;
            if (plan == null) {
                continue;
            }
            const ahead = track.sOfZ(plan.zc) - S.sFront;
            S.stationNear = Math.max(S.stationNear, smoothstep(340.0, 170.0, ahead) * smoothstep(-70.0, 0.0, ahead));
        }
    }

    // the tunnel span (portals) the line is in at z, or [0, 0] (terrain.js's lineStateAt's span)
    private boreSpan(world: World, z: number): number[] {
        const terrain = world.terrain;
        const list = terrain.near(z);
        for (let i = 0; i < list.length; i++) {
            const seg = world.layout.segments[list[i]];
            if (seg.type == SEG_TUNNEL) {
                const f = terrain.tunnelSpan(seg);
                if (z > f.spanA && z < f.spanB) {
                    return [f.spanA, f.spanB];
                }
            }
        }
        return [0.0, 0.0];
    }

    /**
     * How much of a vehicle inside a tunnel reaches a listener outside it (1 = all): falling off smoothly
     * with the depth behind the portal that faces the camera, so nothing ever switches.
     */
    private throughTheMouth(world: World, v: SnVehicle, a: number, b: number): number {
        const track = world.track;
        const L = this.S.listener;
        const z = L.z;
        if (z > a && z < b) {
            const inBore = Math.abs(L.x - track.X(z)) < 6.2 && L.y - track.Y(z) < SN_TUNNEL_CROWN + 0.5;
            return inBore ? 1.0 : 0.22;           // otherwise the camera is up on the hill itself
        }
        const portal = z <= a ? a : b;
        const depth = Math.abs(v.z - portal);
        const aside = Math.abs(L.x - track.X(portal));
        const buried = smoothstep(3.0, 60.0, depth);
        return Math.max(0.22, (1.0 - 0.74 * buried) * (1.0 - 0.3 * smoothstep(8.0, 45.0, aside) * smoothstep(0.0, 14.0, depth)));
    }

    /** The ride has jumped down the line. */
    jump() {
        this.pendingJump = true;
    }

    /** A cut to the shot `id`. */
    cut(id: string) {
        this.pendingCut = true;
        this.pendingCutId = id;
    }

    /** Master fade, 0..1 (mute). */
    setLevel(value: number, tau: number) {
        const desk = this.graph.value.desk.value;
        const now = desk.now;
        desk.cancel(this.graph.value.master, P_GAIN, now);
        desk.setTarget(this.graph.value.master, P_GAIN, value * SN_MASTER_LEVEL, now, tau);
    }

    /** For tools: a whistle call right now. */
    sound(kind: int, delay: number) {
        this.whistle.play(kind, delay, this.S);
    }

    get whistles(): int {
        return this.whistle.calls;
    }

    update(world: World, frame: SoundFrame) {
        const graph = this.graph.value;
        const desk = graph.desk.value;
        const S = this.S;
        const now = desk.now;
        const dt = frame.dt;
        const speed = dt > 0.0 ? frame.speed : 0.0;        // a frozen ride is a silent one
        this.consist.update(world, frame.sFront, frame.time, frame.speed);

        // ---- what kind of frame is this: continuous, a cut, or a jump down the line?
        let jumped = this.pendingJump || !this.hasPrevious;
        if (!jumped && Math.abs(frame.sFront - this.prevSFront - frame.speed * dt) > 5.0) {
            jumped = true;
        }
        let resync = false;
        let stalled = false;
        if (!this.hasGameClock || jumped) {
            this.gameClock = now;
            this.hasGameClock = true;
        } else {
            this.gameClock += dt;
            const error = now - this.gameClock;
            if (error > SN_LOST || error < SN_RACING) {
                this.gameClock = now;
                resync = true;
                this.resyncs++;
            } else if (error > SN_CATCH_UP) {
                // the ride clamps its time step, so time lost to a stalled frame never comes back: take it at once
                this.gameClock = now;
                stalled = true;
            } else {
                // otherwise follow the audio clock gently: its coarse steps must not shake the rhythm
                this.gameClock += error * 0.04;
            }
        }
        const cut = this.pendingCut;
        const cutId = this.pendingCutId;
        this.pendingJump = false;
        this.pendingCut = false;

        S.now = now;
        S.T = this.gameClock;
        S.dt = dt;
        S.sFront = frame.sFront;
        S.interior = frame.interior;
        S.t = frame.t;
        S.fresh = jumped;

        if (jumped || resync || cut) {
            this.rails.cancel(now);
            this.loco.cancel(now);
            this.rails.reset(frame.sFront);
            this.loco.reset(frame.sFront);
            // after a break in time, wait for the two clocks to agree before queueing anything new
            if (jumped || resync) {
                this.hold = now + 0.025;
            }
        } else if (stalled) {
            this.rails.requeue(now);
            this.loco.requeue(now);
        }
        if (jumped || cut) {
            S.listener.cut();
            this.fastUntil = now + 0.3;
            this.nextSurvey = 0.0;
        }
        if (jumped && this.hasPrevious) {
            this.whistle.teleport(now);
        }
        S.tau = now < this.fastUntil ? 0.018 : 0.06;

        const accel = !this.hasPrevious || jumped || dt < 1e-4 ? 0.0 : snClamp((frame.speed - this.prevSpeed) / dt, -12.0, 12.0);
        S.accel = jumped ? 0.0 : S.accel + (accel - S.accel) * (1.0 - Math.exp(-dt / 0.35));
        S.v = speed;

        const consist = this.consist;
        S.grade = consist.vehicles[0].fy;
        S.hasLastCurvature = !(jumped || !this.hasPrevious);
        S.lastCurvature = this.prevCurvature;
        S.curvature = consist.vehicles[SN_CAMERA_COACH].curvature;
        S.listener.update(frame);

        if (S.interior) {
            const coach = consist.vehicles[SN_CAMERA_COACH];
            const L = S.listener;
            const localZ = (L.x - coach.x) * coach.fx + (L.y - coach.y) * coach.fy + (L.z - coach.z) * coach.fz;
            S.cameraBack = coach.front + coach.length / 2.0 - localZ;
        }

        // ---- tunnels and bridges, vehicle by vehicle
        const camBore = frame.tunnelFactor;
        S.tunnel = jumped || cut ? camBore : S.tunnel + (camBore - S.tunnel) * (1.0 - Math.exp(-dt / 0.14));
        let onBridge = 0;
        let nearBore = 0.0;
        let nearest = 1e9;
        const L = S.listener;
        for (let k = 0; k < consist.vehicles.length; k++) {
            const v = consist.vehicles[k];
            const line = world.terrain.lineStateAt(v.z);
            if (line == LINE_BRIDGE) {
                onBridge++;
            }
            const d = snHypot(v.x - L.x, v.y - L.y, v.z - L.z);
            nearest = Math.min(nearest, d);
            if (line == LINE_TUNNEL) {
                nearBore = Math.max(nearBore, snAttenuate(d, 75.0, 1.7));
                const span = this.boreSpan(world, v.z);
                const outside = this.throughTheMouth(world, v, span[0], span[1]);
                S.hidden[v.index] = outside + (1.0 - outside) * smoothstep(0.0, 0.35, camBore);
            } else {
                S.hidden[v.index] = 1.0 - 0.5 * camBore;
            }
        }
        const bridgeNow = onBridge / consist.vehicles.length;
        S.bridge = jumped ? bridgeNow : S.bridge + (bridgeNow - S.bridge) * (1.0 - Math.exp(-dt / 0.45));

        if (now >= this.nextSurvey) {
            this.nextSurvey = now + 0.25;
            this.survey(world);
        }

        // ---- the acoustics around the listener
        const echoing = Math.max(S.tunnel, camBore < 0.5 ? nearBore * 0.55 : 0.0);
        desk.ramp(graph.tunnelSend, P_GAIN, 0.85 * echoing, now, S.tau * 1.5);
        desk.ramp(graph.tunnelReturn, P_GAIN, 0.78 * snClamp(echoing * 1.5, 0.0, 1.0), now, jumped || cut ? 0.03 : 0.18);
        // from far across a valley, more of what arrives has bounced off the other side
        const across = 0.16 + 0.55 * smoothstep(60.0, 300.0, nearest);
        desk.ramp(graph.trainValley, P_GAIN, across * Math.max(S.bridge, S.biome.viaduct * 0.45) * (S.interior ? 0.4 : 1.0) * (1.0 - S.tunnel), now, 0.2);

        const glass = S.interior;
        desk.ramp(graph.extLP, P_FREQUENCY, glass ? 1150.0 + 600.0 * S.tunnel : 19000.0, now, S.tau);
        desk.ramp(graph.extGain, P_GAIN, glass ? 0.43 + 0.13 * S.tunnel : 1.0, now, S.tau);
        desk.ramp(graph.ambLP, P_FREQUENCY, glass ? 1500.0 - 700.0 * S.tunnel : 18000.0 * Math.pow(330.0 / 18000.0, Math.pow(S.tunnel, 0.7)), now, S.tau);
        desk.ramp(graph.ambGain, P_GAIN, glass ? 0.5 : 1.0, now, S.tau);

        S.running = speed > 0.35 && now >= this.hold;
        this.rails.update(world, consist, S, this.cabin);
        this.loco.update(consist, S);
        this.rolling.update(consist, S);
        this.cabin.update(S);
        this.ambience.update(S);
        this.whistle.update(world, consist, S);
        if (cut) {
            this.whistle.cut(cutId, S);
        }
        if (!this.welcomed && S.running) {
            this.welcomed = true;
            this.whistle.welcome(S);
        }

        this.hasPrevious = true;
        this.prevSFront = frame.sFront;
        this.prevSpeed = frame.speed;
        this.prevCurvature = S.curvature;
    }
}

// ---- the soundtrack of the ride (index.js)

export const SOUND_NONE = 0;        // no output device
export const SOUND_ON = 1;
export const SOUND_OFF = 2;         // muted

/**
 * The ride's sound: a realtime context on the default output, the bank built a piece a frame, then the
 * desk wired and the engine fed every frame. Mute fades the master out and in (M, the HUD's button).
 */
@final
export class Sound {
    private desk = new Shared(new SnDesk());
    private builder: SoundBankBuilder | null = new SoundBankBuilder();
    private engine: SoundEngine | null = null;
    private muted = false;
    private unavailable = false;
    private impulsesAt = 0.0;
    private impulsesDone = false;

    /** (silent: on no output, at the same pace, what was late of it logged at the end: -silentSound) */
    constructor(enabled: boolean, private silent: boolean) {
        if (!enabled) {
            this.unavailable = true;
            this.builder = null;
            return;
        }
        const audio = new WebAudio(SB_IMPULSE_RATE);
        if (!audio.play(silent)) {
            this.unavailable = true;
            this.builder = null;
            return;
        }
        this.desk.value.audio = audio;
    }

    get state(): int {
        if (this.unavailable) {
            return SOUND_NONE;
        }
        return this.muted ? SOUND_OFF : SOUND_ON;
    }

    private level(): number {
        return this.muted ? 0.0 : 1.0;
    }

    /** Mutes or unmutes; the new muted state. */
    toggleMute(): boolean {
        if (this.unavailable) {
            return false;
        }
        this.muted = !this.muted;
        const engine = this.engine;
        if (engine != null) {
            engine.setLevel(this.level(), this.muted ? 0.035 : 0.12);
        }
        return this.muted;
    }

    /** Holds the sound (silence, its clock standing still) while no frames run, and lets it go on after. */
    suspend(suspended: boolean) {
        const audio = this.desk.value.audio;
        if (audio != null) {
            audio.suspend(suspended);
        }
    }

    onJump() {
        const engine = this.engine;
        if (engine != null) {
            engine.jump();
        }
    }

    onCut(id: string) {
        const engine = this.engine;
        if (engine != null) {
            engine.cut(id);
        }
    }

    /** A frame: the bank's next piece while it is built, then the engine. */
    update(world: World, frame: SoundFrame) {
        if (this.unavailable) {
            return;
        }
        const builder = this.builder;
        if (builder != null && this.engine == null) {
            // a piece or two a frame, as the page's worker would have it ready a moment after the picture
            const until = Date.now() + 6.0;
            while (!builder.done && Date.now() < until) {
                builder.step();
            }
            if (!builder.done) {
                return;
            }
            const engine = new SoundEngine(this.desk, builder.bank, true);
            engine.setLevel(this.level(), 0.4);
            this.engine = engine;
            this.impulsesAt = this.desk.value.now + 0.09;
            return;
        }
        const engine = this.engine;
        if (engine == null) {
            return;
        }
        if (!this.impulsesDone && this.desk.value.now >= this.impulsesAt) {
            // the convolvers' responses, a moment after the rest is wired (the page's impulse jobs); then
            // the bank can go
            this.impulsesDone = true;
            const done = this.builder;
            if (done != null) {
                engine.graph.value.impulses(done.bank);
                this.builder = null;
            }
        }
        engine.update(world, frame);
    }

    destroy() {
        const audio = this.desk.value.audio;
        if (audio != null) {
            if (this.silent) {
                console.log(`Sound: ${audio.getTime()} s rendered, ${audio.getMissedFrames() * 1000.0 / audio.sampleRate} ms missed`);
            }
            audio.destroy();
            this.desk.value.audio = null;
        }
    }
}
