/// <reference path="./nri/nri_interop.d.ts" />
import { NriPipelineDesc } from "./nri";

// Both eyes in one pass (-vrSim, and the headset later): the scene pass renders with view mask VR_VIEW_MASK
// (views 0 and 1, the left and right eyes, into layers 0 and 1 of its targets), its pipelines made of the
// shaders' multiview permutations (GL_MULTIVIEW in golden_line's: shaders/golden_line.cfg's *_mv lines, where
// golden_line_common.hlsli reads the eye's Globals by SV_ViewID). The mirror and the shadow maps stay one view, drawn with the plain shaders.
//
// Imported with `import { VR_VIEW_MASK, addSceneShader } from "../../core/nri_multiview";` (from examples/<name>/).

export const VR_VIEW_MASK: int = 3;
// The eyes: the views of VR_VIEW_MASK.
export const VR_EYES: int = 2;

// Adds a scene shader to desc: `${prefix}${entry}.bin` (prefix the shaders' path and the source's name, as
// "shaders/golden_line/spirv/golden_line_trees_"), its `permutation` (ShaderMake's defines, as "WIRE_COVERAGE=1";
// "" for a plain blob); with multiview its permutation with `define` (GL_MULTIVIEW) instead (`${prefix}mv_${entry}.bin`, ShaderMake
// naming the output with -s _mv after the source), and the pipeline's view mask. Whether it was read.
export function addSceneShader(desc: NriPipelineDesc, stage: NriShaderStage, prefix: string, entry: string, permutation: string,
    multiview: boolean, define: string = "GL_MULTIVIEW"): boolean {
    if (!multiview) {
        return (permutation == "" ? desc.addShader(stage, `${prefix}${entry}.bin`, entry)
            : desc.addShaderPermutation(stage, `${prefix}${entry}.bin`, entry, permutation)) != 0;
    }
    desc.setViewMask(VR_VIEW_MASK);
    // (ShaderMake sorts a blob's defines: "GL_MULTIVIEW=1" before "WIRE_COVERAGE=1", after "A=1")
    const defines: string[] = permutation == "" ? [] : permutation.split(" ");
    defines.push(`${define}=1`);
    defines.sort();
    return desc.addShaderPermutation(stage, `${prefix}mv_${entry}.bin`, entry, defines.join(" ")) != 0;
}
