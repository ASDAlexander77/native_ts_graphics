// The Golden Line's RTX showcase (-rtx): the lit pixel shaders that cast the sun's shadow rays and write DLSS Ray
// Reconstruction's guides. Each <entry>_ps has an <entry>_rtx_ps compiled with GL_RTX=1 (shaders/golden_line.cfg,
// golden_line_guides.hlsli), and an <entry>_rtx_mirror_ps for the water's mirror image (no guides), so the plain ones
// stay as they are (golden_line_nri reads them as they are).
//
// Imported with `import { litPixelShader } from "./golden_line_rtxshader";` (from examples/golden_line/).

import { App, GraphicsPipelineDesc } from "../../core/donut";

// -rtx's portable path: the lit shaders' <entry>_rtxp_ps (the sun's direct light split from the rest, two targets more:
// golden_line_guides.hlsli), set once before the pipelines are made
let rtxSplit = false;

/** -rtx's portable path splits the sun's direct light (the lit shaders' rtxp entries; five targets). */
export function setRtxSplit(split: boolean) {
    rtxSplit = split;
}

/** A lit pixel shader of file (e.g. "golden_line_grass.hlsl", "grass_ps"): its GL_RTX entry (grass_rtx_ps) when rtx. */
export function litPixelShader(app: App, file: string, entry: string, rtx: boolean): ShaderHandle {
    if (!rtx) {
        return app.createShader(file, entry, ShaderType.Pixel);
    }
    const suffix = rtxSplit ? "_rtxp_ps" : "_rtx_ps";
    return app.createShaderWithDefine(file, entry.substring(0, entry.length - 3) + suffix, ShaderType.Pixel, "GL_RTX", "1");
}

/**
 * -rtx's portable path: a lit pipeline that blends (the water) keeps target 4 (the sun ray's distance and the surface's
 * depth) unblended: the composite reads its values as they were written. Nothing otherwise.
 */
/** -rtx: whether the portable path's split targets are on (the sun's direct light in target 3). */
export function rtxSplitOn(rtx: boolean): boolean {
    return rtx && rtxSplit;
}

/**
 * -rtx's portable path: a blended pipeline whose <base>_rtxp_ps fades the signals behind it (golden_line_guides.hlsli's
 * GL_RTXP_FADE_ENTRY) writes targets 3, 5 and 6 again, after maskGuides; the distances target stays unblended.
 */
export function fadeSignals(desc: GraphicsPipelineDesc, rtx: boolean) {
    if (rtx && rtxSplit) {
        desc.setTargetColorWriteMask(3, ColorMask.All);
        desc.setTargetColorWriteMask(5, ColorMask.All);
        desc.setTargetColorWriteMask(6, ColorMask.All);
        desc.setTargetBlendEnable(4, false);
    }
}

export function unblendSunTarget(desc: GraphicsPipelineDesc, rtx: boolean) {
    if (rtx && rtxSplit) {
        desc.setTargetBlendEnable(4, false);
    }
}

/** -rtx: a lit pixel shader's entry for the water's mirror image (e.g. "leaf_ps": leaf_rtx_mirror_ps): rays, no guides. */
export function litMirrorShader(app: App, file: string, entry: string): ShaderHandle {
    return app.createShaderWithDefine(file, entry.substring(0, entry.length - 3) + "_rtx_mirror_ps", ShaderType.Pixel, "GL_RTX", "1");
}

/**
 * -rtx: a pipeline drawing into the scene's framebuffer that writes no DLSS-RR guides (not a lit material: the sky,
 * glass, lamps, the water...) leaves the two guide targets (1 and 2) as they are. Nothing without rtx.
 */
export function maskGuides(desc: GraphicsPipelineDesc, rtx: boolean) {
    if (rtx) {
        desc.setTargetColorWriteMask(1, ColorMask.None);
        desc.setTargetColorWriteMask(2, ColorMask.None);
        // (the portable path: the signal targets too; the composite leaves out the light of a surface something drawn
        // later is in front of)
        if (rtxSplit) {
            for (let t = 3; t <= 6; t++) {
                desc.setTargetColorWriteMask(t, ColorMask.None);
            }
        }
    }
}
