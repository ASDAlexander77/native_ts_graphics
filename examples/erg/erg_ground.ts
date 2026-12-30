/// <reference path="../../core/nri/nri_interop.d.ts" />
// erg's ground on the GPU: the dunes' heights around the camera in three rings of tiles, built as the camera moves.
// Ring r has a height every 4^r metres, RING_TILES x RING_TILES tiles of TILE x TILE of them, wrapped: a tile's place
// in the buffer is its place on the ground modulo RING_TILES (shaders/erg.hlsl's heightAt).

import { NriBuffer, NriCommandBuffer, NriDescriptor, NriDevice, NriQueue } from "../../core/nri";
import { duneHeight } from "./erg_dunes";

export const RINGS: int = 3;
/** A ring is drawn this many of its cells to each side. */
export const RING_REACH: int = 160;

const TILE: int = 64;
const RING_TILES: int = 8;
const TILES: int = RINGS * RING_TILES * RING_TILES;
const TILE_BYTES: int = TILE * TILE * 4;
// A tile no nearer than this (in its ring's cells, from the camera to its near side) isn't read yet: the ring's reach,
// the camera's distance from the ring's middle and the neighbours the slopes are taken from.
const READ_REACH = 164.0;

@final
export class GroundTiles {
    /** The longest an update took, in ms (not the first), and the tiles that were built only when they were needed. */
    longest: number = 0.0;
    late: int = 0;
    /** The tiles built so far. */
    count: int = 0;

    private buffer: NriBuffer | null = null;
    private staging: NriBuffer | null = null;
    private view: NriDescriptor | null = null;
    // the tile at each place: its x and z on the ground (in tiles), once built
    private readonly tileX: int[] = [];
    private readonly tileZ: int[] = [];
    private readonly built: boolean[] = [];
    // this frame's uploads: the places filled, in the order of the staging buffer
    private readonly uploads: int[] = [];
    private readonly heightsBuilt: f32[] = [];
    private started: boolean = false;
    private complete: boolean = false;

    init(device: NriDevice, queue: NriQueue, queuedFrameNum: int): boolean {
        for (let i = 0; i < TILES; i++) {
            this.tileX.push(0);
            this.tileZ.push(0);
            this.built.push(false);
        }
        for (let i = 0; i < TILE * TILE; i++) {
            this.heightsBuilt.push(0.0);
        }
        const buffer = device.createUninitializedStorageBuffer(queue, TILES * TILE_BYTES, 4, NriBufferState.VertexAndComputeShaderResource);
        // (room for every tile: the first frame builds them all)
        const staging = device.createHostBufferWithStride(queuedFrameNum * TILES * TILE_BYTES, NriBufferUsage.StructuredBuffer, 4);
        if (!buffer || !staging) {
            return false;
        }
        this.view = buffer.createStructuredView(0);
        this.buffer = buffer;
        this.staging = staging;
        return this.view != null;
    }

    /**
     * Builds the tiles missing around the camera at (x, z), the nearest first, for the frame slot `slot`: all of them
     * the first time, then for about budgetMs, but always those that are read now.
     */
    update(slot: int, x: number, z: number, budgetMs: number) {
        const staging = this.staging;
        if (!staging) {
            return;
        }
        const start = Date.now();
        while (this.uploads.length > 0) {
            this.uploads.pop();
        }
        while (true) {
            // the nearest missing tile
            let nearest = 1e9;
            let ring: int = 0;
            let atX: int = 0;
            let atZ: int = 0;
            for (let r = 0; r < RINGS; r++) {
                const size = 1.0 * (1 << (2 * r)) * TILE;
                const firstX: int = Math.floor(x / size + 0.5) - 0.5 * RING_TILES;
                const firstZ: int = Math.floor(z / size + 0.5) - 0.5 * RING_TILES;
                for (let j = firstZ; j < firstZ + RING_TILES; j++) {
                    for (let i = firstX; i < firstX + RING_TILES; i++) {
                        const place = this.place(r, i, j);
                        if (this.built[place] && this.tileX[place] == i && this.tileZ[place] == j) {
                            continue;
                        }
                        const away = TILE * Math.max(Math.max(i - x / size, x / size - i - 1.0), Math.max(j - z / size, z / size - j - 1.0));
                        if (away < nearest) {
                            nearest = away;
                            ring = r;
                            atX = i;
                            atZ = j;
                        }
                    }
                }
            }
            if (nearest == 1e9) {
                this.complete = true;
                break;
            }
            const needed = nearest < READ_REACH;
            if (this.started && !needed && Date.now() - start >= budgetMs) {
                break;
            }
            if (this.started && needed) {
                this.late++;
            }
            this.build(staging, slot, ring, atX, atZ);
        }
        if (this.started) {
            this.longest = Math.max(this.longest, Date.now() - start);
        }
        this.started = true;
    }

    /** All the tiles are built again by the next update, as by the first (a test). */
    refill() {
        for (let i = 0; i < TILES; i++) {
            this.built[i] = false;
        }
        this.started = false;
    }

    /** Every tile around the camera was there after the last update. */
    ready(): boolean {
        return this.complete;
    }

    /** The tiles built by the last update, copied to where the shaders read them. */
    record(commandBuffer: NriCommandBuffer, slot: int) {
        const buffer = this.buffer;
        const staging = this.staging;
        if (!buffer || !staging || this.uploads.length == 0) {
            return;
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.VertexAndComputeShaderResource, NriBufferState.CopyDestination);
        for (let i = 0; i < this.uploads.length; i++) {
            commandBuffer.copyBufferRegion(buffer, this.uploads[i] * TILE_BYTES, staging, (slot * TILES + i) * TILE_BYTES, TILE_BYTES);
        }
        commandBuffer.bufferBarrier(buffer, NriBufferState.CopyDestination, NriBufferState.VertexAndComputeShaderResource);
    }

    /** The heights, for the shaders (t0). */
    @lends("this")
    heights(): NriDescriptor | null {
        return this.view;
    }

    destroy() {
        const view = this.view;
        if (view) {
            view.destroy();
        }
        const buffer = this.buffer;
        if (buffer) {
            buffer.destroy();
        }
        const staging = this.staging;
        if (staging) {
            staging.destroy();
        }
        this.view = null;
        this.buffer = null;
        this.staging = null;
    }

    private place(ring: int, x: int, z: int): int {
        return (ring * RING_TILES + (z & (RING_TILES - 1))) * RING_TILES + (x & (RING_TILES - 1));
    }

    private build(staging: NriBuffer, slot: int, ring: int, x: int, z: int) {
        const spacing = 1.0 * (1 << (2 * ring));
        for (let j = 0; j < TILE; j++) {
            for (let i = 0; i < TILE; i++) {
                this.heightsBuilt[j * TILE + i] = <f32>duneHeight(spacing * (1.0 * x * TILE + i), spacing * (1.0 * z * TILE + j));
            }
        }
        staging.write((slot * TILES + this.uploads.length) * TILE_BYTES, Ref(this.heightsBuilt[0]), TILE_BYTES);
        const place = this.place(ring, x, z);
        this.uploads.push(place);
        this.count++;
        this.tileX[place] = x;
        this.tileZ[place] = z;
        this.built[place] = true;
    }
}
