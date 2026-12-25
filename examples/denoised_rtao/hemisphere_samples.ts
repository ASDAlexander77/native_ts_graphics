// The sample sets D3D12RaytracingRealTimeDenoisedAmbientOcclusion shoots its ambient occlusion rays along: multi-jittered samples
// of the unit square (its RTAO/Sampler.cpp's Samplers::MultiJittered; section 5.3.4 of Ray Tracing from the Ground Up) on the
// cosine-weighted hemisphere. The random numbers are those the sample gets from the C++ library it's built with, Visual C++'s:
// std::mt19937, uniform_real_distribution<float>, uniform_int_distribution and shuffle.
//
// Imported with `import { hemisphereSamples } from "./hemisphere_samples";` and listed in denoised_rtao's sources.
//
// Copyright (c) Microsoft. All rights reserved.
// This code is licensed under the MIT License (MIT).

// The C library's.
@nodrops declare function cosf(x: f32): f32;
@nodrops declare function sinf(x: f32): f32;

const SEED: int = 1729;
const TWO_32: number = 4294967296.0;
const TWO_PI = <f32>6.283185307;
const ONE = <f32>1.0;

// std::mt19937's sizes.
const STATE_SIZE: int = 624;
const STATE_SHIFT: int = 397;

// The Mersenne Twister, and the numbers Visual C++'s distributions make of its.
@final
class RandomNumbers {
    private readonly state: int[] = [];
    private next: int = STATE_SIZE;

    constructor(seed: int) {
        let word = seed;
        this.state.push(word);
        for (let i = 1; i < STATE_SIZE; i++) {
            word = (word ^ (word >>> 30)) * 1812433253 + i;
            this.state.push(word);
        }
    }

    private renew() {
        for (let i = 0; i < STATE_SIZE; i++) {
            const bits = (this.state[i] & 0x80000000) | (this.state[(i + 1) % STATE_SIZE] & 0x7fffffff);
            const other = this.state[(i + STATE_SHIFT) % STATE_SIZE];
            const odd = (bits & 1) != 0 ? 0x9908b0df : 0;
            this.state[i] = other ^ (bits >>> 1) ^ odd;
        }
        this.next = 0;
    }

    private bits(): int {
        if (this.next == STATE_SIZE) {
            this.renew();
        }
        let word = this.state[this.next];
        this.next++;
        word ^= word >>> 11;
        word ^= (word << 7) & 0x9d2c5680;
        word ^= (word << 15) & 0xefc60000;
        return word ^ (word >>> 18);
    }

    // From 0 on, below 1: 24 bits.
    fraction(): f32 {
        return <f32>((this.bits() >>> 8) / 16777216.0);
    }

    // A whole number from 0 on, below count (Lemire's method).
    below(count: int): int {
        // (2^32 - count) % count
        const least = (TWO_32 - count) % count;
        while (true) {
            const bits = this.bits();
            const product = (bits < 0 ? bits + TWO_32 : <number>bits) * count;
            const whole = Math.floor(product / TWO_32);
            if (product - whole * TWO_32 >= least) {
                return <int>whole;
            }
        }
    }
}

// x and y of `count` samples, a square number, from first on: one in each cell of a grid, and in each column and row of a finer one.
function addSquareSamples(random: RandomNumbers, count: int, xs: f32[], ys: f32[]) {
    const first = xs.length;
    const side: int = <int>Math.sqrt(<number>count);
    const all = <f32>count;
    const cells = <f32>side;
    for (let i = 0; i < count; i++) {
        xs.push(<f32>0.0);
        ys.push(<f32>0.0);
    }
    for (let column = 0; column < side; column++) {
        for (let row = 0; row < side; row++) {
            // (The C++ compiler has the sample draw y first.)
            const y = random.fraction();
            const x = random.fraction();
            const at = first + column * side + row;
            xs[at] = <f32>((x + <f32>column) / all) + <f32>(<f32>row / cells);
            ys[at] = <f32>((y + <f32>row) / all) + <f32>(<f32>column / cells);
        }
    }
    // Shuffles x across the rows of a column, then y across the columns of a row.
    for (let row = 0; row < side - 1; row++) {
        for (let column = 0; column < side; column++) {
            const other = row + 1 + random.below(side - 1 - row);
            swap(xs, first + row * side + column, first + other * side + column);
        }
    }
    for (let row = 0; row < side; row++) {
        for (let column = 0; column < side - 1; column++) {
            const other = column + 1 + random.below(side - 1 - column);
            swap(ys, first + row * side + column, first + row * side + other);
        }
    }
}

function swap(values: f32[], a: int, b: int) {
    const value = values[a];
    values[a] = values[b];
    values[b] = value;
}

// setCount sets of samplesPerSet samples (a square number), in the order the sample fills its buffer with them: sets picked at
// random, each from a random one of its samples on, in a random order of them (the first set's: the sample shuffles one for every
// set, but reads only that). 4 floats each: x, y, z and 0.
export function hemisphereSamples(samplesPerSet: int, setCount: int): f32[] {
    const random = new RandomNumbers(SEED);
    const xs: f32[] = [];
    const ys: f32[] = [];
    for (let set = 0; set < setCount; set++) {
        addSquareSamples(random, samplesPerSet, xs, ys);
    }

    const order: int[] = [];
    for (let set = 0; set < setCount; set++) {
        const first = order.length;
        for (let i = 0; i < samplesPerSet; i++) {
            order.push(i);
            if (i > 0) {
                const other = first + random.below(i + 1);
                order[first + i] = order[other];
                order[other] = i;
            }
        }
    }

    const samples: f32[] = [];
    for (let taken = 0; taken < setCount; taken++) {
        const from = random.below(samplesPerSet);
        const first = random.below(setCount) * samplesPerSet;
        for (let i = 0; i < samplesPerSet; i++) {
            const at = first + order[(i + from) % samplesPerSet];
            // Onto the hemisphere: the cosine's power is 1. (The sample's powf(1 - y, 0.5) is a step off this in a few samples, none of
            // them in the sets it uses.)
            const cosine = <f32>Math.sqrt(ONE - ys[at]);
            const sine = <f32>Math.sqrt(ONE - cosine * cosine);
            const angle = TWO_PI * xs[at];
            samples.push(sine * cosf(angle));
            samples.push(sine * sinf(angle));
            samples.push(cosine);
            samples.push(<f32>0.0);
        }
    }
    return samples;
}
