// A part of Web Audio, rendered as the specification and Chrome render it, for the Golden Line's soundtrack
// (golden_line_sound.ts, a port of a page written for Chrome): gains, biquad filters, stereo panners,
// delays (in a cycle too), a dynamics compressor, a wave shaper, a convolver, buffer sources, oscillators
// (with a periodic wave) and constant sources; their audio parameters, with automation events and
// audio-rate inputs (web_audio_graph.ts, web_audio_param.ts, web_audio_convolver.ts,
// web_audio_compressor.ts). Realtime (on a thread of its own, played by core/audio_output.cpp: miniaudio) or
// offline (rendered on the caller's thread, as an OfflineAudioContext). The caller's calls are queued and
// taken at the start of the next quantum, as Web Audio's control thread hands them to its rendering
// thread.
import { AudioOutput } from "../../core/audio_output";
import { AudioGraph, AudioLoad } from "./web_audio_graph";
import { QUANTUM, silence } from "./web_audio_param";

// what a queued call does
const DO_CREATE = 0;
const DO_CONNECT = 1;
const DO_DISCONNECT = 2;
const DO_FREE = 3;
const DO_FREE_ON_END = 4;
const DO_PARAM = 5;
const DO_BUFFER = 6;
const DO_BUFFER_DATA = 7;
const DO_SET_BUFFER = 8;
const DO_SET_LOOP = 9;
const DO_SET_CURVE = 10;
const DO_SET_WAVE = 11;
const DO_SET_TYPE = 12;
const DO_SET_CONVOLVER = 13;
const DO_START = 14;
const DO_STOP = 15;

/** A call, on its way to the renderer. */
@final
class AudioCall {
    constructor(public readonly what: int, public readonly node: int, public readonly other: int, public readonly index: int,
        public readonly a: number, public readonly b: number, public readonly c: number,
        // what is handed over with it
        public readonly load: AudioLoad | null) {}
}

function handOver(graph: AudioGraph, call: AudioCall, load: AudioLoad) {
    switch (call.what) {
        case DO_BUFFER_DATA:
            graph.setBufferData(call.other, call.index, load);
            break;
        case DO_SET_CURVE:
            graph.setCurve(call.node, load);
            break;
        case DO_SET_WAVE:
            graph.setPeriodicWave(call.node, load);
            break;
        case DO_SET_CONVOLVER:
            graph.setConvolver(call.node, load);
            break;
    }
}

function carryOut(graph: AudioGraph, call: AudioCall) {
    const load = call.load;
    if (load != null) {
        handOver(graph, call, load);
        return;
    }
    const node = call.node;
    switch (call.what) {
        case DO_CREATE:
            graph.create(node, call.other, call.a);
            break;
        case DO_CONNECT:
            graph.connect(node, call.other, call.index);
            break;
        case DO_DISCONNECT:
            graph.disconnect(node, call.other, call.index);
            break;
        case DO_FREE:
            graph.free(node);
            break;
        case DO_FREE_ON_END:
            graph.freeOnEnd(node, call.other);
            break;
        case DO_PARAM:
            graph.setParam(node, call.index, call.other, call.a, call.b, call.c);
            break;
        case DO_BUFFER:
            graph.createBuffer(call.index, call.other, call.a);
            break;
        case DO_SET_BUFFER:
            graph.setBuffer(node, call.other);
            break;
        case DO_SET_LOOP:
            graph.setLoop(node, call.other != 0);
            break;
        case DO_SET_TYPE:
            graph.setBiquadType(node, call.other);
            break;
        case DO_START:
            graph.start(node, call.a, call.b);
            break;
        case DO_STOP:
            graph.stop(node, call.a);
            break;
    }
}

/** What the caller's thread and the renderer's share. */
@final
class AudioLink {
    readonly calls = new MessageQueue<AudioCall>();
    // [0] the quanta rendered so far; [1] 1 once the renderer is to stop
    readonly state = new Int32Array(2);

    /** The next quantum of the graph: the queued calls, then the nodes. */
    render(graph: AudioGraph) {
        while (true) {
            const call = this.calls.take(0);
            if (call == undefined) {
                break;
            }
            carryOut(graph, call);
        }
        graph.render();
        Atomics.add(this.state, 0, 1);
    }
}

// The renderer's thread: keeps the output's queue filled, a quantum at a time (as Chrome renders ahead of the
// output), so that a quantum that takes long is covered by what is queued.
function renderAhead(link: Shared<AudioLink>, output: AudioOutput, sampleRate: number): int {
    output.raiseThreadPriority();
    const graph = new AudioGraph(sampleRate);
    const frames = silence(QUANTUM * 2);
    while (Atomics.load(link.value.state, 1) == 0) {
        if (output.getSpace() < QUANTUM) {
            sleep(1);
            continue;
        }
        link.value.render(graph);
        const left = graph.output.data[0];
        const right = graph.output.data[1];
        for (let i = 0; i < QUANTUM; i++) {
            frames[i * 2] = left[i];
            frames[i * 2 + 1] = right[i];
        }
        output.write(Ref(frames[0]), QUANTUM);
    }
    return 0;
}

function startRenderer(link: Shared<AudioLink>, output: AudioOutput, sampleRate: number): ThreadHandle<int> {
    return Thread.spawn((): int => renderAhead(link, output, sampleRate));
}

/**
 * An audio context. Nodes, buffers and the destination (node 0) are numbered; a node's parameters too, in
 * the order of its kind's (GainNode: gain; BiquadFilterNode: frequency, Q, detune; StereoPannerNode: pan;
 * DelayNode: delayTime; DynamicsCompressorNode: threshold, knee, ratio, attack, release;
 * AudioBufferSourceNode: playbackRate, detune; OscillatorNode: frequency, detune; ConstantSourceNode:
 * offset).
 */
@final
export class WebAudio {
    /** An offline context's recording, while `record` is set: what reached the destination, left and right in turn. */
    readonly recording: f32[] = [];
    record = false;

    private link = new Shared(new AudioLink());
    private nextNode = 1;
    private nextBuffer = 1;
    // offline: the graph (one that plays has its own, on the renderer's thread)
    private graph: AudioGraph;
    // realtime
    private output: AudioOutput | null = null;
    private renderer: ThreadHandle<int> | null = null;

    /** An offline context: renderUntil renders it. */
    constructor(readonly sampleRate: number) {
        this.graph = new AudioGraph(sampleRate);
    }

    /**
     * Plays the context from now on, on the default output, or (silent) on none, which takes the sound at the
     * same pace; false if no output opens.
     */
    play(silent: boolean): boolean {
        const output = AudioOutput.open(this.sampleRate, silent ? 1 : 0);
        if (output.isNull()) {
            return false;
        }
        this.output = output;
        this.renderer = startRenderer(this.link, output, this.sampleRate);
        return true;
    }

    /** Stops a context that plays: its thread, then its output. */
    destroy() {
        const renderer = this.renderer;
        if (renderer != null) {
            Atomics.store(this.link.value.state, 1, 1);
            renderer.join();
            this.renderer = null;
        }
        const output = this.output;
        if (output != null) {
            output.close();
            this.output = null;
        }
    }

    /** currentTime: the seconds rendered so far. */
    getTime(): number {
        return <number>Atomics.load(this.link.value.state, 0) * QUANTUM / this.sampleRate;
    }

    /** A context that plays stops rendering (time stands still, the output is silent) while suspended. */
    suspend(suspended: boolean) {
        const output = this.output;
        if (output != null) {
            output.suspend(suspended ? 1 : 0);
        }
    }

    /** The frames the output played silent because the renderer was behind. */
    getMissedFrames(): number {
        const output = this.output;
        return output != null ? output.getMissedFrames() : 0.0;
    }

    /** An offline context renders quanta until its time reaches `time` (rounded up to a quantum). */
    renderUntil(time: number) {
        const graph = this.graph;
        while (graph.now < time - 1e-9) {
            this.link.value.render(graph);
            if (this.record) {
                const left = graph.output.data[0];
                const right = graph.output.data[1];
                for (let i = 0; i < QUANTUM; i++) {
                    this.recording.push(left[i]);
                    this.recording.push(right[i]);
                }
            }
        }
    }

    private call(what: int, node: int, other: int, index: int, a: number, b: number, c: number) {
        this.link.value.calls.push(new AudioCall(what, node, other, index, a, b, c, null));
    }

    /**
     * A node of the kind (1 gain, 2 biquad filter, 3 stereo panner, 4 delay, 5 dynamics compressor, 6 wave
     * shaper, 7 convolver, 8 buffer source, 9 oscillator, 10 constant source); `option` its construction option
     * (a biquad filter's type: 0 lowpass, 1 highpass, 2 bandpass; a delay's maximum delay). Its number.
     */
    createNode(kind: int, option: number): int {
        const node = this.nextNode;
        this.nextNode++;
        this.call(DO_CREATE, node, kind, 0, option, 0.0, 0.0);
        return node;
    }

    /** Connects a node's output to another's input (param -1) or to one of its parameters. */
    connect(from: int, to: int, param: int) {
        this.call(DO_CONNECT, from, to, param, 0.0, 0.0, 0.0);
    }

    /** Disconnects that connection, or (to -1) every connection from the node's output. */
    disconnect(from: int, to: int, param: int) {
        this.call(DO_DISCONNECT, from, to, param, 0.0, 0.0, 0.0);
    }

    /** Disconnects the node from everything and lets it go. */
    freeNode(node: int) {
        this.call(DO_FREE, node, 0, 0, 0.0, 0.0, 0.0);
    }

    /**
     * When the source ends (its stop time, or the end of a buffer that doesn't loop) the source and `node`
     * go: `source.onended = () => node.disconnect()`.
     */
    freeNodeOnEnd(source: int, node: int) {
        this.call(DO_FREE_ON_END, source, node, 0, 0.0, 0.0, 0.0);
    }

    /**
     * An AudioParam call: op 0 the value setter (time: currentTime), 1 setValueAtTime, 2
     * linearRampToValueAtTime, 3 setTargetAtTime (tau) or 4 cancelScheduledValues (time).
     */
    setParam(node: int, param: int, op: int, value: number, time: number, tau: number) {
        this.call(DO_PARAM, node, op, param, value, time, tau);
    }

    /** An AudioBuffer: `channels` (1 or 2) of `length` frames at `rate`; fill it before giving it to a node. */
    createBuffer(channels: int, length: int, rate: number): int {
        const buffer = this.nextBuffer;
        this.nextBuffer++;
        this.call(DO_BUFFER, 0, length, channels, rate, 0.0, 0.0);
        return buffer;
    }

    private send(what: int, node: int, other: int, index: int, samples: f32[]) {
        const load = new AudioLoad();
        load.copy(samples);
        this.link.value.calls.push(new AudioCall(what, node, other, index, 0.0, 0.0, 0.0, load));
    }

    /** A channel's frames. */
    setBufferData(buffer: int, channel: int, data: f32[]) {
        this.send(DO_BUFFER_DATA, 0, buffer, channel, data);
    }

    /** A buffer source's buffer. */
    setNodeBuffer(node: int, buffer: int) {
        this.call(DO_SET_BUFFER, node, buffer, 0, 0.0, 0.0, 0.0);
    }

    /**
     * A convolver's impulse response, one or two channels at the context's rate, used as it is (normalize
     * false). (It is partitioned and transformed here: a long one would hold up a quantum.)
     */
    setImpulse(node: int, channels: f32[][]) {
        const load = new AudioLoad();
        load.transform(channels);
        this.link.value.calls.push(new AudioCall(DO_SET_CONVOLVER, node, 0, 0, 0.0, 0.0, 0.0, load));
    }

    /** A biquad filter's type, if it changes after creation. */
    setBiquadType(node: int, type: int) {
        this.call(DO_SET_TYPE, node, type, 0, 0.0, 0.0, 0.0);
    }

    setLoop(node: int, loop: boolean) {
        this.call(DO_SET_LOOP, node, loop ? 1 : 0, 0, 0.0, 0.0, 0.0);
    }

    /** A wave shaper's curve (no oversampling). */
    setCurve(node: int, curve: f32[]) {
        this.send(DO_SET_CURVE, node, 0, 0, curve);
    }

    /** An oscillator's periodic wave: sine terms only (createPeriodicWave(zeros, imag)), normalized. */
    setPeriodicWave(node: int, imag: f32[]) {
        this.send(DO_SET_WAVE, node, 0, 0, imag);
    }

    /** start(when, offset) of a source (offset: a buffer source's, in seconds). */
    startSource(node: int, when: number, offset: number) {
        this.call(DO_START, node, 0, 0, when, offset, 0.0);
    }

    stopSource(node: int, when: number) {
        this.call(DO_STOP, node, 0, 0, when, 0.0, 0.0);
    }
}
