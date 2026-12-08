// The Golden Line with DLSS 5 (DLSS 3D-Guided Neural Rendering, -dlss5): NVIDIA's network enhances the tone-mapped
// image before the HUD, as in feature_demo and the rtxcr examples (Donut_CreateDlssNeuralRendering over the NGX
// instance of a Donut Dlss; DONUT_WITH_DLSS and DONUT_WITH_DLSS_NR builds, on an RTX GPU with a recent driver).
// Its guides are golden_line_guides.ts's SceneGuides: the scene's depth single sampled and the motion vectors, the
// train's own motion included. Not part of the original page.
//
// Imported with `import { Dlss5 } from "./golden_line_dlss5";` (from examples/golden_line/).

import { App, CommandList, Dlss, DlssNeuralRendering, Frame } from "../../core/donut";
import { SceneGuides } from "./golden_line_guides";
import { RtxFrame } from "./golden_line_rtxframe";
import { TrainRenderer } from "./golden_line_train";

/** DLSS 5 over the tone-mapped image: the NGX objects, its guides and its evaluation. */
@final
export class Dlss5 {
    private app: App;
    private dlss: Dlss = new Dlss(null);
    private neuralRendering: DlssNeuralRendering = new DlssNeuralRendering(null);
    // whether it runs (the UI's switch), and whether it's ready for this size
    enabled = true;
    available = false;
    // the network's knobs (feature_demo's defaults): intensity, local tone and structure strengths, style (model A, B,
    // C), the auto mask and its skin strength (the mask on: with no mask at all, DLSS-NR blends nothing in)
    intensity = 1.0;
    toneStrength = 0.3;
    structureStrength = 0.7;
    model: int = 0;
    useAutoMask = true;
    skinStrength = 0.5;
    // -test's check: the frames it ran, and those with no history (a cut, a jump, the first)
    evaluations: int = 0;
    resets: int = 0;
    // the depth and motion guides
    guides: SceneGuides;
    private ran = false;

    constructor(app: App) {
        this.app = app;
        this.guides = new SceneGuides(app, "golden_line_dlss5.hlsl");
    }

    /**
     * The NGX objects and the guides' shaders. Throws where DLSS 5 isn't to be had (-dlss5 asked for it): a build
     * without it, another vendor's GPU, an old driver. rr (-rtx): DLSS 5 made from DLSS-RR's NGX instance (one per
     * process, as rtxpt has it), else its own.
     */
    init(multisampled: boolean, rr: RtxFrame | null) {
        const app = this.app;
        if (rr) {
            this.neuralRendering = rr.createNeuralRendering();
        } else {
            this.dlss = app.createDlss();
            if (this.dlss.isNull()) {
                throw new Error("-dlss5: DLSS 5 isn't in this build (configure with DONUT_WITH_DLSS and DONUT_WITH_DLSS_NR)");
            }
            this.neuralRendering = app.createDlssNeuralRendering(this.dlss);
        }
        if (this.neuralRendering.isNull()) {
            throw new Error("-dlss5: DLSS 5 isn't available on this system (it needs an NVIDIA RTX GPU and driver 616.92 or newer)");
        }
        this.guides.init(multisampled);
    }

    /**
     * The guides' targets for a frame this size, reading the scene's depth (single sampled or not, at this size: under
     * -rtx DLSS-RR's output's); the network made for the size (throws if it can't be).
     */
    createTargets(sceneGlobals: BufferHandle, sceneDepth: TextureHandle, width: int, height: int, train: TrainRenderer) {
        if (this.neuralRendering.isNull()) {
            return;
        }
        this.guides.createTargets(sceneGlobals, sceneDepth, width, height, train);
        this.available = this.neuralRendering.init(width, height) != 0;
        if (!this.available) {
            throw new Error(`-dlss5: DLSS 5 can't be made for ${width}x${height}`);
        }
    }

    releaseTargets(train: TrainRenderer) {
        if (this.neuralRendering.isNull()) {
            return;
        }
        this.guides.releaseTargets(train);
    }

    /**
     * Enhances ldr (the tone-mapped image, SRGBA8) in place, after the guides of this frame: worldToClip (by rows,
     * render space), the reversed depth's a and b (depth = b / distance - a), the floating origin's z, and the
     * train's own motion. cut: a new take (no history).
     */
    draw(commandList: CommandList, frame: Frame, ldr: TextureHandle, worldToClip: f32[], a: number, b: number, originZ: number,
        width: int, height: int, cut: boolean, train: TrainRenderer) {
        const depth = this.guides.depth();
        const motion = this.guides.motion();
        const runs = this.enabled && this.available && depth != null && motion != null;
        if (runs && depth && motion) {
            const reset = this.guides.draw(frame, worldToClip, a, b, originZ, width, height, 0.0, 0.0, cut || !this.ran, train);
            if (reset) {
                this.resets++;
            }
            commandList.evaluateDlssNeuralRenderingTextures(this.neuralRendering, ldr, depth, motion, 0.0, 0.0, 1,
                this.intensity, this.toneStrength, this.structureStrength, this.model, this.useAutoMask ? 1 : 0, this.skinStrength,
                reset ? 1 : 0);
            if (this.neuralRendering.isInitialized()) {
                this.evaluations++;
            }
        } else {
            this.guides.remember(worldToClip, originZ);
        }
        this.ran = runs;
    }
}
