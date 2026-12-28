import { App, BindingLayoutDesc, BindingSet, BindingSetDesc, CommandList } from "../../core/donut";
import { Oidn } from "./oidn";
import { RtxptRenderer } from "./rtxpt_renderer";

/// <reference path="../../core/donut_interop.d.ts" />

// Intel Open Image Denoise over the reference mode's accumulated image (not in RTXPT): the linear HDR image before bloom
// and tone mapping, guided by the albedo and the normal of what each pixel shows, through mirrors and glass, as the
// sample gives DLSS Ray Reconstruction. The guides are averaged over the first frames, with the image's jitter, for
// edges as smooth as its.
//
// The denoiser isn't on the graphics API's device: a frame copies the images to buffers the CPU reads, the next one
// denoises them between frames and shows the result until there is a better one: whenever the samples have doubled, and
// at the target.

// The frames the guides are averaged over: they have no noise but the jitter's (and depth of field's).
const GUIDE_FRAMES = 64;
const PUSH_BYTES = 16;
const PIXEL_BYTES = 12;

const enum Shader {
    AccumulateGuides = 0,
    PackColor = 1,
    UnpackOutput = 2
}

@final
export class ReferenceDenoiser {
    // Set by the settings window and the command line. Off, the images stay as they are: on again shows the last one.
    enabled = false;
    // enable() failed.
    unavailable = false;
    // The denoised images, the milliseconds the last one took (the copies included) and its samples (0: none to show).
    runs: int = 0;
    lastMilliseconds = 0.0;
    shownSamples: int = 0;

    private oidn: Oidn = new Oidn(null);
    private layouts: BindingLayoutHandle[] = [];
    private pipelines: ComputePipelineHandle[] = [];
    private sets: BindingSet[] = [];
    // Color, albedo and normal, in OidnImage's order, and the buffers the CPU reads them from; then the result's.
    private images: BufferHandle[] = [];
    private readbacks: BufferHandle[] = [];
    private output: BufferHandle[] = [];
    private width: int = 0;
    private height: int = 0;
    private push: f32[] = [0.0, 0.0, 0.0, 0.0];

    private guideFrames: int = 0;
    // The samples (and guides' frames) of the images on their way to the CPU, 0 for none, and of the shown one.
    private copiedSamples: int = 0;
    private copiedGuideFrames: int = 0;
    private shownGuideFrames: int = 0;
    private uploadPending = false;

    constructor(private app: App) {
    }

    // Made on first use. False where it isn't available (the reason in the log).
    enable(): boolean {
        if (this.oidn.isNull()) {
            this.oidn = Oidn.create();
            if (this.oidn.isNull()) {
                this.unavailable = true;
                return false;
            }
            console.log(`Open Image Denoise: ${this.oidn.getDeviceName()}`);
            this.createPipelines();
        }
        this.enabled = true;
        return true;
    }

    shutdown(): void {
        if (!this.oidn.isNull()) {
            this.oidn.destroy();
            this.oidn = new Oidn(null);
        }
    }

    private createPipelines(): void {
        for (let i = 0; i < 3; i++) {
            const desc = BindingLayoutDesc.create();
            desc.layoutPushConstants(0, PUSH_BYTES);
            if (i == Shader.AccumulateGuides) {
                desc.layoutTextureSRV(0);
                desc.layoutTextureSRV(1);
                desc.layoutTextureSRV(2);
                desc.layoutStructuredBufferUAV(0);
                desc.layoutStructuredBufferUAV(1);
            } else if (i == Shader.PackColor) {
                desc.layoutTextureSRV(0);
                desc.layoutStructuredBufferUAV(0);
            } else {
                desc.layoutStructuredBufferSRV(3);
                desc.layoutTextureUAV(2);
            }
            const layout = this.app.createBindingLayout(desc, ShaderType.Compute);
            const entry = i == Shader.AccumulateGuides ? "accumulate_guides_cs" : i == Shader.PackColor ? "pack_color_cs" : "unpack_output_cs";
            const shader = this.app.createShader("rtxpt_oidn.hlsl", entry, ShaderType.Compute);
            this.layouts.push(layout);
            this.pipelines.push(this.app.createComputePipelineWithLayout(shader, layout));
        }
    }

    // New render targets (between frames, the GPU idle): the old ones let go, and no image.
    targetsChanged(): void {
        for (const set of this.sets) {
            this.app.releaseResource(set.handle);
        }
        for (const buffers of [this.images, this.readbacks, this.output]) {
            for (const buffer of buffers) {
                this.app.releaseResource(buffer);
            }
        }
        this.sets = [];
        this.images = [];
        this.readbacks = [];
        this.output = [];
        this.width = 0;
        this.height = 0;
        this.restart();
    }

    // The accumulation restarted.
    restart(): void {
        this.guideFrames = 0;
        this.copiedSamples = 0;
        this.shownSamples = 0;
        this.shownGuideFrames = 0;
        this.uploadPending = false;
    }

    // Past the target the frames' samples repeat, but the guides may still need theirs: the sample they are at, or -1.
    guideSampleIndex(): int {
        return this.enabled && this.guideFrames < GUIDE_FRAMES ? this.guideFrames : -1;
    }

    private createBuffers(rtxpt: RtxptRenderer, width: int, height: int): void {
        const app = this.app;
        this.width = width;
        this.height = height;
        if (!this.oidn.resize(width, height)) {
            throw new Error(`Open Image Denoise cannot take ${width}x${height} images (see the log)`);
        }
        const floats = width * height * 3;
        for (let i = 0; i < 3; i++) {
            this.images.push(app.createRWStructuredBuffer(4, floats, `Denoiser input ${i}`));
            this.readbacks.push(app.createReadbackBuffer(floats * 4, `Denoiser readback ${i}`));
        }
        this.output.push(app.createStructuredBuffer(4, floats, "Denoiser output"));

        const guides = BindingSetDesc.create();
        guides.bindPushConstants(0, PUSH_BYTES);
        guides.bindTextureSRV(0, rtxpt.getDiffuseAlbedo());
        guides.bindTextureSRV(1, rtxpt.getSpecularAlbedo());
        guides.bindTextureSRV(2, rtxpt.getNormals());
        guides.bindStructuredBufferUAV(0, this.images[OidnImage.Albedo]);
        guides.bindStructuredBufferUAV(1, this.images[OidnImage.Normal]);
        this.sets.push(app.createBindingSetForLayout(guides, this.layouts[Shader.AccumulateGuides]));
        const color = BindingSetDesc.create();
        color.bindPushConstants(0, PUSH_BYTES);
        color.bindTextureSRV(0, rtxpt.getAccumulatedRadiance());
        color.bindStructuredBufferUAV(0, this.images[OidnImage.Color]);
        this.sets.push(app.createBindingSetForLayout(color, this.layouts[Shader.PackColor]));
        const output = BindingSetDesc.create();
        output.bindPushConstants(0, PUSH_BYTES);
        output.bindStructuredBufferSRV(3, this.output[0]);
        output.bindTextureUAV(2, rtxpt.getProcessedColor());
        this.sets.push(app.createBindingSetForLayout(output, this.layouts[Shader.UnpackOutput]));
    }

    private dispatch(commandList: CommandList, shader: Shader, weight: number): void {
        Donut_StoreInt32(Ref(this.push[0]), this.width);
        Donut_StoreInt32(Ref(this.push[1]), this.height);
        this.push[2] = <f32>weight;
        commandList.dispatchWithPushConstants(this.pipelines[shader], this.sets[shader], Ref(this.push[0]), PUSH_BYTES,
            Math.floor((this.width + 7) / 8), Math.floor((this.height + 7) / 8), 1);
    }

    // Between frames: denoises the images the last frame copied.
    update(): void {
        if (this.copiedSamples == 0) {
            return;
        }
        const samples = this.copiedSamples;
        this.copiedSamples = 0;
        const start = performance.now();
        this.app.waitForIdle();
        const byteSize = this.width * this.height * PIXEL_BYTES;
        for (let i = 0; i < 3; i++) {
            if (!this.app.readBuffer(this.readbacks[i], this.oidn.getImage(<OidnImage>i), byteSize)) {
                throw new Error("Cannot read back the image to denoise");
            }
        }
        if (!this.oidn.execute()) {
            throw new Error("Open Image Denoise failed (see the log)");
        }
        this.lastMilliseconds = performance.now() - start;
        this.shownSamples = samples;
        this.shownGuideFrames = this.copiedGuideFrames;
        this.uploadPending = true;
        this.runs++;
    }

    // In a reference mode frame, after its accumulation (samples of target; <= 0 while it warms up) and before bloom: the
    // guides, the denoised image in the accumulated one's place, and the images' copy when it's time for a new one.
    render(commandList: CommandList, rtxpt: RtxptRenderer, width: int, height: int, samples: int, target: int): void {
        if (!this.enabled || samples <= 0) {
            return;
        }
        if (this.sets.length == 0) {
            this.createBuffers(rtxpt, width, height);
        }
        if (this.guideFrames < GUIDE_FRAMES) {
            rtxpt.renderGuides(commandList.handle);
            this.dispatch(commandList, Shader.AccumulateGuides, 1.0 / (this.guideFrames + 1));
            this.guideFrames++;
        }

        const complete = samples >= target;
        const due = samples >= this.shownSamples * 2 || (complete && (this.shownSamples < samples ||
            (this.guideFrames == GUIDE_FRAMES && this.shownGuideFrames < GUIDE_FRAMES)));
        if (due) {
            this.dispatch(commandList, Shader.PackColor, 1.0);
            const byteSize = this.width * this.height * PIXEL_BYTES;
            for (let i = 0; i < 3; i++) {
                commandList.copyBuffer(this.readbacks[i], 0, this.images[i], 0, byteSize);
            }
            this.copiedSamples = samples;
            this.copiedGuideFrames = this.guideFrames;
        }

        if (this.shownSamples > 0) {
            if (this.uploadPending) {
                commandList.writeBuffer(this.output[0], this.oidn.getImage(OidnImage.Output), this.width * this.height * PIXEL_BYTES);
                this.uploadPending = false;
            }
            this.dispatch(commandList, Shader.UnpackOutput, 1.0);
        }
    }
}
