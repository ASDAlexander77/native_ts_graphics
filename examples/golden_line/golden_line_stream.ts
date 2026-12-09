// The Golden Line's world streamed in without hitches (not part of the original page, whose streamer builds a
// chunk whole): a chunk's CPU work a piece at a time (ChunkJob), and the time a frame has for it, shared by the
// chunks, the water (WaterCore.streamFor) and the structures (StructureCore.streamDeadline). Both examples
// (golden_line.ts on Donut, examples/golden_line_nri/golden_line_nri.ts on NRI) stream with it.
// golden-line: github.com/StarKnightt/golden-line, MIT License, Copyright (c) 2026 Prasenjit (StarKnightt).
//
// Imported with `import { ChunkJob, JUMP_BEHIND, ... } from "./golden_line_stream";` (from examples/golden_line/).

import { World, TerrainBuilder, TerrainMesh } from "./golden_line_world";
import { TreeBuilder } from "./golden_line_trees";
import { GroundStripBuilder } from "./golden_line_grasscore";
import { SkGround, skBuildGround } from "./golden_line_structkit";

// what the director waits for about the place it sends the train to (RideCore.stepShot's streamedAround):
// built at once after the jump if it is still missing there, the rest streamed on
export const JUMP_BEHIND = 420.0;
export const JUMP_AHEAD = 1000.0;

// A streamed chunk's CPU work, a piece a step, so that it can be spread over frames: its terrain mesh, its
// trees, its track's ground; what is left (the uploads, the planting and the lineside plan) is done at once
// when it goes in (golden_line.ts's and golden_line_nri.ts's commitChunk).
@final
export class ChunkJob {
    private stage = 0;
    private terrain: TerrainBuilder | null;
    readonly trees: TreeBuilder;
    // (the grass takes its strip from it: GrassCore.addChunkFrom)
    readonly strip: GroundStripBuilder;
    mesh: Shared<TerrainMesh> | null = null;
    ground: SkGround | null = null;

    constructor(world: Shared<World>, public readonly index: int) {
        this.terrain = world.value.chunkBuilder(index);
        this.trees = new TreeBuilder(world, index);
        this.strip = new GroundStripBuilder(index);
    }

    /** Only the commit is left. */
    get ready(): boolean {
        return this.stage >= 4;
    }

    /** One piece; true once only the commit is left. */
    step(world: World): boolean {
        if (this.stage == 0) {
            const terrain = this.terrain;
            if (terrain && terrain.step(world.terrain)) {
                this.mesh = new Shared(terrain.takeMesh());
                this.terrain = null;
                this.stage++;
            }
        } else if (this.stage == 1) {
            if (this.trees.step()) {
                this.stage++;
            }
        } else if (this.stage == 2) {
            const mesh = this.mesh;
            if (mesh) {
                this.ground = skBuildGround(world.terrain, mesh.value, this.index);
            }
            this.stage++;
        } else if (this.stage == 3) {
            const mesh = this.mesh;
            if (!mesh || this.strip.step(world, mesh.value)) {
                this.stage++;
            }
        }
        return this.ready;
    }
}

// A frame's time for building the world ahead (ms: the chunks, the water and the structures between them), and
// while the director's cut waits for it.
export const STREAM_BUDGET_MS = 5.0;
export const STREAM_TRAVEL_BUDGET_MS = 10.0;
