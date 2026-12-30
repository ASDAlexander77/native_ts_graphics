// erg's ground: two sets of dunes that cross, over a slow swell. Where they meet, the higher one is the ground, so crests
// run into each other with hollows between them. A function of the place alone, the same everywhere and always, so nothing
// of it is stored or loaded.

// The slip faces' slope; where a crest winds they are up to 33 degrees steep.
const SLIP_SLOPE = 0.43;
// The second set's direction from the first's: the cosine and the sine of 1 radian.
const CROSS_X = 0.540302306;
const CROSS_Z = 0.841470985;
// Where the sets are this close in height, the one goes over into the other.
const MEET = 14.0;
const SWELL = 3.0;

let size = 1.0;

/** How high the ground is drawn and ridden: 1 as it is, 0 level. Before anything asks for its height. */
export function setDuneSize(wanted: number) {
    size = wanted;
}

// A cell's value in 0..1 for the noise `channel`.
function cellValue(x: int, z: int, channel: int): number {
    let h: int = Math.imul(x, 0x1B873593) ^ Math.imul(z, 0x19D699A5) ^ Math.imul(channel, 0x27220A95);
    h = Math.imul(h ^ (h >>> 16), 0x45D9F3B);
    h = Math.imul(h ^ (h >>> 15), 0x2F0B4C47);
    return ((h ^ (h >>> 16)) & 0xFFFFFF) / 16777215.0;
}

// Value noise in -1..1, a cell a unit, its first two derivatives continuous.
function noise(x: number, z: number, channel: int): number {
    const cellX = Math.floor(x);
    const cellZ = Math.floor(z);
    const i: int = cellX;
    const j: int = cellZ;
    const u = x - cellX;
    const v = z - cellZ;
    const a = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
    const b = v * v * v * (v * (v * 6.0 - 15.0) + 10.0);
    const near = cellValue(i, j, channel) * (1.0 - a) + cellValue(i + 1, j, channel) * a;
    const far = cellValue(i, j + 1, channel) * (1.0 - a) + cellValue(i + 1, j + 1, channel) * a;
    return 2.0 * (near * (1.0 - b) + far * b) - 1.0;
}

// The height of one set of dunes, their slip faces towards +u: `wave` from crest to crest, `crest` high give or take
// `varies`, the crests winding by `winds`, each as a noise with cells of `along` metres along them.
function ridges(u: number, v: number, wave: number, crest: number, varies: number, winds: number, along: number, channel: int): number {
    const p = u + winds * noise(u / (2.0 * wave), v / along, channel);
    const dune = Math.floor(p / wave);
    const t = p - wave * dune;
    const high = crest + varies * noise(0.73 * dune + 0.5, 1.1 * v / along, channel + 1);
    // the slip face goes nearly to the ground, a short foot takes the rest
    const slip = 0.92 * high;
    const face = slip / SLIP_SLOPE;
    const foot = 0.13 * wave;
    const rise = wave - face - foot;
    if (t < rise) {
        const w = t / rise;
        return high * w * w * (0.8 * (3.0 - 2.0 * w) + 0.2);
    }
    if (t < rise + face) {
        return high - SLIP_SLOPE * (t - rise);
    }
    const w = 1.0 - (t - rise - face) / foot;
    return (high - slip) * w * w;
}

/** The ground's height at (x, z), in metres. */
export function duneHeight(x: number, z: number): number {
    const a = ridges(x, z, 460.0, 48.0, 20.0, 110.0, 330.0, 1);
    const b = ridges(x * CROSS_X + z * CROSS_Z, z * CROSS_X - x * CROSS_Z, 380.0, 36.0, 18.0, 85.0, 300.0, 4);
    const near = Math.max(0.0, 1.0 - Math.abs(a - b) / MEET);
    return size * (Math.max(a, b) + 0.25 * MEET * near * near + SWELL * noise(x / 1500.0, z / 1500.0, 3));
}
