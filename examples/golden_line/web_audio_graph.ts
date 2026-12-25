// Web Audio's rendering (web_audio.ts): the nodes, pulled from the destination a quantum of 128 frames at a
// time, as the specification and Chrome render them. Matched node by node with Chrome's
// OfflineAudioContext, Chrome's own ways included: an event in force from frame ceil(time * rate), a
// k-rate target curve from its quantum's start, a source started between frames read from where it
// would be, a non-looping buffer read one frame past its end along the last two frames' slope, an
// oscillator started within a quantum reading the quantum's parameter values from the first, a cycle
// a quantum late at each trip (a node pulled while it renders hands out its last output) and the
// compressor's kernel (its detector starting at 0).
import { AudioParam, NO_LIMIT, silence, larger, smaller } from "./web_audio_param";
import { ConvolverChannel } from "./web_audio_convolver";
import { Compressor } from "./web_audio_compressor";

const Q = 128;                      // QUANTUM, as this module's own: an imported constant is read from memory in every loop
// WebAudio.createNode's kinds
const KIND_DESTINATION = 0;
const KIND_GAIN = 1;
const KIND_BIQUAD = 2;
const KIND_PANNER = 3;
const KIND_DELAY = 4;
const KIND_COMPRESSOR = 5;
const KIND_WAVESHAPER = 6;
const KIND_CONVOLVER = 7;
const KIND_BUFFER_SOURCE = 8;
const KIND_OSCILLATOR = 9;
const KIND_CONSTANT = 10;

const BIQUAD_LOWPASS = 0;
const BIQUAD_HIGHPASS = 1;
const BIQUAD_BANDPASS = 2;

const HALF_PI = Math.PI / 2.0;
const NEVER = 1e300;

/** A quantum of one or two channels. */
@final
export class AudioBus {
    channels = 1;
    readonly data: f32[][] = [silence(Q), silence(Q)];

    silence(channels: int) {
        this.channels = channels;
        const left = this.data[0];
        const right = this.data[1];
        for (let i = 0; i < Q; i++) {
            left[i] = <f32>0.0;
            right[i] = <f32>0.0;
        }
    }

    /** Adds `from`: mono into both channels, stereo into one as the average. */
    mix(from: AudioBus) {
        if (this.channels == from.channels) {
            for (let c = 0; c < this.channels; c++) {
                addSamples(this.data[c], from.data[c]);
            }
        } else if (this.channels == 2) {
            addSamples(this.data[0], from.data[0]);
            addSamples(this.data[1], from.data[0]);
        } else {
            mixToMono(this.data[0], from);
        }
    }
}

function addSamples(into: f32[], from: f32[]) {
    for (let i = 0; i < Q; i++) {
        into[i] += from[i];
    }
}

function mixToMono(into: f32[], from: AudioBus) {
    if (from.channels == 1) {
        addSamples(into, from.data[0]);
        return;
    }
    const left = from.data[0];
    const right = from.data[1];
    for (let i = 0; i < Q; i++) {
        into[i] += <f32>0.5 * (left[i] + right[i]);
    }
}

/** An AudioBuffer. */
@final
class AudioBuffer {
    readonly data: f32[][] = [];

    constructor(public channels: int, public length: int, public rate: number) {}
}

/**
 * What a call hands over to the graph, which takes it out: samples, or a convolver's response, transformed
 * already.
 */
@final
export class AudioLoad {
    samples: f32[] = [];
    channels: ConvolverChannel[] = [];

    copy(samples: f32[]) {
        const copy = this.samples;
        copy.length = samples.length;
        for (let i = 0; i < samples.length; i++) {
            copy[i] = samples[i];
        }
    }

    /** A response of one or two channels, for both of a convolver's. */
    transform(response: f32[][]) {
        for (let c = 0; c < 2; c++) {
            this.channels.push(new ConvolverChannel(response[c < response.length ? c : 0]));
        }
    }
}

/** The coefficients of a BiquadFilterNode, normalized. */
@final
class BiquadCoefficients {
    b0 = 0.0;
    b1 = 0.0;
    b2 = 0.0;
    a1 = 0.0;
    a2 = 0.0;

    update(type: int, frequency: number, q: number, detune: number) {
        let normalized = frequency;             // 1: the Nyquist frequency
        if (detune != 0.0) {
            normalized *= Math.pow(2.0, detune / 1200.0);
        }
        this.set(0.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        if (type == BIQUAD_BANDPASS) {
            if (normalized > 0.0 && normalized < 1.0) {
                if (q > 0.0) {
                    const w0 = Math.PI * normalized;
                    const alpha = Math.sin(w0) / (2.0 * q);
                    this.set(alpha, 0.0, -alpha, 1.0 + alpha, -2.0 * Math.cos(w0), 1.0 - alpha);
                } else {
                    this.b0 = 1.0;
                }
            }
            return;
        }
        const cutoff = smaller(1.0, larger(0.0, normalized));
        if (cutoff == 1.0) {
            this.b0 = type == BIQUAD_LOWPASS ? 1.0 : 0.0;
        } else if (cutoff > 0.0) {
            const theta = Math.PI * cutoff;
            const alpha = Math.sin(theta) / (2.0 * Math.pow(10.0, q / 20.0));
            const cosw = Math.cos(theta);
            const beta = (type == BIQUAD_LOWPASS ? 1.0 - cosw : 1.0 + cosw) / 2.0;
            this.set(beta, type == BIQUAD_LOWPASS ? 2.0 * beta : -2.0 * beta, beta, 1.0 + alpha, -2.0 * cosw, 1.0 - alpha);
        } else if (type == BIQUAD_HIGHPASS) {
            this.b0 = 1.0;
        }
    }

    private set(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number) {
        const scale = 1.0 / a0;
        this.b0 = b0 * scale;
        this.b1 = b1 * scale;
        this.b2 = b2 * scale;
        this.a1 = a1 * scale;
        this.a2 = a2 * scale;
    }
}

/** What a BiquadFilterNode remembers of a channel. */
@final
class BiquadChannel {
    x1 = 0.0;
    x2 = 0.0;
    y1 = 0.0;
    y2 = 0.0;
}

@final
class BiquadFilter {
    readonly now = new BiquadCoefficients();
    readonly channels: BiquadChannel[] = [new BiquadChannel(), new BiquadChannel()];

    constructor(public type: int) {}
}

/** What a DelayNode keeps: what came in, the longest delay back. */
@final
class DelayLine {
    readonly ring: f32[][];
    readonly length: int;
    writeIndex = 0;

    constructor(length: int) {
        this.length = length;
        this.ring = [silence(length), silence(length)];
    }
}

/** When a source sounds, and where it is. */
@final
class SourceState {
    started = false;
    ended = false;
    endHandled = false;
    startTime = 0.0;
    stopTime = NEVER;
    playing = false;
    // [from, to): the frames of the quantum it sounds in
    from: int = 0;
    to: int = 0;
    // the nodes that go when it ends
    freeOnEnd: int[] = [];

    // a buffer source: its buffer's number (0: none), where it starts in it (seconds) and where it is (frames)
    buffer = 0;
    loop = false;
    offset = 0.0;
    readIndex = 0.0;

    // an oscillator's sine terms (none: a sine), harmonics[k] the k-th's, and its phase in cycles
    harmonics: f32[] = [];
    normalization = 1.0;
    phase = 0.0;
}

@final
class AudioNode {
    readonly inputs: int[] = [];            // slots
    readonly params: AudioParam[] = [];
    renderedAt = -1.0;                      // the frame of the quantum rendered last
    readonly out = new AudioBus();
    readonly input = new AudioBus();

    // by kind
    readonly biquad: BiquadFilter | null = null;
    readonly delay: DelayLine | null = null;
    readonly compressor: Compressor | null = null;
    readonly source: SourceState | null = null;
    curve: f32[] = [];
    convolver: ConvolverChannel[] = [];

    constructor(public kind: int, public id: int, option: number, sampleRate: number) {
        const nyquist = sampleRate / 2.0;
        switch (kind) {
            case KIND_GAIN:
                this.param(1.0, -NO_LIMIT, NO_LIMIT, false, sampleRate);
                break;
            case KIND_BIQUAD:
                this.param(350.0, 0.0, nyquist, false, sampleRate);
                this.param(1.0, -NO_LIMIT, NO_LIMIT, false, sampleRate);
                this.param(0.0, -153600.0, 153600.0, false, sampleRate);
                this.biquad = new BiquadFilter(Math.floor(option));
                break;
            case KIND_PANNER:
                this.param(0.0, -1.0, 1.0, false, sampleRate);
                break;
            case KIND_DELAY:
                this.param(0.0, 0.0, 180.0, false, sampleRate);
                this.delay = new DelayLine(Math.ceil(larger(option, 0.01) * sampleRate) + Q + 2);
                break;
            case KIND_COMPRESSOR:
                this.param(-24.0, -100.0, 0.0, false, sampleRate);
                this.param(30.0, 0.0, 40.0, false, sampleRate);
                this.param(12.0, 1.0, 20.0, false, sampleRate);
                this.param(0.003, 0.0, 1.0, false, sampleRate);
                this.param(0.25, 0.0, 1.0, false, sampleRate);
                this.compressor = new Compressor(sampleRate);
                break;
            case KIND_BUFFER_SOURCE:
                this.param(1.0, -NO_LIMIT, NO_LIMIT, true, sampleRate);
                this.param(0.0, -NO_LIMIT, NO_LIMIT, true, sampleRate);
                this.source = new SourceState();
                break;
            case KIND_OSCILLATOR:
                this.param(440.0, -nyquist, nyquist, false, sampleRate);
                this.param(0.0, -153600.0, 153600.0, false, sampleRate);
                this.source = new SourceState();
                break;
            case KIND_CONSTANT:
                this.param(1.0, -NO_LIMIT, NO_LIMIT, false, sampleRate);
                this.source = new SourceState();
                break;
        }
    }

    private param(value: number, lowest: number, highest: number, kRate: boolean, sampleRate: number) {
        this.params.push(new AudioParam(value, lowest, highest, kRate, sampleRate));
    }
}

function removeAll(list: int[], value: int) {
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
        if (list[i] != value) {
            list[kept] = list[i];
            kept++;
        }
    }
    list.length = kept;
}

function addOnce(list: int[], value: int) {
    for (let i = 0; i < list.length; i++) {
        if (list[i] == value) {
            return;
        }
    }
    list.push(value);
}

/**
 * The nodes and buffers, changed by the caller's calls between quanta and rendered by render(). A node is
 * known outside by its number and here by its slot, which another node may take once it is gone.
 */
@final
export class AudioGraph {
    /** The frames rendered. */
    frame = 0.0;
    /** The quantum rendered last, as it reached the destination: two channels. */
    readonly output = new AudioBus();

    private nodes: (AudioNode | null)[] = [];
    private freeSlots: int[] = [];
    private slots = new Map<int, int>();    // a node's number -> its slot
    private sources: int[] = [];            // slots
    private buffers: AudioBuffer[] = [];    // by number - 1
    // a varying filter's coefficients, frame by frame
    private b0: number[] = [];
    private b1: number[] = [];
    private b2: number[] = [];
    private a1: number[] = [];
    private a2: number[] = [];

    constructor(readonly sampleRate: number) {
        for (let i = 0; i < Q; i++) {
            this.b0.push(0.0);
            this.b1.push(0.0);
            this.b2.push(0.0);
            this.a1.push(0.0);
            this.a2.push(0.0);
        }
        this.create(0, KIND_DESTINATION, 0.0);
    }

    get now(): number {
        return this.frame / this.sampleRate;
    }

    // ---- the calls

    private slotOf(id: int): int {
        const slot = this.slots.get(id);
        return slot == undefined ? -1 : <int>slot;
    }

    create(id: int, kind: int, option: number) {
        const node = new AudioNode(kind, id, option, this.sampleRate);
        const isSource = node.source != null;
        let slot = this.nodes.length;
        if (this.freeSlots.length > 0) {
            slot = <int>this.freeSlots.pop();
            this.nodes[slot] = node;
        } else {
            this.nodes.push(node);
        }
        this.slots.set(id, slot);
        if (isSource) {
            this.sources.push(slot);
        }
    }

    connect(from: int, to: int, param: int) {
        const source = this.slotOf(from);
        const slot = this.slotOf(to);
        if (source < 0 || slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null) {
            addOnce(param < 0 ? node.inputs : node.params[param].inputs, source);
        }
    }

    /** That connection, or (to -1) every connection from the node's output. */
    disconnect(from: int, to: int, param: int) {
        const source = this.slotOf(from);
        if (source < 0) {
            return;
        }
        if (to < 0) {
            this.unlink(source);
            return;
        }
        const slot = this.slotOf(to);
        if (slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null) {
            removeAll(param < 0 ? node.inputs : node.params[param].inputs, source);
        }
    }

    private unlink(source: int) {
        for (let k = 0; k < this.nodes.length; k++) {
            const node = this.nodes[k];
            if (node == null) {
                continue;
            }
            removeAll(node.inputs, source);
            for (let p = 0; p < node.params.length; p++) {
                removeAll(node.params[p].inputs, source);
            }
        }
    }

    /** Disconnects the node from everything and lets it go. */
    free(id: int) {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return;
        }
        this.unlink(slot);
        removeAll(this.sources, slot);
        this.nodes[slot] = null;
        this.slots.delete(id);
        this.freeSlots.push(slot);
    }

    setParam(id: int, param: int, op: int, value: number, time: number, tau: number) {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null && param < node.params.length) {
            node.params[param].call(op, value, time, tau, this.now);
        }
    }

    createBuffer(channels: int, length: int, rate: number) {
        const buffer = new AudioBuffer(channels, length, rate);
        for (let c = 0; c < channels; c++) {
            buffer.data.push([]);
        }
        this.buffers.push(buffer);
    }

    setBufferData(id: int, channel: int, load: AudioLoad) {
        const buffer = this.buffers[id - 1];
        [buffer.data[channel], load.samples] = [load.samples, buffer.data[channel]];
    }

    setConvolver(id: int, load: AudioLoad) {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null) {
            [node.convolver, load.channels] = [load.channels, node.convolver];
        }
    }

    setCurve(id: int, load: AudioLoad) {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null) {
            [node.curve, load.samples] = [load.samples, node.curve];
        }
    }

    /** A periodic wave of sine terms, normalized as Chrome does: its peak over a period is 1. */
    setPeriodicWave(id: int, load: AudioLoad) {
        const imag = load.samples;
        const size = 4096;
        let peak = 0.0;
        for (let i = 0; i < size; i++) {
            let s = 0.0;
            for (let k = 1; k < imag.length; k++) {
                s += imag[k] * Math.sin(2.0 * Math.PI * <number>k * i / size);
            }
            peak = larger(peak, Math.abs(s));
        }
        const source = this.sourceOf(id);
        if (source != null) {
            source.normalization = peak > 0.0 ? 1.0 / peak : 1.0;
            [source.harmonics, load.samples] = [load.samples, source.harmonics];
        }
    }

    setBiquadType(id: int, type: int) {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return;
        }
        const node = this.nodes[slot];
        if (node != null) {
            const biquad = node.biquad;
            if (biquad != null) {
                biquad.type = type;
            }
        }
    }

    /** A source's state, to change (a number none has: null). */
    @lends("this")
    private sourceOf(id: int): SourceState | null {
        const slot = this.slotOf(id);
        if (slot < 0) {
            return null;
        }
        const node = this.nodes[slot];
        return node != null ? node.source : null;
    }

    setBuffer(id: int, buffer: int) {
        const source = this.sourceOf(id);
        if (source != null) {
            source.buffer = buffer;
        }
    }

    setLoop(id: int, loop: boolean) {
        const source = this.sourceOf(id);
        if (source != null) {
            source.loop = loop;
        }
    }

    start(id: int, when: number, offset: number) {
        const source = this.sourceOf(id);
        if (source != null) {
            source.started = true;
            source.startTime = when;
            source.offset = offset;
        }
    }

    stop(id: int, when: number) {
        const source = this.sourceOf(id);
        if (source != null) {
            source.stopTime = when;
        }
    }

    freeOnEnd(id: int, node: int) {
        const source = this.sourceOf(id);
        if (source != null) {
            source.freeOnEnd.push(node);
        }
    }

    // ---- rendering

    /** The next quantum, into `output`. */
    render() {
        this.pull(0);
        const destination = this.nodes[0];
        if (destination != null) {
            this.output.silence(2);
            this.output.mix(destination.out);
        }
        // Sources not reached this quantum aren't rendered (as in Chrome: their parameters stand still and
        // a buffer's play position doesn't move), but they still end on time.
        let ended = false;
        for (let k = 0; k < this.sources.length; k++) {
            const node = this.nodes[this.sources[k]];
            if (node == null) {
                continue;
            }
            const source = node.source;
            if (source == null) {
                continue;
            }
            if (node.renderedAt != this.frame) {
                this.endUnheard(node, source);
            }
            ended = ended || (source.ended && !source.endHandled);
        }
        this.frame += 128.0;
        if (ended) {
            this.freeEnded();
        }
    }

    // finished sources free what was tied to them, and go too (one with nothing tied is the caller's to free)
    private freeEnded() {
        const freeing: int[] = [];
        for (let k = 0; k < this.sources.length; k++) {
            const node = this.nodes[this.sources[k]];
            if (node == null) {
                continue;
            }
            const source = node.source;
            if (source == null || !source.ended || source.endHandled) {
                continue;
            }
            source.endHandled = true;
            if (source.freeOnEnd.length > 0) {
                freeing.push(node.id);
            }
            for (let i = 0; i < source.freeOnEnd.length; i++) {
                freeing.push(source.freeOnEnd[i]);
            }
        }
        for (let i = 0; i < freeing.length; i++) {
            const other = this.sourceOf(freeing[i]);
            if (other == null || other.freeOnEnd.length > 0) {
                this.free(freeing[i]);
            }
        }
    }

    // Renders the node, once a quantum. Pulled again while it renders (a cycle), it hands out what it has: its
    // previous quantum's output, as Chrome's does, so each trip round a cycle is a quantum late. (Every
    // node gathers its inputs before writing its output.)
    private pull(slot: int) {
        const node = this.nodes[slot];
        if (node != null && node.renderedAt != this.frame) {
            node.renderedAt = this.frame;
            this.process(node);
        }
    }

    // the node's input: its inputs' outputs summed at the channel count they call for
    private gather(node: AudioNode) {
        let channels = 1;
        for (let k = 0; k < node.inputs.length; k++) {
            this.pull(node.inputs[k]);
            const from = this.nodes[node.inputs[k]];
            if (from != null && from.out.channels > channels) {
                channels = from.out.channels;
            }
        }
        node.input.silence(node.kind == KIND_DESTINATION ? 2 : channels);
        for (let k = 0; k < node.inputs.length; k++) {
            const from = this.nodes[node.inputs[k]];
            if (from != null) {
                node.input.mix(from.out);
            }
        }
    }

    // a parameter's values over the quantum (true if they change within it)
    private paramValues(node: AudioNode, index: int): boolean {
        const param = node.params[index];
        const automated = param.automate(this.frame, this.now);
        const connected = param.inputs.length > 0;
        if (connected) {
            const sum = param.sum;
            for (let i = 0; i < Q; i++) {
                sum[i] = <f32>0.0;
            }
            for (let k = 0; k < param.inputs.length; k++) {
                this.pull(param.inputs[k]);
                const from = this.nodes[param.inputs[k]];
                if (from != null) {
                    mixToMono(sum, from.out);
                }
            }
        }
        param.finish(connected);
        return automated || connected;
    }

    private process(node: AudioNode) {
        switch (node.kind) {
            case KIND_DESTINATION:
                this.gather(node);
                node.out.silence(2);
                node.out.mix(node.input);
                break;
            case KIND_GAIN:
                this.gather(node);
                this.processGain(node);
                break;
            case KIND_BIQUAD:
                this.gather(node);
                this.processBiquad(node);
                break;
            case KIND_PANNER:
                this.gather(node);
                this.processPanner(node);
                break;
            case KIND_DELAY:
                this.gather(node);
                this.processDelay(node);
                break;
            case KIND_COMPRESSOR:
                this.gather(node);
                this.processCompressor(node);
                break;
            case KIND_WAVESHAPER:
                this.gather(node);
                this.processShaper(node);
                break;
            case KIND_CONVOLVER:
                this.gather(node);
                this.processConvolver(node);
                break;
            case KIND_BUFFER_SOURCE:
                this.processBufferSource(node);
                break;
            case KIND_OSCILLATOR:
                this.processOscillator(node);
                break;
            case KIND_CONSTANT:
                this.processConstant(node);
                break;
        }
    }

    private processGain(node: AudioNode) {
        this.paramValues(node, 0);
        const channels = node.input.channels;
        const gain = node.params[0].values;
        node.out.channels = channels;
        for (let c = 0; c < channels; c++) {
            const x = node.input.data[c];
            const out = node.out.data[c];
            for (let i = 0; i < Q; i++) {
                out[i] = x[i] * gain[i];
            }
        }
    }

    private processBiquad(node: AudioNode) {
        let varying = this.paramValues(node, 0);
        varying = this.paramValues(node, 1) || varying;
        varying = this.paramValues(node, 2) || varying;
        const biquad = node.biquad;
        if (biquad == null) {
            return;
        }
        const nyquist = this.sampleRate / 2.0;
        const f = node.params[0].values;
        const q = node.params[1].values;
        const detune = node.params[2].values;
        const now = biquad.now;
        const channels = node.input.channels;
        node.out.channels = channels;
        now.update(biquad.type, f[0] / nyquist, q[0], detune[0]);
        if (!varying) {
            const b0 = now.b0;
            const b1 = now.b1;
            const b2 = now.b2;
            const a1 = now.a1;
            const a2 = now.a2;
            for (let c = 0; c < channels; c++) {
                const last = biquad.channels[c];
                const input = node.input.data[c];
                const out = node.out.data[c];
                let x1 = last.x1;
                let x2 = last.x2;
                let y1 = last.y1;
                let y2 = last.y2;
                for (let i = 0; i < Q; i++) {
                    const x: number = input[i];
                    const y = <f32>(b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2);
                    out[i] = y;
                    x2 = x1;
                    x1 = x;
                    y2 = y1;
                    y1 = y;
                }
                last.x1 = x1;
                last.x2 = x2;
                last.y1 = y1;
                last.y2 = y2;
            }
            return;
        }
        // Worked out once for every channel, and again only where the frequency, Q or detune differ from the
        // frame before (the same inputs give the same coefficients).
        const b0 = this.b0;
        const b1 = this.b1;
        const b2 = this.b2;
        const a1 = this.a1;
        const a2 = this.a2;
        for (let i = 0; i < Q; i++) {
            if (i > 0 && (f[i] != f[i - 1] || q[i] != q[i - 1] || detune[i] != detune[i - 1])) {
                now.update(biquad.type, f[i] / nyquist, q[i], detune[i]);
            }
            b0[i] = now.b0;
            b1[i] = now.b1;
            b2[i] = now.b2;
            a1[i] = now.a1;
            a2[i] = now.a2;
        }
        for (let c = 0; c < channels; c++) {
            const last = biquad.channels[c];
            const input = node.input.data[c];
            const out = node.out.data[c];
            let x1 = last.x1;
            let x2 = last.x2;
            let y1 = last.y1;
            let y2 = last.y2;
            for (let i = 0; i < Q; i++) {
                const x: number = input[i];
                const y = <f32>(b0[i] * x + b1[i] * x1 + b2[i] * x2 - a1[i] * y1 - a2[i] * y2);
                out[i] = y;
                x2 = x1;
                x1 = x;
                y2 = y1;
                y1 = y;
            }
            last.x1 = x1;
            last.x2 = x2;
            last.y1 = y1;
            last.y2 = y2;
        }
    }

    private processPanner(node: AudioNode) {
        this.paramValues(node, 0);
        const pan = node.params[0].values;
        const mono = node.input.channels == 1;
        const inLeft = node.input.data[0];
        const inRight = node.input.data[1];
        const outLeft = node.out.data[0];
        const outRight = node.out.data[1];
        node.out.channels = 2;
        // (the angle's sine and cosine, worked out again only where the pan changes)
        let last = 2.0;
        let cos = 0.0;
        let sin = 0.0;
        for (let i = 0; i < Q; i++) {
            const p: number = pan[i];           // -1 to 1: the parameter's range
            if (p != last) {
                last = p;
                const angle = (mono ? p * 0.5 + 0.5 : p <= 0.0 ? p + 1.0 : p) * HALF_PI;
                cos = Math.cos(angle);
                sin = Math.sin(angle);
            }
            const l: number = inLeft[i];
            const r: number = inRight[i];
            if (mono) {
                outLeft[i] = <f32>(l * cos);
                outRight[i] = <f32>(l * sin);
            } else if (p <= 0.0) {
                outLeft[i] = <f32>(l + r * cos);
                outRight[i] = <f32>(r * sin);
            } else {
                outLeft[i] = <f32>(l * cos);
                outRight[i] = <f32>(r + l * sin);
            }
        }
    }

    // the input goes into the ring, then the output is read from delayTime back (linearly interpolated)
    private processDelay(node: AudioNode) {
        this.paramValues(node, 0);
        const line = node.delay;
        if (line == null) {
            return;
        }
        const delayTime = node.params[0].values;
        const length = line.length;
        const channels = node.input.channels;
        const start = line.writeIndex;
        for (let c = 0; c < 2; c++) {
            const ring = line.ring[c];
            const x = node.input.data[c < channels ? c : 0];
            for (let i = 0; i < Q; i++) {
                ring[(start + i) % length] = x[i];
            }
        }
        node.out.channels = channels;
        for (let c = 0; c < channels; c++) {
            const ring = line.ring[c];
            const out = node.out.data[c];
            for (let i = 0; i < Q; i++) {
                let read = <number>(start + i) - delayTime[i] * this.sampleRate;
                while (read < 0.0) {
                    read += length;
                }
                const whole = Math.floor(read);
                const f = read - whole;
                const i1 = whole % length;
                const i2 = (i1 + 1) % length;
                out[i] = <f32>((1.0 - f) * ring[i1] + f * ring[i2]);
            }
        }
        line.writeIndex = (start + Q) % length;
    }

    private processCompressor(node: AudioNode) {
        for (let p = 0; p < 5; p++) {
            this.paramValues(node, p);
        }
        const compressor = node.compressor;
        if (compressor == null) {
            return;
        }
        const params = node.params;
        node.out.channels = node.input.channels;
        compressor.process(node.input.data, node.out.data, node.input.channels, params[0].values[0],
            params[1].values[0], params[2].values[0], params[3].values[0], params[4].values[0]);
    }

    private processShaper(node: AudioNode) {
        const channels = node.input.channels;
        const curve = node.curve;
        const length = curve.length;
        node.out.channels = channels;
        for (let c = 0; c < channels; c++) {
            const input = node.input.data[c];
            const out = node.out.data[c];
            for (let i = 0; i < Q; i++) {
                const x = input[i];
                if (length == 0) {
                    out[i] = x;
                    continue;
                }
                const v = (length - 1) * 0.5 * (<number>x + 1.0);
                if (v < 0.0) {
                    out[i] = curve[0];
                } else if (v >= length - 1) {
                    out[i] = curve[length - 1];
                } else {
                    const k: int = Math.floor(v);
                    const f = v - k;
                    out[i] = <f32>((1.0 - f) * curve[k] + f * curve[k + 1]);
                }
            }
        }
    }

    private processConvolver(node: AudioNode) {
        const channels = node.convolver;
        if (channels.length == 0) {
            node.out.silence(2);
            return;
        }
        node.out.channels = 2;
        for (let c = 0; c < 2; c++) {
            channels[c].process(node.input.data[node.input.channels == 1 ? 0 : c], node.out.data[c]);
        }
    }

    // ---- sources

    // a source no one pulls ends at its stop time, or a buffer that doesn't loop once it would have run out
    private endUnheard(node: AudioNode, source: SourceState) {
        if (!this.sounding(source) || node.kind != KIND_BUFFER_SOURCE || source.loop || source.buffer == 0) {
            return;
        }
        const buffer = this.buffers[source.buffer - 1];
        const rate = Math.abs(node.params[0].last * Math.pow(2.0, node.params[1].last / 1200.0));
        const left = (buffer.length - source.offset * buffer.rate) / buffer.rate / larger(1e-9, rate);
        if (this.now + 128.0 / this.sampleRate >= source.startTime + left) {
            source.ended = true;
        }
    }

    // the first frame at or after a time
    private frameAt(time: number): number {
        return Math.ceil(time * this.sampleRate - 1e-9);
    }

    // sets [from, to) of the quantum the source sounds in; false when silent all through
    private sounding(source: SourceState): boolean {
        source.from = 0;
        source.to = Q;
        if (!source.started || source.ended) {
            return false;
        }
        const startFrame = this.frameAt(source.startTime);
        const stopFrame = source.stopTime == NEVER ? NEVER : this.frameAt(source.stopTime);
        const q = this.frame;
        if (startFrame >= q + 128.0) {
            return false;
        }
        if (stopFrame <= q) {
            source.ended = true;
            return false;
        }
        if (startFrame > q) {
            source.from = Math.floor(startFrame - q);
        }
        if (stopFrame < q + 128.0) {
            source.to = Math.floor(stopFrame - q);
        }
        return source.from < source.to;
    }

    private processBufferSource(node: AudioNode) {
        const source = node.source;
        if (source == null || source.buffer == 0) {
            node.out.silence(1);
            return;
        }
        const buffer = this.buffers[source.buffer - 1];
        node.out.silence(buffer.channels);
        // (as Chrome: a source works out its parameters, pulling what is connected to them, only while
        // it sounds)
        if (!this.sounding(source)) {
            return;
        }
        this.paramValues(node, 0);
        this.paramValues(node, 1);
        const rate = node.params[0].values[0] * Math.pow(2.0, node.params[1].values[0] / 1200.0);
        const pitch = rate * buffer.rate / this.sampleRate;
        const length = buffer.length;
        if (!source.playing) {
            source.playing = true;
            // a start between frames reads the buffer from where it would be at the first frame
            const startFrame = this.frameAt(source.startTime);
            const offsetFrames = smaller(length, larger(0.0, source.offset * buffer.rate));
            // (a start a rounding error past its frame: from the offset itself)
            source.readIndex = larger(0.0, offsetFrames + (startFrame - source.startTime * this.sampleRate) * pitch);
            if (source.loop && length > 0) {
                source.readIndex = source.readIndex % <number>length;
            }
        }
        const first = source.readIndex;
        for (let c = 0; c < buffer.channels; c++) {
            source.readIndex = first;
            this.readBuffer(source, buffer.data[c], length, pitch, node.out.data[c]);
        }
    }

    // a channel of the source's frames of the quantum
    private readBuffer(source: SourceState, data: f32[], length: int, pitch: number, out: f32[]) {
        const loop = source.loop;
        const to = source.to;
        const end: number = length;
        let at = source.readIndex;
        for (let i = source.from; i < to; i++) {
            if (!loop && length > 1 && at >= end - 1.0 && at <= end && pitch != 1.0) {
                // past the last frame (not looping): Chrome carries on the last two frames' slope
                const f = at - (end - 1.0);
                out[i] = <f32>(data[length - 1] + f * (<number>data[length - 1] - data[length - 2]));
                at += pitch;
                continue;
            }
            if (at >= end || at < 0.0) {
                if (!loop || length == 0) {
                    source.ended = true;
                    break;
                }
                at = at % end;
                if (at < 0.0) {
                    at += end;
                }
            }
            const i1: int = Math.floor(at);
            const f = at - i1;
            let i2 = i1 + 1;
            if (i2 >= length) {
                i2 = loop ? i2 - length : i1;
            }
            out[i] = <f32>((1.0 - f) * data[i1] + f * data[i2]);
            at += pitch;
        }
        source.readIndex = at;
    }

    private processOscillator(node: AudioNode) {
        node.out.silence(1);
        const source = node.source;
        if (source == null || !this.sounding(source)) {
            return;
        }
        // (Chrome gives a start between frames its phase by the first frame only when neither parameter
        // is worked out frame by frame)
        const subFrameStart = !node.params[0].perSample(this.frame) && !node.params[1].perSample(this.frame);
        this.paramValues(node, 0);
        this.paramValues(node, 1);
        const rate = this.sampleRate;
        const nyquist = rate / 2.0;
        const frequency = node.params[0].values;
        const detune = node.params[1].values;
        const harmonics = source.harmonics;
        const out = node.out.data[0];
        let first = !source.playing;
        let phase = source.phase;
        source.playing = true;
        for (let i = source.from; i < source.to; i++) {
            // Chrome reads the quantum's parameter values from its first frame on, whatever frame the
            // oscillator starts at
            const v = i - source.from;
            let f: number = frequency[v];
            if (detune[v] != <f32>0.0) {
                f *= Math.pow(2.0, detune[v] / 1200.0);
            }
            f = smaller(nyquist, larger(-nyquist, f));
            if (first) {
                // a start between frames: the phase it has by the first frame
                first = false;
                phase = subFrameStart ? (this.frameAt(source.startTime) - source.startTime * rate) * f / rate : 0.0;
                phase -= Math.floor(phase);
            }
            const angle = 2.0 * Math.PI * phase;
            let s = 0.0;
            if (harmonics.length > 0) {
                for (let k = 1; k < harmonics.length; k++) {
                    if (k * Math.abs(f) < nyquist) {
                        s += harmonics[k] * Math.sin(k * angle);
                    }
                }
                s *= source.normalization;
            } else {
                s = Math.sin(angle);
            }
            out[i] = <f32>s;
            phase += f / rate;
            phase -= Math.floor(phase);
        }
        source.phase = phase;
    }

    private processConstant(node: AudioNode) {
        node.out.silence(1);
        const source = node.source;
        if (source == null || !this.sounding(source)) {
            return;
        }
        this.paramValues(node, 0);
        const values = node.params[0].values;
        const out = node.out.data[0];
        for (let i = source.from; i < source.to; i++) {
            out[i] = values[i];
        }
    }
}
