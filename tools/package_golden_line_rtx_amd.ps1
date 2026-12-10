<#
.SYNOPSIS
Packs golden_line from a release build into a zip that runs on another Windows machine: the RTX showcase's portable
path (-rtx on an AMD GPU; docs/superpowers/specs/2026-12-09-golden-line-rtx-amd-design.md).

.DESCRIPTION
Collects golden_line.exe, NRD's shaders, the DLLs it loads at run time (the Agility SDK's D3D12 folder, AMD FSR's signed loader and
upscaler DLLs and their license, and the Visual C++ runtime DLLs those import, app-local), the shaders it and Donut's
framework use, its media and fonts, and a README.txt of the commands to run there. The executable links the C runtime
statically, so the machine needs only its GPU driver and the Vulkan runtime (the driver installs it). The build must
be a release-rtx-portable one: release-rtx's preview Agility runtime loads only with Windows' Developer Mode. The zip
is for private hand-over: it isn't a release and goes nowhere by itself.

.EXAMPLE
pwsh tools/package_golden_line_rtx_amd.ps1 -BuildDir build-release-rtx-portable
#>
param(
    [Parameter(Mandatory = $true)][string]$BuildDir,
    [string]$Out = ""
)

$ErrorActionPreference = "Stop"
$bin = Join-Path (Resolve-Path $BuildDir) "bin"
if ($Out -eq "") {
    $Out = Join-Path (Resolve-Path $BuildDir) "golden_line_rtx_amd.zip"
}
$stage = Join-Path (Resolve-Path $BuildDir) "golden_line_rtx_amd"
if (Test-Path $stage) {
    Remove-Item -Recurse -Force $stage
}
New-Item -ItemType Directory -Force $stage | Out-Null

function Copy-Needed([string]$relative) {
    $from = Join-Path $bin $relative
    if (-not (Test-Path $from)) {
        throw "package: $relative is missing from $bin (build golden_line in a release-rtx build with WITH_FSR_SDK first)"
    }
    $to = Join-Path $stage $relative
    New-Item -ItemType Directory -Force (Split-Path $to -Parent) | Out-Null
    Copy-Item -Recurse -Force $from $to
}

# the retail Agility runtime only (the preview one needs Developer Mode on the machine)
$core = Join-Path $bin "D3D12\D3D12Core.dll"
if ((Test-Path $core) -and (Get-Item $core).VersionInfo.FileMinorPart -ge 700) {
    throw "package: $BuildDir has the preview Agility runtime ($((Get-Item $core).VersionInfo.FileVersion), Developer Mode only): package a release-rtx-portable build"
}
# the executable (it imports only Windows' own DLLs), and what it loads at run time
Copy-Needed "golden_line.exe"
Copy-Needed "D3D12"
foreach ($dll in @("amd_fidelityfx_loader_dx12.dll", "amd_fidelityfx_upscaler_dx12.dll", "amd_fidelityfx_loader_vk.dll",
        "amd_fidelityfx_upscaler_vk.dll", "amd_fidelityfx_license.md")) {
    Copy-Needed $dll
}
# the Visual C++ runtime the FSR DLLs import (app-local: the machine may not have the redistributable), from Visual
# Studio's redistributable folder
$crt = Get-ChildItem "C:\Program Files\Microsoft Visual Studio\*\*\VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT" -Directory -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $crt) {
    throw "package: Visual Studio's VC\Redist\MSVC\<version>\x64\Microsoft.VC*.CRT folder isn't there"
}
foreach ($dll in @("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")) {
    Copy-Item -Force (Join-Path $crt.FullName $dll) (Join-Path $stage $dll)
}
# its shaders and Donut's (ImGui, the blits), its media and the HUD's font
Copy-Needed "shaders/golden_line"
Copy-Needed "shaders/framework"
# NRD's shaders (SIGMA denoises the sun's shadow, ReBLUR the lighting and reflections; WITH_NRD_SDK, on in the
# release-rtx-portable preset)
Copy-Needed "shaders/nrd"
Copy-Needed "media/golden_line"
Copy-Needed "media/fonts/OpenSans"

$readme = @'
golden_line: the Golden Line's RTX showcase on a GPU that isn't NVIDIA's (the portable path; the shadows (SIGMA), the
lighting and reflections (ReBLUR) denoised by NVIDIA's NRD, the frame upscaled by AMD FSR)
==========================================================================================

Needs: Windows 10/11, the GPU's current driver (it installs the Vulkan runtime). Nothing else.
Unpack anywhere and run these from a terminal in this folder. Please send back everything they print.

1. The checks, on both APIs (each ends "Test PASSED" or "Test FAILED: ..."):

   .\golden_line.exe -dx12 -rtx -test
   .\golden_line.exe -vk -rtx -test

2. The cost: a minute of the director's ride at 2560x1440 (the window hidden; about a minute each). The line to
   send is the last one starting "Profile ride", and the "RTX: FSR upscaler" line:

   .\golden_line.exe -dx12 -rtx -director -profile -windowSize 2560 1440 -hiddenWindow 3600
   .\golden_line.exe -vk -rtx -director -profile -windowSize 2560 1440 -hiddenWindow 3600

3. The levers, one at a time: the same ride on D3D12 with each of these added (a minute each; send each run's
   last "Profile ride" line and say which switch it had):

   -rtxQuality 1
   -rtxTreeBand 16384
   -rtxNrdPrepass 0
   -rtxLightReach 60
   -rtxReflectRoughness 0.3
   -rtxReblurFrames 20

   for example: .\golden_line.exe -dx12 -rtx -director -profile -windowSize 2560 1440 -hiddenWindow 3600 -rtxLightReach 60

4. To look at it: .\golden_line.exe -dx12 -rtx  (or -vk). The settings window's checkboxes toggle the ray-traced
   shadows, reflections and lighting; -director rides the director's cut.

Any error text it prints is worth sending too.
'@
Set-Content -Path (Join-Path $stage "README.txt") -Value $readme -Encoding utf8

if (Test-Path $Out) {
    Remove-Item -Force $Out
}
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $Out
$size = [math]::Round((Get-Item $Out).Length / 1MB, 1)
Write-Output "package: $Out ($size MB)"
