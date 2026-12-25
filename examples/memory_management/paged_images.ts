// Images streamed into video memory a mip level at a time under the process's memory budget: the framework of
// DirectX-Graphics-Samples' D3D12MemoryManagement (its Framework.cpp, Paging.cpp), on D3D12 only. Each image is a reserved
// (tiled) texture whose standard mip levels are each backed by heaps of their own (16 MB at most each) and its packed mips by
// one more. A paging thread maps and fills the levels, makes them resident again or evicts them by the images' priorities (the
// levels they show and the ones near the camera need), keeping the process's local video memory usage under its DXGI budget (or
// an override of it). The render thread draws each image from its most detailed resident level it may use (reference), which the
// paging thread won't evict until the GPU has finished that frame.
//
// The images: a DDS file's (a BC1 or 8-bit RGBA texture with its levels), and checkerboards generated at 4096 x 4096 with 13
// levels, each in its own color, as the sample's.
//
// What touches Direct3D is PagingDevice (paging_device.cpp). Imported with `import { PagedImageSet } from "./paged_images";` and
// listed in memory_management's sources with paging_device.ts, paging_device.cpp and core/model_bytes.ts.
//
// Copyright (c) Microsoft. All rights reserved.
// This code is licensed under the MIT License (MIT).

/// <reference path="../../core/donut_interop.d.ts" />

import { App } from "../../core/donut";
import { ModelBytes } from "../../core/model_bytes";
import { PagingDevice } from "./paging_device";

// The C library's.
@nodrops declare function memcpy(dst: Opaque, src: Opaque, size: index): Opaque;

// Sizes in KB, which an int holds: the memory's in the state two threads share.
const KB: number = 1024.0;
const TILE_KB: int = 64;
const HEAP_KB: int = 16384;
const TILES_PER_HEAP: int = 256;
// The room to leave under the budget, and the more for each lower priority.
const BIAS_KB: int = 1024;
const PRIORITY_BIAS_KB: int = 8192;

const MAX_MIP_COUNT: int = 16;
// No level: of an image that isn't on screen, or near.
const NO_MIP: int = 15;
const LARGEST_SIZE: int = 16384;

const FORMAT_RGBA8: int = 28;
const FORMAT_BC1: int = 71;

const GENERATED_LEVELS: int = 13;

// What ends PagingDevice.waitForWork.
const WOKEN_TIMEOUT: int = 0;
const WOKEN_BUDGET: int = 2;
const WOKEN_STOP: int = 3;

// A submission that isn't an image: the budget's override changed.
const BUDGET_CHANGED: int = -1;

// The queues the paging thread takes images from, in strict order.
enum Priority {
    // The packed mips of an image near the camera, whatever the budget.
    VeryHigh = 0,
    // A more detailed level needed on screen.
    High = 1,
    // Packed mips (whatever the budget, ahead of the others), or a more detailed level to prefetch.
    Medium = 2,
    // Any more detailed level.
    Low = 3
}
const PRIORITY_COUNT: int = 4;

// How far trimming may go to make room for an image: lower priorities can't trim higher ones.
enum TrimPass {
    None = 0,
    NonPrefetchable = 1,
    NonVisible = 2,
    Visible = 3
}

// The threads' shared state, ints read and written with Atomics: the set's, then IMAGE_WORDS an image.

// Submissions made; those the paging thread had taken when it last ran out of work, -1 while it works.
const SUBMITTED: int = 0;
const SETTLED: int = 1;
// 1 while it waits for a frame to finish, which only the next frames bring.
const WAITING: int = 2;
// Changes with the two above, for waitIdle to sleep on.
const CHANGES: int = 3;
// Local video memory in KB: used, the budget (the override applied) and the override (0: none).
const USAGE: int = 4;
const BUDGET: int = 5;
const OVERRIDE: int = 6;
const SET_WORDS: int = 8;

// The most detailed level resident (the level count: none), and the most detailed one rendering may use while it's being evicted.
const RESIDENT: int = 0;
const RESTRICTION: int = 1;
// The level visible on screen and the one to prefetch (NO_MIP: none).
const VISIBLE: int = 2;
const PREFETCH: int = 3;
// The last frame that drew from each mip.
const FRAMES: int = 4;
const IMAGE_WORDS: int = FRAMES + MAX_MIP_COUNT;

function least(a: int, b: int): int {
    return a < b ? a : b;
}

function most(a: int, b: int): int {
    return a > b ? a : b;
}

// Where an image's contents are, and its tiles and heaps. Mips are heaps' owners: a standard level each, then all the packed ones.
@final
class PagedImage {
    // The checkerboard it is, or the file's levels.
    generated: int = -1;
    file: ModelBytes | null = null;
    readonly levelOffsets: int[] = [];
    format: int = FORMAT_RGBA8;
    width: int = 0;
    height: int = 0;
    levels: int = 0;

    standardMips: int = 0;
    packedMips: int = 0;
    packedTiles: int = 0;
    readonly tilesWide: int[] = [];
    readonly tilesHigh: int[] = [];
    // The heaps made for each mip.
    readonly heaps: int[] = [];

    // The paging thread's: the queue and the commitment list it's in (-1: none).
    queue: int = -1;
    list: int = -1;
    ignoreBudget: boolean = false;
    trimLimit: int = TrimPass.None;

    // Its reserved texture, and that one's tiling; false on failure.
    create(device: PagingDevice): boolean {
        const texture = device.addPagedTexture(this.width, this.height, this.levels, this.format);
        if (texture < 0) {
            return false;
        }
        this.standardMips = device.getStandardMipCount(texture);
        this.packedMips = device.getPackedMipCount(texture);
        this.packedTiles = device.getPackedMipTileCount(texture);
        for (let mip = 0; mip < this.standardMips; mip++) {
            this.tilesWide.push(device.getMipTilesWide(texture, mip));
            this.tilesHigh.push(device.getMipTilesHigh(texture, mip));
            this.heaps.push(0);
        }
        this.tilesWide.push(this.packedTiles);
        this.tilesHigh.push(1);
        this.heaps.push(0);
        return true;
    }

    mipOf(level: int): int {
        return least(level, this.standardMips);
    }

    tiles(mip: int): int {
        return this.tilesWide[mip] * this.tilesHigh[mip];
    }

    heapsNeeded(mip: int): int {
        const tiles = this.tiles(mip);
        const full = tiles + TILES_PER_HEAP - 1;
        return (full - full % TILES_PER_HEAP) / TILES_PER_HEAP;
    }

    // The least detailed mip, which is never evicted.
    lastMip(): int {
        return this.packedMips != 0 ? this.standardMips : this.standardMips - 1;
    }

    // The file's: a legacy or DX10 header, BC1 or 8-bit RGBA. False if it's something else.
    readDds(bytes: ModelBytes): boolean {
        if (bytes.size < 128 || bytes.int(0) != 0x20534444) { // "DDS "
            return false;
        }
        this.height = bytes.int(12);
        this.width = bytes.int(16);
        this.levels = most(bytes.int(28), 1);
        if (this.width < 1 || this.height < 1 || this.width > LARGEST_SIZE || this.height > LARGEST_SIZE || this.levels >= MAX_MIP_COUNT) {
            return false;
        }
        const fourCC = bytes.int(84);
        let offset: number = 128.0;
        this.format = 0;
        if (fourCC == 0x31545844) { // "DXT1"
            this.format = FORMAT_BC1;
        } else if (fourCC == 0x30315844 && bytes.size >= 148) { // "DX10"
            this.format = bytes.int(128);
            offset = 148.0;
        } else if (bytes.int(88) == 32) {
            this.format = FORMAT_RGBA8;
        }
        if (this.format != FORMAT_BC1 && this.format != FORMAT_RGBA8) {
            return false;
        }
        for (let level = 0; level < this.levels; level++) {
            const width = most(this.width >> level, 1);
            const height = most(this.height >> level, 1);
            const size: number = this.format == FORMAT_BC1 ? <number>((width + 3) >> 2) * ((height + 3) >> 2) * 8 : <number>width * height * 4;
            if (!bytes.fits(offset, size)) {
                return false;
            }
            this.levelOffsets.push(<int>offset);
            offset += size;
        }
        return true;
    }

    // An 8 x 8 checkerboard of the image's color and a gray with a subtle gradient from the top left corner to the bottom right.
    private fillGenerated(level: int, rowPitch: int, dst: Ref<u8>) {
        // Red, orange, yellow, green, cyan, blue, magenta, black: 0xBBGGRR.
        const colors: int[] = [0x0000ff, 0x0088ff, 0x00ffff, 0x009900, 0xffff00, 0xff0000, 0xff00ff, 0x000000];
        const color = colors[this.generated % 8];
        const width = most(this.width >> level, 1);
        const height = most(this.height >> level, 1);
        const cellWidth = most(width >> 3, 1);
        const cellHeight = most(height >> 3, 1);
        const row: int[] = [];
        row.length = width;
        // A row of cells is the same row of texels all through.
        for (let y = 0; y < height; y++) {
            if (y % cellHeight == 0) {
                const down = (y - y % cellHeight) / cellHeight;
                for (let x = 0; x < width; x++) {
                    const across = (x - x % cellWidth) / cellWidth;
                    const shade = (((across + down) << 3) + 0x88) & 0xff;
                    const texel = across % 2 == down % 2 ? color : (shade << 16) | (shade << 8) | shade;
                    row[x] = texel | (0xff << 24);
                }
            }
            memcpy(<Opaque>dst[y * rowPitch], <Opaque>Ref(row[0]), <index>(width * 4));
        }
    }

    // Writes a level's contents: rows of rowSize bytes, rowPitch apart.
    fill(level: int, rows: int, rowPitch: int, rowSize: int, dst: Ref<u8>) {
        if (this.generated >= 0) {
            this.fillGenerated(level, rowPitch, dst);
            return;
        }
        const first = this.levelOffsets[level];
        const file = this.file;
        if (file == null) {
            return;
        }
        for (let row = 0; row < rows; row++) {
            file.copy(first + row * rowSize, rowSize, <Opaque>dst[row * rowPitch]);
        }
    }
}

// What the render thread and the paging thread share.
@final
class PagingLink {
    // Hands the paging thread the images, once.
    readonly images = new MessageQueue<PagedImage>();
    // Images whose levels changed, or BUDGET_CHANGED.
    readonly submissions = new MessageQueue<int>();
    readonly state: Int32Array;

    constructor(imageCount: int) {
        this.state = new Int32Array(SET_WORDS + imageCount * IMAGE_WORDS);
    }

    get(word: int): int {
        return Atomics.load(this.state, word);
    }

    set(word: int, value: int) {
        Atomics.store(this.state, word, value);
    }

    getOf(image: int, word: int): int {
        return Atomics.load(this.state, SET_WORDS + image * IMAGE_WORDS + word);
    }

    setOf(image: int, word: int, value: int) {
        Atomics.store(this.state, SET_WORDS + image * IMAGE_WORDS + word, value);
    }

    // SETTLED's or WAITING's new value, which waitIdle looks at.
    announce(word: int, value: int) {
        Atomics.store(this.state, word, value);
        Atomics.add(this.state, CHANGES, 1);
        Atomics.notify(this.state, CHANGES);
    }

    submit(submission: int) {
        Atomics.add(this.state, SUBMITTED, 1);
        this.submissions.push(submission);
    }

    updateMemory(device: PagingDevice) {
        const usage = device.getVideoMemoryUsage();
        const budget = device.getVideoMemoryBudget();
        if (usage < 0.0 || budget < 0.0) {
            return;
        }
        const override = this.get(OVERRIDE);
        this.set(USAGE, <int>Math.ceil(usage / KB));
        this.set(BUDGET, override != 0 ? override : <int>Math.floor(budget / KB));
    }

    waitIdle(timeoutMs: int): boolean {
        const deadline = performance.now() + timeoutMs;
        while (true) {
            const changes = this.get(CHANGES);
            if (this.get(WAITING) != 0 || this.get(SETTLED) == this.get(SUBMITTED)) {
                return true;
            }
            const left = deadline - performance.now();
            if (left <= 0.0) {
                return false;
            }
            Atomics.wait(this.state, CHANGES, changes, left);
        }
    }

    // The level to draw from instead of a requested one. The frame is marked before the level is checked once more, and the
    // paging thread restricts a level before it looks at its mark: so either it sees the mark and waits, or this sees the
    // restriction.
    reference(image: int, requested: int, standardMips: int, frame: int): int {
        while (true) {
            const level = this.usable(image, requested);
            this.setOf(image, FRAMES + least(level, standardMips), frame);
            if (this.usable(image, requested) <= level) {
                return level;
            }
        }
    }

    private usable(image: int, requested: int): int {
        return most(most(requested, this.getOf(image, RESIDENT)), this.getOf(image, RESTRICTION));
    }
}

// The paging thread's.
@final
class Pager {
    private readonly images: PagedImage[] = [];
    // The images waiting in each priority's queue, and those with each most detailed resident mip.
    private readonly queues: int[][] = [];
    private readonly lists: int[][] = [];
    // The submissions taken.
    private taken: int = 0;

    constructor(private readonly link: Shared<PagingLink>, private readonly device: PagingDevice) {
        for (let i = 0; i < PRIORITY_COUNT; i++) {
            this.queues.push([]);
        }
        for (let i = 0; i < MAX_MIP_COUNT; i++) {
            this.lists.push([]);
        }
    }

    // Until it's woken to stop.
    run(): int {
        while (true) {
            const image = this.link.value.images.take(0);
            if (image == undefined) {
                break;
            }
            this.images.push(image);
        }
        let more = false;
        while (true) {
            if (!more) {
                this.link.value.announce(SETTLED, this.taken);
            }
            const woken = this.device.waitForWork(more ? 0 : -1);
            if (woken == WOKEN_STOP) {
                return 0;
            }
            if (woken != WOKEN_TIMEOUT) {
                this.link.value.announce(SETTLED, -1);
            }
            if (woken == WOKEN_BUDGET) {
                this.budgetChanged();
            }
            this.takeSubmissions();
            more = this.pageOne();
        }
    }

    private takeSubmissions() {
        while (true) {
            const submission = this.link.value.submissions.take(0);
            if (submission == undefined) {
                return;
            }
            this.taken++;
            if (submission == BUDGET_CHANGED) {
                this.budgetChanged();
            } else {
                this.prioritize(submission);
            }
        }
    }

    // Pages in the next level of the most urgent image; false if there's nothing to do, or it failed.
    private pageOne(): boolean {
        const image = this.select();
        if (image < 0) {
            return false;
        }
        const done = this.pageIn(image);
        this.prioritize(image);
        this.link.value.updateMemory(this.device);
        if (this.usage() > this.budget()) {
            this.trim(this.images[image].trimLimit, this.budget());
        }
        return done;
    }

    private budgetChanged() {
        this.link.value.updateMemory(this.device);
        if (this.usage() > this.budget()) {
            this.trim(TrimPass.Visible, this.budget());
        }
    }

    private usage(): int {
        return this.link.value.get(USAGE);
    }

    private budget(): int {
        return this.link.value.get(BUDGET);
    }

    // The first image of the most urgent queue whose next level fits in the budget (with a bias growing with lower
    // priorities), once less urgent levels are trimmed to make room; -1: none.
    private select(): int {
        for (let i = 0; i < PRIORITY_COUNT; i++) {
            if (this.queues[i].length == 0) {
                continue;
            }
            const image = this.queues[i][0];
            const paged = this.images[image];
            if (!paged.ignoreBudget) {
                const next = most(this.link.value.getOf(image, RESIDENT) - 1, 0);
                const size = next < paged.standardMips ? paged.tiles(next) * TILE_KB : 0;
                const room = size + BIAS_KB + PRIORITY_BIAS_KB * i;
                // (Clamped: the sample's subtraction underflows under small budget overrides.)
                if (this.usage() > this.budget() - room && !this.trim(paged.trimLimit, most(this.budget() - room, 0))) {
                    continue;
                }
            }
            this.leaveQueue(image);
            this.images[image].ignoreBudget = false;
            return image;
        }
        return -1;
    }

    private leaveQueue(image: int) {
        const queue = this.images[image].queue;
        if (queue >= 0) {
            this.queues[queue].splice(this.queues[queue].indexOf(image), 1);
            this.images[image].queue = -1;
        }
    }

    private enqueue(image: int, queue: int, trimLimit: int) {
        this.queues[queue].push(image);
        this.images[image].queue = queue;
        this.images[image].trimLimit = trimLimit;
    }

    // Puts an image into the queue its next level belongs in (see Priority).
    private prioritize(image: int) {
        const resident = this.link.value.getOf(image, RESIDENT);
        const visible = this.link.value.getOf(image, VISIBLE);
        const prefetch = this.link.value.getOf(image, PREFETCH);
        this.leaveQueue(image);
        const packedMissing = resident > this.images[image].lastMip();
        if (packedMissing && prefetch != NO_MIP) {
            this.enqueue(image, Priority.VeryHigh, TrimPass.Visible);
            this.images[image].ignoreBudget = true;
        } else if (visible < resident) {
            this.enqueue(image, Priority.High, TrimPass.NonVisible);
        } else if (packedMissing) {
            this.queues[Priority.Medium].unshift(image);
            this.images[image].queue = Priority.Medium;
            this.images[image].trimLimit = TrimPass.Visible;
            this.images[image].ignoreBudget = true;
        } else if (prefetch < resident) {
            this.enqueue(image, Priority.Medium, TrimPass.NonPrefetchable);
        } else if (resident != 0) {
            this.enqueue(image, Priority.Low, TrimPass.None);
        }
    }

    // An image's most detailed resident level is another now. (The level before the restriction: see PagingLink.reference.)
    private setResident(image: int, level: int) {
        this.link.value.setOf(image, RESIDENT, level);
        const list = this.images[image].list;
        if (list >= 0) {
            this.lists[list].splice(this.lists[list].indexOf(image), 1);
        }
        this.lists[level].push(image);
        this.images[image].list = level;
    }

    // Evicts the most detailed levels, the most detailed first, in passes of increasing reach (levels no one prefetches, then no
    // one sees, then visible ones), until the usage is under target. Levels the render thread drew from are evicted once the GPU
    // is done with that frame; rendering is restricted from them first. False if there wasn't enough.
    private trim(limit: int, target: int): boolean {
        for (let pass: int = TrimPass.NonPrefetchable; pass <= limit; pass++) {
            for (let mip = 0; mip < MAX_MIP_COUNT; mip++) {
                let at = 0;
                while (at < this.lists[mip].length) {
                    const image = this.lists[mip][at];
                    at++;
                    if (mip >= this.images[image].lastMip()) {
                        continue;
                    }
                    if (pass == TrimPass.Visible || mip < this.link.value.getOf(image, pass == TrimPass.NonVisible ? VISIBLE : PREFETCH)) {
                        this.link.value.setOf(image, RESTRICTION, mip + 1);
                    }
                    if (this.link.value.getOf(image, RESTRICTION) <= mip) {
                        continue;
                    }
                    if (!this.waitForFrame(this.link.value.getOf(image, FRAMES + mip))) {
                        return false;
                    }
                    this.evict(image, mip);
                    // (It left this list.)
                    at--;
                    this.link.value.updateMemory(this.device);
                    if (this.usage() < target) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    // False if it's to stop first.
    private waitForFrame(frame: int): boolean {
        if (this.device.getFinishedFrame() >= frame) {
            return true;
        }
        this.link.value.announce(WAITING, 1);
        const finished = this.device.waitForFrame(frame) != 0;
        this.link.value.announce(WAITING, 0);
        return finished;
    }

    private evict(image: int, mip: int) {
        for (let heap = 0; heap < this.images[image].heaps[mip]; heap++) {
            if (this.device.evictMipHeap(image, mip, heap) == 0) {
                console.error(`Failed to evict mip ${mip}`);
            }
        }
        this.setResident(image, mip + 1);
        this.link.value.setOf(image, RESTRICTION, 0);
        this.prioritize(image);
    }

    // The next more detailed level: made resident again if its heaps were evicted, else loaded.
    private pageIn(image: int): boolean {
        const level = this.link.value.getOf(image, RESIDENT) - 1;
        const mip = this.images[image].mipOf(level);
        const heaps = this.images[image].heaps[mip];
        if (level >= this.images[image].standardMips || heaps < this.images[image].heapsNeeded(mip)) {
            return this.load(image, level, mip);
        }
        for (let heap = 0; heap < heaps; heap++) {
            if (this.device.makeMipHeapResident(image, mip, heap) == 0) {
                console.error(`Failed to make mip ${level} resident`);
                for (let made = 0; made < heap; made++) {
                    this.device.evictMipHeap(image, mip, made);
                }
                return false;
            }
        }
        this.setResident(image, level);
        this.link.value.setOf(image, RESTRICTION, 0);
        return true;
    }

    // Makes a level's heaps if they're missing, maps its tiles to them and uploads its contents.
    private load(image: int, level: int, mip: int): boolean {
        const tiles = this.images[image].tiles(mip);
        const tilesWide = this.images[image].tilesWide[mip];
        const needed = this.images[image].heapsNeeded(mip);
        for (let heap = this.images[image].heaps[mip]; heap < needed; heap++) {
            const kb = least(tiles * TILE_KB - heap * HEAP_KB, HEAP_KB);
            if (this.device.addMipHeap(image, mip, kb * 1024) == 0) {
                console.error("Failed to create a D3D12 heap");
                return false;
            }
            this.images[image].heaps[mip] = heap + 1;
        }
        const dst = this.device.beginLevelUpload(image, level);
        if (dst == null) {
            return false;
        }
        // Packed mips are one range of tiles, which starts at the first packed mip's subresource (the sample passes the level's
        // own, which the debug layer rejects).
        for (let heap = 0; heap < needed; heap++) {
            const first = heap * TILES_PER_HEAP;
            const x = first % tilesWide;
            this.device.mapMipTiles(image, mip, x, (first - x) / tilesWide, least(tiles - first, TILES_PER_HEAP), heap);
        }
        const rows = this.device.getLevelUploadRowCount();
        const rowPitch = this.device.getLevelUploadRowPitch();
        const rowSize = this.device.getLevelUploadRowSize();
        this.images[image].fill(level, rows, rowPitch, rowSize, dst);
        if (this.device.finishLevelUpload() == 0) {
            console.error(`Failed to upload level ${level}`);
            return false;
        }
        this.setResident(image, level);
        return true;
    }
}

function page(link: Shared<PagingLink>, device: PagingDevice): int {
    const pager = new Pager(link, device);
    return pager.run();
}

function startPaging(link: Shared<PagingLink>, device: PagingDevice): ThreadHandle<int> {
    return Thread.spawn((): int => page(link, device));
}

// The render thread's side.
@final
export class PagedImageSet {
    private readonly link: Shared<PagingLink>;
    private thread: ThreadHandle<int> | null = null;
    private readonly widths: int[] = [];
    private readonly heights: int[] = [];
    private readonly mipCounts: int[] = [];
    private readonly standardMips: int[] = [];
    private frame: int = 0;

    private constructor(private readonly device: PagingDevice, imageCount: int) {
        this.link = new Shared(new PagingLink(imageCount));
    }

    // The image of a DDS file (BC1 or RGBA8, with its levels; skipped if it can't be read) then generatedCount 4096 x 4096
    // checkerboards of 13 levels, with a paging thread at work on them. Null if the device isn't a D3D12 one with tiled
    // resources. Destroy it before the app.
    static create(app: App, ddsPath: string, generatedCount: int): PagedImageSet | null {
        const device = PagingDevice.create(app.getNvrhiDevice());
        if (device.isNull()) {
            return null;
        }
        const set = new PagedImageSet(device, generatedCount + 1);
        set.addFile(app, ddsPath);
        for (let i = 0; i < generatedCount; i++) {
            const image = new PagedImage();
            image.generated = i;
            image.levels = GENERATED_LEVELS;
            image.width = 1 << (GENERATED_LEVELS - 1);
            image.height = image.width;
            set.add(image);
        }
        set.start();
        return set;
    }

    private addFile(app: App, path: string) {
        const file = app.loadBinaryFile(path);
        if (file.isNull()) {
            console.error(`Cannot load ${path}`);
            return;
        }
        const bytes = new ModelBytes(<Ref<u8>>file.getData(), file.getSize());
        app.releaseObject(file.handle);
        const image = new PagedImage();
        if (!image.readDds(bytes)) {
            console.error(`Cannot load ${path}: not a BC1 or RGBA8 DDS file with its levels`);
            return;
        }
        image.file = bytes;
        this.add(image);
    }

    private add(image: PagedImage) {
        if (!image.create(this.device)) {
            return;
        }
        const index = this.widths.length;
        const mipCount = image.standardMips + image.packedMips;
        this.widths.push(image.width);
        this.heights.push(image.height);
        this.mipCounts.push(mipCount);
        this.standardMips.push(image.standardMips);
        this.link.value.setOf(index, RESIDENT, mipCount);
        this.link.value.setOf(index, VISIBLE, NO_MIP);
        this.link.value.setOf(index, PREFETCH, NO_MIP);
        this.link.value.images.push(image);
        this.link.value.submit(index);
    }

    private start() {
        this.link.value.updateMemory(this.device);
        this.link.value.announce(SETTLED, -1);
        this.thread = startPaging(this.link, this.device);
        this.device.wakeForWork();
    }

    // Stops the paging thread, waits for the GPU and frees the images.
    destroy() {
        const thread = this.thread;
        if (thread != null) {
            this.device.wakeToStop();
            thread.join();
            this.thread = null;
        }
        this.device.destroy();
    }

    getCount(): int {
        return this.widths.length;
    }

    // An image's size, level count and texture (NVRHI's handle, the set's: don't release it).
    getWidth(image: int): int {
        return this.widths[image];
    }

    getHeight(image: int): int {
        return this.heights[image];
    }

    getMipCount(image: int): int {
        return this.mipCounts[image];
    }

    getTexture(image: int): TextureHandle {
        return this.device.getPagedTexture(image);
    }

    // The most detailed level resident (the level count: none yet).
    getResidentMip(image: int): int {
        return this.link.value.getOf(image, RESIDENT);
    }

    // Starts a render frame: the previous one's commands, submitted by now, are marked on the graphics queue (the paging thread
    // waits for that before evicting what it drew).
    beginFrame() {
        if (this.frame > 0) {
            this.device.markFrameEnd(this.frame);
        }
        this.frame++;
    }

    // An image's visible level and level to prefetch (15: none); the paging thread reprioritizes it when they change.
    setMips(image: int, visibleMip: int, prefetchMip: int) {
        if (this.link.value.getOf(image, VISIBLE) != visibleMip || this.link.value.getOf(image, PREFETCH) != prefetchMip) {
            this.link.value.setOf(image, VISIBLE, visibleMip);
            this.link.value.setOf(image, PREFETCH, prefetchMip);
            this.link.value.submit(image);
            this.device.wakeForWork();
        }
    }

    // The level this frame draws an image from for the requested one (no more detailed than resident or trimming allows), kept
    // resident until the GPU has finished the frame.
    reference(image: int, requestedMip: int): int {
        return this.link.value.reference(image, least(requestedMip, this.mipCounts[image] - 1), this.standardMips[image], this.frame);
    }

    // Local video memory usage and budget (bytes, in whole KB; the override applied), as the paging thread last saw them.
    getUsage(): number {
        return this.link.value.get(USAGE) * KB;
    }

    getBudget(): number {
        return this.link.value.get(BUDGET) * KB;
    }

    // The budget to keep to instead of the kernel's (bytes, in whole KB; 0: the kernel's).
    setBudgetOverride(bytes: number) {
        this.link.value.set(OVERRIDE, <int>Math.floor(bytes / KB));
        this.link.value.submit(BUDGET_CHANGED);
        this.device.wakeForWork();
    }

    getBudgetOverride(): number {
        return this.link.value.get(OVERRIDE) * KB;
    }

    // Waits up to timeoutMs for the paging thread to run out of work (or to wait for frames); whether it did.
    waitIdle(timeoutMs: int): boolean {
        return this.link.value.waitIdle(timeoutMs);
    }
}
