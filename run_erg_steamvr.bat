@echo off
rem erg, the dune ride, in a PC headset: start SteamVR and connect the headset first. Arguments go to the example
rem (-scale 0.7, -vignette 0, -nomirror, -script wander: docs/erg.md). D: the folder of another build's exe.
setlocal
pushd "%~dp0"
if not defined D set D=build-release/bin
if exist "%D%/erg.exe" goto run
echo %D%/erg.exe isn't built yet. In a Visual Studio x64 command prompt:
echo   cmake --preset release
echo   cmake --build --preset release --target erg
popd
exit /b 1
:run
"%D%/erg.exe" -vk -vr %*
set R=%ERRORLEVEL%
popd
exit /b %R%
