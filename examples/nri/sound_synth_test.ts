// core/sound_synth.ts's sounds without a window, graphics or a sound card, for a test: each one's loudness, tenth of a second by
// tenth, against what it should be, then (-realtime) the mixing thread played on no output but at its pace.
import { Nri } from "../../core/nri";
import { SoundMixer, SoundPlayer } from "../../core/sound_synth";

const STRETCH = 4800;
const STRETCHES = 16;
// The loudness of splash, fizz, crackle and boom, STRETCHES each: from the C++ sounds these were ported from.
const LEVELS: number[] = [
    0.277697, 0.080924, 0.0229189, 0.007139, 0.0023096, 2.71717e-05, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.130266, 0.0878749, 0.0587046, 0.0401805, 0.0265073, 0.0179197, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0294133, 0.0212838, 0.00983399, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.352735, 0.289862, 0.220905, 0.158738, 0.121552, 0.0938065, 0.0658131, 0.0486767,
    0.0390938, 0.0265792, 0.0195189, 0.0154916, 0.0118471, 0.00816967, 0.00635913, 0.0
];

function loudness(samples: f32[]): number {
    let sum = 0.0;
    for (let i = 0; i < samples.length; i++) {
        sum += <number>samples[i] * samples[i];
    }
    return Math.sqrt(sum / samples.length);
}

function checkSounds(): boolean {
    let passed = true;
    const samples: f32[] = [];
    for (let i = 0; i < STRETCH; i++) {
        samples.push(0.0);
    }
    for (let sound = 0; sound < 4; sound++) {
        const mixer = new SoundMixer();
        mixer.start(sound, 0.8, 1.1);
        for (let k = 0; k < STRETCHES; k++) {
            mixer.mix(samples);
            const level = loudness(samples);
            const expected = LEVELS[sound * STRETCHES + k];
            if (Math.abs(level - expected) > 0.001 * expected + 1e-7) {
                console.log(`Sound ${sound}, stretch ${k}: ${level}, should be ${expected}`);
                passed = false;
            }
        }
    }
    return passed;
}

// Four seconds of sounds, more at once than there are voices at times.
function playInRealTime(): boolean {
    const player = SoundPlayer.create(true);
    if (!player) {
        console.log("No output");
        return false;
    }
    for (let i = 0; i < 40; i++) {
        for (let k = 0; k < (i % 10 == 9 ? 40 : 2); k++) {
            player.playSound((i + k) % 4, 0.5, 0.8 + 0.01 * k);
        }
        Nri.sleep(100);
    }
    const missed = player.getMissedFrames();
    player.destroy();
    console.log(`Played, ${missed} frames late`);
    // (a busy machine may hold the thread up: a tenth of the sound)
    return missed < 19200.0;
}

function main(argc: int, argv: Ref<string>): int {
    let realtime = false;
    for (let i = 1; i < argc; i++) {
        realtime = realtime || Nri.getArg(argc, argv, i) == "-realtime";
    }
    const passed = realtime ? playInRealTime() : checkSounds();
    console.log(passed ? "Test PASSED" : "Test FAILED");
    return passed ? 0 : 1;
}
