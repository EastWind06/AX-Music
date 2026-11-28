# -*- coding: utf-8 -*-
"""把 app/ 下的 PWA 同步到 Android 工程的 assets/www/。
改动 PWA 后重新运行本脚本，再重新打包 APK 即可生效。"""
import os, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "app")
DST = os.path.join(ROOT, "android", "app", "src", "main", "assets", "www")

if os.path.isdir(DST):
    shutil.rmtree(DST)
shutil.copytree(SRC, DST, ignore=shutil.ignore_patterns("*.map", ".DS_Store"))

# WebView 以 file:// 加载，SW 不适用；去掉注册以免日志噪音
idx = os.path.join(DST, "index.html")
if os.path.exists(idx):
    with open(idx, "r", encoding="utf-8") as f:
        html = f.read()
    # 保持原样：app.js 已通过 location.protocol 判断跳过 SW 注册

count = sum(len(files) for _, _, files in os.walk(DST))
size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(DST) for f in fs)
print("同步完成: %s" % DST)
print("文件数: %d, 总大小: %.2f MB" % (count, size / 1024 / 1024))
