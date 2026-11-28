@echo off
chcp 65001 >nul
title 同步 PWA 到 Android 工程
cd /d "%~dp0"
python tools\sync_assets.py
echo.
echo 已完成，现在可用 Android Studio 打开 android\ 目录重新打包 APK。
pause
