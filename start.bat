@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ---- 路径配置（移动了目录就改这里）----
if not defined TELA_HOME set "TELA_HOME=K:\tela"
if not defined COMFYUI_MODELS set "COMFYUI_MODELS=K:\ComfyUi\ComfyUI\ComfyUI\models"
if not defined TELA_OUTPUT_DIR set "TELA_OUTPUT_DIR=%TELA_HOME%\output"
if not defined PORT set "PORT=3000"
set "HOST=127.0.0.1"

echo.
echo   tela Web console
echo   ----------------------------------------
echo   tela    : %TELA_HOME%\bin\tela.exe
echo   models  : %COMFYUI_MODELS%
echo   outputs : %TELA_OUTPUT_DIR%
echo   address : http://%HOST%:%PORT%
echo.

if not defined TELA_NO_BROWSER (
  start "" /b cmd /c "ping -n 4 127.0.0.1 >nul & explorer http://%HOST%:%PORT%/"
)

node server.js

if errorlevel 1 (
  echo.
  echo [ERROR] server exited with code %errorlevel%
  pause
)
