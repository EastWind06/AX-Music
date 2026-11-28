@echo off
chcp 65001 >nul
title AX Music Mobile - 本地服务
cd /d "%~dp0"
echo.
echo   AX Music Mobile - 正在启动本地服务...
echo.
where node >nul 2>nul
if %errorlevel%==0 (
  node server.js 8080
) else (
  echo [提示] 未检测到 Node.js，将以纯离线模式启动（无在线搜索）。
  echo [提示] 安装 Node.js 后重新运行本脚本可获得完整在线能力。
  python serve.py 8080
)
pause
