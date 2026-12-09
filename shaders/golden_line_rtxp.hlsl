// The Golden Line's RTX showcase, the portable path: the composite with the rays' raw signals (-rtxSigma 0 -rtxReblur
// 0: the sun's shadow, the lighting and the reflections undenoised, which gives stage 1's frame back). See golden_line_rtxp.hlsli. Not part of the original page.

#include "golden_line_rtxp.hlsli"

// (-rtxView 6: rtxp_indirect_cs, the same with RTXP_VIEW_INDIRECT)
#if RTXP_VIEW_INDIRECT
#define RTXP_COMPOSITE_ENTRY rtxp_indirect_cs
#else
#define RTXP_COMPOSITE_ENTRY rtxp_composite_cs
#endif

[numthreads(8, 8, 1)]
void RTXP_COMPOSITE_ENTRY(uint2 p : SV_DispatchThreadID)
{
    uint width;
    uint height;
    t_base.GetDimensions(width, height);
    if (p.x >= width || p.y >= height)
    {
        return;
    }
    rtxpComposite(p, rtxpRawShadow(p), rtxpRawIndirect(p));
}
