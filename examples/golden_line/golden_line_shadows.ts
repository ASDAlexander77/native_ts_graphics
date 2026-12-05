// The Golden Line's sun shadows: a port of golden-line's src/render/lighting.js (github.com/StarKnightt/golden-line,
// MIT License, Copyright (c) 2026 Prasenjit (StarKnightt)) and of what it uses of three.js r187 (MIT): the
// CSMShadowNode's four cascades (splits at 17, 62, 200 and 650 m, fitted to the view, pinned to texels, a
// 750 m margin toward the sun for the long low-sun shadows) and their 2048-texel depth maps. The shaders
// sample them through shaders/golden_line_shadow.hlsli, bound in register space 1.

import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList } from "../../core/donut";
import { ShadowFit, SH_CASCADES, SH_SIZE, SH_FLOATS } from "./golden_line_shadowfit";

export { ShadowFit, SH_CASCADES, SH_SIZE } from "./golden_line_shadowfit";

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

    constructor(app: App) {
        this.app = app;
    }

    init(): void {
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
        this.layout = app.createBindingLayout(desc, ShaderType.All);
        const setDesc = BindingSetDesc.create();
        setDesc.bindEntireConstantBuffer(0, this.buffer);
        for (let i = 0; i < SH_CASCADES; i++) {
            setDesc.bindTextureSRV(i, this.textures[i]);
        }
        setDesc.bindSampler(0, this.sampler);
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
}
