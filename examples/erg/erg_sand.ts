/// <reference path="../../core/nri/nri_interop.d.ts" />
// The sand the creature moves, on the GPU (shaders/erg_sand.hlsl): how much higher or lower it is than the dunes, in two
// windows around the creature's head, a fine one for what is near and a coarse one for its trail. It knows the body as
// footprints (erg_tread.ts), and nothing of the ride or the ground.

import {
    NriBuffer, NriCommandBuffer, NriDescriptor, NriDescriptorPool, NriDescriptorSet, NriDevice, NriPipeline, NriPipelineLayout,
    NriPipelineLayoutDesc, NriQueue, NriTexture
} from "../../core/nri";
import { halfToFloat } from "../../core/nri_hdr_test_image";
import { MAX_STEPS, SEGMENTS } from "./erg_ride";
import { Footprint } from "./erg_tread";

export const SAND_STEP = 1.0 / 30.0;
/** A step of the sand is this many of the ride's. */
export const RIDE_STEPS: int = 3;
/** The most steps a frame takes: what the ride's most come to. */
export const SAND_STEPS: int = Math.ceil(MAX_STEPS / RIDE_STEPS);

/** The windows, SAND_WINDOW x SAND_WINDOW texels each, and a texel's size in metres. */
export const SAND_WINDOWS: int = 2;
export const SAND_WINDOW: int = 1024;
export const SAND_SPACING: number[] = [0.25, 2.0];

// How far past its footprints the body moves sand (erg_sand.hlsl's reaches), and some.
const REACH = 24.0;

// Each window has three states: the two between which the sand is shown, and the work of a step.
const STATES: int = 3;
const TEXELS: int = SAND_WINDOW * SAND_WINDOW;
const STATE_BYTES: int = TEXELS * 8;
const GROUPS: int = SAND_WINDOW / 8;

// The way ridden while the mound's lumps change once, metres, and after how many changes they repeat (erg_sand.hlsl's).
const LUMPS_RIDDEN = 8.0;
const LUMPS_REPEAT = 1024.0;

const SHOWN_FORMAT = NriFormat.RGBA16_SFLOAT;
const SHOWN_PITCH: int = SAND_WINDOW * 8;

const CONSTANTS_SIZE: int = 256;
const CONSTANT_FLOATS: int = 24;
const FOOT_FLOATS: int = 12;
const FEET_BYTES: int = SEGMENTS * FOOT_FLOATS * 4;

@final
export class ErgSand {
    private buffer: NriBuffer | null = null;
    private storage: NriDescriptor | null = null;
    private constantBuffer: NriBuffer | null = null;
    private feetBuffer: NriBuffer | null = null;
    private pool: NriDescriptorPool | null = null;
    private layout: NriPipelineLayout | null = null;
    private pressPipeline: NriPipeline | null = null;
    private slidePipeline: NriPipeline | null = null;
    // a frame's: a set a window and a step
    private readonly sets: NriDescriptorSet[] = [];
    private readonly views: NriDescriptor[] = [];
    // what is shown, a layer a window; a frame's sets for it, a window each
    private shown: NriTexture | null = null;
    private shownStorage: NriDescriptor | null = null;
    private shownView: NriDescriptor | null = null;
    private showPipeline: NriPipeline | null = null;
    private readonly showSets: NriDescriptorSet[] = [];
    // whether the ground may read it now (else it is written)
    private shownReadable: boolean = false;
    /** The middle of the windows shown. */
    centreX: number = 0.0;
    centreZ: number = 0.0;

    // which of a window's states is which: from, to, work (3 a window)
    private readonly states: int[] = [0, 1, 2, 0, 1, 2];
    // the first texel of the window each state is of (x, z a state, 3 states a window), and whether it is of any
    private readonly firstX: int[] = [0, 0, 0, 0, 0, 0];
    private readonly firstZ: int[] = [0, 0, 0, 0, 0, 0];
    private readonly valid: boolean[] = [false, false, false, false, false, false];
    // the frame's steps so far
    private slot: int = 0;
    private taken: int = 0;

    private readonly constants: f32[] = [];
    private readonly feet: f32[] = [];
    // x and z at least, x and z at most, from the head
    private readonly bounds: number[] = [0.0, 0.0, 0.0, 0.0];

    // tests: the sand put in, and read back
    private loaded: NriBuffer | null = null;
    private readonly readbacks: NriBuffer[] = [];
    private readonly texels: f32[] = [];
    private readWindow: int = 0;
    private readonly shownReadbacks: NriBuffer[] = [];
    private readonly halves: int[] = [];

    /** folder: the shaders', dxil or spirv. */
    init(device: NriDevice, queue: NriQueue, folder: string, queuedFrameNum: int): boolean {
        for (let i = 0; i < CONSTANT_FLOATS; i++) {
            this.constants.push(0.0);
        }
        for (let i = 0; i < SEGMENTS * FOOT_FLOATS; i++) {
            this.feet.push(0.0);
        }
        const desc = NriPipelineLayoutDesc.create();
        desc.addRange(0, 0, 1, NriDescriptorType.ConstantBuffer, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.StructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 0, 1, NriDescriptorType.StorageStructuredBuffer, NriStage.Compute, NriRangeFlags.None);
        desc.addRange(0, 1, 1, NriDescriptorType.StorageTexture, NriStage.Compute, NriRangeFlags.None);
        const layout = device.createPipelineLayoutFromDesc(desc);
        desc.destroy();
        this.layout = layout;
        const steps = queuedFrameNum * SAND_STEPS;
        // (a frame's steps, then what it shows; each window has the footprints that reach into it)
        const all = steps + queuedFrameNum;
        const sets = all * SAND_WINDOWS;
        const buffer = device.createUninitializedStorageBuffer(queue, SAND_WINDOWS * STATES * STATE_BYTES, 8, NriBufferState.Storage);
        const constantBuffer = device.createHostBuffer(sets * CONSTANTS_SIZE, NriBufferUsage.ConstantBuffer);
        const feetBuffer = device.createHostBufferWithStride(sets * FEET_BYTES, NriBufferUsage.StructuredBuffer, FOOT_FLOATS * 4);
        const pool = device.createDescriptorPoolWithBuffers(sets, 0, sets, 0, sets, sets, sets, 0);
        const shown = device.createStorageTextureArray(queue, SAND_WINDOW, SAND_WINDOW, SAND_WINDOWS, SHOWN_FORMAT);
        this.buffer = buffer;
        this.constantBuffer = constantBuffer;
        this.feetBuffer = feetBuffer;
        this.pool = pool;
        this.shown = shown;
        if (!layout || !buffer || !constantBuffer || !feetBuffer || !pool || !shown) {
            return false;
        }
        this.pressPipeline = device.createComputePipeline(layout, `shaders/erg/${folder}/erg_sand_sand_press_cs.bin`, "sand_press_cs");
        this.slidePipeline = device.createComputePipeline(layout, `shaders/erg/${folder}/erg_sand_sand_slide_cs.bin`, "sand_slide_cs");
        this.showPipeline = device.createComputePipeline(layout, `shaders/erg/${folder}/erg_sand_sand_show_cs.bin`, "sand_show_cs");
        const storage = buffer.createStructuredView(1);
        this.storage = storage;
        const shownStorage = shown.createStorageArrayView(SHOWN_FORMAT);
        this.shownStorage = shownStorage;
        this.shownView = shown.createArrayView(SHOWN_FORMAT);
        if (!this.pressPipeline || !this.slidePipeline || !this.showPipeline || !storage) {
            return false;
        }
        for (let i = 0; i < all; i++) {
            for (let w = 0; w < SAND_WINDOWS; w++) {
                const feet = feetBuffer.createStructuredRangeView((i * SAND_WINDOWS + w) * FEET_BYTES, FEET_BYTES, 0);
                const constants = constantBuffer.createConstantView((i * SAND_WINDOWS + w) * CONSTANTS_SIZE, CONSTANTS_SIZE);
                const set = pool.allocateDescriptorSet(layout, 0, 0);
                if (!feet || !constants || !set) {
                    return false;
                }
                set.updateDescriptor(0, 0, constants);
                set.updateDescriptor(1, 0, feet);
                set.updateDescriptor(2, 0, storage);
                set.updateDescriptor(3, 0, shownStorage);
                this.views.push(constants);
                this.views.push(feet);
                if (i < steps) {
                    this.sets.push(set);
                } else {
                    this.showSets.push(set);
                }
            }
        }
        return true;
    }

    /** A frame's steps begin: `slot` is its place among the queued frames. */
    begin(slot: int) {
        this.slot = slot;
        this.taken = 0;
    }

    /** A step of SAND_STEP, the windows around the head at (headX, headZ): SAND_STEPS a frame at most. ridden: how far the
     * body has come, metres, which the lumps before its head go by; fade: the wind blows. */
    step(commandBuffer: NriCommandBuffer, headX: number, headZ: number, feet: Footprint[], ridden: number, fade: boolean) {
        const buffer = this.buffer;
        const pool = this.pool;
        const layout = this.layout;
        const pressPipeline = this.pressPipeline;
        const slidePipeline = this.slidePipeline;
        const constantBuffer = this.constantBuffer;
        const feetBuffer = this.feetBuffer;
        if (!buffer || !pool || !layout || !pressPipeline || !slidePipeline || !constantBuffer || !feetBuffer) {
            return;
        }
        if (this.taken >= SAND_STEPS) {
            throw new Error("More steps of the sand in a frame than there is room for");
        }
        const index = this.slot * SAND_STEPS + this.taken;
        this.taken++;
        this.makeShownWritable(commandBuffer);
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(layout);
        // (the fine window first: its new texels come from the coarse one as it was)
        for (let w = 0; w < SAND_WINDOWS; w++) {
            const from = this.states[3 * w];
            const to = this.states[3 * w + 1];
            const work = this.states[3 * w + 2];
            const x = this.first(w, headX);
            const z = this.first(w, headZ);
            const reaching = this.writeFeet(feetBuffer, index * SAND_WINDOWS + w, w, headX, headZ, feet);
            this.writeConstants(w, x, z, to, work, from, headX, headZ, reaching, ridden, fade);
            constantBuffer.write((index * SAND_WINDOWS + w) * CONSTANTS_SIZE, Ref(this.constants[0]), CONSTANT_FLOATS * 4);
            commandBuffer.setComputeDescriptorSet(0, this.sets[index * SAND_WINDOWS + w]);
            commandBuffer.setPipeline(pressPipeline);
            commandBuffer.dispatch(GROUPS, GROUPS, 1);
            commandBuffer.bufferBarrier(buffer, NriBufferState.Storage, NriBufferState.Storage);
            commandBuffer.setPipeline(slidePipeline);
            commandBuffer.dispatch(GROUPS, GROUPS, 1);
            commandBuffer.bufferBarrier(buffer, NriBufferState.Storage, NriBufferState.Storage);
            this.states[3 * w] = to;
            this.states[3 * w + 1] = from;
            this.firstX[3 * w + from] = x;
            this.firstZ[3 * w + from] = z;
            this.valid[3 * w + from] = true;
        }
    }

    /**
     * What is seen of the sand written to the texture view() is of: `fraction` of the way from the last step but one to
     * the last, with the body at `feet`, `ridden` metres on, its head at (headX, headZ). After the frame's steps.
     */
    show(commandBuffer: NriCommandBuffer, headX: number, headZ: number, fraction: number, feet: Footprint[], ridden: number) {
        const buffer = this.buffer;
        const shown = this.shown;
        const pool = this.pool;
        const layout = this.layout;
        const pipeline = this.showPipeline;
        const constantBuffer = this.constantBuffer;
        const feetBuffer = this.feetBuffer;
        if (!buffer || !shown || !pool || !layout || !pipeline || !constantBuffer || !feetBuffer) {
            return;
        }
        // (after all the frames' steps)
        const index = this.sets.length / SAND_WINDOWS + this.slot;
        this.makeShownWritable(commandBuffer);
        commandBuffer.setDescriptorPool(pool);
        commandBuffer.setComputePipelineLayout(layout);
        commandBuffer.setPipeline(pipeline);
        for (let w = 0; w < SAND_WINDOWS; w++) {
            const from = 3 * w + this.states[3 * w];
            const to = 3 * w + this.states[3 * w + 1];
            const spacing = SAND_SPACING[w];
            const c = this.constants;
            c[0] = <f32>this.firstX[to];
            c[1] = <f32>this.firstZ[to];
            c[2] = <f32>spacing;
            c[3] = <f32>fraction;
            c[4] = <f32>this.firstX[from];
            c[5] = <f32>this.firstZ[from];
            c[6] = <f32>(this.valid[from] ? 1.0 : 0.0);
            c[7] = <f32>this.writeFeet(feetBuffer, index * SAND_WINDOWS + w, w, headX, headZ, feet);
            c[12] = <f32>to;
            c[13] = <f32>from;
            c[16] = <f32>(headX - spacing * this.firstX[to]);
            c[17] = <f32>(headZ - spacing * this.firstZ[to]);
            c[18] = <f32>this.lumps(ridden);
            c[19] = <f32>w;
            for (let i = 0; i < 4; i++) {
                c[20 + i] = <f32>this.bounds[i];
            }
            constantBuffer.write((index * SAND_WINDOWS + w) * CONSTANTS_SIZE, Ref(c[0]), CONSTANT_FLOATS * 4);
            commandBuffer.setComputeDescriptorSet(0, this.showSets[this.slot * SAND_WINDOWS + w]);
            commandBuffer.dispatch(GROUPS, GROUPS, 1);
        }
        commandBuffer.textureBarrier(shown, NriTextureState.Storage, NriTextureState.VertexShaderResource);
        this.shownReadable = true;
        const fine = this.states[1];
        this.centreX = SAND_SPACING[0] * (this.firstX[fine] + SAND_WINDOW / 2);
        this.centreZ = SAND_SPACING[0] * (this.firstZ[fine] + SAND_WINDOW / 2);
    }

    // (the steps' descriptor sets hold it too, so it must be writable before them)
    private makeShownWritable(commandBuffer: NriCommandBuffer) {
        const shown = this.shown;
        if (shown && this.shownReadable) {
            commandBuffer.textureBarrier(shown, NriTextureState.VertexShaderResource, NriTextureState.Storage);
            this.shownReadable = false;
        }
    }

    /** What show() wrote, a layer a window: the height, its slopes along x and z, the freshness (0 to 1). */
    @lends("this")
    view(): NriDescriptor | null {
        return this.shownView;
    }

    // The first texel of window `w` around a head at `head`, along x or z.
    private first(w: int, head: number): int {
        const middle: int = Math.floor(head / SAND_SPACING[w] + 0.5);
        return middle - SAND_WINDOW / 2;
    }

    private writeConstants(w: int, x: int, z: int, read: int, work: int, write: int, headX: number, headZ: number, count: int, ridden: number, fade: boolean) {
        const c = this.constants;
        const spacing = SAND_SPACING[w];
        const old = 3 * w + read;
        const coarse = 3 + this.states[4];
        const fine = w == 0;
        c[0] = <f32>x;
        c[1] = <f32>z;
        c[2] = <f32>spacing;
        c[3] = <f32>(fade ? 1.0 : 0.0);
        c[4] = <f32>this.firstX[old];
        c[5] = <f32>this.firstZ[old];
        c[6] = <f32>(this.valid[old] ? 1.0 : 0.0);
        c[7] = <f32>count;
        c[8] = <f32>(fine ? this.firstX[coarse] : 0);
        c[9] = <f32>(fine ? this.firstZ[coarse] : 0);
        c[10] = <f32>(fine && this.valid[coarse] ? 1.0 : 0.0);
        c[11] = <f32>(fine ? SAND_SPACING[1] : 0.0);
        c[12] = <f32>old;
        c[13] = <f32>(3 * w + work);
        c[14] = <f32>(3 * w + write);
        c[15] = <f32>coarse;
        c[16] = <f32>(headX - spacing * x);
        c[17] = <f32>(headZ - spacing * z);
        c[18] = <f32>this.lumps(ridden);
        c[19] = 0.0;
        for (let i = 0; i < 4; i++) {
            c[20 + i] = <f32>this.bounds[i];
        }
    }

    // How many times the lumps have changed, `ridden` metres on.
    private lumps(ridden: number): number {
        const changes = ridden / LUMPS_RIDDEN;
        return changes - LUMPS_REPEAT * Math.floor(changes / LUMPS_REPEAT);
    }

    // The footprints that reach into window `w`, from the head, to place `index` of the buffer, and what they reach;
    // returns how many. The head's stays the first.
    private writeFeet(buffer: NriBuffer, index: int, w: int, headX: number, headZ: number, feet: Footprint[]): int {
        const d = this.feet;
        const b = this.bounds;
        b[0] = 1e9;
        b[1] = 1e9;
        b[2] = -1e9;
        b[3] = -1e9;
        const most = SAND_SPACING[w] * (SAND_WINDOW / 2 + 1) + REACH;
        let count = 0;
        for (let i = 0; i < feet.length; i++) {
            const f = feet[i];
            const x = f.x - headX;
            const z = f.z - headZ;
            if (Math.abs(x) > most || Math.abs(z) > most) {
                continue;
            }
            const at = count * FOOT_FLOATS;
            count++;
            d[at] = <f32>x;
            d[at + 1] = <f32>z;
            d[at + 2] = <f32>Math.sin(f.heading);
            d[at + 3] = <f32>(-Math.cos(f.heading));
            d[at + 4] = <f32>f.halfWidth;
            d[at + 5] = <f32>f.halfLength;
            d[at + 6] = <f32>f.clearLeft;
            d[at + 7] = <f32>f.clear;
            d[at + 8] = <f32>f.clearRight;
            d[at + 9] = <f32>f.ridge;
            b[0] = Math.min(b[0], x - REACH);
            b[1] = Math.min(b[1], z - REACH);
            b[2] = Math.max(b[2], x + REACH);
            b[3] = Math.max(b[3], z + REACH);
        }
        buffer.write(index * FEET_BYTES, Ref(d[0]), FEET_BYTES);
        return count;
    }

    /** Tests: both windows around (headX, headZ) as height(x, z) says, fresh where that isn't 0. Once, on an idle device. */
    load(device: NriDevice, commandBuffer: NriCommandBuffer, headX: number, headZ: number, height: (x: number, z: number) => number) {
        const staging = device.createHostBufferWithStride(SAND_WINDOWS * STATE_BYTES, NriBufferUsage.StructuredBuffer, 8);
        if (!staging) {
            throw new Error("No room to load the sand");
        }
        this.makeTexels();
        for (let w = 0; w < SAND_WINDOWS; w++) {
            const x0 = this.first(w, headX);
            const z0 = this.first(w, headZ);
            for (let k = 0; k < SAND_WINDOW; k++) {
                for (let i = 0; i < SAND_WINDOW; i++) {
                    const h = height(SAND_SPACING[w] * (x0 + i), SAND_SPACING[w] * (z0 + k));
                    const at = this.texel(x0 + i, z0 + k);
                    this.texels[at] = <f32>h;
                    this.texels[at + 1] = h != 0.0 ? 1.0 : 0.0;
                }
            }
            staging.write(w * STATE_BYTES, Ref(this.texels[0]), STATE_BYTES);
            const to = 3 * w + this.states[3 * w + 1];
            this.firstX[to] = x0;
            this.firstZ[to] = z0;
            this.valid[to] = true;
        }
        const buffer = this.buffer;
        if (!buffer) {
            throw new Error("There is no sand to load");
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.Storage, NriBufferState.CopyDestination);
        for (let w = 0; w < SAND_WINDOWS; w++) {
            commandBuffer.copyBufferRegion(buffer, (3 * w + this.states[3 * w + 1]) * STATE_BYTES, staging, w * STATE_BYTES, STATE_BYTES);
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.CopyDestination, NriBufferState.Storage);
        this.loaded = staging;
    }

    /** Tests: the sand after the last step, copied for read(). */
    readback(device: NriDevice, commandBuffer: NriCommandBuffer) {
        const buffer = this.buffer;
        if (!buffer) {
            return;
        }
        while (this.readbacks.length < SAND_WINDOWS) {
            const readback = device.createReadbackBuffer(STATE_BYTES);
            if (!readback) {
                throw new Error("No room to read the sand back");
            }
            this.readbacks.push(readback);
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.Storage, NriBufferState.CopySource);
        for (let w = 0; w < SAND_WINDOWS; w++) {
            commandBuffer.copyBufferRegion(this.readbacks[w], 0, buffer, (3 * w + this.states[3 * w + 1]) * STATE_BYTES, STATE_BYTES);
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.CopySource, NriBufferState.Storage);
    }

    /** Tests: window `w` as readback() copied it, once the GPU is idle, for heightAt() and freshAt(). */
    read(w: int): boolean {
        this.makeTexels();
        this.readWindow = w;
        return this.readbacks[w].readFloats(Ref(this.texels[0]), 2 * TEXELS) != 0;
    }

    /** Tests: what show() wrote, copied for readShown(). */
    readbackShown(device: NriDevice, commandBuffer: NriCommandBuffer) {
        const shown = this.shown;
        if (!shown) {
            return;
        }
        commandBuffer.textureBarrier(shown, NriTextureState.VertexShaderResource, NriTextureState.CopySource);
        for (let w = 0; w < SAND_WINDOWS; w++) {
            if (this.shownReadbacks.length <= w) {
                const readback = device.createReadbackBuffer(SHOWN_PITCH * SAND_WINDOW);
                if (!readback) {
                    throw new Error("No room to read back what is shown");
                }
                this.shownReadbacks.push(readback);
            }
            commandBuffer.readbackTextureLayerToBuffer(this.shownReadbacks[w], SHOWN_PITCH, shown, SAND_WINDOW, SAND_WINDOW, w);
        }
        commandBuffer.textureBarrier(shown, NriTextureState.CopySource, NriTextureState.VertexShaderResource);
    }

    /** Tests: window `w` as readbackShown() copied it, once the GPU is idle, for shownAt(). */
    readShown(w: int): boolean {
        while (this.halves.length < 2 * TEXELS) {
            this.halves.push(0);
        }
        this.readWindow = w;
        return this.shownReadbacks[w].readInts(Ref(this.halves[0]), 2 * TEXELS) != 0;
    }

    /** Tests: at the texel nearest to (x, z) in the window read, the height (0), a slope (1, 2) or the freshness (3). */
    shownAt(x: number, z: number, what: int): number {
        const at = this.nearest(x, z);
        return at < 0 ? 0.0 : halfToFloat((this.halves[at + (what >> 1)] >>> (16 * (what & 1))) & 0xFFFF);
    }

    /** Tests: a number that changes with anything in the window read. */
    sum(): number {
        let sum = 0.0;
        for (let i = 0; i < 2 * TEXELS; i++) {
            sum += this.texels[i] * (1.0 + i % 8191);
        }
        return sum;
    }

    /** Tests: the sand's height over the dunes at the texel nearest to (x, z), in the window read; 0 outside it. */
    heightAt(x: number, z: number): number {
        const at = this.nearest(x, z);
        return at < 0 ? 0.0 : this.texels[at];
    }

    freshAt(x: number, z: number): number {
        const at = this.nearest(x, z);
        return at < 0 ? 0.0 : this.texels[at + 1];
    }

    private nearest(x: number, z: number): int {
        const spacing = SAND_SPACING[this.readWindow];
        const i: int = Math.floor(x / spacing + 0.5);
        const k: int = Math.floor(z / spacing + 0.5);
        const to = 3 * this.readWindow + this.states[3 * this.readWindow + 1];
        const a = i - this.firstX[to];
        const b = k - this.firstZ[to];
        if (!this.valid[to] || a < 0 || b < 0 || a >= SAND_WINDOW || b >= SAND_WINDOW) {
            return -1;
        }
        return this.texel(i, k);
    }

    private texel(i: int, k: int): int {
        return 2 * ((k & (SAND_WINDOW - 1)) * SAND_WINDOW + (i & (SAND_WINDOW - 1)));
    }

    private makeTexels() {
        while (this.texels.length < 2 * TEXELS) {
            this.texels.push(0.0);
        }
    }

    destroy() {
        for (const view of this.views) {
            view.destroy();
        }
        const storage = this.storage;
        if (storage) {
            storage.destroy();
        }
        const pool = this.pool;
        if (pool) {
            pool.destroy();
        }
        for (const view of [this.shownStorage, this.shownView]) {
            if (view) {
                view.destroy();
            }
        }
        const shown = this.shown;
        if (shown) {
            shown.destroy();
        }
        for (const buffer of this.shownReadbacks) {
            buffer.destroy();
        }
        for (const pipeline of [this.pressPipeline, this.slidePipeline, this.showPipeline]) {
            if (pipeline) {
                pipeline.destroy();
            }
        }
        const layout = this.layout;
        if (layout) {
            layout.destroy();
        }
        for (const buffer of [this.buffer, this.constantBuffer, this.feetBuffer, this.loaded]) {
            if (buffer) {
                buffer.destroy();
            }
        }
        for (const buffer of this.readbacks) {
            buffer.destroy();
        }
    }
}
