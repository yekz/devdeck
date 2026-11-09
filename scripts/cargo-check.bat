@echo off
rem cargo inside VS dev env (Rust not on PATH here; MSVC/SDK need vcvars64)
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d %~dp0..\src-tauri
"%USERPROFILE%\.cargo\bin\cargo.exe" %*
