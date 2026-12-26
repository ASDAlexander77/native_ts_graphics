// The animated hair of rtxcr_pathtracer and rtxcr_raster: the RTX Character Rendering pathtracer sample's morph target
// animation (its MorphTargetAnimationPass), which blends the hair's keyframes into its vertex buffers with the sample's
// compute shader (shaders/rtxcr_morph.hlsl), over the scene core/rtxcr.cpp keeps.
//
// Imported with `import { MorphTargetAnimation } from "../core/rtxcr_morph";` (from examples/) and listed in the example's
// sources with core/rtxcr_scene.ts and core/rtxcr.cpp.
//
// This software contains source code provided by NVIDIA Corporation.
//
// Copyright (c) 2024-2026, NVIDIA CORPORATION.  All rights reserved.
//
// NVIDIA CORPORATION and its licensors retain all intellectual property
// and proprietary rights in and to this software, related documentation
// and any modifications thereto.  Any use, reproduction, disclosure or
// distribution of this software and related documentation without an express
// license agreement from NVIDIA CORPORATION is strictly prohibited.

/// <reference path="donut_interop.d.ts" />
import { App, BindingLayoutDesc, BindingSetDesc, CommandList, RawMemory } from "./donut";
import { RtxcrScene } from "./rtxcr_scene";

const POLYTUBES = 0;
const DOTS = 1;
const LINEAR_SWEPT_SPHERES = 2;

// The sample's LineSegment and MorphTargetConstants (its shared/shared.h), in floats.
const LINE_SEGMENT_FLOATS = 12;
const CONSTANT_FLOATS = 4;
// The shader's thread group, in vertices.
const GROUP_VERTICES = 32;

// The vertices the shader makes of a line segment: a polytube's 3 faces and DOTS' 2 strips of two triangles each, a swept
// sphere's two ends.
function verticesPerSegment(tessellationType: int): int {
    if (tessellationType == POLYTUBES) {
        return 3 * 6;
    }
    return tessellationType == DOTS ? 2 * 6 : 2;
}

@final
class MorphMesh {
    constructor(readonly keyframes: BufferHandle, readonly segments: BufferHandle, readonly constants: BufferHandle,
        readonly keyframeCount: int, readonly vertexCount: int) {
    }
}

@final
export class MorphTargetAnimation {
    private readonly meshes: MorphMesh[] = [];
    private readonly mask: BufferHandle;
    private readonly layout: BindingLayoutHandle;
    private readonly constants: f32[] = [];
    private pipeline: ComputePipelineHandle | null = null;
    // Seconds into the animation, and between its keyframes at the last frame, in single precision as the sample counts them.
    private time: number = 0.0;
    private previousInterval: number = 0.0;

    // Makes the buffers of the animated hair's keyframes and line segments, for the scene's tessellation (0 polytubes, 1 DOTS,
    // 2 LSS). Make it again after RtxcrScene.setTessellationType, and destroy this one.
    constructor(private readonly app: App, private readonly scene: RtxcrScene, private readonly tessellationType: int) {
        for (let i = 0; i < CONSTANT_FLOATS; i++) {
            this.constants.push(0.0);
        }
        const commandList = app.createCommandList();
        commandList.open();
        for (let mesh = 0; mesh < scene.getMorphMeshCount(); mesh++) {
            const segmentCount = scene.getLineSegmentCount(mesh);
            const segments: f32[] = [];
            for (let i = 0; i < segmentCount * LINE_SEGMENT_FLOATS; i++) {
                segments.push(0.0);
            }
            scene.readLineSegments(mesh, Ref(segments[0]));
            this.meshes.push(new MorphMesh(
                app.createStaticShaderBuffer(commandList, scene.getKeyframeData(mesh), scene.getKeyframeDataSize(mesh), 16,
                    `Morph Target Data Buffer ${mesh}`),
                app.createStaticShaderBuffer(commandList, Ref(segments[0]), segments.length * 4, LINE_SEGMENT_FLOATS * 4,
                    `Mesh Line Segments Buffer ${mesh}`),
                app.createConstantBuffer(CONSTANT_FLOATS * 4, "MorphTargetConstants"),
                scene.getKeyframeCount(mesh), segmentCount * verticesPerSegment(tessellationType)));
        }

        const mask: int[] = [];
        for (let instance = 0; instance < scene.getInstanceCount(); instance++) {
            mask.push(scene.isInstanceMorphed(instance) ? 1 : 0);
        }
        if (mask.length == 0) {
            mask.push(0);
        }
        this.mask = app.createStaticShaderBuffer(commandList, Ref(mask[0]), mask.length * 4, 4, "Instance Morph Target Meta Data");
        commandList.close();
        app.executeCommandList(commandList);
        app.releaseResource(commandList.handle);

        const layoutDesc = BindingLayoutDesc.create();
        layoutDesc.layoutConstantBuffer(0);
        layoutDesc.layoutStructuredBufferSRV(0);
        layoutDesc.layoutStructuredBufferSRV(1);
        layoutDesc.layoutStructuredBufferSRV(2);
        layoutDesc.layoutRawBufferUAV(0);
        layoutDesc.layoutRawBufferUAV(1);
        layoutDesc.layoutRawBufferUAV(2);
        // Swept spheres have no index buffer.
        if (tessellationType != LINEAR_SWEPT_SPHERES) {
            layoutDesc.layoutTypedBufferSRV(3);
        }
        this.layout = app.createBindingLayout(layoutDesc, ShaderType.Compute);
    }

    // Releases what it made, once the GPU is done with it.
    destroy() {
        for (const mesh of this.meshes) {
            this.app.releaseResource(mesh.keyframes);
            this.app.releaseResource(mesh.segments);
            this.app.releaseResource(mesh.constants);
        }
        this.app.releaseResource(this.mask);
        this.app.releaseResource(this.layout);
        if (this.pipeline) {
            this.app.releaseResource(this.pipeline);
        }
    }

    getMeshCount(): int {
        return this.meshes.length;
    }

    // One uint per mesh instance, 1 where its mesh has morph targets (the shaders' instance meta data).
    getMask(): BufferHandle {
        return this.mask;
    }

    // Loads the shader that animates the meshes, if there are any; false (after logging why) on failure.
    loadShader(): boolean {
        if (this.meshes.length == 0) {
            return true;
        }
        const shader = this.app.createShaderWithDefine("rtxcr_morph.hlsl", "main_cs", ShaderType.Compute,
            "RTXCR_CURVE_TESSELLATION_TYPE", `${this.tessellationType}`);
        if (!shader) {
            console.log("Cannot load the morph target shader");
            return false;
        }
        this.pipeline = this.app.createComputePipelineWithLayout(shader, this.layout);
        this.app.releaseResource(shader);
        return true;
    }

    // Moves the animation on by elapsedSeconds and blends the keyframes around its time (interval seconds apart; the last blends
    // back to the first over smoothing of them) into the hair's vertex buffers, and updates their bottom level structures, in an
    // open command list. The frame's vertex buffer is the one the parity of frameIndex picks (the hit shaders read the global
    // GlobalConstants' frameIndex % 2). With override the keyframe and the weight of the next one are the given ones.
    animate(commandList: CommandList, frameIndex: int, elapsedSeconds: number, interval: number, override: boolean,
        overrideKeyframe: int, overrideWeight: number, smoothing: number) {
        if (!this.pipeline) {
            return;
        }
        const step = Math.fround(interval);
        const smoothed = Math.fround(smoothing);
        this.time = Math.fround(this.time + Math.fround(elapsedSeconds));
        for (let i = 0; i < this.meshes.length; i++) {
            const count = this.meshes[i].keyframeCount;
            const lastKeyframe = Math.fround((count - 1) * step);
            const duration = Math.fround(lastKeyframe + Math.fround(smoothed * step));
            // The animation keeps its place when its speed changes.
            if (this.previousInterval != 0.0) {
                this.time = Math.fround(this.time * Math.fround(step / this.previousInterval));
            }
            this.previousInterval = step;
            while (this.time > duration) {
                this.time = Math.fround(this.time - duration);
            }

            let keyframe = count - 1;
            if (override) {
                keyframe = overrideKeyframe % count;
            } else if (this.time < lastKeyframe) {
                keyframe = <int>Math.floor(Math.fround(this.time / step));
            }
            // The last keyframe's blend back to the first is slowed, not to flicker.
            const length = keyframe + 1 == count ? Math.fround(step * smoothed) : step;
            const weight = override ? Math.fround(overrideWeight)
                : Math.fround(Math.fround(this.time - Math.fround(keyframe * step)) / length);
            this.blend(commandList, i, frameIndex, keyframe, weight < 0.0 ? 0.0 : (weight > 1.0 ? 1.0 : weight));
        }
    }

    // A mesh's vertices between a keyframe and the next, into the frame's vertex buffer.
    private blend(commandList: CommandList, mesh: int, frameIndex: int, keyframe: int, weight: number) {
        const pipeline = this.pipeline;
        if (!pipeline) {
            return;
        }
        const scene = this.scene;
        const constants = this.meshes[mesh].constants;
        const keyframes = this.meshes[mesh].keyframes;
        const vertexCount = this.meshes[mesh].vertexCount;
        const next = (keyframe + 1) % this.meshes[mesh].keyframeCount;
        RawMemory.storeInt32(Ref(this.constants[0]), vertexCount);
        this.constants[1] = weight;
        commandList.writeBuffer(constants, Ref(this.constants[0]), CONSTANT_FLOATS * 4);

        scene.selectVertexBuffer(mesh, frameIndex % 2);
        const desc = BindingSetDesc.create();
        desc.bindEntireConstantBuffer(0, constants);
        desc.bindStructuredBufferSRVRange(0, keyframes, scene.getKeyframeOffset(mesh, keyframe), scene.getKeyframeSize(mesh, keyframe));
        desc.bindStructuredBufferSRVRange(1, keyframes, scene.getKeyframeOffset(mesh, next), scene.getKeyframeSize(mesh, next));
        desc.bindStructuredBufferSRV(2, this.meshes[mesh].segments);
        for (let attribute = 0; attribute < 3; attribute++) {
            scene.bindMorphVertices(mesh, desc.handle, attribute, attribute);
        }
        const indices = scene.getMorphIndexBuffer(mesh);
        if (indices) {
            desc.bindTypedBufferSRV(3, indices);
        }
        const bindingSet = this.app.createBindingSetForLayout(desc, this.layout);

        scene.beginMorphWrite(commandList.handle, mesh);
        commandList.dispatch(pipeline, bindingSet, <int>Math.floor((vertexCount - 1) / GROUP_VERTICES) + 1, 1, 1);
        scene.endMorphWrite(commandList.handle, mesh);
        // The command list holds it until the GPU is done.
        this.app.releaseResource(bindingSet.handle);
    }
}
