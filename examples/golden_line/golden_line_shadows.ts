// The Golden Line's sun shadows: a port of golden-line's src/render/lighting.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)) and of what it uses of three.js r187 (MIT): the
// CSMShadowNode's four cascades (splits at 17, 62, 200 and 650 m, fitted to the view, pinned to texels, a
// 750 m margin toward the sun for the long low-sun shadows) and their 2048-texel depth maps. The shaders
// sample them through shaders/golden_line_shadow.hlsli, bound in register space 1.

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList } from "../../core/donut";
import { ShadowFit, SH_CASCADES, SH_SIZE, SH_FLOATS } from "./golden_line_shadowfit";
import { RtxTrees } from "./golden_line_rtxtrees";
import { RtxGrass } from "./golden_line_rtxgrass";
import { PROTO_COUNT } from "./golden_line_treegen";

export { ShadowFit, SH_CASCADES, SH_SIZE } from "./golden_line_shadowfit";

// -rtx: golden_line_shadow.hlsli's RtxShadowConstants (two float4), the sun's angular radius (radians: its disc,
// jittered over for soft edges) and the shadow rays' tMin (metres: off the receiver's own surface)
// (rtx, sun, then per tree prototype its leaves' first index, as floats: golden_line_shadow.hlsli's leafFirst)
// then the lighting rays' (light: on, reach, tMin, the visibility shown), then the rays' budgets (budget: the
// reflection rays' roughest surface)
const RTX_SH_FLOATS: int = 28;
export const RTX_SUN_RADIUS = 0.0047;
const RTX_T_MIN = 0.02;
// the lighting rays' reach (by default: -rtxLightReach) and tMin (metres: golden_line_rtxlight.hlsli)
export const RTX_LIGHT_REACH = 120.0;
// the roughest paint that reflects by rays, by default (-rtxReflectRoughness; rougher keeps the raster's environment
// terms: no ray, no noise)
export const RTX_REFLECT_MAX_ROUGHNESS = 0.6;
const RTX_LIGHT_T_MIN = 0.05;

/** The four cascades' depth maps, their constants, and the binding set (space 1) that reads them. */
@final
export class SunShadows {
    private app: App;
    textures: TextureHandle[] = [];
    framebuffers: FramebufferHandle[] = [];
    private sampler: SamplerHandle | null = null;
    private buffer: BufferHandle | null = null;
    layout: BindingLayoutHandle | null = null;
    set: BindingSet;
    view = new ShadowFit();
    // whether the cascades hold anything this frame
    on = false;
    // -rtx: the ray-traced shadows' constants (golden_line_shadow.hlsli's RtxShadowConstants, b1) and the TLAS (t4),
    // in the set too (null without -rtx)
    private rtxBuffer: BufferHandle | null = null;
    private rtxConstants: f32[] = [];

    constructor(app: App) {
        this.app = app;
    }

    /**
     * The maps, constants, layout and set; with -rtx, the TLAS the GL_RTX shaders trace (rtxScene) and the trees' meshes
     * and foliage their rays alpha-test the leaves with (rtxTrees), and the grass' template UVs and atlas (rtxGrass) too.
     * rtxGrassInTlas false (-rtx's portable path: no grass in the TLAS): rtxGrass null, placeholders bound in its place.
     */
    init(rtxScene: AccelStructHandle | null, rtxTrees: RtxTrees | null, rtxGrass: RtxGrass | null, rtxTerrainHit: BufferHandle | null,
        rtxTrainHit: BufferHandle | null, rtxStructureHit: BufferHandle | null, rtxGrassInTlas: boolean): void {
        const app = this.app;
        for (let i = 0; i < SH_CASCADES; i++) {
            const t = app.createDepthTexture(SH_SIZE, SH_SIZE, Format.D32, 1.0, `SunShadow${i}`);
            this.textures.push(t);
            this.framebuffers.push(app.createDepthFramebuffer(t));
        }
        this.sampler = app.createComparisonSamplerWithFunc(ComparisonFunc.LessOrEqual);
        this.buffer = app.createVolatileConstantBuffer(SH_FLOATS * 4, "SunShadowConstants");
        const desc = BindingLayoutDesc.create();
        // (space 1: on Vulkan descriptor set 1, the second layout of every pipeline that reads it)
        desc.setDescriptorSet(1);
        desc.layoutVolatileConstantBuffer(0);
        for (let i = 0; i < SH_CASCADES; i++) {
            desc.layoutTextureSRV(i);
        }
        desc.layoutSampler(0);
        if (rtxScene) {
            this.rtxBuffer = app.createVolatileConstantBuffer(RTX_SH_FLOATS * 4, "RtxShadowConstants");
            for (let i = 0; i < RTX_SH_FLOATS; i++) {
                this.rtxConstants.push(<f32>0.0);
            }
            desc.layoutVolatileConstantBuffer(1);
            desc.layoutAccelStruct(4);
            desc.layoutRawBufferSRV(5);
            desc.layoutRawBufferSRV(6);
            desc.layoutTextureSRV(7);
            desc.layoutSampler(1);
            desc.layoutRawBufferSRV(8);
            desc.layoutRawBufferSRV(9);
            desc.layoutTextureSRV(10);
            // the reflection rays' hit records: the terrain's, the train's (golden_line_rtxhit.hlsli)
            desc.layoutRawBufferSRV(11);
            desc.layoutRawBufferSRV(12);
            desc.layoutRawBufferSRV(13);
            if (rtxTrees) {
                for (let p = 0; p < PROTO_COUNT; p++) {
                    this.rtxConstants[8 + p] = <f32>rtxTrees.leafFirst(p);
                }
            }
        }
        this.layout = app.createBindingLayout(desc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.buffer);
        for (let i = 0; i < SH_CASCADES; i++) {
            setDesc.bindTextureSRV(i, this.textures[i]);
        }
        setDesc.bindSampler(0, this.sampler);
        if (rtxScene) {
            setDesc.bindEntireConstantBuffer(1, this.rtxBuffer as BufferHandle);
            setDesc.bindAccelStruct(4, rtxScene as AccelStructHandle);
            if (!rtxTrees) {
                throw new Error("-rtx: the shadow rays need the trees' meshes");
            }
            setDesc.bindRawBufferSRV(5, rtxTrees.indexBuffer());
            setDesc.bindRawBufferSRV(6, rtxTrees.texCoordBuffer());
            setDesc.bindTextureSRV(7, rtxTrees.foliageTexture());
            setDesc.bindSampler(1, this.app.createSamplerWithDesc(1, 1, 1, SamplerAddressMode.Clamp, 0.0, 0.0, 1000.0, 1.0));
            if (rtxGrass) {
                // (the grass' atlas through s1 too: clamped, linear)
                setDesc.bindRawBufferSRV(8, rtxGrass.templateTable());
                setDesc.bindRawBufferSRV(9, rtxGrass.uvTable());
                setDesc.bindTextureSRV(10, rtxGrass.atlasTexture());
            } else if (rtxGrassInTlas) {
                throw new Error("-rtx: the shadow rays need the grass' templates");
            } else {
                // (no grass instance for a ray to hit, so never read)
                const none = app.createRawBuffer(16, "RtxNoGrass");
                setDesc.bindRawBufferSRV(8, none);
                setDesc.bindRawBufferSRV(9, none);
                setDesc.bindTextureSRV(10, rtxTrees.foliageTexture());
            }
            if (!rtxTerrainHit || !rtxTrainHit || !rtxStructureHit) {
                throw new Error("-rtx: the reflection rays need the terrain's, the train's and the structures' hit records");
            }
            setDesc.bindRawBufferSRV(11, rtxTerrainHit as BufferHandle);
            setDesc.bindRawBufferSRV(12, rtxTrainHit as BufferHandle);
            setDesc.bindRawBufferSRV(13, rtxStructureHit as BufferHandle);
        }
        this.set = app.createBindingSetForLayout(setDesc, this.layout);
    }

    /**
     * Fits the cascades to the view (ShadowFit) and writes the constants. eye: render space; forward, right, up: the view's unit axes; fov: vertical, degrees;
     * far: the camera's far plane; light: the unit direction toward the key light. on: false leaves the
     * shaders unshadowed.
     */
    update(commandList: CommandList, eye: number[], forward: number[], right: number[], up: number[], fov: number,
        aspect: number, near: number, far: number, light: number[], on: boolean): void {
        this.on = on;
        this.view.fit(eye, forward, right, up, fov, aspect, near, far, light);
        const c = this.view.constants;
        c[88] = on ? 1.0 : 0.0;
        commandList.writeBuffer(this.buffer, Ref(c[0]), SH_FLOATS * 4);
    }

    /**
     * -rtx: this frame's ray-traced shadow constants: on (the terrain and the train cast by rays), light (the unit
     * direction toward the sun), frame (the sun disc's jitter seed). Every frame, before the lit passes.
     */
    updateRtx(commandList: CommandList, on: boolean, light: number[], frame: int, reflections: boolean, lighting: boolean,
        lightView: boolean, lightReach: number, reflectRoughness: number): void {
        if (!this.rtxBuffer) {
            return;
        }
        const c = this.rtxConstants;
        c[0] = <f32>(on ? 1.0 : 0.0);
        c[1] = <f32>RTX_SUN_RADIUS;
        c[2] = <f32>RTX_T_MIN;
        // (the reflections by rays: golden_line_rtxhit.hlsli's rtxReflect, from the water and the train)
        c[3] = <f32>(reflections ? 1.0 : 0.0);
        for (let k = 0; k < 3; k++) {
            c[4 + k] = <f32>light[k];
        }
        c[7] = <f32>(frame % 65536);
        // (the lighting rays: golden_line_rtxlight.hlsli's rtxAmbient; lightView: -rtxView 4)
        c[20] = <f32>(lighting ? 1.0 : 0.0);
        c[21] = <f32>lightReach;
        c[22] = <f32>RTX_LIGHT_T_MIN;
        c[23] = <f32>(lightView ? 1.0 : 0.0);
        // (the rays' budgets: the reflection rays' roughest surface)
        c[24] = <f32>reflectRoughness;
        commandList.writeBuffer(this.rtxBuffer as BufferHandle, Ref(c[0]), RTX_SH_FLOATS * 4);
    }
}
