@echo off
rem Opens SHADOW. If it is already open, this brings its cockpit back.
cd /d "%~dp0"
if not exist "dist\v2\ShadowSpatial.exe" (echo SHADOW is not built yet. Run setup.ps1 first. & pause & exit /b 1)
tasklist /fi "imagename eq Shadow.exe" | find /i "Shadow.exe" >nul && "dist\app\shadow-cli.exe" quit >nul
start "" "dist\v2\ShadowSpatial.exe"
