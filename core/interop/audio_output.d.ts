/// <reference path="../donut_handles.d.ts" />
// The sound's way out: a playback device and the queue it plays from (core/audio_output.cpp, on miniaudio),
// for the sound examples/golden_line/web_audio.ts and core/sound_synth.ts make. nri_interop has it for the NRI
// examples; golden_line links it.

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class AudioOutputHandle { private readonly __audioOutput: index; }

// Two channels at sampleRate on the default output (silent non-zero: on none, at the same pace); null if
// none opens.
@nodrops declare function Donut_OpenAudioOutput(sampleRate: number, silent: int): AudioOutputHandle | null;
// Stops it (nothing may write to it any more).
@nodrops declare function Donut_CloseAudioOutput(audioOutput: AudioOutputHandle): void;
// The frames to write now to keep it as far ahead as it should be; 0 while suspended.
@nodrops declare function Donut_GetAudioOutputSpace(audioOutput: AudioOutputHandle): int;
// Queues frames, left and right in turn.
@nodrops declare function Donut_WriteAudioOutput(audioOutput: AudioOutputHandle, frames: Ref<f32>, count: int): void;
// Plays silence (non-zero), what is queued kept, or goes on.
@nodrops declare function Donut_SuspendAudioOutput(audioOutput: AudioOutputHandle, suspended: int): void;
// Stops the device (non-zero: an app in the background, which should cost nothing), what is queued kept, or
// starts it again: non-zero if it did.
@nodrops declare function Donut_StopAudioOutput(audioOutput: AudioOutputHandle, stopped: int): int;
// The frames played silent since the first was written because nothing was queued.
@nodrops declare function Donut_GetAudioOutputMissedFrames(audioOutput: AudioOutputHandle): number;
// The calling thread makes the sound: Android's and Linux's priority for it (ignored where not allowed).
@nodrops declare function Donut_RaiseAudioOutputThreadPriority(audioOutput: AudioOutputHandle): void;
