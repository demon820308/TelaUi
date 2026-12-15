@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem ---- 服务地址配置（路径配置由网页「设置」或 .tela-web.json 管理）----
if not defined PORT set "PORT=8189"
set "HOST=127.0.0.1"

set "NODE_BIN="
if exist "%~dp0node.exe" set "NODE_BIN=%~dp0node.exe"
if not defined NODE_BIN (
  for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_BIN set "NODE_BIN=%%i"
)
if not defined NODE_BIN (
  echo.
  echo [ERROR] 未检测到 Node.js，请先安装 Node.js ^(https://nodejs.org/^) 或将 node.exe 放入当前目录/PATH。
  pause
  exit /b 1
)

if exist "%~dp0ffmpeg\bin\ffmpeg.exe" set "PATH=%~dp0ffmpeg\bin;%PATH%"
if exist "%~dp0ffmpeg\ffmpeg.exe" set "PATH=%~dp0ffmpeg;%PATH%"

echo.
echo   tela Web console
echo   ----------------------------------------
echo   address : http://%HOST%:%PORT% (auto +1 if busy)
echo   config  : .tela-web.json / 网页「设置」
echo.

if not defined TELA_NO_BROWSER set "TELA_OPEN_BROWSER=1"
if not defined NODE_USE_ENV_PROXY set "NODE_USE_ENV_PROXY=1"

"%NODE_BIN%" server.js

if errorlevel 1 (
  echo.
  echo [ERROR] server exited with code %errorlevel%
  pause
)
