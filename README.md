# TinkerBox

面向个人日常高频需求的跨平台桌面工具台（**macOS + Windows**）。文件处理在本机完成。基础功能可离线使用，可选超分模型在用户主动下载或检查更新时连接 ModelScope。

从 [GitHub Releases](https://github.com/RoversCode/TinkerBox/releases/latest) 下载最新版。Windows x64 可选 Setup 安装版或 Portable 便携版，Apple Silicon Mac 可选 DMG 或 ZIP。每个版本附有 `SHA256SUMS.txt`，可用于核对下载的文件。

## 已内置工具

1. **图片处理 (`image-process`)**
   - 批量格式转换：WebP / JPG (MozJPEG) / PNG（可选智能调色板量化压缩）/ AVIF / 保持原格式仅压缩
   - 尺寸上限缩放、处理前后体积对比与并排预览、默认剥离拍摄 EXIF 隐私并保留 Display P3 广色域 ICC
   - 交互式可视化裁切画布：自由/常用比例（1:1 / 4:3 / 16:9 / 9:16 / 3:2 / 2:3）、精确像素输入、旋转 90°、水平/垂直翻转、一步完成裁切+转格式+压缩
2. **PDF 转图片 (`pdf-to-image`)**
   - 100% 离线渲染（内置 `pdfjs-dist` Adobe CMap / 标准字体 / WASM 解码器，无需安装 Poppler）
   - 首页缩略图与总页数解析、支持输入打开密码解锁受保护 PDF
   - 支持自定义页码范围（如 `1-3, 5, 8-12`）、72 / 150 / 300 或自定义 DPI（并写入真实图像 DPI 元数据）、PNG / JPG / WebP 输出、自动建同名子文件夹
3. **音频解锁与转码 (`audio-process`)**
   - 主进程纯 TypeScript 离线流式解密（零外部依赖无损直出）：支持网易云（`.ncm` / `.uc` / `.uc!`）、QQ / Moo 音乐（`.qmc0/.qmc2/.qmc3/.qmcflac/.qmcogg/.tkm/.tm*/.bkc*` 及内嵌 EKey 的 `.mflac/.mgg/.mmp4`）、酷我（`.kwm`）、酷狗（`.kgm/.kgma/.vpr` v3）、虾米（`.xm`）、喜马拉雅（`.x2m/.x3m`）；对新版外置密钥文件精准识别并支持手动导入 JSON/CSV 外部 EKey 映射表
   - 通用音频编解码器（FFmpeg 驱动）：支持任意音频及加密音乐一步转码为 MP3 / FLAC / M4A(AAC) / WAV / Opus / OGG / ALAC / AIFF，自由选择采样率（8k–192k，含编码器安全钳制）、码率（CBR / VBR）、位深（16/24/32f）、声道、EBU R128 响度归一化、标签命名规则与同步复制 `.lrc` 歌词，内置原曲/产物同进度 A/B 对比试听条

4. **图片超分 (`image-upscale`)**
   - 批量导入照片和透明素材，选择 2×、3× 或 4×，保存 PNG、JPG 或 WebP。支持拖动分隔线对比细节、查看实际像素和多方向推理（TTA）。
5. **视频超分 (`video-upscale`)**
   - 直接拖入多段视频或文件夹，每个输入独立导出为 MP4。可选 NanoVSR 多帧推理、AnimeVideo v3 或本机 Upscayl 模型。支持当前帧试算、音轨保留、帧间降噪、进度和取消。
   - 安装包内置 Real-ESRGAN Lite 和 NanoVSR 644K。自动发现本机 Upscayl，也可在「更多设置」中选择自定义 NCNN 模型目录。[模型选型、实测与使用限制](docs/super-resolution.md)

## 核心工作台能力

- **模型管理**。通过侧栏或超分工具内的「管理与下载模型」访问。可从 [ModelScope](https://modelscope.cn/models/ChengHee/TinkerBox-Upscale-Models) 匿名下载、更新、修复或删除模型，图片和视频分别记住选择。[模型存放位置与发布流程](docs/model-center.md)
- **首页智能拖放分流**：支持图片、视频、PDF、音频与文件夹。一个文件能由多个工具处理时，可自行选择入口。
- **`Cmd/Ctrl + K` 快速搜索**：键盘直达所有工具与页面
- **后台持久化任务队列**：有界并发调度、进度节流、随时取消、原子临时文件落盘（失败/取消自动清理 `.part.*.tmp`，绝不污染目录）、支持一键在 Finder / 资源管理器定位结果
- **设置与外部依赖探测**：参数自动记忆、深浅色主题切换、四级二进制探测链（兼容 macOS GUI 进程找不到 Homebrew 路径的问题，为未来扩展本地命令行工具做好准备）

## 开发与双端构建

### 环境要求
- Node.js 22+（使用 `npm`）

### 常用命令
```bash
# 安装依赖（自动复制 pdfjs 离线静态资源并就绪 Electron 二进制）
npm install

# 开发时准备本地媒体工具和模型（正式打包命令已包含这两步）
npm run prepare:ffmpeg
npm run prepare:upscale

# 本地开发启动
npm run dev

# 类型检查与测试
npm run typecheck
npm test

# 打包当前平台桌面应用
npm run package:mac      # macOS arm64 (.dmg / .zip)
npm run package:win      # Windows x64 (NSIS 安装包 + 免安装便携版)
```

> **Windows 发布**。每个正式版本都通过 SSH 在指定 Windows x64 真机上安装依赖、原生打包，并分别运行安装版和便携版进行验收。GitHub Actions 只验证源码。详见 [构建和发布流程](AGENTS.md) 与 [Windows 实机验收记录](docs/windows-verification.md)。

## 如何快速新增一个工具

1. 在 `src/shared/tools/<your-tool>/manifest.ts` 定义 `ToolManifest` 与 Zod 参数 Schema，并在 `src/shared/tools/index.ts` 注册（自动接入侧边栏、`Cmd/Ctrl+K` 搜索与首页智能拖放）。
2. 纯前端轻量工具：仅在 `src/renderer/src/tools/<your-tool>/` 编写 React 组件并在 `src/renderer/src/tools/registry.ts` 注册即可（0 行主进程代码）。
3. 本地文件/重计算工具：在 `src/main/tools/<your-tool>/` 实现 `BackendToolHandler` 并在 `src/main/tools/registry.ts` 注册，自动获得并发队列、进度、取消、原子落盘与文件白名单保护。
