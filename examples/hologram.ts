// donut.ts (the class wrappers over donut_interop.d.ts) comes in through input_pass.ts: tslang
// would load it twice if this file referenced it too.
import { InputPass } from "../core/input_pass";
import { Args } from "../core/args";
import { TestCheck } from "../core/test_check";
import { TEAPOT_POSITIONS, TEAPOT_NORMALS, TEAPOT_INDICES } from "../core/hologram_teapot";

// Port of LunarG VulkanSamples' Hologram (Sample-Programs/Hologram, Copyright (C) 2016 Google, Inc.,
// Copyright (C) 2017 The Brenwill Workshop Ltd., Apache License 2.0): 5000 small pyramids, icospheres and teapots drifting through a 2 x 2 x 2 box,
// each turning and lit by a light of its own color, blended over each other with no depth buffer.
// It demonstrates recording command buffers on several threads: each worker records the draws of
// its own range of the objects (here a draw batch per worker, recorded on the app's thread pool into
// a command list of its own, as the sample's secondary command buffers), and the lists run in the
// workers' order, so the objects are drawn (blended) in the same order with any number of workers.
//
// Each object's parameter block is its slice of one constant buffer (the sample's dynamic uniform
// buffer offsets; a binding set per slice here). The simulation runs on the main thread (tslang
// code mustn't run on the workers; the sample's workers also step their objects' simulation).
//
// Keys, as the sample's: Up / Down move the camera in and out, Space pauses, F toggles the fading.
// -s records on the main thread (the sample's single-threaded mode); -fade starts with the fading on.
// The sample's -p (the block as
// push constants) isn't here: its 164-byte block is over NVRHI's 128 bytes of push constants.
namespace Hologram {
    // Test mode: the frames rendered (10 s of simulation: past many objects' first subpath).
    const TEST_FRAMES = 600;
    // -test: the seed of the seeds (the sample takes them from std::random_device).
    const TEST_SEED = 1;

    const WINDOW_TITLE = "Donut Example: Hologram";
    // Game.h's initial size.
    const WINDOW_WIDTH = 1280;
    const WINDOW_HEIGHT = 1024;

    // The worker threads recording the draws (the sample takes std::thread::hardware_concurrency).
    const WORKER_COUNT = 8;

    const OBJECT_COUNT = 5000;

    // Shell's 30 ticks a second, the simulation stepped by a tick's time each.
    const TICKS_PER_SECOND = 30;

    // struct ShaderParamBlock { float light_pos[4], light_color[4], model[16], view_projection[16],
    // alpha; }, each object's at a multiple of 256 bytes (D3D binds constant buffers at multiples of
    // 256 bytes; the sample aligns to minUniformBufferOffsetAlignment).
    const PARAM_LIGHT_POS = 0;
    const PARAM_LIGHT_COLOR = 4;
    const PARAM_MODEL = 8;
    const PARAM_VIEW_PROJECTION = 24;
    const PARAM_ALPHA = 40;
    const PARAM_ALIGNMENT = 256;
    const PARAM_FLOATS = PARAM_ALIGNMENT / 4;

    // Vertices: float3 position, float3 normal.
    const VERTEX_FLOATS = 6;
    const VERTEX_SIZE = VERTEX_FLOATS * 4;

    // The render pass' clear color.
    const CLEAR_R = 0.0;
    const CLEAR_G = 0.1;
    const CLEAR_B = 0.2;

    // -test: checks the last frame (the seeds' seed fixed): about half of it is the clear color
    // (0, 25, 51), and the objects, lit in their own colors and blended at alpha 0.5 over it and
    // over each other, color much of the rest. (Against the sample's frames 120 and 1500, its seeds
    // from the same seed and its step fixed at 1/60 s, with and without -fade: up to 145 of 1310720
    // pixels differed on Vulkan, all by 1/255; up to 588 on D3D12, at most 9 by more than 2/255, on
    // triangle edges. -s gives the same frame.)
    function checkFrame(app: App) {
        const check = new TestCheck(app);
        const read = check.frameRead();
        if (read != "") {
            return read;
        }
        const total = check.width * check.height;
        const background = check.share(check.countInRange(0, 0, 25, 26, 51, 51, 0, 0, check.width, check.height), total,
            40.0, 57.0, "Background");
        if (background != "") {
            return background;
        }
        return check.share(check.countSpread(80, false, 0, 0, 0, check.width, check.height), total, 8.0, 18.0,
            "Colored");
    }

    // --- float math as the sample's (glm 0.9.5 in float, MSVC's C runtime) --------------------

    function f(x: number): number {
        return Math.fround(x);
    }

    // glm::normalize: v * inversesqrt(x * x + y * y + z * z), inversesqrt(x) = 1 / sqrt(x).
    function normalize(x: number, y: number, z: number): number[] {
        const inv = f(1.0 / f(Math.sqrt(f(f(f(x * x) + f(y * y)) + f(z * z)))));
        return [f(x * inv), f(y * inv), f(z * inv)];
    }

    function cross(a: number[], b: number[]): number[] {
        return [
            f(f(a[1] * b[2]) - f(b[1] * a[2])),
            f(f(a[2] * b[0]) - f(b[2] * a[0])),
            f(f(a[0] * b[1]) - f(b[0] * a[1])),
        ];
    }

    function dot(a: number[], b: number[]): number {
        return f(f(f(a[0] * b[0]) + f(a[1] * b[1])) + f(a[2] * b[2]));
    }

    // glm::rotate(m, angle, v) of glm 0.9.5 (columns of 4 in m[16]).
    function rotate(m: number[], angle: number, v: number[]): number[] {
        const c = Donut_Cosf(angle);
        const s = Donut_Sinf(angle);
        const axis = normalize(v[0], v[1], v[2]);
        const t0 = f(f(1.0 - c) * axis[0]);
        const t1 = f(f(1.0 - c) * axis[1]);
        const t2 = f(f(1.0 - c) * axis[2]);
        const r: number[] = [
            f(c + f(t0 * axis[0])),
            f(f(0.0 + f(t0 * axis[1])) + f(s * axis[2])),
            f(f(0.0 + f(t0 * axis[2])) - f(s * axis[1])),
            f(f(0.0 + f(t1 * axis[0])) - f(s * axis[2])),
            f(c + f(t1 * axis[1])),
            f(f(0.0 + f(t1 * axis[2])) + f(s * axis[0])),
            f(f(0.0 + f(t2 * axis[0])) + f(s * axis[1])),
            f(f(0.0 + f(t2 * axis[1])) - f(s * axis[0])),
            f(c + f(t2 * axis[2])),
        ];
        const result: number[] = [];
        for (let i = 0; i < 3; i++) {
            for (let k = 0; k < 4; k++) {
                result.push(f(f(f(m[k] * r[i * 3]) + f(m[4 + k] * r[i * 3 + 1])) + f(m[8 + k] * r[i * 3 + 2])));
            }
        }
        for (let k = 0; k < 4; k++) {
            result.push(m[12 + k]);
        }
        return result;
    }

    // glm's mat4 * mat4.
    function multiply(a: number[], b: number[]): number[] {
        const result: number[] = [];
        for (let i = 0; i < 4; i++) {
            for (let k = 0; k < 4; k++) {
                result.push(f(f(f(f(a[k] * b[i * 4]) + f(a[4 + k] * b[i * 4 + 1])) + f(a[8 + k] * b[i * 4 + 2]))
                    + f(a[12 + k] * b[i * 4 + 3])));
            }
        }
        return result;
    }

    // glm::mod(x, 2.0f): x - 2 * floor(x / 2).
    function mod2(x: number): number {
        return f(x - f(2.0 * Math.floor(f(x / 2.0))));
    }

    // The order MSVC evaluates the three generator calls of the sample's glm::vec3(rng, rng, rng)
    // (a constructor's arguments: right to left): the components drawn z, y, x.
    function randomVec3(rng: RandomEngine, a: number, b: number): number[] {
        const z = rng.uniformFloat(a, b);
        const y = rng.uniformFloat(a, b);
        const x = rng.uniformFloat(a, b);
        return [x, y, z];
    }

    // --- Meshes.cpp -----------------------------------------------------------------------------

    const MESH_PYRAMID = 0;
    const MESH_ICOSPHERE = 1;
    const MESH_TEAPOT = 2;
    const MESH_COUNT = 3;

    class Mesh {
        // x, y, z per vertex; 3 indices per face.
        positions: number[] = [];
        normals: number[] = [];
        faces: int[] = [];

        vertexCount(): int {
            return this.positions.length / 3;
        }

        addVertex(px: number, py: number, pz: number, nx: number, ny: number, nz: number) {
            this.positions.push(px);
            this.positions.push(py);
            this.positions.push(pz);
            this.normals.push(nx);
            this.normals.push(ny);
            this.normals.push(nz);
        }
    }

    // BuildPyramid: the apex up z, a square base at z = -1, each vertex's normal its position.
    function buildPyramid(mesh: Mesh) {
        const vertices = [
            0.0, 0.0, 1.0, -1.0, -1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0, -1.0,
        ];
        for (let i = 0; i < vertices.length; i += 3) {
            mesh.addVertex(vertices[i], vertices[i + 1], vertices[i + 2], vertices[i], vertices[i + 1], vertices[i + 2]);
        }
        const faces: int[] = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 1, 4, 3, 1, 3, 2];
        for (const index of faces) {
            mesh.faces.push(index);
        }
    }

    // BuildIcosphere: an icosahedron of radius 1 tessellated twice, the new vertices pushed out to
    // the sphere (each edge's middle point made once).
    class IcosphereBuilder {
        private mesh: Mesh;
        private middleKeys: number[] = [];
        private middleVertices: int[] = [];

        constructor(mesh: Mesh) {
            this.mesh = mesh;
        }

        build() {
            // https://en.wikipedia.org/wiki/Regular_icosahedron
            const l1 = f(Math.sqrt(f(2.0 / f(5.0 + f(Math.sqrt(5.0))))));
            const l2 = f(Math.sqrt(f(2.0 / f(5.0 - f(Math.sqrt(5.0))))));
            // Vertices from three golden rectangles.
            const v: number[] = [
                -l1, -l2, 0.0, l1, -l2, 0.0, l1, l2, 0.0, -l1, l2, 0.0,
                -l2, 0.0, -l1, l2, 0.0, -l1, l2, 0.0, l1, -l2, 0.0, l1,
                0.0, -l1, -l2, 0.0, l1, -l2, 0.0, l1, l2, 0.0, -l1, l2,
            ];
            for (let i = 0; i < v.length; i += 3) {
                this.mesh.addVertex(v[i], v[i + 1], v[i + 2], v[i], v[i + 1], v[i + 2]);
            }
            const faces: int[] = [
                // triangles sharing vertex 0
                0, 1, 11, 0, 11, 7, 0, 7, 4, 0, 4, 8, 0, 8, 1,
                // adjacent triangles
                11, 1, 6, 7, 11, 10, 4, 7, 3, 8, 4, 9, 1, 8, 5,
                // triangles sharing vertex 2
                2, 3, 10, 2, 10, 6, 2, 6, 5, 2, 5, 9, 2, 9, 3,
                // adjacent triangles
                10, 3, 7, 6, 10, 11, 5, 6, 1, 9, 5, 8, 3, 9, 4,
            ];
            for (const index of faces) {
                this.mesh.faces.push(index);
            }
            for (let level = 0; level < 2; level++) {
                this.tessellate();
            }
        }

        private tessellate() {
            const faces: int[] = [];
            this.middleKeys = [];
            this.middleVertices = [];
            const old = this.mesh.faces;
            for (let i = 0; i < old.length; i += 3) {
                const v0 = old[i];
                const v1 = old[i + 1];
                const v2 = old[i + 2];
                const v01 = this.addMiddlePoint(v0, v1);
                const v12 = this.addMiddlePoint(v1, v2);
                const v20 = this.addMiddlePoint(v2, v0);
                const quad: int[] = [v0, v01, v20, v1, v12, v01, v2, v20, v12, v01, v12, v20];
                for (const index of quad) {
                    faces.push(index);
                }
            }
            this.mesh.faces = faces;
        }

        private addMiddlePoint(a: int, b: int): int {
            const key: number = a < b ? a * 65536 + b : b * 65536 + a;
            for (let i = 0; i < this.middleKeys.length; i++) {
                if (this.middleKeys[i] == key) {
                    return this.middleVertices[i];
                }
            }
            const p = this.mesh.positions;
            let x = f(f(p[a * 3] + p[b * 3]) / 2.0);
            let y = f(f(p[a * 3 + 1] + p[b * 3 + 1]) / 2.0);
            let z = f(f(p[a * 3 + 2] + p[b * 3 + 2]) / 2.0);
            const scale = f(1.0 / f(Math.sqrt(f(f(f(x * x) + f(y * y)) + f(z * z)))));
            x = f(x * scale);
            y = f(y * scale);
            z = f(z * scale);
            // The normal: the position divided by the radius (1).
            this.mesh.addVertex(x, y, z, x, y, z);
            const mid = this.mesh.vertexCount() - 1;
            this.middleKeys.push(key);
            this.middleVertices.push(mid);
            return mid;
        }
    }

    // BuildTeapot: the teapot moved to its bounding box's center, scaled to fit [-1, 1].
    function buildTeapot(mesh: Mesh) {
        const count = TEAPOT_POSITIONS.length;
        const min: number[] = [f(TEAPOT_POSITIONS[0]), f(TEAPOT_POSITIONS[1]), f(TEAPOT_POSITIONS[2])];
        const max: number[] = [min[0], min[1], min[2]];
        for (let i = 3; i < count; i += 3) {
            for (let j = 0; j < 3; j++) {
                const p = f(TEAPOT_POSITIONS[i + j]);
                if (min[j] > p) {
                    min[j] = p;
                }
                if (max[j] < p) {
                    max[j] = p;
                }
            }
        }
        const translate: number[] = [];
        const extents: number[] = [];
        for (let j = 0; j < 3; j++) {
            translate.push(f(-f(min[j] + max[j]) / 2.0));
            extents.push(f(max[j] + translate[j]));
        }
        let maxExtent = extents[0];
        if (maxExtent < extents[1]) {
            maxExtent = extents[1];
        }
        if (maxExtent < extents[2]) {
            maxExtent = extents[2];
        }
        const scale = f(1.0 / maxExtent);
        for (let i = 0; i < count; i += 3) {
            mesh.addVertex(
                f(f(f(TEAPOT_POSITIONS[i]) + translate[0]) * scale),
                f(f(f(TEAPOT_POSITIONS[i + 1]) + translate[1]) * scale),
                f(f(f(TEAPOT_POSITIONS[i + 2]) + translate[2]) * scale),
                f(TEAPOT_NORMALS[i]), f(TEAPOT_NORMALS[i + 1]), f(TEAPOT_NORMALS[i + 2]));
        }
        for (const index of TEAPOT_INDICES) {
            mesh.faces.push(index);
        }
    }

    // --- Simulation.cpp -------------------------------------------------------------------------

    // Animation: a turn around a random axis at a random speed, and an alpha going up and down.
    class Animation {
        private axis: number[];
        private speed: number;
        private matrix: number[];
        alpha: number;
        private alphaInc: number;

        constructor(app: App, seed: int, scale: number) {
            const rng = app.createRandomEngineFromBits(seed);
            let x = rng.uniformFloat(-1.0, 1.0);
            const y = rng.uniformFloat(-1.0, 1.0);
            const z = rng.uniformFloat(-1.0, 1.0);
            if (f(f(Math.abs(x) + Math.abs(y)) + Math.abs(z)) == 0.0) {
                x = 1.0;
            }
            this.axis = normalize(x, y, z);
            this.speed = rng.uniformFloat(0.1, 1.0);
            // The engine draws nothing more.
            app.releaseObject(rng.handle);
            this.matrix = [scale, 0.0, 0.0, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0, scale, 0.0, 0.0, 0.0, 0.0, 1.0];
            this.alpha = this.speed;
            const inc: number = this.alpha > 0.5 ? 0.05 : -0.05;
            this.alphaInc = f(inc);
        }

        transformation(t: number) {
            this.matrix = rotate(this.matrix, f(this.speed * t), this.axis);
            return this.matrix;
        }

        transparency() {
            if (this.alpha <= 0.0 || this.alpha >= 1.0) {
                this.alphaInc = -this.alphaInc;
            }
            this.alpha = f(this.alpha + this.alphaInc);
            return this.alpha;
        }
    }

    const CURVE_RANDOM = 0;
    const CURVE_CIRCLE = 1;

    // The sample's Curve subclasses in one: RandomCurve (straight segments in random directions,
    // its own random engine) or CircleCurve (a circle through the origin around an axis).
    class Curve {
        private app: App;
        private type: int;
        // RandomCurve
        private rng: RandomEngine | null = null;
        private segmentStart: number[] = [0.0, 0.0, 0.0];
        private segmentDirection: number[] = [0.0, 0.0, 0.0];
        private timeStart = 0.0;
        private timeDuration = 0.0;
        private unitDir: number[] = [0.0, 0.0, 0.0];
        private pos: number[] = [0.0, 0.0, 0.0];
        private last = 0.0;
        // CircleCurve
        private r = 0.0;
        private a: number[] = [0.0, 0.0, 0.0];
        private b: number[] = [0.0, 0.0, 0.0];

        constructor(app: App, type: int) {
            this.app = app;
            this.type = type;
        }

        static random(app: App, seed: int) {
            const curve = new Curve(app, CURVE_RANDOM);
            curve.rng = app.createRandomEngineFromBits(seed);
            return curve;
        }

        static circle(app: App, radius: number, axis: number[]) {
            const curve = new Curve(app, CURVE_CIRCLE);
            curve.r = radius;
            const a: number[] = [1.0, 0.0, 0.0];
            if (axis[0] != 0.0) {
                a[0] = f(-axis[2] / axis[0]);
                a[2] = 1.0;
            } else if (axis[1] != 0.0) {
                a[1] = f(-axis[0] / axis[1]);
            } else {
                a[2] = f(-axis[0] / axis[2]);
            }
            curve.a = normalize(a[0], a[1], a[2]);
            const c = cross(curve.a, axis);
            curve.b = normalize(c[0], c[1], c[2]);
            return curve;
        }

        release() {
            if (this.rng) {
                this.app.releaseObject((this.rng as RandomEngine).handle);
                this.rng = null;
            }
        }

        evaluate(t: number): number[] {
            if (this.type == CURVE_CIRCLE) {
                const c = f(Donut_Cosf(t) - 1.0);
                const s = Donut_Sinf(t);
                return [
                    f(f(f(this.a[0] * c) + f(this.b[0] * s)) * this.r),
                    f(f(f(this.a[1] * c) + f(this.b[1] * s)) * this.r),
                    f(f(f(this.a[2] * c) + f(this.b[2] * s)) * this.r),
                ];
            }
            if (t >= f(this.timeStart + this.timeDuration)) {
                this.newSegment(t);
            }
            const dt = f(t - this.last);
            for (let k = 0; k < 3; k++) {
                this.pos[k] = f(this.pos[k] + f(this.unitDir[k] * dt));
            }
            this.last = t;
            return [this.pos[0], this.pos[1], this.pos[2]];
        }

        private newSegment(timeStart: number) {
            const rng = this.rng as RandomEngine;
            for (let k = 0; k < 3; k++) {
                this.segmentStart[k] = f(this.segmentStart[k] + this.segmentDirection[k]);
            }
            this.segmentDirection = randomVec3(rng, -0.3, 0.3);
            this.timeStart = timeStart;
            this.timeDuration = rng.uniformFloat(1.0, 5.0);
            for (let k = 0; k < 3; k++) {
                this.unitDir[k] = f(this.segmentDirection[k] / this.timeDuration);
                this.pos[k] = this.segmentStart[k];
            }
            this.last = this.timeStart;
        }
    }

    // Path: a chain of curves of random kinds and durations, starting at a random point of the box
    // and wrapped back into it (mod 2) at each new curve.
    class Path {
        private app: App;
        private rng: RandomEngine;
        private origin: number[] = [0.0, 0.0, 0.0];
        private start = 0.0;
        private end = -1.0;
        private now = 0.0;
        private curve: Curve | null = null;

        constructor(app: App, seed: int) {
            this.app = app;
            this.rng = app.createRandomEngineFromBits(seed);
        }

        position(t: number): number[] {
            this.now = f(this.now + t);
            while (this.now >= this.end) {
                this.generateSubpath();
            }
            const e = (this.curve as Curve).evaluate(f(this.now - this.start));
            return [f(this.origin[0] + e[0]), f(this.origin[1] + e[1]), f(this.origin[2] + e[2])];
        }

        private generateSubpath() {
            const duration = this.rng.uniformFloat(5.0, 20.0);
            const type = this.rng.uniformInt(0, 1);
            if (this.curve) {
                const old = this.curve as Curve;
                const e = old.evaluate(f(this.end - this.start));
                for (let k = 0; k < 3; k++) {
                    this.origin[k] = mod2(f(this.origin[k] + e[k]));
                }
                this.start = this.end;
                old.release();
            } else {
                this.origin = randomVec3(this.rng, 0.0, 2.0);
                this.start = this.now;
            }
            this.end = f(this.start + duration);

            if (type == CURVE_RANDOM) {
                this.curve = Curve.random(this.app, this.rng.uniformUInt(0, -1));
            } else {
                const axis = randomVec3(this.rng, -1.0, 1.0);
                if (axis[0] == 0.0 && axis[1] == 0.0 && axis[2] == 0.0) {
                    axis[0] = 1.0;
                }
                const radius = this.rng.uniformFloat(0.02, 0.2);
                this.curve = Curve.circle(this.app, radius, axis);
            }
        }
    }

    // Simulation::Object: its mesh, its light (a gray position, a random color), its animation and
    // path, and the model matrix and alpha of the last step.
    class SimObject {
        mesh: int;
        lightPos: number;
        lightColor: number[];
        animation: Animation;
        path: Path;
        model: number[];
        alpha: number;

        constructor(mesh: int, lightPos: number, lightColor: number[], animation: Animation, path: Path) {
            this.mesh = mesh;
            this.lightPos = lightPos;
            this.lightColor = lightColor;
            this.animation = animation;
            this.path = path;
            this.model = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
            this.alpha = 0.0;
        }
    }

    class Simulation {
        objects: SimObject[] = [];

        // The sample's random device, a seed for each engine; seeded here (randomly but for -test).
        constructor(app: App, objectCount: int, seed: int) {
            const seeds = app.createRandomEngine(seed);
            // MeshPicker: a pattern of meshes, each with its scale.
            const pattern: int[] = [
                MESH_PYRAMID, MESH_ICOSPHERE, MESH_TEAPOT, MESH_PYRAMID, MESH_ICOSPHERE,
                MESH_PYRAMID, MESH_PYRAMID, MESH_PYRAMID, MESH_PYRAMID, MESH_PYRAMID,
            ];
            const base = f(0.005);
            const scales: number[] = [base, f(base * 3.0), f(base * 10.0)];
            // ColorPicker: one engine for the colors, red, green, blue in turn (glm::vec3{...}).
            const colors = app.createRandomEngineFromBits(seeds.uniformUInt(0, -1));
            for (let i = 0; i < objectCount; i++) {
                const type = pattern[i % pattern.length];
                const scale = scales[type];
                const lightPos = f(0.5 + f(f(0.5 * i) / objectCount));
                const red = colors.uniformFloat(0.0, 1.0);
                const green = colors.uniformFloat(0.0, 1.0);
                const blue = colors.uniformFloat(0.0, 1.0);
                const animation = new Animation(app, seeds.uniformUInt(0, -1), scale);
                const path = new Path(app, seeds.uniformUInt(0, -1));
                this.objects.push(new SimObject(type, lightPos, [red, green, blue], animation, path));
            }
            app.releaseObject(colors.handle);
            app.releaseObject(seeds.handle);
        }

        // One step of time seconds: each object along its path, turned, its alpha moved.
        update(time: number) {
            for (const obj of this.objects) {
                const pos = obj.path.position(time);
                const model = obj.animation.transformation(time);
                // glm::translate(mat4(1), pos) * trans: trans moved by pos.
                const m: number[] = [];
                for (let i = 0; i < 12; i++) {
                    m.push(model[i]);
                }
                m.push(pos[0]);
                m.push(pos[1]);
                m.push(pos[2]);
                m.push(1.0);
                obj.model = m;
                obj.alpha = obj.animation.transparency();
            }
        }
    }

    // --- Hologram.cpp ---------------------------------------------------------------------------

    class HologramPass {
        private app: App;
        private simulation: Simulation;

        private vs: ShaderHandle;
        private ps: ShaderHandle;
        private inputLayout: InputLayoutHandle;
        private bindingLayout: BindingLayoutHandle;
        private paramBuffer: BufferHandle;
        private objectSets: BindingSet[] = [];
        private vertexBuffer: BufferHandle;
        private indexBuffer: BufferHandle;
        // Meshes' draws: index count, first index, vertex offset of each mesh.
        private meshDraws: int[] = [];

        // The workers' command lists and the main thread's (the writes and the clear).
        private workerCount: int = WORKER_COUNT;
        private workerLists: CommandList[] = [];
        private preList: CommandList;

        // Per back buffer: its framebuffer and the workers' draw batches into it.
        private framebuffers: FramebufferHandle[] = [];
        private batches: DrawBatch[] = [];
        private targetWidth: int = 0;
        private targetHeight: int = 0;
        private pipeline: GraphicsPipelineHandle;
        private pipelineCreated = false;

        // The parameter blocks.
        private params: f32[] = [];

        // Shell's game time (in ticks' time), the camera (its eye at (e, e, e) looking at the
        // origin) and the toggles.
        private gameTime: number;
        private gameTick: number;
        private tickInterval: number;
        private eye = 2.5;
        private viewProjection: number[] = [];
        private viewProjectionDirty = true;
        singleThreaded = false;
        paused = false;
        fade = false;

        constructor(app: App, seed: int) {
            this.app = app;
            this.simulation = new Simulation(app, OBJECT_COUNT, seed);
            this.gameTick = f(1.0 / TICKS_PER_SECOND);
            this.gameTime = this.gameTick;
            this.tickInterval = f(1.0 / TICKS_PER_SECOND);
            for (let i = 0; i < OBJECT_COUNT * PARAM_FLOATS; i++) {
                this.params.push(0.0);
            }
        }

        init() {
            const shader = "hologram.hlsl";
            this.vs = this.app.createShader(shader, "main_vs", ShaderType.Vertex);
            this.ps = this.app.createShader(shader, "main_ps", ShaderType.Pixel);
            if (!this.vs || !this.ps) {
                return false;
            }

            const layoutDesc = InputLayoutDesc.create();
            layoutDesc.addVertexAttribute("POSITION", Format.RGB32_FLOAT, 0, 0, VERTEX_SIZE);
            layoutDesc.addVertexAttribute("NORMAL", Format.RGB32_FLOAT, 12, 0, VERTEX_SIZE);
            this.inputLayout = this.app.createInputLayout(layoutDesc, this.vs);

            // The meshes, one after the other in one vertex and one index buffer.
            const meshes: Mesh[] = [];
            for (let i = 0; i < MESH_COUNT; i++) {
                meshes.push(new Mesh());
            }
            buildPyramid(meshes[MESH_PYRAMID]);
            new IcosphereBuilder(meshes[MESH_ICOSPHERE]).build();
            buildTeapot(meshes[MESH_TEAPOT]);
            let vertices: f32[] = [];
            let indices: int[] = [];
            for (const mesh of meshes) {
                this.meshDraws.push(mesh.faces.length);
                this.meshDraws.push(indices.length);
                this.meshDraws.push(vertices.length / VERTEX_FLOATS);
                for (let v = 0; v < mesh.vertexCount(); v++) {
                    for (let k = 0; k < 3; k++) {
                        vertices.push(mesh.positions[v * 3 + k]);
                    }
                    for (let k = 0; k < 3; k++) {
                        vertices.push(mesh.normals[v * 3 + k]);
                    }
                }
                for (const index of mesh.faces) {
                    indices.push(index);
                }
            }
            const commandList = this.app.createCommandList();
            commandList.open();
            this.vertexBuffer = this.app.createStaticVertexBuffer(commandList, Ref(vertices[0]), vertices.length * 4, "Vertices");
            this.indexBuffer = this.app.createStaticIndexBuffer(commandList, Ref(indices[0]), indices.length * 4, "Indices");
            commandList.close();
            this.app.executeCommandList(commandList);
            this.app.waitForIdle();
            this.app.releaseResource(commandList.handle);

            // The objects' parameter blocks, a slice of one buffer each, with a binding set per slice
            // (the sample's dynamic offsets into its uniform buffer). The lights don't change.
            this.paramBuffer = this.app.createConstantBuffer(OBJECT_COUNT * PARAM_ALIGNMENT, "ParamBlocks");
            const bindingLayoutDesc = BindingLayoutDesc.create();
            bindingLayoutDesc.layoutConstantBuffer(0);
            this.bindingLayout = this.app.createBindingLayout(bindingLayoutDesc, ShaderType.Vertex);
            for (let j = 0; j < OBJECT_COUNT; j++) {
                const setDesc = BindingSetDesc.create();
                setDesc.bindConstantBuffer(0, this.paramBuffer, j * PARAM_ALIGNMENT, PARAM_ALIGNMENT);
                this.objectSets.push(this.app.createBindingSetForLayout(setDesc, this.bindingLayout));
                const obj = this.simulation.objects[j];
                const base = j * PARAM_FLOATS;
                for (let k = 0; k < 3; k++) {
                    this.params[base + PARAM_LIGHT_POS + k] = obj.lightPos;
                    this.params[base + PARAM_LIGHT_COLOR + k] = obj.lightColor[k];
                }
            }

            if (this.singleThreaded) {
                this.workerCount = 1;
            }
            for (let w = 0; w < this.workerCount; w++) {
                this.workerLists.push(this.app.createDeferredCommandList());
            }
            this.preList = this.app.createDeferredCommandList();

            const pass = this.app.addPass();
            pass.setKeyboardCallback(this.onKey);
            pass.setAnimateCallback(this.onAnimate);
            pass.setBackBufferResizingCallback(this.onBackBufferResizing);
            pass.setRenderCallback(this.onRender);
            return true;
        }

        // Hologram::on_key (Escape is the input pass').
        onKey(key: Key, scancode: ScanCode, action: Action, mods: KeyMods): int {
            if (action != Action.Press && action != Action.Repeat) {
                return 1;
            }
            if (key == Key.Up) {
                this.eye = f(this.eye - f(0.05));
                this.viewProjectionDirty = true;
            } else if (key == Key.Down) {
                this.eye = f(this.eye + f(0.05));
                this.viewProjectionDirty = true;
            } else if (key == Key.Space) {
                this.paused = !this.paused;
            } else if (key == Key.F) {
                this.fade = !this.fade;
            }
            return 1;
        }

        // Shell::add_game_time: the frame's time in ticks, at most 3 a frame; Hologram::on_tick
        // steps the simulation a tick's time each.
        onAnimate(elapsedSeconds: number) {
            this.gameTime = f(this.gameTime + f(elapsedSeconds));
            let maxTicks = 3;
            while (this.gameTime >= this.gameTick && maxTicks > 0) {
                maxTicks--;
                if (!this.paused) {
                    this.simulation.update(this.tickInterval);
                }
                this.gameTime = f(this.gameTime - this.gameTick);
            }
            this.app.setInformativeWindowTitle(WINDOW_TITLE);
        }

        // Hologram::update_camera: glm::lookAt from (e, e, e) to the origin, z up; glm::perspective
        // of 0.4 radians from 0.1 to 100; the sample's clip matrix (half z; its y flip undone for
        // Donut's y-up clip space: the result's row 1 negated).
        updateCamera(width: int, height: int) {
            const eye: number[] = [this.eye, this.eye, this.eye];
            const fwd = normalize(-this.eye, -this.eye, -this.eye);
            const sc = cross(fwd, [0.0, 0.0, 1.0]);
            const s = normalize(sc[0], sc[1], sc[2]);
            const u = cross(s, fwd);
            const view: number[] = [
                s[0], u[0], -fwd[0], 0.0,
                s[1], u[1], -fwd[1], 0.0,
                s[2], u[2], -fwd[2], 0.0,
                -dot(s, eye), -dot(u, eye), dot(fwd, eye), 1.0,
            ];
            const aspect = f(width / height);
            const zNear = f(0.1);
            const zFar = 100.0;
            const tanHalfFovy = Donut_Tanf(f(f(0.4) / 2.0));
            const projection: number[] = [];
            for (let i = 0; i < 16; i++) {
                projection.push(0.0);
            }
            projection[0] = f(1.0 / f(aspect * tanHalfFovy));
            projection[5] = f(1.0 / tanHalfFovy);
            projection[10] = f(-f(zFar + zNear) / f(zFar - zNear));
            projection[11] = -1.0;
            projection[14] = f(-f(f(2.0 * zFar) * zNear) / f(zFar - zNear));
            const clip: number[] = [1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 0.0, 0.5, 1.0];
            const vp = multiply(multiply(clip, projection), view);
            for (let i = 0; i < 4; i++) {
                vp[i * 4 + 1] = -vp[i * 4 + 1];
            }
            this.viewProjection = vp;
            for (let j = 0; j < OBJECT_COUNT; j++) {
                const base = j * PARAM_FLOATS + PARAM_VIEW_PROJECTION;
                for (let i = 0; i < 16; i++) {
                    this.params[base + i] = vp[i];
                }
            }
            this.viewProjectionDirty = false;
        }

        onBackBufferResizing() {
            this.releaseTargets();
        }

        releaseTargets() {
            for (const batch of this.batches) {
                this.app.releaseObject(batch.handle);
            }
            for (const framebuffer of this.framebuffers) {
                this.app.releaseResource(framebuffer);
            }
            this.batches = [];
            this.framebuffers = [];
            this.targetWidth = 0;
            this.targetHeight = 0;
        }

        // A framebuffer per back buffer, and per back buffer the workers' batches: worker w draws
        // objects [begin, end) of its share (Hologram::init_workers), in order.
        createTargets(width: int, height: int) {
            this.releaseTargets();
            const count = this.app.getBackBufferCount();
            for (let i = 0; i < count; i++) {
                this.framebuffers.push(this.app.createFramebuffer(this.app.getBackBuffer(i), null));
            }
            // The sample's pipeline: no culling, no depth, blended by source alpha.
            if (!this.pipelineCreated) {
                const desc = GraphicsPipelineDesc.create(this.vs, this.ps);
                desc.setInputLayout(this.inputLayout);
                desc.addBindingLayout(this.bindingLayout);
                desc.setDepthState(0, 0, ComparisonFunc.Always);
                desc.setRasterState(CullMode.None, FillMode.Solid, 1);
                desc.setBlendState(true, BlendFactor.SrcAlpha, BlendFactor.InvSrcAlpha, BlendOp.Add,
                    BlendFactor.One, BlendFactor.Zero, BlendOp.Add);
                this.pipeline = this.app.createGraphicsPipelineFromDesc(desc, this.framebuffers[0]);
                this.pipelineCreated = true;
            }
            const perWorker: int = Math.floor(OBJECT_COUNT / this.workerCount);
            for (let i = 0; i < count; i++) {
                let end: int = 0;
                for (let w = 0; w < this.workerCount; w++) {
                    const begin = end;
                    end = w < this.workerCount - 1 ? end + perWorker : OBJECT_COUNT;
                    const batch = this.app.createDrawBatch(this.pipeline, this.framebuffers[i], this.vertexBuffer, this.indexBuffer);
                    for (let j = begin; j < end; j++) {
                        const d = this.simulation.objects[j].mesh * 3;
                        batch.addDraw(this.objectSets[j], this.meshDraws[d], this.meshDraws[d + 1], this.meshDraws[d + 2]);
                    }
                    this.batches.push(batch);
                }
            }
            this.targetWidth = width;
            this.targetHeight = height;
            this.viewProjectionDirty = true;
        }

        // Hologram::on_frame: the objects' blocks written, the back buffer cleared, the workers'
        // draws recorded (on the thread pool, or here with -s) and run in the workers' order.
        onRender(frameHandle: FrameHandle) {
            const frame = new Frame(frameHandle);
            const width = frame.getWidth();
            const height = frame.getHeight();
            if (this.targetWidth != width || this.targetHeight != height) {
                this.createTargets(width, height);
            }
            if (this.viewProjectionDirty) {
                this.updateCamera(width, height);
            }

            const index = this.app.getCurrentBackBufferIndex();
            for (let w = 0; w < this.workerCount; w++) {
                const batch = this.batches[index * this.workerCount + w];
                if (this.singleThreaded) {
                    batch.record(this.workerLists[w], 0, 1);
                } else {
                    this.app.recordDrawBatchAsync(batch, this.workerLists[w], 0, 1);
                }
            }

            // Hologram::draw_object's writes: the model, and alpha 0.5 or the fading one.
            for (let j = 0; j < OBJECT_COUNT; j++) {
                const obj = this.simulation.objects[j];
                const base = j * PARAM_FLOATS;
                for (let i = 0; i < 16; i++) {
                    this.params[base + PARAM_MODEL + i] = obj.model[i];
                }
                this.params[base + PARAM_ALPHA] = this.fade ? obj.alpha : 0.5;
            }
            const pre = this.preList;
            pre.open();
            pre.writeBuffer(this.paramBuffer, Ref(this.params[0]), OBJECT_COUNT * PARAM_ALIGNMENT);
            pre.clearTextureFloat(this.app.getBackBuffer(index), CLEAR_R, CLEAR_G, CLEAR_B, 1.0);
            pre.close();

            if (!this.singleThreaded) {
                this.app.waitForTasks();
            }
            // Before the frame's command list, which the pass executes after this callback returns.
            this.app.executeCommandList(pre);
            for (let w = 0; w < this.workerCount; w++) {
                this.app.executeCommandList(this.workerLists[w]);
            }
        }
    }

    class HologramArgs extends Args {
        // -s: the draws recorded on the main thread.
        singleThreaded = false;
        // -fade: starts with the fading on (the F key's).
        fade = false;

        protected parseOptions() {
            for (let i = 1; i < this.argc; i++) {
                const arg = this[i];
                if (arg == "-s") {
                    this.singleThreaded = true;
                } else if (arg == "-fade") {
                    this.fade = true;
                } else if (arg == "-p") {
                    console.log("cannot enable push constants (the 164-byte block is over NVRHI's 128 bytes)");
                }
            }
        }
    }

    export function main(argc: int, argv: Ref<string>) {
        // Under the JIT the shaders can't be found from the executable's name (see Donut_SetAppName).
        Program.setAppName("hologram");

        const args = new HologramArgs(argc, argv, TEST_FRAMES);
        args.parseArgs();

        // The sample presents to the surface's first format: 8-bit UNORM.
        const app = App.createWithOptions(args.api, WINDOW_TITLE, WINDOW_WIDTH, WINDOW_HEIGHT,
            AppOptions.UnormBackBuffer | args.options);
        if (app.isNull()) {
            console.log("Cannot initialize a graphics device with the requested parameters");
            return 1;
        }

        console.log(`Renderer: ${app.getRendererString()}`);

        const pass = new HologramPass(app, args.test ? TEST_SEED : -1);
        pass.singleThreaded = args.singleThreaded;
        pass.fade = args.fade;
        if (!pass.init()) {
            app.destroy();
            return 1;
        }

        const input = new InputPass(app.handle);

        app.run();
        let result = 0;
        if (args.test) {
            result = app.finishTest(checkFrame(app));
        }
        app.destroy();
        return result;
    }
}

// tslang starts the program at a global main.
function main(argc: int, argv: Ref<string>) {
    return Hologram.main(argc, argv);
}
