# -*- coding: utf-8 -*-
"""生成 AX Music Mobile 的离线演示音频与全套 PWA/Android 图标。"""
import os, math, struct, wave, random
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "app")
AUD = os.path.join(APP, "audio")
ICO = os.path.join(APP, "icons")
ANDROID = os.path.join(ROOT, "android", "app", "src", "main", "res")
os.makedirs(AUD, exist_ok=True)
os.makedirs(ICO, exist_ok=True)

# ---------------------------------------------------------------- 离线音频
# 6 段不同调式/节奏的轻量合成旋律，8-bit 单声道 16s，保证离线仍可真实播放
SR = 16000
DUR = 16.0
SCALES = [
    [0, 2, 4, 7, 9, 12, 14, 16],       # 大调五声
    [0, 3, 5, 7, 10, 12, 15, 17],     # 小调五声
    [0, 2, 3, 7, 8, 12, 14, 15],      # 日式
    [0, 4, 7, 11, 12, 16, 19, 23],    # 大七和弦琶音
    [0, 2, 5, 7, 9, 12, 17, 19],      # 舒缓
    [0, 3, 7, 10, 12, 15, 19, 22],    # 蓝调
]
ROOT_HZ = [220.0, 196.0, 261.63, 174.61, 233.08, 146.83]
TEMPO = [0.44, 0.52, 0.38, 0.60, 0.48, 0.42]


def note(freq, t, dur, vol=0.5):
    # 主音 + 五度泛音，带 ADSR 包络，指数衰减
    env = min(1.0, t / 0.02) * math.exp(-2.6 * t / dur)
    return vol * env * (math.sin(2 * math.pi * freq * t)
                        + 0.28 * math.sin(2 * math.pi * freq * 2 * t)
                        + 0.12 * math.sin(2 * math.pi * freq * 3 * t))


def make_track(i):
    random.seed(1000 + i)
    scale, base, step = SCALES[i], ROOT_HZ[i], TEMPO[i]
    n = int(SR * DUR)
    buf = bytearray(n)
    # 先铺一层低音持续和弦垫
    pad = [base / 2, base / 2 * 2 ** (7 / 12), base / 2 * 2 ** (4 / 12)]
    for k in range(n):
        t = k / SR
        v = 0.055 * (math.sin(2 * math.pi * pad[int(t / 2) % 3] * t)
                     + 0.4 * math.sin(2 * math.pi * pad[int(t / 2) % 3] * 2 * t))
        buf[k] = max(0, min(255, int(128 + v * 100)))
    # 叠加旋律音符
    t0 = 0.0
    idx = 0
    while t0 < DUR - 0.6:
        deg = scale[(idx * 3 + i * 2) % len(scale)]
        freq = base * 2 ** (deg / 12)
        length = step * random.choice([1, 1, 1, 2])
        start = int(t0 * SR)
        end = min(n, int((t0 + length * 1.7) * SR))
        for k in range(start, end):
            tt = (k - start) / SR
            s = note(freq, tt, length * 1.7, 0.42)
            buf[k] = max(0, min(255, int(buf[k] + s * 95)))
        t0 += length
        idx += 1
    # 全局淡入淡出
    fade = int(SR * 0.35)
    for k in range(fade):
        f = k / fade
        buf[k] = int(128 + (buf[k] - 128) * f)
        buf[n - 1 - k] = int(128 + (buf[n - 1 - k] - 128) * f)

    path = os.path.join(AUD, "offline-%d.wav" % (i + 1))
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(1)
        w.setframerate(SR)
        w.writeframes(bytes(buf))
    return path


for i in range(6):
    p = make_track(i)
    print("audio:", os.path.basename(p), os.path.getsize(p), "bytes")

# ---------------------------------------------------------------- 图标
src = Image.open(os.path.join(os.path.dirname(ROOT), "..", "..", "..", "Desktop", "安雪music", "build", "icon.png")) \
    if False else None
# 直接绘制品牌图标，避免依赖外部素材
def brand_icon(size, maskable=False):
    S = size * 4  # 超采样抗锯齿
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if maskable:
        # 安全区：整幅纯色底，前景收缩到中间 66%
        d.rectangle([0, 0, S, S], fill=(232, 96, 76, 255))
        r = int(S * 0.34)
    else:
        d.rounded_rectangle([0, 0, S, S], radius=int(S * 0.22), fill=(232, 96, 76, 255))
        r = int(S * 0.5)
    # 顶部高光渐变（近似）
    for y in range(0, S, 4):
        a = int(38 * (1 - y / S))
        d.rectangle([0, y, S, y + 4], fill=(255, 255, 255, a))
    cx, cy = S / 2, S / 2
    # 白色音符：符头 + 符干 + 符尾
    head_r = r * 0.27
    d.ellipse([cx - r * 0.52 - head_r, cy + r * 0.16 - head_r * 0.78,
               cx - r * 0.52 + head_r, cy + r * 0.16 + head_r * 0.78], fill="white")
    stem_x = cx - r * 0.52 + head_r * 0.85
    d.rounded_rectangle([stem_x - r * 0.045, cy - r * 0.62, stem_x + r * 0.045, cy + r * 0.16],
                        radius=int(r * 0.04), fill="white")
    # 符尾旗帜
    d.polygon([(stem_x, cy - r * 0.62), (stem_x + r * 0.42, cy - r * 0.44),
               (stem_x + r * 0.34, cy - r * 0.24), (stem_x, cy - r * 0.36)], fill="white")
    # 第二个符头
    d.ellipse([cx + r * 0.02 - head_r, cy + r * 0.34 - head_r * 0.78,
               cx + r * 0.02 + head_r, cy + r * 0.34 + head_r * 0.78], fill="white")
    stem2 = cx + r * 0.02 + head_r * 0.85
    d.rounded_rectangle([stem2 - r * 0.045, cy - r * 0.44, stem2 + r * 0.045, cy + r * 0.34],
                        radius=int(r * 0.04), fill="white")
    # 连接横梁
    d.rounded_rectangle([stem_x - r * 0.045, cy - r * 0.62, stem2 + r * 0.045, cy - r * 0.54],
                        radius=int(r * 0.03), fill="white")
    return im.resize((size, size), Image.LANCZOS)


for sz in (48, 72, 96, 128, 144, 192, 256, 384, 512):
    brand_icon(sz).save(os.path.join(ICO, "icon-%d.png" % sz))
brand_icon(192, True).save(os.path.join(ICO, "maskable-192.png"))
brand_icon(512, True).save(os.path.join(ICO, "maskable-512.png"))
brand_icon(180).save(os.path.join(ICO, "apple-touch-icon.png"))
brand_icon(64).save(os.path.join(ICO, "favicon.png"))
brand_icon(512).save(os.path.join(ICO, "screenshot-icon.png"))
print("icons:", len(os.listdir(ICO)), "files")

# Android mipmap
for folder, sz in [("mipmap-mdpi", 48), ("mipmap-hdpi", 72), ("mipmap-xhdpi", 96),
                   ("mipmap-xxhdpi", 144), ("mipmap-xxxhdpi", 192)]:
    out = os.path.join(ANDROID, folder)
    os.makedirs(out, exist_ok=True)
    brand_icon(sz).save(os.path.join(out, "ic_launcher.png"))
    brand_icon(sz, True).save(os.path.join(out, "ic_launcher_round.png"))
print("android mipmaps done")
