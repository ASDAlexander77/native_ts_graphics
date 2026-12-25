// Web Audio's DynamicsCompressorNode (web_audio.ts): Chrome's DynamicsCompressorKernel, as measured.
import { silence, larger, smaller } from "./web_audio_param";

const Q = 128;                      // QUANTUM, as this module's own: an imported constant is read from memory in every loop
const DELAY_FRAMES = 1024;
const DELAY_MASK = 1023;
const DIVISION = 32;
const HALF_PI = Math.PI / 2.0;

function linearToDb(x: number): number {
    return x > 0.0 ? 20.0 * Math.log10(x) : -1000.0;
}

function dbToLinear(x: number): number {
    return Math.pow(10.0, 0.05 * x);
}

@final
export class Compressor {
    // the curve's settings, and what is worked out from them
    private threshold = 1e9;
    private knee = 1e9;
    private ratio = 1e9;
    private linearThreshold = 0.0;
    private kneeThresholdDb = 0.0;
    private kneeThreshold = 0.0;
    private ykneeThresholdDb = 0.0;
    private slope = 1.0;
    private k = 1.0;

    private delay: f32[][] = [silence(DELAY_FRAMES), silence(DELAY_FRAMES)];
    private writeIndex = 0;
    private detectorAverage = 0.0;          // as Chrome resets it: the start fades in
    private compressorGain = 1.0;
    private maxAttackCompressionDiffDb = -1.0;

    constructor(private sampleRate: number) {}

    private kneeCurve(x: number, k: number): number {
        if (x < this.linearThreshold) {
            return x;
        }
        return this.linearThreshold + (1.0 - Math.exp(-k * (x - this.linearThreshold))) / k;
    }

    private saturate(x: number, k: number): number {
        if (x < this.kneeThreshold) {
            return this.kneeCurve(x, k);
        }
        return dbToLinear(this.ykneeThresholdDb + this.slope * (linearToDb(x) - this.kneeThresholdDb));
    }

    private slopeAt(x: number, k: number): number {
        if (x < this.linearThreshold) {
            return 1.0;
        }
        const x2 = x * 1.001;
        const xDb = linearToDb(x);
        const x2Db = linearToDb(x2);
        const yDb = linearToDb(this.kneeCurve(x, k));
        const y2Db = linearToDb(this.kneeCurve(x2, k));
        return (y2Db - yDb) / (x2Db - xDb);
    }

    private kAtSlope(desiredSlope: number): number {
        const x = dbToLinear(this.threshold + this.knee);
        let minK = 0.1;
        let maxK = 10000.0;
        let k = 5.0;
        for (let i = 0; i < 15; i++) {
            if (this.slopeAt(x, k) < desiredSlope) {
                maxK = k;
            } else {
                minK = k;
            }
            k = Math.sqrt(minK * maxK);
        }
        return k;
    }

    private updateCurve(threshold: number, knee: number, ratio: number) {
        if (threshold == this.threshold && knee == this.knee && ratio == this.ratio) {
            return;
        }
        this.threshold = threshold;
        this.knee = knee;
        this.ratio = ratio;
        this.linearThreshold = dbToLinear(threshold);
        this.slope = 1.0 / ratio;
        this.kneeThresholdDb = threshold + knee;
        this.kneeThreshold = dbToLinear(this.kneeThresholdDb);
        this.k = this.kAtSlope(1.0 / ratio);
        this.ykneeThresholdDb = linearToDb(this.kneeCurve(this.kneeThreshold, this.k));
    }

    /** A quantum of `channels` channels, with the node's five parameters (its quantum's first values). */
    process(input: f32[][], out: f32[][], channels: int, threshold: number, knee: number, ratio: number, attack: number, release: number) {
        this.updateCurve(threshold, knee, ratio);
        const rate = this.sampleRate;
        const k = this.k;
        const masterLinearGain = Math.pow(1.0 / this.saturate(1.0, k), 0.6);

        const attackFrames = larger(0.001, attack) * rate;
        const releaseFrames = rate * release;
        const satReleaseFrames = 0.0025 * rate;

        // the release curve: a polynomial through the release zones
        const y1 = releaseFrames * 0.09;
        const y2 = releaseFrames * 0.16;
        const y3 = releaseFrames * 0.42;
        const y4 = releaseFrames * 0.98;
        const kA = 0.9999999999999998 * y1 + 1.8432219684323923e-16 * y2 - 1.9373394351676423e-16 * y3 + 8.824516011816245e-18 * y4;
        const kB = -1.5788320352845888 * y1 + 2.3305837032074286 * y2 - 0.9141194204840429 * y3 + 0.1623677525612032 * y4;
        const kC = 0.5334142869106424 * y1 - 1.272736789213631 * y2 + 0.9258856042207512 * y3 - 0.18656310191776226 * y4;
        const kD = 0.08783463138207234 * y1 - 0.1694162967925622 * y2 + 0.08588057951595272 * y3 - 0.00429891410546283 * y4;
        const kE = -0.042416883008123074 * y1 + 0.1115693827987602 * y2 - 0.09764676325265872 * y3 + 0.028494263462021576 * y4;

        const preDelayFrames = Math.floor(0.006 * rate);

        for (let from = 0; from < Q; from += DIVISION) {
            const scaledDesiredGain = Math.asin(this.detectorAverage) / HALF_PI;
            const releasing = scaledDesiredGain > this.compressorGain;
            let compressionDiffDb = linearToDb(this.compressorGain / scaledDesiredGain);
            let envelopeRate = 0.0;
            if (releasing) {
                this.maxAttackCompressionDiffDb = -1.0;
                if (!Number.isFinite(compressionDiffDb)) {
                    compressionDiffDb = -1.0;
                }
                const x = 0.25 * (smaller(0.0, larger(-12.0, compressionDiffDb)) + 12.0);
                const x2 = x * x;
                const x3 = x2 * x;
                const x4 = x2 * x2;
                const releaseAt = kA + kB * x + kC * x2 + kD * x3 + kE * x4;
                envelopeRate = dbToLinear(5.0 / releaseAt);         // 5 dB a releaseAt frames
            } else {
                if (!Number.isFinite(compressionDiffDb)) {
                    compressionDiffDb = 1.0;
                }
                if (this.maxAttackCompressionDiffDb == -1.0 || this.maxAttackCompressionDiffDb < compressionDiffDb) {
                    this.maxAttackCompressionDiffDb = compressionDiffDb;
                }
                const x = 0.25 / larger(0.5, this.maxAttackCompressionDiffDb);
                envelopeRate = 1.0 - Math.pow(x, 1.0 / attackFrames);
            }

            for (let i = from; i < from + DIVISION; i++) {
                const w = this.writeIndex;
                const r = (w - preDelayFrames) & DELAY_MASK;
                let level = 0.0;
                for (let c = 0; c < channels; c++) {
                    const x = input[c][i];
                    this.delay[c][w] = x;
                    level = larger(level, Math.abs(x));
                }
                this.writeIndex = (w + 1) & DELAY_MASK;

                const attenuation = level <= 0.0001 ? 1.0 : this.saturate(level, k) / level;
                const attenuationDb = larger(2.0, -linearToDb(attenuation));
                const satReleaseRate = dbToLinear(attenuationDb / satReleaseFrames) - 1.0;
                const average = this.detectorAverage;
                const next = smaller(1.0, average + (attenuation - average) * (attenuation > average ? satReleaseRate : 1.0));
                this.detectorAverage = Number.isFinite(next) ? next : 1.0;

                if (envelopeRate < 1.0) {
                    this.compressorGain += (scaledDesiredGain - this.compressorGain) * envelopeRate;
                } else {
                    this.compressorGain = smaller(1.0, this.compressorGain * envelopeRate);
                }
                const totalGain = masterLinearGain * Math.sin(HALF_PI * this.compressorGain);
                for (let c = 0; c < channels; c++) {
                    out[c][i] = <f32>(this.delay[c][r] * totalGain);
                }
            }
        }
    }
}
