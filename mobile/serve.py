# -*- coding: utf-8 -*-
"""AX Music Mobile 本地服务：手机与电脑同一 WiFi 即可访问并安装 PWA。
用法：python serve.py [端口]   （默认 8080）
"""
import http.server
import socket
import socketserver
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".wav": "audio/wav",
        ".png": "image/png",
        ".svg": "image/svg+xml",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "404" in (fmt % args):
            sys.stderr.write("[404] %s\n" % (fmt % args))


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


if __name__ == "__main__":
    ip = lan_ip()
    print("=" * 58)
    print("  AX Music Mobile · 本地服务已启动")
    print("=" * 58)
    print("  本机访问   : http://localhost:%d" % PORT)
    print("  手机访问   : http://%s:%d   (需同一 WiFi)" % (ip, PORT))
    print("  安装方式   : 手机 Chrome 打开 → 菜单 → 安装应用 / 添加到主屏幕")
    print("  停止服务   : Ctrl + C")
    print("=" * 58)
    Server(("0.0.0.0", PORT), Handler).serve_forever()
