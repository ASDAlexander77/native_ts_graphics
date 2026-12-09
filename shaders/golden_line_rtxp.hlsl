// The Golden Line's RTX showcase, the portable path: the composite with the rays' raw visibility (-rtxSigma 0: the
// sun's shadow undenoised, which gives stage 1's frame back). See golden_line_rtxp.hlsli. Not part of the original page.

#include "golden_line_rtxp.hlsli"

[numthreads(8, 8, 1)]
void rtxp_composite_cs(uint2 p : SV_DispatchThreadID)
{
    uint width;
    uint height;
    t_base.GetDimensions(width, height);
    if (p.x >= width || p.y >= height)
    {
        return;
    }
    rtxpComposite(p, rtxpRawShadow(p));
}
