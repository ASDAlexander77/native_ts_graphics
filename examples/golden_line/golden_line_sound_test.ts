// The Golden Line's sound without the picture or a sound card, for its tests: a ride scripted through
// the soundtrack's scenes (the train passing the camera, the cab side in a tunnel, the window seat, a
// town at dusk, a mute) rendered offline, or every node of Web Audio wired by hand.
//   -wav <path>      writes the sound, 32-bit float samples
//   -test            compares its loudness, stretch by stretch, with what it should be
//   -nodes           the nodes wired by hand, instead of the ride
//   -seconds <n>     the ride's first n seconds
//   -realtime        plays the ride, on no output but at its pace, while the main thread keeps making garbage:
//                    how often was the sound late?
import { World } from "./golden_line_world";
import { SoundBankBuilder, SB_IMPULSE_RATE } from "./golden_line_soundbank";
import { SnDesk, SnConsist, SoundEngine, SoundFrame } from "./golden_line_sound";
import { WebAudio } from "./web_audio";
import { Nri } from "../../core/nri";

const FRAME = 1.0 / 60.0;

// -test's stretches (frames) and their loudness, from the C++ renderer this one was ported from, which it matches to
// the sample
const RIDE_STRETCH = 48000;
const RIDE_LEVELS: number[] = [
    0.024166, 0.064496, 0.038628, 0.10826, 0.092015, 0.12247, 0.11671, 0.096082, 0.11988, 0.096387, 0.11734,
    0.095460, 0.11586, 0.086077, 0.10510, 0.062284, 0.093855, 0.037597, 0.071566, 0.16073, 0.073992, 0.17756,
    0.078037, 0.17480, 0.080735, 0.17395, 0.081816, 0.17010, 0.085812, 0.17477, 0.083942, 0.17228, 0.097239,
    0.10474, 0.088774, 0.091692, 0.096243, 0.098265, 0.099507, 0.10140, 0.099821, 0.10259, 0.10215, 0.10408,
    0.097996, 0.10125, 0.082788, 0.043300, 0.076184, 0.035589, 0.076076, 0.035330, 0.083485, 0.037295, 0.081505,
    0.035860, 0.099550, 0.042496, 0.10377, 0.042960, 0.017809, 0.0076661, 0.0, 0.0
];
const NODES_STRETCH = 9600;
const NODES_LEVELS: number[] = [
    0.031419, 0.0028342, 0.16362, 0.16833, 0.19604, 0.21573, 0.21780, 0.21501, 0.20935, 0.23300, 0.23217,
    0.33854, 0.19308, 0.23150, 0.19384, 0.21357, 0.14899, 0.16799, 0.057449, 0.086064, 0.052290, 0.074251,
    0.0091655, 0.0092821, 0.00017740, 0.00025184, 0.000035958, 0.000046927, 0.0000072531, 0.0000076442,
    0.0000012625, 0.0000015545
];

/** Samples, left and right in turn, as a 32-bit float WAV file. */
function writeWav(path: string, samples: f32[], rate: number): void {
    const bytes: number = samples.length * 4.0;
    const file = new Uint8Array(44 + samples.length * 4);
    const text = (at: int, name: string) => {
        for (let i = 0; i < name.length; i++) {
            file[at + i] = name.charCodeAt(i);
        }
    };
    const integer = (at: int, size: int, value: number) => {
        let rest = value;
        for (let i = 0; i < size; i++) {
            file[at + i] = rest % 256.0;
            rest = Math.floor(rest / 256.0);
        }
    };
    text(0, "RIFF");
    integer(4, 4, 36.0 + bytes);
    text(8, "WAVEfmt ");
    integer(16, 4, 16.0);
    integer(20, 2, 3.0);            // float samples
    integer(22, 2, 2.0);
    integer(24, 4, rate);
    integer(28, 4, rate * 8.0);
    integer(32, 2, 8.0);
    integer(34, 2, 32.0);
    text(36, "data");
    integer(40, 4, bytes);
    const four = new DataView(new ArrayBuffer(4));
    for (let i = 0; i < samples.length; i++) {
        four.setFloat32(0, samples[i], true);
        for (let b = 0; b < 4; b++) {
            file[44 + i * 4 + b] = four.getUint8(b);
        }
    }
    fs.writeFileSync(path, file);
}

/** Each stretch's loudness (RMS), left and right in turn. */
function loudness(samples: f32[], stretch: int): number[] {
    const levels: number[] = [];
    for (let from = 0; from + stretch * 2 <= samples.length; from += stretch * 2) {
        for (let side = 0; side < 2; side++) {
            let sum = 0.0;
            for (let i = 0; i < stretch; i++) {
                const x: number = samples[from + i * 2 + side];
                sum += x * x;
            }
            levels.push(Math.sqrt(sum / stretch));
        }
    }
    return levels;
}

/** Whether the loudness is as expected: within a hundredth of it (another C library's sine differs in its last bit). */
function check(levels: number[], expected: number[]): boolean {
    let wrong = levels.length != expected.length ? 1 : 0;
    for (let i = 0; i < levels.length && i < expected.length; i++) {
        if (!(Math.abs(levels[i] - expected[i]) <= 0.01 * expected[i] + 1e-6)) {
            console.log(`stretch ${i >> 1} ${(i & 1) == 0 ? "left" : "right"}: ${levels[i]}, not ${expected[i]}`);
            wrong++;
        }
    }
    console.log(`${levels.length} levels, ${wrong} wrong`);
    return wrong == 0;
}

/** The offline sound's end: written, checked. */
function finish(audio: WebAudio, wav: string, test: boolean, stretch: int, expected: number[]): boolean {
    console.log(`${audio.getTime()} s of sound`);
    if (wav != "") {
        writeWav(wav, audio.recording, audio.sampleRate);
    }
    return !test || check(loudness(audio.recording, stretch), expected);
}

/** A stretch of the ride: how long, where the train's front is at its start (z), its speed, and the camera. */
class Scene {
    constructor(public seconds: number, public z: number, public speed: number, public hour: number,
        // the vehicle the camera rides with (-1: it stands beside the line) and its place in the vehicle's frame
        public vehicle: int, public x: number, public y: number, public ahead: number,
        public interior: boolean, public tunnel: number) {}
}

/** Short-lived objects, some megabytes a second of them, as a frame of the game leaves behind. */
function litter(): void {
    let kept: number[][] = [];
    for (let i = 0; i < 2000; i++) {
        kept.push([i, i + 1.0, i + 2.0]);
    }
    if (kept.length != 2000) {
        console.log("litter lost");
    }
}

function ride(seconds: number, wav: string, test: boolean, realtime: boolean): boolean {
    const world = new World(1);
    const builder = new SoundBankBuilder();
    while (!builder.done) {
        builder.step();
    }
    const desk = new Shared(new SnDesk());
    desk.value.audio = new WebAudio(SB_IMPULSE_RATE);
    const engine = new SoundEngine(desk, builder.bank, false);
    engine.setLevel(1.0, 0.4);

    const scenes: Scene[] = [
        new Scene(9.0, 1090.0, 24.0, 0.3, -1, 9.0, 2.0, 60.0, false, 0.0),
        new Scene(7.0, 2905.0, 26.0, 0.3, 0, 3.5, 3.0, 2.0, false, 0.8),
        new Scene(7.0, 3300.0, 21.0, 0.5, 3, 1.0, 2.2, 0.0, true, 0.0),
        new Scene(9.0, 4990.0, 14.0, 0.85, 2, -14.0, 5.0, 10.0, false, 0.0)
    ];
    const shots = ["trackside", "cab", "seat", "chase"];
    const consist = new SnConsist();
    const frame = new SoundFrame();
    const player = desk.value.audio;
    if (realtime && (player == null || !player.play(true))) {
        console.log("no silent output");
        return false;
    }
    const began = performance.now();
    let time = 0.0;
    for (let k = 0; k < scenes.length && time < seconds; k++) {
        const scene = scenes[k];
        const start = time;
        const standZ = scene.z + scene.ahead;
        if (k > 0) {
            engine.jump();
            engine.cut(shots[k]);
        }
        let sFront = world.track.sOfZ(scene.z);
        while (time < start + scene.seconds && time < seconds) {
            time += FRAME;
            const speed = scene.speed + 1.5 * Math.sin(time * 0.7);
            sFront += speed * FRAME;
            consist.update(world, sFront, time, speed);
            frame.dt = FRAME;
            frame.time = time;
            frame.sFront = sFront;
            frame.speed = speed;
            frame.interior = scene.interior;
            frame.tunnelFactor = scene.tunnel;
            frame.t = scene.hour;
            if (scene.vehicle < 0) {
                frame.x = world.track.X(standZ) + scene.x;
                frame.y = world.track.Y(standZ) + scene.y;
                frame.z = standZ;
                frame.rx = 0.0;
                frame.rz = -1.0;
                frame.fx = -1.0;
                frame.fz = 0.0;
            } else {
                const at = consist.localToWorld(scene.vehicle, scene.x, scene.y, scene.ahead);
                const v = consist.vehicles[scene.vehicle];
                frame.x = at[0];
                frame.y = at[1];
                frame.z = at[2];
                frame.fx = v.fx;
                frame.fy = v.fy;
                frame.fz = v.fz;
                frame.rx = -v.fz;
                frame.rz = v.fx;
            }
            engine.update(world, frame);
            if (time >= start + 5.0 && time < start + 5.0 + FRAME) {
                engine.sound(k % 3, 0.1);
            }
            if (k == 3 && time >= start + 7.0 && time < start + 7.0 + FRAME) {
                engine.setLevel(0.0, 0.035);
            }
            const audio = desk.value.audio;
            if (audio != null) {
                if (realtime) {
                    litter();
                    while ((performance.now() - began) / 1000.0 < time) {
                        sleep(1);
                    }
                } else {
                    audio.record = true;
                    audio.renderUntil(time);
                }
            }
        }
    }
    const audio = desk.value.audio;
    if (audio == null) {
        return false;
    }
    if (realtime) {
        const heard = audio.getTime();
        const missed = audio.getMissedFrames() / audio.sampleRate;
        console.log(`${time} s played: ${heard} s of sound rendered, ${missed * 1000.0} ms missed`);
        audio.destroy();
        // (a busy machine may be late now and then, but the sound goes on)
        return heard > time * 0.8 && missed < time * 0.2;
    }
    return finish(audio, wav, test, RIDE_STRETCH, RIDE_LEVELS);
}

/** Every kind of node and automation, wired by hand: what the ride leaves out too. */
function nodes(wav: string, test: boolean): boolean {
    const audio = new WebAudio(SB_IMPULSE_RATE);
    audio.record = true;
    const out = audio.createNode(1, 0.0);
    audio.setParam(out, 0, 0, 0.25, 0.0, 0.0);
    audio.connect(out, 0, -1);

    // a plain oscillator started between two frames, gliding, through each filter in turn, panned across
    const osc = audio.createNode(9, 0.0);
    audio.setParam(osc, 0, 0, 220.0, 0.0, 0.0);
    audio.setParam(osc, 0, 2, 880.0, 0.7, 0.0);
    audio.setParam(osc, 0, 3, 110.0, 0.9, 0.2);
    const filter = audio.createNode(2, 2.0);
    audio.setParam(filter, 1, 0, 4.0, 0.0, 0.0);
    audio.setParam(filter, 2, 1, 300.0, 0.4, 0.0);
    const pan = audio.createNode(3, 0.0);
    audio.setParam(pan, 0, 1, -1.0, 0.1, 0.0);
    audio.setParam(pan, 0, 2, 1.0, 1.1, 0.0);
    audio.connect(osc, filter, -1);
    audio.connect(filter, pan, -1);
    audio.connect(pan, out, -1);
    audio.startSource(osc, 0.10001, 0.0);
    audio.stopSource(osc, 1.9);
    audio.freeNodeOnEnd(osc, filter);
    audio.freeNodeOnEnd(osc, pan);

    // a periodic wave whose pitch a constant source and a slow oscillator bend
    const imag: f32[] = [0.0, 1.0, 0.5, 0.0, 0.25, 0.0, 0.0, 0.125];
    const wave = audio.createNode(9, 0.0);
    audio.setPeriodicWave(wave, imag);
    audio.setParam(wave, 0, 0, 330.0, 0.0, 0.0);
    const bend = audio.createNode(10, 0.0);
    audio.setParam(bend, 0, 1, 20.0, 0.2, 0.0);
    audio.setParam(bend, 0, 3, -40.0, 0.5, 0.1);
    audio.setParam(bend, 0, 3, 60.0, 0.9, 0.05);
    const wobble = audio.createNode(9, 0.0);
    audio.setParam(wobble, 0, 0, 6.0, 0.0, 0.0);
    const depth = audio.createNode(1, 0.0);
    audio.setParam(depth, 0, 0, 35.0, 0.0, 0.0);
    audio.connect(bend, wave, 0);
    audio.connect(wobble, depth, -1);
    audio.connect(depth, wave, 1);
    audio.startSource(bend, 0.0, 0.0);
    audio.startSource(wobble, 0.0, 0.0);
    audio.startSource(wave, 0.25, 0.0);

    // a stereo buffer looped at a changing rate, one played once, both through a shaper and a compressor
    const left: f32[] = [];
    const right: f32[] = [];
    let seed = 12345;
    for (let i = 0; i < 9001; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        left.push(<f32>(((seed >> 8) & 0xffff) / 32768.0 - 1.0));
        right.push(<f32>Math.sin(i * 0.05));
    }
    const buffer = audio.createBuffer(2, left.length, 32000.0);
    audio.setBufferData(buffer, 0, left);
    audio.setBufferData(buffer, 1, right);
    const loop = audio.createNode(8, 0.0);
    audio.setNodeBuffer(loop, buffer);
    audio.setLoop(loop, true);
    audio.setParam(loop, 0, 1, 0.8, 0.0, 0.0);
    audio.setParam(loop, 0, 3, 1.7, 0.6, 0.3);
    audio.setParam(loop, 0, 3, 0.5, 1.2, 0.2);
    audio.setParam(loop, 1, 2, 700.0, 1.5, 0.0);
    const once = audio.createNode(8, 0.0);
    audio.setNodeBuffer(once, buffer);
    audio.setParam(once, 0, 0, 1.3, 0.0, 0.0);
    const shaper = audio.createNode(6, 0.0);
    const curve: f32[] = [-0.6, -0.5, -0.2, 0.0, 0.2, 0.5, 0.6];
    audio.setCurve(shaper, curve);
    const press = audio.createNode(5, 0.0);
    audio.connect(loop, shaper, -1);
    audio.connect(once, shaper, -1);
    audio.connect(shaper, press, -1);
    audio.connect(press, out, -1);
    audio.startSource(loop, 0.3003, 0.05);
    audio.startSource(once, 1.0001, 0.1);
    audio.freeNodeOnEnd(once, once);

    // a cycle through two delays, one of them moving, and a short and a long response
    const send = audio.createNode(1, 0.0);
    const a = audio.createNode(4, 0.5);
    const b = audio.createNode(4, 0.5);
    audio.setParam(a, 0, 0, 0.13, 0.0, 0.0);
    audio.setParam(b, 0, 1, 0.2, 0.0, 0.0);
    audio.setParam(b, 0, 2, 0.05, 1.8, 0.0);
    const back = audio.createNode(1, 0.0);
    audio.setParam(back, 0, 0, 0.6, 0.0, 0.0);
    const high = audio.createNode(2, 1.0);
    audio.setParam(high, 0, 0, 500.0, 0.0, 0.0);
    audio.connect(wave, send, -1);
    audio.connect(send, out, -1);
    audio.connect(send, a, -1);
    audio.connect(a, high, -1);
    audio.connect(high, b, -1);
    audio.connect(b, back, -1);
    audio.connect(back, a, -1);
    audio.connect(back, out, -1);
    const shortHall = audio.createNode(7, 0.0);
    const longHall = audio.createNode(7, 0.0);
    const mono: f32[] = [];
    for (let i = 0; i < 700; i++) {
        mono.push(<f32>(left[i] * Math.exp(-i / 200.0) * 0.2));
    }
    audio.setImpulse(shortHall, [mono]);
    for (let i = 0; i < left.length; i++) {
        left[i] = <f32>(left[i] * Math.exp(-i / 2500.0) * 0.05);
        right[i] = <f32>(left[i] * (i % 3 - 1.0));
    }
    audio.setImpulse(longHall, [left, right]);
    audio.connect(once, shortHall, -1);
    audio.connect(back, longHall, -1);
    audio.connect(shortHall, out, -1);
    audio.connect(longHall, out, -1);

    // changes on the way: a value set and events dropped, a filter's type, a wire pulled, nodes let go
    audio.renderUntil(0.8);
    audio.setParam(back, 0, 3, 0.2, 0.85, 0.01);
    audio.setBiquadType(filter, 0);
    audio.setParam(osc, 0, 4, 0.0, 0.85, 0.0);
    audio.renderUntil(1.4);
    audio.disconnect(depth, wave, 1);
    audio.setParam(back, 0, 4, 0.0, 1.0, 0.0);
    audio.renderUntil(1.7);
    audio.disconnect(wave, -1, -1);
    audio.setParam(press, 0, 0, -40.0, 0.0, 0.0);
    audio.renderUntil(2.2);
    audio.freeNode(loop);
    audio.renderUntil(3.2);
    return finish(audio, wav, test, NODES_STRETCH, NODES_LEVELS);
}

function main(argc: int, argv: Ref<string>): int {
    let wav = "";
    let seconds = 32.0;
    let handWired = false;
    let test = false;
    let realtime = false;
    for (let i = 1; i < argc; i++) {
        const arg = Nri.getArg(argc, argv, i);
        if (arg == "-wav" && i + 1 < argc) {
            i++;
            wav = Nri.getArg(argc, argv, i);
        } else if (arg == "-seconds" && i + 1 < argc) {
            i++;
            seconds = parseFloat(Nri.getArg(argc, argv, i));
        } else if (arg == "-nodes") {
            handWired = true;
        } else if (arg == "-test") {
            test = true;
        } else if (arg == "-realtime") {
            realtime = true;
        }
    }
    const right = handWired ? nodes(wav, test) : ride(seconds, wav, test, realtime);
    if (test || realtime) {
        console.log(right ? "Test PASSED" : "Test FAILED");
    }
    return right ? 0 : 1;
}
