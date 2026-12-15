@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "STAGE=%~dp0dist\tela-web"
set "ZIP=%~dp0dist\tela-web.zip"

if exist "%STAGE%" rmdir /s /q "%STAGE%"
if exist "%ZIP%" del /f /q "%ZIP%"
mkdir "%STAGE%"

rem 仅复制干净的项目文件，跳过本地运行态数据与开发目录
robocopy "%~dp0." "%STAGE%" /E /NFL /NDL /NJH /NJS ^
  /XD .git .yoyo .agents node_modules dist tela ^
  /XF .draft.json .jobs.json .templates.json .templates.usage.json .tela-web.json .*.tmp.* pack.bat >nul
if errorlevel 8 (
  echo [ERROR] 复制文件失败
  pause
  exit /b 1
)

powershell -NoProfile -NonInteractive -Command "Compress-Archive -LiteralPath '%STAGE%' -DestinationPath '%ZIP%' -Force"
if errorlevel 1 (
  echo [ERROR] 生成压缩包失败
  pause
  exit /b 1
)

echo.
echo [OK] 已生成干净的分发包：
echo   目录: %STAGE%
echo   压缩: %ZIP%
echo.
pause
