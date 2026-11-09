@echo off
rem tauri build inside VS dev env (cargo not on PATH, MSVC/SDK need vcvars64)
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
set PATH=%USERPROFILE%\.cargo\bin;%PATH%
cd /d %~dp0..
call npx tauri %*
