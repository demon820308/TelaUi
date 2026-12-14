@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ---- 服务地址配置（路径配置由网页「设置」或 .tela-web.json 管理）----
if not defined PORT set "PORT=3000"
set "HOST=127.0.0.1"

echo.
echo   tela Web console
echo   ----------------------------------------
echo   address : http://%HOST%:%PORT%
echo   config  : .tela-web.json / 网页「设置」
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
