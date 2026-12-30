/// <reference path="../../core/nri/nri_interop.d.ts" />
// erg's sand alone, on footprints made by hand (no ride, no dunes, nothing drawn): `erg_sand_test -dx12|-vk -test -case <name>`
// steps it, reads it back and prints "Test PASSED", or what is wrong and "Test FAILED".
//
//   press: what one footprint does. slide: a cone of loose sand. fade: a trench in the wind. stand: a body that stays.
//   reenter: a trail left behind and met again. far: the same sand 400 km out.
//   mound: the lumps before the head, on the way and at rest. mound_far: the same 400 km out.
//   show: what is drawn of it: between two steps, the body where it is by then.

import { Nri, NriCommandAllocator, NriCommandBuffer, NriDevice, NriQueue, NriSample } from "../../core/nri";
import { ErgSand, SAND_SPACING, SAND_STEPS } from "./erg_sand";
import { Footprint } from "./erg_tread";

namespace ErgSandTest {
    let retainedInitializeCallbacks: NriInitializeCallback[] = [];
    let retainedFrameCallbacks: NriFrameCallback[] = [];

    let failures: int = 0;

    function check(passed: boolean, what: string) {
        if (!passed) {
            failures++;
            console.log(`FAILED: ${what}`);
        }
    }

    function footprint(x: number, z: number, clear: number): Footprint {
        const f = new Footprint();
        f.x = x;
        f.z = z;
        f.halfWidth = 7.0;
        f.halfLength = 1.875;
        f.clearLeft = clear;
        f.clear = clear;
        f.clearRight = clear;
        return f;
    }

    // A body of `count` footprints heading to -z, its front at (x, z).
    function body(x: number, z: number, count: int, clear: number): Footprint[] {
        const feet: Footprint[] = [];
        for (let i = 0; i < count; i++) {
            feet.push(footprint(x, z + 1.875 + 3.75 * i, clear));
        }
        return feet;
    }

    @final
    class Bench {
        private readonly allocator: NriCommandAllocator;
        private readonly commandBuffer: NriCommandBuffer;
        readonly sand: ErgSand = new ErgSand();

        constructor(private readonly device: NriDevice, private readonly queue: NriQueue) {
            this.allocator = queue.createCommandAllocator();
            this.commandBuffer = this.allocator.createCommandBuffer();
        }

        init(folder: string): boolean {
            return this.sand.init(this.device, this.queue, folder, 1);
        }

        private submit() {
            this.commandBuffer.end();
            this.queue.submitCommandBuffer(this.commandBuffer);
            this.device.waitIdle();
            this.allocator.reset();
        }

        load(x: number, z: number, height: (x: number, z: number) => number) {
            this.commandBuffer.begin();
            this.sand.load(this.device, this.commandBuffer, x, z, height);
            this.submit();
        }

        // `count` steps with the body where it is.
        steps(count: int, x: number, z: number, feet: Footprint[], fade: boolean, ridden: number = 0.0) {
            let left = count;
            while (left > 0) {
                this.commandBuffer.begin();
                this.sand.begin(0);
                for (let i = 0; i < SAND_STEPS && left > 0; i++) {
                    this.sand.step(this.commandBuffer, x, z, feet, ridden, fade);
                    left--;
                }
                this.submit();
            }
        }

        read(w: int) {
            this.commandBuffer.begin();
            this.sand.readback(this.device, this.commandBuffer);
            this.submit();
            check(this.sand.read(w), `window ${w} can't be read back`);
        }

        show(x: number, z: number, fraction: number, feet: Footprint[]) {
            this.commandBuffer.begin();
            this.sand.begin(0);
            this.sand.show(this.commandBuffer, x, z, fraction, feet, 0.0);
            this.sand.readbackShown(this.device, this.commandBuffer);
            this.submit();
        }

        destroy() {
            this.sand.destroy();
            this.commandBuffer.destroy();
            this.allocator.destroy();
        }
    }

    function testPress(bench: Bench) {
        const sand = bench.sand;
        bench.steps(1, 0.0, 0.0, body(0.0, -1.875, 12, 4.0), true);
        for (let w = 0; w < 2; w++) {
            bench.read(w);
            const middle = sand.heightAt(0.0, 24.0);
            // (the ridge's top is between the coarse window's texels: 0.74 m is its height 1 m outside)
            const at = w == 0 ? 8.5 : 8.0;
            const left = sand.heightAt(-at, 24.0);
            const right = sand.heightAt(at, 24.0);
            console.log(`Window ${w}: ${middle} in the middle, ridges ${left}, ${right}, ${sand.heightAt(0.0, -4.875)} 3 m ahead`);
            check(Math.abs(middle + 2.5) <= 0.05, `window ${w}: the trench is ${middle} m deep`);
            check(Math.abs(left - (w == 0 ? 1.0 : 0.74)) <= 0.1 && Math.abs(left - right) < 1e-4, `window ${w}: the ridges are ${left} and ${right} m`);
            check(sand.heightAt(14.0, 24.0) == 0.0 && sand.heightAt(0.0, 48.0) == 0.0 && sand.heightAt(0.0, -16.0) == 0.0, `window ${w}: sand moved out of reach`);
            check(sand.freshAt(0.0, 0.0) == 1.0 && sand.freshAt(14.0, 24.0) == 0.0, `window ${w}: the wrong sand is fresh`);
        }
        bench.read(0);
        check(sand.heightAt(12.0, 24.0) == 0.0, "sand moved 12 m to the side");
        check(sand.heightAt(0.0, -4.875) > 0.2, "no sand is pushed up ahead");
        // a crest: the back 1 m over the sand
        const crest = body(1000.0, -1.875, 1, 1.0);
        bench.steps(1, 1000.0, 0.0, crest, true);
        bench.read(0);
        let highest = -1e9;
        for (let k = -44; k <= 44; k++) {
            for (let i = -44; i <= 44; i++) {
                highest = Math.max(highest, sand.heightAt(1000.0 + 0.25 * i, 0.25 * k));
            }
        }
        console.log(`Under a back 1 m over the sand: ${highest} at most`);
        check(highest > 0.3 && highest <= 0.5 + 1e-6, `the sand is ${highest} m high beside a back at 1 m`);
    }

    function testSlide(bench: Bench) {
        const sand = bench.sand;
        // (a cone 8 m tall and wide in the fine window, 32 m in the coarse one, apart)
        const cone = (x: number, z: number): number => Math.max(0.0, 8.0 - Math.sqrt(x * x + z * z))
            + Math.max(0.0, 32.0 - Math.sqrt((x - 500.0) * (x - 500.0) + z * z));
        bench.load(0.0, 0.0, cone);
        const nobody: Footprint[] = [];
        const middles: number[] = [0.0, 500.0];
        const reaches: number[] = [40.0, 160.0];
        const volumes: number[] = [];
        for (let pass = 0; pass < 2; pass++) {
            if (pass == 1) {
                bench.steps(1800, 0.0, 0.0, nobody, false);
            }
            for (let w = 0; w < 2; w++) {
                bench.read(w);
                const spacing = SAND_SPACING[w];
                const count: int = reaches[w] / spacing;
                let volume = 0.0;
                let steepest = 0.0;
                for (let k = -count; k <= count; k++) {
                    for (let i = -count; i <= count; i++) {
                        const x = middles[w] + spacing * i;
                        const h = sand.heightAt(x, spacing * k);
                        volume += h * spacing * spacing;
                        steepest = Math.max(steepest, Math.abs(sand.heightAt(x + spacing, spacing * k) - h) / spacing);
                        steepest = Math.max(steepest, Math.abs(sand.heightAt(x, spacing * (k + 1)) - h) / spacing);
                    }
                }
                console.log(`Window ${w}, ${pass == 0 ? "before" : "after"}: ${volume} m3, a slope of ${steepest}`);
                volumes.push(volume);
                if (pass == 1) {
                    check(Math.abs(volume / volumes[w] - 1.0) <= 0.001, `window ${w}: ${volumes[w]} m3 became ${volume}`);
                    check(steepest <= 0.55, `window ${w}: a slope of ${steepest} stands`);
                }
            }
        }
    }

    function testFade(bench: Bench) {
        const sand = bench.sand;
        bench.load(0.0, 0.0, (x: number, z: number): number => -Math.max(0.0, 2.5 - 0.2 * Math.abs(x)));
        const nobody: Footprint[] = [];
        let before = -2.5;
        for (let i = 1; i <= 6; i++) {
            bench.steps(300, 0.0, 0.0, nobody, true);
            for (let w = 0; w < 2; w++) {
                bench.read(w);
                const h = sand.heightAt(0.0, 0.0);
                console.log(`Window ${w}, after ${10 * i} s: ${h}, freshness ${sand.freshAt(0.0, 0.0)}`);
                check(h >= before && h <= 0.0, `window ${w}: the trench grew to ${h}`);
                if (i == 2) {
                    check(h <= -0.8 && h >= -1.1, `window ${w}: ${h} after 20 s`);
                } else if (i == 6) {
                    check(h > -0.05, `window ${w}: ${h} after a minute`);
                    check(sand.freshAt(0.0, 0.0) == 0.0, `window ${w}: still fresh after a minute`);
                }
                if (w == 1) {
                    before = h;
                }
            }
        }
    }

    function testStand(bench: Bench) {
        const sand = bench.sand;
        const feet = body(0.0, 0.0, 24, 4.0);
        const highest: number[] = [];
        const lowest: number[] = [];
        const volumes: number[] = [];
        for (let i = 0; i < 2; i++) {
            bench.steps(300, 0.0, 0.0, feet, true);
            for (let w = 0; w < 2; w++) {
                bench.read(w);
                let high = 0.0;
                let low = 0.0;
                let volume = 0.0;
                for (let k = -60; k <= 200; k++) {
                    for (let j = -120; j <= 120; j++) {
                        const h = sand.heightAt(0.5 * j, 0.5 * k);
                        high = Math.max(high, h);
                        low = Math.min(low, h);
                        volume += 0.25 * h;
                    }
                }
                console.log(`Window ${w}, after ${10 * (i + 1)} s: ${low} to ${high} m, ${volume} m3`);
                highest.push(high);
                lowest.push(low);
                volumes.push(volume);
            }
        }
        for (let w = 0; w < 2; w++) {
            check(Math.abs(highest[2 + w] - highest[w]) < 0.05 && Math.abs(lowest[2 + w] - lowest[w]) < 0.05, `window ${w}: the sand doesn't come to rest`);
            check(Math.abs(volumes[2 + w] - volumes[w]) < 60.0, `window ${w}: ${volumes[w]} m3 became ${volumes[2 + w]}`);
            check(highest[2 + w] > (w == 0 ? 0.9 : 0.64) && highest[2 + w] < 2.6, `window ${w}: ${highest[2 + w]} m high`);
        }
    }

    function testReenter(bench: Bench) {
        const sand = bench.sand;
        // out along x = 0 to z = -300, then back beside it, at 15 m/s
        const nobody: Footprint[] = [];
        for (let i = 0; i < 600; i++) {
            const z = -0.5 * i;
            bench.steps(1, 0.0, z, body(0.0, z, 4, 4.0), true);
        }
        for (let i = 0; i < 600; i++) {
            bench.steps(1, 95.0, -300.0 + 0.5 * i, nobody, true);
        }
        const fine: number[] = [];
        bench.read(0);
        for (let k = -90; k <= 90; k++) {
            for (let i = -12; i <= 12; i++) {
                fine.push(sand.heightAt(i, k));
            }
        }
        bench.read(1);
        let apart = 0.0;
        let shallowest = 1e9;
        let n = 0;
        for (let k = -90; k <= 90; k++) {
            for (let i = -12; i <= 12; i++) {
                const coarse = sand.heightAt(i, k);
                // (the coarse window's texels are 2 m apart)
                if (i % 2 == 0 && k % 2 == 0) {
                    apart = Math.max(apart, Math.abs(coarse - fine[n]));
                }
                if (i == 0 && k <= -10) {
                    shallowest = Math.min(shallowest, Math.min(-coarse, -fine[n]));
                }
                n++;
            }
        }
        console.log(`The trench met again: ${shallowest} m deep at least, the windows ${apart} m apart`);
        check(shallowest > 0.1, `the old trench is ${shallowest} m deep`);
        check(apart < 0.25, `the windows are ${apart} m apart`);
    }

    function testFar(bench: Bench) {
        const sand = bench.sand;
        const near: number[] = [];
        for (let pass = 0; pass < 2; pass++) {
            // (the lumps repeat every 2048 m)
            const at = 409600.0 * pass;
            const feet = body(at + 0.3, at - 7.7, 8, 4.0);
            bench.steps(20, at, at, feet, true);
            let n = 0;
            let different = 0;
            let moved = 0;
            for (let w = 0; w < 2; w++) {
                bench.read(w);
                for (let k = -100; k <= 100; k++) {
                    for (let i = -100; i <= 100; i++) {
                        const h = sand.heightAt(at + SAND_SPACING[w] * i, at + SAND_SPACING[w] * k);
                        if (pass == 0) {
                            near.push(h);
                            moved += h != 0.0 ? 1 : 0;
                        } else if (Math.abs(h - near[n]) > 1e-6) {
                            different++;
                        }
                        n++;
                    }
                }
            }
            check(pass == 1 || moved > 1000, `only ${moved} texels moved`);
            check(different == 0, `${different} texels differ 400 km out`);
        }
    }

    // A ride of 60 m to -z over level ground, 0.5 m a step, its front at (x, z) by then; then `rest` steps at rest.
    function rideTo(bench: Bench, x: number, z: number, clear: number, rest: int) {
        const steps: int = 120;
        for (let i = 1; i <= steps; i++) {
            const at = z + 0.5 * (steps - i);
            bench.steps(1, x, at, body(x, at, 12, clear), true, 0.5 * i);
        }
        bench.steps(rest, x, z, body(x, z, 12, clear), true, 60.0);
        bench.read(0);
    }

    // The highest sand within 12 m of a front at (x, z), beside the head too.
    function highestBefore(sand: ErgSand, x: number, z: number): number {
        let highest = -1e9;
        for (let k = -48; k <= 48; k++) {
            for (let i = -72; i <= 72; i++) {
                highest = Math.max(highest, sand.heightAt(x + 0.25 * i, z + 0.25 * k));
            }
        }
        return highest;
    }

    function testMound(bench: Bench) {
        const sand = bench.sand;
        rideTo(bench, 0.0, 0.0, 4.0, 0);
        const highest = highestBefore(sand, 0.0, 0.0);
        // along an arc 3 m before the head
        let high = -1e9;
        let low = 1e9;
        for (let i = -12; i <= 12; i++) {
            const h = sand.heightAt(0.5 * i, -3.0);
            high = Math.max(high, h);
            low = Math.min(low, h);
        }
        const beyond = sand.heightAt(0.0, -13.0);
        // (down the mouth, or it would stand full of sand)
        let before3 = 0.0;
        for (let i = -6; i <= 6; i++) {
            before3 = Math.max(before3, Math.max(sand.heightAt(0.25 * i, -1.5), sand.heightAt(0.25 * i, -3.0)));
        }
        console.log(`Before the mouth it is ${before3} m high`);
        check(before3 <= 0.9, `${before3} m of sand stand before the mouth`);
        console.log(`The mound: ${highest} m, ${low} to ${high} along an arc, ${beyond} 13 m before it`);
        check(highest >= 1.5 && highest <= 2.5, `the mound is ${highest} m high`);
        check(high - low >= 0.4, `the mound varies by ${high - low} m`);
        check(Math.abs(beyond) < 0.05, `sand moved 13 m before the head: ${beyond}`);
        // the lumps change with the way, and stand still at rest (but for loose sand still settling,
        // millimetres a second after 30 s; without the wind, which smooths what the way left)
        const before: number[] = [];
        for (let pass = 0; pass < 3; pass++) {
            if (pass == 1) {
                bench.steps(60, 0.0, 0.0, body(0.0, 0.0, 12, 4.0), false, 60.0);
            } else if (pass == 2) {
                bench.load(0.0, 0.0, (x: number, z: number): number => 0.0);
                bench.steps(1, 0.0, 0.0, body(0.0, 0.0, 12, 4.0), true, 68.0);
            } else {
                bench.steps(900, 0.0, 0.0, body(0.0, 0.0, 12, 4.0), false, 60.0);
            }
            bench.read(0);
            let most = 0.0;
            let n = 0;
            for (let k = -48; k <= 48; k++) {
                for (let i = -48; i <= 48; i++) {
                    const h = sand.heightAt(0.25 * i, 0.25 * k);
                    if (pass == 0) {
                        before.push(h);
                    } else {
                        most = Math.max(most, Math.abs(h - before[n]));
                    }
                    n++;
                }
            }
            if (pass > 0) {
                console.log(`${pass == 1 ? "2 s more at rest" : "8 m on"}: the sand moves by ${most} m at most`);
                check(pass == 1 ? most <= 0.02 : most > 0.3, `the sand moved by ${most} m`);
            }
        }
        // where the mound ends the sand is as it was, ripples and all
        const rim = Math.max(sand.freshAt(9.5, -9.0), sand.freshAt(0.0, -11.5));
        console.log(`Freshness ${sand.freshAt(0.0, -2.0)} in the mound, ${rim} at its rim`);
        check(sand.freshAt(0.0, -2.0) == 1.0 && rim < 0.2, `the sand is ${rim} fresh at the mound's rim`);
        // beside a head that widens, as the ride's: no steps from segment to segment
        const head = body(2000.0, 0.0, 12, 4.0);
        for (let i = 0; i < head.length; i++) {
            head[i].halfWidth = Math.min(10.0, 6.0 + 0.25 * 3.75 * (i + 0.5));
        }
        bench.steps(1, 2000.0, 0.0, head, true, 0.0);
        bench.read(0);
        let step = 0.0;
        for (let k = 8; k <= 160; k++) {
            const z = 0.25 * k;
            const edge = Math.min(10.0, 6.0 + 0.25 * z);
            for (let i = 0; i < 20; i++) {
                const x = 2000.0 + 0.25 * Math.floor(4.0 * edge + 3.0) + 0.25 * i;
                step = Math.max(step, Math.abs(sand.heightAt(x, z + 0.25) - sand.heightAt(x, z)));
            }
        }
        console.log(`Beside a widening head: ${step} m from a texel to the next along it`);
        check(step <= 0.3, `the ridge has a step of ${step} m`);
        // a back 1.5 m over the sand
        rideTo(bench, 1000.0, 0.0, 1.5, 0);
        const under = highestBefore(sand, 1000.0, 0.0);
        console.log(`Under a back 1.5 m over the sand: ${under} at most`);
        check(under > 0.7 && under <= 1.0 + 1e-6, `the sand is ${under} m high before a back at 1.5 m`);
    }

    function testMoundFar(bench: Bench) {
        const sand = bench.sand;
        const near: number[] = [];
        let apart = 0.0;
        for (let pass = 0; pass < 2; pass++) {
            // (the lumps repeat every 2048 m)
            const at = 409600.0 * pass;
            rideTo(bench, at + 0.3, at - 7.7, 4.0, 0);
            let n = 0;
            for (let k = -80; k <= 80; k++) {
                for (let i = -80; i <= 80; i++) {
                    const h = sand.heightAt(at + 0.25 * i, at + 0.25 * k);
                    if (pass == 0) {
                        near.push(h);
                    } else {
                        apart = Math.max(apart, Math.abs(h - near[n]));
                    }
                    n++;
                }
            }
        }
        let highest = 0.0;
        for (const h of near) {
            highest = Math.max(highest, h);
        }
        console.log(`400 km out the sand is ${apart} m off at most, the mound ${highest} m`);
        check(highest >= 1.5, `the mound is ${highest} m high`);
        check(apart <= 0.01, `${apart} m off 400 km out`);
    }

    function testShow(bench: Bench) {
        const sand = bench.sand;
        // (x = 0 is where the windows wrap: texel 0 is beside texel 1023)
        const nobody: Footprint[] = [];
        bench.steps(1, 0.0, 0.0, nobody, true);
        bench.steps(1, 0.0, 0.0, body(0.0, 0.0, 6, 4.0), true);
        // half way from no trench to one, the body elsewhere by now
        for (const fraction of [0.0, 0.5, 1.0]) {
            bench.show(60.0, 0.0, fraction, body(60.0, 0.0, 1, 4.0));
            for (let w = 0; w < 2; w++) {
                check(sand.readShown(w), `what is shown of window ${w} can't be read back`);
                const h = sand.shownAt(0.0, 10.0, 0);
                console.log(`Shown ${fraction} of the way, window ${w}: ${h}`);
                check(Math.abs(h + 2.5 * fraction) < 0.01, `window ${w}: ${h} m at ${fraction}`);
                check(Math.abs(sand.shownAt(0.0, 10.0, 3) - fraction) < 0.01, `window ${w}: freshness ${sand.shownAt(0.0, 10.0, 3)} at ${fraction}`);
                check(sand.shownAt(60.0, 2.0, 0) < -2.0, `window ${w}: the body isn't pressed in where it is drawn`);
            }
        }
        // half a metre on: the trench's front is the drawn body's
        for (const fraction of [0.0, 0.5, 1.0]) {
            const front = -0.5 * fraction;
            bench.show(0.0, front, fraction, body(0.0, front, 6, 4.0));
            for (let w = 0; w < 2; w++) {
                sand.readShown(w);
                const spacing = SAND_SPACING[w];
                let z = 5.0;
                while (z > -5.0 && sand.shownAt(0.0, z, 0) < -1.0) {
                    z -= 0.25;
                }
                console.log(`Shown ${fraction} of the way, window ${w}: the trench begins at ${z}, the body at ${front}`);
                check(Math.abs(z - front) <= (w == 0 ? 0.5 : 2.0), `window ${w}: the trench begins at ${z}, the body at ${front}`);
                let off = 0.0;
                let steepest = 0.0;
                for (let k = -30; k <= 30; k++) {
                    for (let i = -30; i <= 30; i++) {
                        const x = spacing * i;
                        const y = spacing * k;
                        const alongX = (sand.shownAt(x + spacing, y, 0) - sand.shownAt(x - spacing, y, 0)) / (2.0 * spacing);
                        const alongZ = (sand.shownAt(x, y + spacing, 0) - sand.shownAt(x, y - spacing, 0)) / (2.0 * spacing);
                        off = Math.max(off, Math.max(Math.abs(alongX - sand.shownAt(x, y, 1)), Math.abs(alongZ - sand.shownAt(x, y, 2))));
                        steepest = Math.max(steepest, Math.abs(alongX));
                    }
                }
                check(off <= 0.02 && steepest > 0.3, `window ${w}: slopes ${off} off, ${steepest} at most`);
            }
        }
    }

    @final
    class App {
        private name: string = "";
        private device: NriDevice | null = null;

        constructor(private readonly sample: NriSample) {
        }

        run(argc: int, argv: Ref<string>): int {
            this.sample.addExampleOptionWithValues("-case", 1);
            for (let i = 1; i + 1 < argc; i++) {
                if (Nri.getArg(argc, argv, i) == "-case") {
                    this.name = Nri.getArg(argc, argv, i + 1);
                }
            }
            const initialize: NriInitializeCallback = this.initialize;
            const latencySleep: NriFrameCallback = this.latencySleep;
            const renderFrame: NriFrameCallback = this.renderFrame;
            retainedInitializeCallbacks.push(initialize);
            retainedFrameCallbacks.push(latencySleep);
            retainedFrameCallbacks.push(renderFrame);
            this.sample.setInitializeCallback(initialize);
            this.sample.setLatencySleepCallback(latencySleep);
            this.sample.setRenderFrameCallback(renderFrame);
            const result = new NriSample(this.sample.handle).run(argc, argv, "erg's sand", 1);
            const device = this.device;
            if (device) {
                device.destroy();
            }
            console.log(result == 0 && failures == 0 ? "Test PASSED" : "Test FAILED");
            return result != 0 ? result : failures == 0 ? 0 : 1;
        }

        initialize(graphicsAPI: NriGraphicsAPI): int {
            const device = this.sample.createDevice(graphicsAPI);
            if (!device) {
                console.log("Cannot initialize a graphics device with the requested parameters");
                return 0;
            }
            this.device = device;
            const bench = new Bench(new NriDevice(device.handle), device.getGraphicsQueue());
            if (!bench.init(graphicsAPI == NriGraphicsAPI.D3D12 ? "dxil" : "spirv")) {
                console.log("Cannot create the sand (are the erg shaders built?)");
                return 0;
            }
            if (this.name == "press") {
                testPress(bench);
            } else if (this.name == "slide") {
                testSlide(bench);
            } else if (this.name == "fade") {
                testFade(bench);
            } else if (this.name == "stand") {
                testStand(bench);
            } else if (this.name == "reenter") {
                testReenter(bench);
            } else if (this.name == "far") {
                testFar(bench);
            } else if (this.name == "mound") {
                testMound(bench);
            } else if (this.name == "mound_far") {
                testMoundFar(bench);
            } else if (this.name == "show") {
                testShow(bench);
            } else {
                check(false, `no such test: ${this.name}`);
            }
            bench.destroy();
            return 1;
        }

        latencySleep(frameIndex: int) {
        }

        renderFrame(frameIndex: int) {
            this.sample.requestClose();
        }
    }

    export function main(argc: int, argv: Ref<string>): int {
        const sample = NriSample.create();
        const result = new App(sample).run(argc, argv);
        sample.destroy();
        return result;
    }
}

function main(argc: int, argv: Ref<string>): int {
    return ErgSandTest.main(argc, argv);
}
