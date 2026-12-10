@echo off
cd /d "%~dp0"
if not exist "dist\main\index.cjs" call npm.cmd run build
if not exist "dist\renderer\index.html" call npm.cmd run build
if not exist "dist\main\index.cjs" pause & exit /b 1
start "" /D "%~dp0" "%~dp0node_modules\electron\dist\electron.exe" .
