// The Golden Line's RTX showcase (-rtx): the lit pixel shaders that cast the sun's shadow rays and write DLSS Ray
// Reconstruction's guides. Each <entry>_ps has an <entry>_rtx_ps compiled with GL_RTX=1 (shaders/golden_line.cfg,
// golden_line_guides.hlsli), and an <entry>_rtx_mirror_ps for the water's mirror image (no guides), so the plain ones
// stay as they are (golden_line_nri reads them as they are).
//
// Imported with `import { litPixelShader } from "./golden_line_rtxshader";` (from examples/golden_line/).

import { App, GraphicsPipelineDesc } from "../../core/donut";

/** A lit pixel shader of file (e.g. "golden_line_grass.hlsl", "grass_ps"): its GL_RTX entry (grass_rtx_ps) when rtx. */
export function litPixelShader(app: App, file: string, entry: string, rtx: boolean): ShaderHandle {
    if (!rtx) {
        return app.createShader(file, entry, ShaderType.Pixel);
    }
    return app.createShaderWithDefine(file, entry.substring(0, entry.length - 3) + "_rtx_ps", ShaderType.Pixel, "GL_RTX", "1");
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
    }
}
