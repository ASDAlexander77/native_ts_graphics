// erg's ground and ride, without a window or graphics: `erg_ride_test <case>` checks one of them and prints
// "Test PASSED", or what is wrong and "Test FAILED".
//
//   dunes, surface: the ground's shape, and the smooth surface the creature's back follows over it.

import { Nri } from "../../core/nri";
import { duneHeight } from "./erg_dunes";
import { RideSurface } from "./erg_surface";

const RADIANS = Math.PI / 180.0;

// The ground is checked on patches of this size, a sample a metre, spread over 120 km.
const PATCHES = 8;
const PATCH_X = 900;
const PATCH_Z = 260;

let failures: int = 0;

function check(passed: boolean, what: string) {
    if (!passed) {
        failures++;
        console.log(`FAILED: ${what}`);
    }
}

function patchX(patch: int): number {
    return -60000.0 + 15731.0 * patch + 0.25;
}

function patchZ(patch: int): number {
    return 52000.0 - 14407.0 * patch + 0.5;
}

/** The dunes: no steeper than sand can lie, and as high as a ride wants them. */
function testDunes() {
    let steepest = 0.0;
    for (let patch = 0; patch < PATCHES; patch++) {
        let low = 1e9;
        let high = -1e9;
        const row: number[] = [];
        for (let j = 0; j < PATCH_Z; j++) {
            row.push(duneHeight(patchX(patch), patchZ(patch) + j));
        }
        for (let i = 1; i < PATCH_X; i++) {
            let beside = 0.0;
            for (let j = 0; j < PATCH_Z; j++) {
                const h = duneHeight(patchX(patch) + i, patchZ(patch) + j);
                const dx = h - row[j];
                const dz = j > 0 ? h - beside : 0.0;
                steepest = Math.max(steepest, Math.sqrt(dx * dx + dz * dz));
                low = Math.min(low, h);
                high = Math.max(high, h);
                beside = h;
                row[j] = h;
            }
        }
        check(high - low >= 6.0 && high - low <= 12.0, `patch ${patch} rises ${high - low} m`);
    }
    // (across the noises' cells and the dunes' ends, near the origin and on both sides of it)
    let step = 0.0;
    for (let line = 0; line < 40; line++) {
        for (let i = -4000; i < 4000; i++) {
            const across = -1000.0 + 50.0 * line;
            step = Math.max(step, Math.abs(duneHeight(i + 1.0, across) - duneHeight(i, across)));
            step = Math.max(step, Math.abs(duneHeight(across, i + 1.0) - duneHeight(across, i)));
        }
    }
    check(step <= 0.7, `the ground jumps ${step} m in a metre`);
    const degrees = Math.atan(steepest) / RADIANS;
    console.log(`Steepest ground ${degrees} degrees`);
    check(degrees <= 34.0, "the ground is steeper than 34 degrees");
    check(degrees >= 25.0, "there is no slip face");
    check(duneHeight(1234.5, -987.25) == duneHeight(1234.5, -987.25), "the ground changes from call to call");
}

/** The surface of the back's path: near the ground, gentle, and as smooth as its slope() says. */
function testSurface() {
    const surface = new RideSurface();
    const slope: number[] = [0.0, 0.0];
    let below = 0.0;
    let above = 0.0;
    let steepest = 0.0;
    let slopeError = 0.0;
    let bend = 0.0;
    for (let patch = 0; patch < PATCHES; patch++) {
        for (let i = 0; i < PATCH_X; i++) {
            for (let j = 0; j < PATCH_Z; j += 4) {
                const x = patchX(patch) + i;
                const z = patchZ(patch) + j;
                const y = surface.height(x, z);
                const gap = y - duneHeight(x, z);
                below = Math.min(below, gap);
                above = Math.max(above, gap);
                surface.slope(x, z, slope);
                steepest = Math.max(steepest, Math.sqrt(slope[0] * slope[0] + slope[1] * slope[1]));
                bend = Math.max(bend, Math.abs(surface.height(x + 1.0, z) - 2.0 * y + surface.height(x - 1.0, z)));
                if (i % 7 == 0) {
                    const e = 0.01;
                    const dx = (surface.height(x + e, z) - surface.height(x - e, z)) / (2.0 * e);
                    const dz = (surface.height(x, z + e) - surface.height(x, z - e)) / (2.0 * e);
                    slopeError = Math.max(slopeError, Math.max(Math.abs(dx - slope[0]), Math.abs(dz - slope[1])));
                }
            }
        }
    }
    const degrees = Math.atan(steepest) / RADIANS;
    const slowest = Math.sqrt(1.2 / bend);
    console.log(`Surface ${below} to ${above} m from the ground, ${degrees} degrees at most, crests at ${slowest} m/s`);
    check(below >= -3.0 && above <= 3.0, "the surface is over 3 m from the ground");
    check(degrees <= 15.0, "the surface is steeper than 15 degrees");
    check(slopeError <= 1e-4, `slope() is off by ${slopeError}`);
    check(slowest >= 7.0, "a crest asks for less than 7 m/s");
}

function main(argc: int, argv: Ref<string>): int {
    const name = argc > 1 ? Nri.getArg(argc, argv, 1) : "";
    if (name == "dunes") {
        testDunes();
    } else if (name == "surface") {
        testSurface();
    } else {
        check(false, `no such test: ${name}`);
    }
    console.log(failures == 0 ? "Test PASSED" : "Test FAILED");
    return failures == 0 ? 0 : 1;
}
