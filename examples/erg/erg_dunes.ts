// erg's ground: long dunes across the x axis, their slip faces towards +x, over a slow swell. A function of the
// place alone, the same everywhere and always, so nothing of it is stored or loaded.

// From crest to crest, along x.
const WAVELENGTH = 280.0;
// The slip face's slope: what loose sand lies at, 30 degrees.
const SLIP_SLOPE = 0.58;
// The foot in front of the slip face, flattening out to the next dune.
const APRON = 90.0;
// The crests' height and how much it differs, one from another and along each.
const CREST = 9.0;
const CREST_VARIES = 2.5;
const SWELL = 1.5;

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

/** The ground's height at (x, z), in metres. */
export function duneHeight(x: number, z: number): number {
    // the crests wander along z
    const p = x + 30.0 * noise(x / 500.0, z / 260.0, 1);
    const dune = Math.floor(p / WAVELENGTH);
    const t = p - WAVELENGTH * dune;
    const crest = CREST + CREST_VARIES * noise(0.73 * dune + 0.5, z / 420.0, 2);
    // the slip face takes half of the crest's height, the foot the rest
    const face = 0.5 * crest / SLIP_SLOPE;
    const rise = WAVELENGTH - face - APRON;
    let y = 0.0;
    if (t < rise) {
        const w = t / rise;
        y = crest * (0.5 * w * w * (3.0 - 2.0 * w) + 0.5 * w * w);
    } else if (t < rise + face) {
        y = crest - SLIP_SLOPE * (t - rise);
    } else {
        const w = 1.0 - (t - rise - face) / APRON;
        y = 0.5 * crest * w * w;
    }
    return y + SWELL * noise(x / 900.0, z / 900.0, 3);
}
