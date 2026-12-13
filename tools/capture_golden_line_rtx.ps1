# The Golden Line's RTX showcase screenshots for docs/golden_line_rtx.md: the opening take and the river under the viaduct,
# rasterized, with -rtx and with -rtx's portable path (-rtxPortable: NRD and FSR, as on AMD), and -rtx with DLSS 5 on top, as docs/screenshots/golden_line_<shot>.jpg. Each is rendered
# headless (-test -testOutput: no window shown) at 2560x1440 without the settings window (-noui) and saved scaled to
# 1280x720.
#
#   pwsh -File tools/capture_golden_line_rtx.ps1 [-Bin build-release-rtx/bin] [-Api dx12]
#
# Needs a build with -rtx, -dlss5 and the portable path (the release-rtx preset builds both paths). The -test checks are calibrated at 1280x720: their
# verdict at 2560x1440 is ignored; only a missing image is an error.
param(
    [string]$Bin = "build-release-rtx/bin",
    [string]$Api = "dx12"
)

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$binDir = if ([System.IO.Path]::IsPathRooted($Bin)) { $Bin } else { Join-Path $root $Bin }
$exe = Join-Path $binDir "golden_line.exe"
$outDir = Join-Path $root "docs/screenshots"
New-Item -ItemType Directory -Force $outDir | Out-Null

$shots = [ordered]@{
    "raster_opening" = @()
    "rtx_opening" = @("-rtx")
    "raster_bridge" = @("-preset", "bridge")
    "rtx_bridge" = @("-rtx", "-preset", "bridge")
    "rtx_dlss5" = @("-rtx", "-dlss5")
    "rtxp_opening" = @("-rtxPortable")
    "rtxp_bridge" = @("-rtxPortable", "-preset", "bridge")
}

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
$jpegParams = New-Object System.Drawing.Imaging.EncoderParameters 1
$jpegParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]85)

foreach ($shot in $shots.Keys) {
    $png = Join-Path ([System.IO.Path]::GetTempPath()) "golden_line_$shot.png"
    Remove-Item -ErrorAction SilentlyContinue $png
    $arguments = @("-$Api") + $shots[$shot] + @("-noui", "-windowSize", "2560", "1440", "-test", "-testOutput", $png)
    Push-Location $binDir
    try {
        & $exe @arguments 2>&1 | Out-Null
    } finally {
        Pop-Location
    }
    if (-not (Test-Path $png)) {
        throw "golden_line $($arguments -join ' ') wrote no image"
    }
    $full = [System.Drawing.Image]::FromFile($png)
    $small = New-Object System.Drawing.Bitmap 1280, 720
    $g = [System.Drawing.Graphics]::FromImage($small)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($full, 0, 0, 1280, 720)
    $g.Dispose()
    $jpg = Join-Path $outDir "golden_line_$shot.jpg"
    $small.Save($jpg, $jpegCodec, $jpegParams)
    $small.Dispose()
    $full.Dispose()
    Remove-Item $png
    "$shot -> $jpg"
}
