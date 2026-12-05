/// <reference path="../donut_handles.d.ts" />
// Web Audio, the part the Golden Line's soundtrack uses (examples/golden_line/web_audio.cpp; the golden_line example
// links it). Nodes, buffers and the destination (node 0) are numbered; a node's parameters too, in
// the order of its kind's (GainNode: gain; BiquadFilterNode: frequency, Q, detune; StereoPannerNode:
// pan; DelayNode: delayTime; DynamicsCompressorNode: threshold, knee, ratio, attack, release;
// AudioBufferSourceNode: playbackRate, detune; OscillatorNode: frequency, detune; ConstantSourceNode:
// offset). Calls are queued and taken at the start of the next 128-frame quantum.

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class WebAudioHandle { private readonly __webAudio: index; }

// A context at sampleRate: realtime (non-zero: a playback device on the default output; null if none
// opens) or offline (Donut_RenderWebAudioUntil renders it, keeping what reaches the destination for
// Donut_WriteWebAudioWav while recording).
@nodrops declare function Donut_CreateWebAudio(realtime: int, sampleRate: number): WebAudioHandle | null;
@nodrops declare function Donut_DestroyWebAudio(webAudio: WebAudioHandle): void;
// currentTime: the seconds rendered so far.
@nodrops declare function Donut_GetWebAudioTime(webAudio: WebAudioHandle): number;
@nodrops declare function Donut_GetWebAudioSampleRate(webAudio: WebAudioHandle): number;
// A realtime context stops rendering (time stands still, the device plays silence) while suspended.
@nodrops declare function Donut_SuspendWebAudio(webAudio: WebAudioHandle, suspended: int): void;
// A node of the kind (1 gain, 2 biquad filter, 3 stereo panner, 4 delay, 5 dynamics compressor, 6 wave
// shaper, 7 convolver, 8 buffer source, 9 oscillator, 10 constant source); `a` its construction option
// (a biquad filter's type: 0 lowpass, 1 highpass, 2 bandpass; a delay's maximum delay). Its number.
@nodrops declare function Donut_CreateWebAudioNode(webAudio: WebAudioHandle, kind: int, a: number): int;
// Connects a node's output to another's input (param -1) or to one of its parameters.
@nodrops declare function Donut_ConnectWebAudio(webAudio: WebAudioHandle, from: int, to: int, param: int): void;
// Disconnects that connection, or (to -1) every connection from the node's output.
@nodrops declare function Donut_DisconnectWebAudio(webAudio: WebAudioHandle, from: int, to: int, param: int): void;
// Disconnects the node from everything and lets it go.
@nodrops declare function Donut_FreeWebAudioNode(webAudio: WebAudioHandle, node: int): void;
// When the source ends (its stop time, or the end of a buffer that doesn't loop) the source and `node`
// go: `source.onended = () => node.disconnect()`.
@nodrops declare function Donut_FreeWebAudioNodeOnEnd(webAudio: WebAudioHandle, source: int, node: int): void;
// An AudioParam call: op 0 the value setter (time: currentTime), 1 setValueAtTime, 2
// linearRampToValueAtTime, 3 setTargetAtTime (tau) or 4 cancelScheduledValues (time).
@nodrops declare function Donut_SetWebAudioParam(webAudio: WebAudioHandle, node: int, param: int, op: int, value: number, time: number, tau: number): void;
// An AudioBuffer: `channels` (1 or 2) of `length` frames at `rate`; fill it before giving it to a node.
@nodrops declare function Donut_CreateWebAudioBuffer(webAudio: WebAudioHandle, channels: int, length: int, rate: number): int;
// A channel's `length` frames.
@nodrops declare function Donut_SetWebAudioBufferData(webAudio: WebAudioHandle, buffer: int, channel: int, data: Ref<f32>): void;
// A buffer source's buffer, or a convolver's impulse response (used as it is: normalize false).
@nodrops declare function Donut_SetWebAudioNodeBuffer(webAudio: WebAudioHandle, node: int, buffer: int): void;
// A biquad filter's type, if it changes after creation.
@nodrops declare function Donut_SetWebAudioBiquadType(webAudio: WebAudioHandle, node: int, type: int): void;
@nodrops declare function Donut_SetWebAudioLoop(webAudio: WebAudioHandle, node: int, loop: int): void;
// A wave shaper's curve (no oversampling).
@nodrops declare function Donut_SetWebAudioCurve(webAudio: WebAudioHandle, node: int, curve: Ref<f32>, length: int): void;
// An oscillator's periodic wave: sine terms only (createPeriodicWave(zeros, imag)), normalized.
@nodrops declare function Donut_SetWebAudioPeriodicWave(webAudio: WebAudioHandle, node: int, imag: Ref<f32>, length: int): void;
// start(when, offset) of a source (offset: a buffer source's, in seconds).
@nodrops declare function Donut_StartWebAudioSource(webAudio: WebAudioHandle, node: int, when: number, offset: number): void;
@nodrops declare function Donut_StopWebAudioSource(webAudio: WebAudioHandle, node: int, when: number): void;
// An offline context renders quanta until its time reaches `time` (rounded up to a quantum).
@nodrops declare function Donut_RenderWebAudioUntil(webAudio: WebAudioHandle, time: number): void;
// An offline context keeps (non-zero) or stops keeping what reaches the destination.
@nodrops declare function Donut_RecordWebAudio(webAudio: WebAudioHandle, on: int): void;
// What was kept, from `from` seconds on, as a 32-bit float stereo WAV file; non-zero if written.
@nodrops declare function Donut_WriteWebAudioWav(webAudio: WebAudioHandle, path: string, from: number): int;
