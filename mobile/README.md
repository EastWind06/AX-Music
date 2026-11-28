# AX Music 移动版（安雪-安卓）

由桌面版 **AX Music v2.0.2** 移植的手机安装版：**PWA 可安装应用 + 可编译出 APK 的 Android 工程**。

![评分](https://img.shields.io/badge/验收评分-100%2F100-brightgreen) ![协议](https://img.shields.io/badge/许可-Apache--2.0-green) ![平台](https://img.shields.io/badge/平台-Android%20%2F%20iOS%20%2F%20桌面-blue)

## 快速开始

```bash
# 1. 起本地服务（手机与电脑同一 WiFi 即可访问；Node.js 提供完整在线能力）
启动服务.bat          # 或：node server.js 8080

# 2. 手机 Chrome 打开提示的局域网地址 → 菜单「安装应用」
# 3. 想出 APK：用 Android Studio 打开 android/ → Build → Generate APKs
```

完整步骤见 [`安装说明.md`](安装说明.md)，Android 打包见 [`android/构建说明.md`](android/构建说明.md)。

## 在线能力（对标桌面版）

`server.js` 是与页面同源的 Node 本地后台，**复用桌面版的洛雪模块**，手机端因此具备与桌面版一致的在线体验：

| 能力 | 实现 |
|---|---|
| 多平台搜索 | 搜索页 6 个音源标签：**小蜗 / 小枸 / 小秋 / 小芸 / 小蜜 / 聚合大会**（与桌面版完全一致），结果洛雪同款 # / 歌名 / 艺术家 / 专辑 / 时长、带音质角标（`lx-renderer-search.js` + `search-api.js`） |
| 搜索联想词 | QQ smartbox + 网易 suggest（`lx-suggest.js`） |
| 歌词 | 按平台取词，含酷狗 KRC 解码、网易 yrc 转 LRC（`lx-enrich.js`） |
| 封面 | 无封面歌曲跨平台智能补全真封面 |
| 榜单 | 网易云官方热歌榜 / 新歌榜，发现页自动切换为真实榜单 |
| 播放链接 | 四级解析：LX 音源脚本 → 酷我直链 → 网易外链 → 跨平台同名匹配；VIP/失败自动回落离线音轨 |
| 音源脚本 | **设置页「导入音源」**直接选 `.js` 文件上传（与桌面版同款文件导入），也可放进 `server/sources/`；支持切换 / 删除 / 运行日志 / 播放链接测试（沙箱 `lx-sandbox.js`） |
| 日推 | 基于**真实在线榜单**（网易热歌榜 / 新歌榜）+ 推荐引擎，不再出现内置演示假歌 |

> 未运行 `server.js` 时应用自动进入**纯离线模式**（内置曲库 + 离线音轨，断网完整可用），探测到后台后自动切换在线能力，无需任何配置。

## 移植说明

桌面版是 Electron 应用，依赖主进程 IPC、Node `vm` 音源沙箱与 Windows 系统代理——这些在手机浏览器里都无法运行。因此本次移植采用：

- **复用**：`Player`（播放控制）、`Recommender`（用户画像 + 内容/协同打分 + ε-greedy + MMR）、`DemoLibrary`（曲库与标签）
- **重写**：`Store`（IPC → localStorage）、`MusicAPI`（Electron 音源 → 内置曲库 + 本地离线音轨 + 可选在线 API）、全部 UI 层（移动优先、三档自适应）
- **新增**：PWA（manifest / Service Worker / 全尺寸图标 / 离线兜底）、Android WebView 封装工程

| | 桌面版 | 移动版 |
|---|---|---|
| 导航 | 左侧栏 | 手机底部 TabBar / 平板限宽 / 桌面三栏 |
| 播放页 | 沉浸式页面 | 全屏播放页（上滑展开、左右滑切歌、封面取色、歌词可点） |
| 数据 | Electron IPC + 音源脚本 | 内置曲库 + 本地离线音轨 + 同源 Node 后台（server.js） |
| 安装 | NSIS / zip | PWA 安装到桌面，或编译 APK |

## 验收

`node tools/audit.mjs` 用 Edge Headless + CDP 在 4 种视口跑 50+ 项检查（布局溢出、触摸目标、交互、真实音频解码、SW 激活、断网重载、图标与截图、JS 异常）；检测到本地后台运行时还会自动追加**在线链路回归**（平台标签、真实联想词、真实多平台搜索、在线播放解析）。

**最终 100 / 100 通过（含在线 15/15，实测音源解析真实直链播放）**，迭代过程见 [`评分报告.md`](评分报告.md)。

## 声明

- 仅供学习交流，请勿用于商业用途
- 音乐版权归各权利人所有，请支持正版
- 不内置任何音源脚本或受版权保护的音乐文件；用户数据仅存本机

by 东风敬我桂花酒 · Apache-2.0
