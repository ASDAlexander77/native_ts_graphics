@echo off
rem The Golden Line in a PC headset: start SteamVR and connect the headset first. Arguments go to the example
rem (-scale 0.7, -mobile, -nomirror, -shot cab: docs/golden_line_vr.md). D: the folder of another build's exe.
setlocal
pushd "%~dp0"
if not defined D set D=build-release/bin
if exist "%D%/golden_line_nri_vr.exe" goto run
echo %D%/golden_line_nri_vr.exe isn't built yet. In a Visual Studio x64 command prompt:
echo   cmake --preset release
echo   cmake --build --preset release --target golden_line_nri_vr
popd
exit /b 1
:run
"%D%/golden_line_nri_vr.exe" -vk -vr %*
set R=%ERRORLEVEL%
popd
exit /b %R%
