// The Golden Line's RTX showcase (-rtx): the lit pixel shaders that cast the sun's shadow rays. shaders/golden_line.cfg
// compiles each of them a second time with GL_RTX=1 under the source's name with _rtx (golden_line_rtx_terrain_ps,
// golden_line_grass_rtx_grass_ps, ...), so the raster ones stay plain (golden_line_nri reads them as they are).
//
// Imported with `import { litPixelShader } from "./golden_line_rtxshader";` (from examples/golden_line/).

import { App } from "../../core/donut";

/** A lit pixel shader of file (e.g. "golden_line_grass.hlsl"): its GL_RTX=1 permutation when rtx, else the plain one. */
export function litPixelShader(app: App, file: string, entry: string, rtx: boolean): ShaderHandle {
    if (!rtx) {
        return app.createShader(file, entry, ShaderType.Pixel);
    }
    return app.createShaderWithDefine(file.substring(0, file.length - 5) + "_rtx.hlsl", entry, ShaderType.Pixel, "GL_RTX", "1");
}
