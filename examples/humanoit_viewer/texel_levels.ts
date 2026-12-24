import { CommandList } from "../../core/donut";

// The means of RGBA8 texels by fours: the next level of a texture.
function halve(above: int[], width: int, height: int): int[] {
    const columns = width > 1 ? width >> 1 : 1;
    const rows = height > 1 ? height >> 1 : 1;
    const right = width > 1 ? 1 : 0;
    const down = height > 1 ? width : 0;
    const next: int[] = [];
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
            const at = 2 * y * width + 2 * x;
            const a = above[at];
            const b = above[at + right];
            const c = above[at + down];
            const d = above[at + down + right];
            let mean: int = 0;
            if ((a | b | c | d) != 0) {
                for (let shift = 0; shift < 32; shift += 8) {
                    const sum = ((a >> shift) & 255) + ((b >> shift) & 255) + ((c >> shift) & 255) + ((d >> shift) & 255);
                    mean = mean | (((sum + 2) >> 2) << shift);
                }
            }
            next.push(mean);
        }
    }
    return next;
}

// How many levels a texture has down to a texel.
export function levelCount(width: int, height: int): int {
    let size = width > height ? width : height;
    let levels = 1;
    while (size > 1) {
        size = size >> 1;
        levels++;
    }
    return levels;
}

// Writes RGBA8 texels to a texture with all its levels, the coarser ones as their means.
export function writeLevels(commandList: CommandList, texture: TextureHandle, texels: int[], width: int, height: int) {
    const levels = levelCount(width, height);
    commandList.writeTextureLevel(texture, 0, Ref(texels[0]), width * 4);
    if (levels == 1) {
        return;
    }
    let next = halve(texels, width, height);
    let columns = width > 1 ? width >> 1 : 1;
    let rows = height > 1 ? height >> 1 : 1;
    let level = 1;
    while (level < levels) {
        commandList.writeTextureLevel(texture, level, Ref(next[0]), columns * 4);
        level++;
        if (level < levels) {
            next = halve(next, columns, rows);
            columns = columns > 1 ? columns >> 1 : 1;
            rows = rows > 1 ? rows >> 1 : 1;
        }
    }
}
