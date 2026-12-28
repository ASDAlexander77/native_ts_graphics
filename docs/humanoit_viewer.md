[← README](../README.md)

# Humanoit characters (`humanoit_viewer`)

[`humanoit_viewer`](../examples/humanoit_viewer/humanoit_viewer.ts) shows characters exported as GLB files from
[Humanoit](https://github.com/azakhary/humanoit), a character editor for the browser (Export > Rigged model,
Animation rig or Game-ready GLB). The exports hold Epic Games' character data, under Epic's terms, so none comes with
this repository; without `--scene` the viewer shows glTF-Sample-Assets' BrainStem.

| The realistic look | The anime look | The whole character |
| --- | --- | --- |
| ![A Humanoit character's face in the realistic look, smiling under the softbox lights](screenshots/humanoit_viewer_face.jpg) | ![The same character in the anime look, with its drawn head](screenshots/humanoit_viewer_anime.jpg) | ![The whole character under the default lights](screenshots/humanoit_viewer_body.jpg) |
| `-face -mood softbox -expression Smile` | `-view anime -face` | no options |

- [Build and run](#build-and-run)
- [Controls](#controls)
- [Options](#options)

## Build and run

Build the `release` preset and run:

```
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -view anime -face
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -motions "C:/path/to/movements.zip"
build-release/bin/humanoit_viewer.exe --scene C:/path/to/character.glb -makeup evening -mood softbox -expression Smile
```

## Controls

Drag with the left mouse button to turn the camera, with another button to move it, and use the wheel to zoom.
`B` frames the body, `F` the face, `T` turns the camera around the character, `Space` pauses. The settings window has
most of the options below too. Options a character can't take, such as `-makeup` without Humanoit's eyes, end the
program with a message.

## Options

### General

| Option | What it does |
| --- | --- |
| `--scene <file>` | the character, a `.glb` or `.gltf`: an absolute path, or one relative to the executable's folder |
| `-dx12`, `-vk` | the graphics API (DirectX 12 by default) |
| `-debug` | the debug and validation layers |
| `-noui` | no settings window |

### Look and camera

| Option | What it does |
| --- | --- |
| `-view full\|clay\|normals\|anime` | the realistic look (default), plain clay, the normals, or the anime look |
| `-ownHead` | the anime look with the character's own head, not the drawn one |
| `-lightHeight <degrees>` | the anime look's light above the horizon (15) |
| `-face` | starts at the face |
| `-closeUp <height,size>` | starts at a part of the character: its middle's height and its size, in the character's heights |
| `-yaw <degrees>`, `-pitch <degrees>` | turns the camera around the character, from the front |
| `-lens <15 to 300>` | the lens' focal length in millimetres, on Super 35 film |
| `-dlss5` | [DLSS 5](#dlss-5) over the finished image |

<a id="dlss-5"></a>
`-dlss5` has NVIDIA's DLSS 5 enhance the finished image, in either look, before the settings window is drawn; "DLSS 5" there turns it
off and on, with its strengths and model below. It needs a build with DLSS and DLSS-NR (the `release-dlss-nr` preset, or the
RTXCR ones), an RTX GPU and driver 616.92 or newer, and DirectX 12 or Vulkan; elsewhere the program ends with an error. See [DLSS](dlss.md).

### Movement and expression

| Option | What it does |
| --- | --- |
| `-motions <file.fbx\|folder\|archive.zip>` | movements for the character, such as Mixamo's |
| `-clip <name>` | the movement, or the character's own clip, to start with |
| `-time <seconds>` | stops the clip at this time |
| `-pose <name>` | `T`, `Relaxed`, `Stride`, `Squat`, `Contrapposto`, `Reach` or `Sitting`, for a character without clips |
| `-routine free\|standard\|quiet\|expressive` | the idle motion: free (default) or one of Humanoit's loops |
| `-still` | the file's pose, without the idle motion |
| `-expression <preset>` | `Neutral`, `Smile`, `Laugh`, `Surprise`, `Sad`, `Angry`, `Kiss` or `Wink`, written with the capital |
| `-expression <name=weight,...>` | the character's own expressions by name, such as `jawOpen=0.5,browInnerUp=1` |
| `-eyes still\|glance\|cursor` | the eyes keep still, glance around (default) or follow the cursor |
| `-cursor <x,y>` | where the cursor is until it moves: 0 to 1 across and down the window |
| `-breeze <strength>` | the breeze the hair moves in: 0 for none, 1 as usual |
| `-skinnedSkirt` | skirts go with the bones, not as cloth |
| `-warmUp <seconds>` | the first frame shows the character after it has moved this long |

### Skin, makeup and eyes

| Option | What it does |
| --- | --- |
| `-skin <finish>` | `natural` (default), `matte`, `dewy`, `oily`, `exercise`, `freckled` or `weathered` |
| `-skinTone <1 to 16>` | from the lightest to the darkest; 0 for the export's |
| `-skinDetail <0 to 2>` | the skin's pores and grain and the lips' folds (1) |
| `-skinGlow <0 to 2>` | the light that comes through thin skin, as of ears, and catches on its down (1) |
| `-foldDetail <0 to 2>` | how much an expression folds and flushes the skin (1) |
| `-scattering <scale>` | how far light scatters under the skin (1), 0 for none |
| `-rtxcrSkin` | that scattering by NVIDIA RTXCR's profile ([needs RTXCR](#rtxcr-options)) |
| `-makeup off\|natural\|evening\|cat\|mod` | makeup on the character's own face (off) |
| `-eyeColor <1 to 12>` | one of Humanoit's eyes; 0 for the export's |

### Hair, brows and lashes

A color is 1 to 8 (black, dark brown, brown, chestnut, copper, dark blond, light blond, silver), six hexadecimal
digits (`RRGGBB`, without a `#`), or, for the hair, brows and lashes, 0 for the export's.

| Option | What it does |
| --- | --- |
| `-hairColor <color>`, `-browColor <color>` | the hair's and the brows' color |
| `-rootLength <0 to 120>` | how many millimetres of another color have grown out at the scalp (0); needs `-hairColor` |
| `-rootColor <color>`, `-rootBlend <1 to 80>` | that color (`302522`), and the millimetres it blends over (14) |
| `-accentShare <0 to 1>`, `-accentColor <color>` | the share of the locks that have another color (0), and that color (`bc6746`) |
| `-lashColor <color>` | the lashes' dye |
| `-lashPigment <0 to 1>`, `-lashRedness <0 to 1>` | the lashes' own pigment under the dye and how red it is; need `-lashColor` (`ffffff` for no dye) |
| `-hairCards` | the export's hair cards as they are, not as fine strands or the anime look's solid locks |
| `-rtxcrHair` | the fine strands lit by NVIDIA RTXCR's formula ([needs RTXCR](#rtxcr-options)) |

### Clothes

| Option | What it does |
| --- | --- |
| `-plainCloth` | the garments as their maps are, without yarns, leather, metal and the shade of their folds |

### Lights

These are for the realistic look, but for `-lightAngle`, which turns the anime look's light too.

| Option | What it does |
| --- | --- |
| `-mood nocturne\|daylight\|sienna\|carbon\|softbox` | the light rig and its backdrop (nocturne) |
| `-lightAngle <degrees>` | turns the lights around the character; 180 puts the key light behind it |
| `-lamps <key,fill,rim,ambient>` | how strong the rig's lights are, 1 as it has them: `-lamps 1,0.5,2,1` |
| `-portraitLights` | Humanoit's lights for portraits, in place of the rig's |
| `-keyColor`, `-fillColor`, `-ambientColor`, `-backdrop <RRGGBB>` | other colors than the rig's |
| `-keyWarmth <-1 to 1>` | the key light cooler or warmer (0) |
| `-keyHeight <-30 to 80>` | the key light's degrees above the horizon |
| `-rim <angle,height,power>` | a rim light that stays there when the others turn |
| `-rimColor <RRGGBB>` | that rim light's color; needs `-rim` |

<a id="rtxcr-options"></a>
`-rtxcrHair` and `-rtxcrSkin` need a build configured with `-DHUMANOIT_RTXCR_DIR=<folder>`, a checkout of
[RTXCR](https://github.com/NVIDIA-RTX/RTXCR); `RTXCR_DIR` is used if that isn't set.

### Tests

| Option | What it does |
| --- | --- |
| `-test` | renders 30 frames without a window and checks the last one |
| `-testOutput <file>` | saves that frame as an image |
| `-ui` | draws the settings window under `-test` too |
| `-hiddenWindow <frames>` | runs with a window that is never shown, for this many frames |
| `-resizeAt <frame>` | resizes the picture before this frame |
| `-litMin`, `-litMax <percent>` | how much of the frame the character may cover (4 to 60) |
| `-shorts <0 or 1>` | whether the viewer should have added shorts under the skirt |
| `-swingMin`, `-swingMax <millimetres>` | how far the hair or skirt may swing |
| `-paintMin`, `-paintMax <percent>` | how much of the frame red makeup on dark skin may cover |
| `-reliefMin`, `-reliefMax <percent>` | how much of the frame fine relief may cover |
