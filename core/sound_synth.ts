// A few sounds synthesized from noise and a sine (no audio files), for the NRI examples: a splash, a fizz, a crackle and a boom,
// mixed on a thread of their own and played on the default output (core/audio_output.cpp, in nri_interop).
//
// Imported with `import { SoundPlayer } from "../core/sound_synth";` (add_tslang_nri_example adds it to the app's sources):
// SoundPlayer.create(false), then playSound() from the app's thread and destroy() at the end. SoundMixer alone mixes them into
// an array, for a test.

/// <reference path="nri/nri_interop.d.ts" />
import { AudioOutput } from "./audio_output";
import { Nri } from "./nri";

@nodrops declare function expf(x: f32): f32;
@nodrops declare function sinf(x: f32): f32;
@nodrops declare function tanhf(x: f32): f32;

// The sounds, and how long each lasts (seconds).
export const SOUND_SPLASH: int = 0;
export const SOUND_FIZZ: int = 1;
export const SOUND_CRACKLE: int = 2;
export const SOUND_BOOM: int = 3;
const SOUND_LENGTHS: f32[] = [0.5, 0.6, 0.25, 1.5];

const SAMPLE_RATE: int = 48000;
const MAX_VOICES: int = 24;
// The frames mixed at a time (5 ms). The output's queue is kept full (43 ms), which is what a sound waits behind.
const BLOCK: int = 240;

const ZERO = <f32>0.0;
const ONE = <f32>1.0;

// A sound asked for, on its way to the mixing thread.
@final
class SoundStart {
    constructor(public readonly sound: int, public readonly volume: f32, public readonly pitch: f32) {
    }
}

@final
class SoundVoice {
    // (-1: free)
    sound: int = -1;
    private time: f32 = 0.0;
    private volume: f32 = 0.0;
    private pitch: f32 = 1.0;
    private phase: f32 = 0.0;
    // One-pole filters' states (and the crackle's click).
    private low: f32 = 0.0;
    private click: f32 = 0.0;
    private seed: u32 = 1;

    start(sound: int, volume: f32, pitch: f32, seed: u32) {
        this.sound = sound;
        this.time = ZERO;
        this.volume = volume;
        this.pitch = pitch;
        this.phase = ZERO;
        this.low = ZERO;
        this.click = ZERO;
        this.seed = seed;
    }

    // White noise, -1 .. 1.
    private noise(): f32 {
        this.seed = this.seed * <u32>1664525 + <u32>1013904223;
        return <f32>(this.seed >>> 8) * <f32>(2.0 / 16777216.0) - ONE;
    }

    // Noise low-passed, its cutoff falling as it fades: a splash.
    private splash(t: f32): f32 {
        const cutoff = (<f32>0.04 + <f32>0.3 * expf(-t * <f32>8.0)) * this.pitch;
        this.low += (cutoff < ONE ? cutoff : ONE) * (this.noise() - this.low);
        return <f32>2.5 * this.low * expf(-t * <f32>10.0) * (ONE - expf(-t * <f32>400.0));
    }

    // Noise high-passed, flickering: acid eating, water on lava.
    private fizz(t: f32): f32 {
        const n = this.noise();
        this.low += <f32>0.3 * (n - this.low);
        return <f32>0.7 * (n - this.low) * expf(-t * <f32>4.0) * (<f32>0.6 + <f32>0.4 * this.noise());
    }

    // Sharp clicks now and then: fire.
    private crackle(t: f32): f32 {
        if (this.noise() > <f32>0.996) {
            this.click = ONE;
        }
        this.click *= <f32>0.92;
        return this.click * this.noise() * expf(-t * <f32>6.0);
    }

    // A low thump falling in pitch, under rumbling noise: gunpowder.
    private boom(t: f32, dt: f32): f32 {
        const frequency = <f32>45.0 * this.pitch * (ONE + <f32>2.0 * expf(-t * <f32>10.0));
        this.phase += frequency * dt;
        this.phase -= <f32>Math.floor(this.phase);
        this.low += <f32>0.02 * (this.noise() - this.low);
        return (<f32>0.8 * sinf(<f32>6.2831853 * this.phase) + <f32>3.0 * this.low) * expf(-t * <f32>3.0) * (ONE - expf(-t * <f32>200.0));
    }

    // Its next samples added to sums (dt: a sample's time); it's free once its sound is over.
    addTo(sums: f32[], count: int, dt: f32) {
        const sound = this.sound;
        const length = SOUND_LENGTHS[sound];
        for (let i = 0; i < count; i++) {
            const t = this.time;
            const sample = sound == SOUND_SPLASH ? this.splash(t) : sound == SOUND_FIZZ ? this.fizz(t)
                : sound == SOUND_CRACKLE ? this.crackle(t) : this.boom(t, dt);
            sums[i] += sample * this.volume;
            this.time += dt;
            if (this.time >= length) {
                this.sound = -1;
                return;
            }
        }
    }
}

// The voices, and their mix.
@final
export class SoundMixer {
    private voices: SoundVoice[] = [];
    // (each sound's noise its own)
    private seeds: u32 = 0;

    constructor() {
        for (let i = 0; i < MAX_VOICES; i++) {
            this.voices.push(new SoundVoice());
        }
    }

    // Starts a sound at volume (0 .. 1) and pitch (1 its own); dropped when every voice plays.
    start(sound: int, volume: f32, pitch: f32) {
        this.seeds += <u32>1;
        for (let i = 0; i < MAX_VOICES; i++) {
            if (this.voices[i].sound < 0) {
                this.voices[i].start(sound, volume, pitch, <u32>0x9E3779B9 * this.seeds + <u32>1);
                return;
            }
        }
    }

    stopAll() {
        for (let i = 0; i < MAX_VOICES; i++) {
            this.voices[i].sound = -1;
        }
    }

    // The next samples: samples' length of them.
    mix(samples: f32[]) {
        const count = samples.length;
        const dt = <f32>(ONE / <f32>SAMPLE_RATE);
        for (let i = 0; i < count; i++) {
            samples[i] = ZERO;
        }
        for (let v = 0; v < MAX_VOICES; v++) {
            if (this.voices[v].sound >= 0) {
                this.voices[v].addTo(samples, count, dt);
            }
        }
        // (soft-clipped: many voices at once stay in range)
        for (let i = 0; i < count; i++) {
            samples[i] = tanhf(samples[i]);
        }
    }
}

// What the app's thread and the mixing one share.
@final
class SoundLink {
    readonly starts = new MessageQueue<SoundStart>();
    // [0] 1 once the mixing is to stop
    readonly state = new Int32Array(1);
}

// The mixing thread: keeps the output's queue filled. While the app is in the background (an Android activity stopped) the output
// is stopped, and what was playing dropped.
function mixAhead(link: Shared<SoundLink>, output: AudioOutput): int {
    output.raiseThreadPriority();
    const mixer = new SoundMixer();
    const samples: f32[] = [];
    const frames: f32[] = [];
    for (let i = 0; i < BLOCK; i++) {
        samples.push(ZERO);
        frames.push(ZERO);
        frames.push(ZERO);
    }
    let stopped = false;
    while (Atomics.load(link.value.state, 0) == 0) {
        const background = Nri.isInBackground() != 0;
        if (background != stopped) {
            stopped = background;
            mixer.stopAll();
            output.stop(stopped ? 1 : 0);
        }
        if (stopped) {
            sleep(50);
            continue;
        }
        if (output.getSpace() < BLOCK) {
            sleep(1);
            continue;
        }
        while (true) {
            const start = link.value.starts.take(0);
            if (start == undefined) {
                break;
            }
            mixer.start(start.sound, start.volume, start.pitch);
        }
        mixer.mix(samples);
        for (let i = 0; i < BLOCK; i++) {
            frames[i * 2] = samples[i];
            frames[i * 2 + 1] = samples[i];
        }
        output.write(Ref(frames[0]), BLOCK);
    }
    return 0;
}

function startMixing(link: Shared<SoundLink>, output: AudioOutput): ThreadHandle<int> {
    return Thread.spawn((): int => mixAhead(link, output));
}

@final
export class SoundPlayer {
    private link = new Shared(new SoundLink());
    private thread: ThreadHandle<int> | null = null;

    constructor(private output: AudioOutput) {
        this.thread = startMixing(this.link, output);
    }

    // On the default output, or (silent) on none, which takes the sound at the same pace: null if none opens.
    static create(silent: boolean): SoundPlayer | null {
        const output = AudioOutput.open(SAMPLE_RATE, silent ? 1 : 0);
        return output.isNull() ? null : new SoundPlayer(output);
    }

    // Starts a sound (SOUND_SPLASH ...) at volume (0 .. 1) and pitch (1 its own).
    playSound(sound: int, volume: number, pitch: number) {
        if (sound >= SOUND_SPLASH && sound <= SOUND_BOOM) {
            this.link.value.starts.push(new SoundStart(sound, <f32>Math.min(Math.max(volume, 0.0), 1.0), <f32>Math.max(pitch, 0.1)));
        }
    }

    // The frames the output played silent because the mixing was behind.
    getMissedFrames(): number {
        return this.output.getMissedFrames();
    }

    destroy() {
        const thread = this.thread;
        if (thread != null) {
            Atomics.store(this.link.value.state, 0, 1);
            thread.join();
            this.thread = null;
            this.output.close();
        }
    }
}
