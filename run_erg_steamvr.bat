@echo off
rem erg, the dune ride, in a PC headset: start SteamVR and connect the headset first. Arguments go to the example
rem (-scale 0.7, -vignette 0, -nomirror, -script wander: docs/erg.md). D: the folder of another build's exe.
rem It runs on SteamVR whichever OpenXR runtime is the system's active one, for this run only; with XR_RUNTIME_JSON
rem set, on that one.
setlocal
pushd "%~dp0"
if not defined D set D=build-release/bin
if exist "%D%/erg.exe" goto runtime
echo %D%/erg.exe isn't built yet. In a Visual Studio x64 command prompt:
echo   cmake --preset release
echo   cmake --build --preset release --target erg
set R=1
goto failed
:runtime
if defined XR_RUNTIME_JSON goto run
set STEAMVR=
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "(Get-Content -Raw -ErrorAction SilentlyContinue \"$env:LOCALAPPDATA\openvr\openvrpaths.vrpath\" | ConvertFrom-Json).runtime | Where-Object { Test-Path \"$_\steamxr_win64.json\" } | Select-Object -First 1"`) do set STEAMVR=%%p
if not defined STEAMVR goto run
set XR_RUNTIME_JSON=%STEAMVR%\steamxr_win64.json
:run
if defined XR_RUNTIME_JSON echo OpenXR runtime: %XR_RUNTIME_JSON%
if not defined XR_RUNTIME_JSON echo SteamVR isn't found: the system's OpenXR runtime
"%D%/erg.exe" -vk -vr %*
set R=%ERRORLEVEL%
if %R%==0 goto done
:failed
rem (started by a double click, the window would close on the message)
echo.
echo erg stopped with code %R%: the reason is above.
pause
:done
popd
exit /b %R%
