# TinkerBox 图片与视频超分

## 选择模型

把图片、视频或文件夹拖到首页，选择「图片超分」或「视频超分」。两个工具分别记住参数。点击「开始超分」即可处理整批，文件会以 `_2x`、`_3x` 或 `_4x` 后缀单独保存。默认遇到同名文件自动加序号。

不联网也能用 Real-ESRGAN Lite 处理图片、用 NanoVSR 644K 处理视频。其他模型可在侧栏「模型管理」中下载，或者直接复用本机已有模型。详见[模型管理及下载说明](model-center.md)。

| 素材和目标 | 建议起点 | 选择依据 |
| --- | --- | --- |
| 照片，优先保留原有纹理 | HFA2k 或本机 High Fidelity，2× | 建议先比较局部皮毛、织物或发丝。实拍照片也可试 Nomos8kSC、Real-ESRGAN x4plus |
| 图标、线条、插画 | UltraMix Balanced 或 Digital Art | 建议切换实际像素检查细线、文字与边缘光晕 |
| 日常实拍视频 | NanoVSR 644K，2× | 默认多帧模型，结合相邻画面恢复细节 |
| 低清视频，优先细节和稳定性 | NanoVSR 5.4M | 本机平移样片上精度最好。希望节省时间可用 1.7M |
| 动漫、平涂动画 | AnimeVideo v3 | 为动漫视频设计的轻量逐帧模型 |
| 快速试片或单帧降噪 | Upscayl Lite | 比 Standard 轻量，逐帧处理时需留意闪烁 |

在视频时间线上选一个位置，点击「预览当前帧」，可以先查看小段素材的试算结果，再决定是否处理整批。试算使用相邻帧、选定模型及导出编码参数，取靠近选定位置的一帧作比较。短片上下文和编码器参考帧与完整成片可能稍有差异。预览临时文件不写入导出目录。内置播放器无法解码原片时，可以预览首帧或直接处理。

## 调研与取舍

截至 2026 年 12 月 26 日，建议按任务和素材选模型。不同项目使用的退化方式、测试集、推理设备和画质指标各异，不能把各自报告的分数合成一个通用排行榜。

- [NTIRE 2026 图片 4× 超分竞赛](https://ntire-sr.github.io/2026/)将还原精度和感知质量分别排名，SamsungAICamera 在两项证书名单中均列首位。赛事基于 DIV2K 的双三次降采样测试，和手机压缩视频的场景有差异。[官方方案库](https://github.com/zhengchen1999/NTIRE2026_ImageSR_x4)也说明部分方案未公开。本项目没有集成该冠军方案。
- [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)提供通用及动漫分支。构建时使用[官方便携版](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0)，本地执行 [NCNN/Vulkan 推理](https://github.com/xinntao/Real-ESRGAN-ncnn-vulkan)。支持从 [Upscayl](https://github.com/upscayl/upscayl) 发现现有模型。已核对本机 Standard、Digital Art 的权重和参数与官方 x4plus、x4plus-anime 分别相同，界面合并重复项。
- [NanoVSR](https://github.com/filippawlicki/nanovsr)采用双向特征传播。引入[作者发布的 644K、1.7M 和 5.4M 权重](https://github.com/filippawlicki/nanovsr/releases/tag/v1.0)，按 7 帧输入、中心 3 帧输出的方式执行，复用前后各 2 帧上下文。边界按首尾帧补足，补帧不写入成片。空间分块保留上下文，只写中心区域。支持 Apple Silicon 上的 Core ML 和通用 ONNX Runtime。
- [HFA2k](https://huggingface.co/Phips/4xHFA2k) 和 [Nomos8kSC](https://huggingface.co/Phips/4xNomos8kSC) 来自 Philip Hofmann，分别面向动画和实拍。独立下载采用作者提供的 NCNN FP16 权重。本机 Upscayl High Fidelity 同样源于 HFA2k，二者的权重文件存在少量字节差异。
- [Video2X](https://github.com/k4yt3x/video2x)提供了面向整段视频的流水线参考。本项目使用 FFmpeg 解码、推理和编码的独立进程，记录逐帧时间戳，必要时通过 [fsync](https://ffmpeg.org/ffmpeg-filters.html#fsync) 还原可变帧率。NanoVSR 走内存管道。NCNN 命令行按小批次落盘和删除临时无损帧，避免把整部视频拆到磁盘。
- [SeedVR2](https://github.com/ByteDance-Seed/SeedVR) 和 [FlashVSR](https://github.com/OpenImagingLab/FlashVSR) 是值得关注的生成式视频修复方案。前者的官方推理示例面向高显存设备，后者的性能数据基于 A100。这些项目未纳入本次离线安装包，未在本机与 NanoVSR 做同条件对比。

## 实测与复现范围

### 模型管理版复测

Apple M5、16 GB。向右下平移的 24 帧测试片段取自 [SciPy 浣熊照片](https://docs.scipy.org/doc/scipy/reference/generated/scipy.datasets.face.html)，左上角从 (64, 80) 开始，每帧移动 (3, 2) 像素，裁出 768 × 512，再用 Sharp 的 cubic 核缩至 192 × 128。三款视频模型分别恢复至 4×。耗时是五次独立启动推理进程的中位数，包含模型载入和管道读写，不含视频解码、编码。帧间误差在对齐原始位移后测量，四周各去掉 20 像素。

| 模型 | 亮度 PSNR，越高越好 | 帧间误差，越低越好 | 24 帧耗时 |
| --- | ---: | ---: | ---: |
| NanoVSR 644K | 27.42 dB | 2.82 | 0.32 秒 |
| NanoVSR 1.7M | 28.16 dB | 2.24 | 0.50 秒 |
| NanoVSR 5.4M | 28.80 dB | 1.90 | 1.22 秒 |

同样用 cubic 核把原照片缩至 256 × 192、把白底应用图标缩至 128 × 128，使用独立 NCNN 引擎放大到原尺寸，关闭 TTA。下表按同一批输入比较。PSNR 衡量还原误差，主观锐度和偏好可能不同。

| 模型 | 照片 PSNR | 图标 PSNR |
| --- | ---: | ---: |
| Real-ESRGAN Lite | 24.65 dB | 29.33 dB |
| Nomos8kSC | 24.36 dB | 28.96 dB |
| HFA2k | 25.32 dB | 26.96 dB |
| Real-ESRGAN x4plus | 23.60 dB | 29.24 dB |
| Real-ESRGAN x4plus Anime | 23.36 dB | 26.76 dB |
| AnimeVideo v3 | 25.00 dB | 30.84 dB |
| 本机 High Fidelity | 25.32 dB | 26.96 dB |

### 初版与本机 Upscayl 的对照

以下为初版测试记录，使用的缩放、裁切和图标预处理与复测不同。只在各自表内比较数值。

测试机为 Apple M5、16 GB 统一内存。原始素材为 [SciPy 的浣熊照片](https://docs.scipy.org/doc/scipy/reference/generated/scipy.datasets.face.html) 和 TinkerBox 图标。将原图缩小到宽高各四分之一，再用候选模型恢复。视频从原图连续裁取 24 个 768 × 512 的窗口，每帧平移 3 × 2 像素，缩至 192 × 128 后按 4× 超分。测量使用编码前的 RGB 帧，亮度为 0.299R + 0.587G + 0.114B。PSNR 越高越接近已知参考，帧间误差为按已知位移对齐、去掉边缘后的平均绝对亮度差，越低越稳定。过度平滑也会降低帧间误差，需要同时看细节。

| 方法 | 照片 PSNR（dB） | 图标 PSNR（dB） | 视频 PSNR（dB） | 帧间误差（0–255） |
| --- | ---: | ---: | ---: | ---: |
| 双三次插值参照 | 25.19 | 30.80 | 24.64 | 3.41 |
| High Fidelity | **25.36** | 32.69 | 24.78 | 5.54 |
| UltraMix Balanced | 23.86 | **38.31** | 23.40 | 10.88 |
| Upscayl Standard | 23.54 | 33.05 | 23.11 | 10.26 |
| Upscayl Lite | 24.48 | 30.92 | 24.11 | 6.02 |
| Digital Art | 23.33 | 28.83 | 23.02 | 5.84 |
| UltraSharp | 23.26 | 34.76 | 22.90 | 11.92 |
| Remacri | 22.22 | 35.98 | 21.93 | 14.04 |
| AnimeVideo v3 | 25.11 | 36.12 | 24.58 | 3.49 |
| NanoVSR 644K，Core ML | — | — | 27.91 | 2.85 |
| NanoVSR 1.7M，Core ML | — | — | **28.63** | **2.24** |

这是小样本测试。人脸、字幕、复杂运动、场景切换和严重压缩都可能改变结果。生成的细节可能与真实内容有差异。

通过打包应用从首页同时提交两个约 10 秒的文件，使用 NanoVSR 1.7M、2×、均衡质量，计时包含文件探测、解码、超分、编码、封装和校验。

| 输入 | 成片 | 总耗时 |
| --- | --- | ---: |
| 640 × 360 MP4，240 帧，单 AAC 音轨 | 1280 × 720 MP4，240 帧，单 AAC 音轨 | 49.5 秒 |
| 320 × 180 MKV，可变帧率，289 帧，AAC 和 PCM | 640 × 360 MP4，289 帧，两条 AAC 音轨 | 15.0 秒 |

两段共 529 帧，按 FFprobe 逐帧对比显示时间戳均一致。第一段 AAC 裸流摘要相同。第二段容器标称时长由 10.023 秒变为 10.010 秒，视频帧没有丢失。音频编码填充和封装可能带来毫秒级的时长差异。实际速度依赖设备、分辨率、编码器和模型。

## 支持范围

- 图片输入支持 JPG、PNG、WebP、TIFF 和 AVIF 静态图。校正 EXIF 方向，独立处理透明通道，导出 PNG、WebP 或白底 JPG。推理使用 8 位 RGB，原图拍摄元数据不会复制。模型原生倍率高于目标倍率时，先推理再缩至目标尺寸。
- 视频输入支持 MP4、MOV、M4V、MKV、WebM、AVI、FLV、WMV、MTS、M2TS、TS、MPG、MPEG、3GP 容器，实际解码由本机 FFmpeg 决定。只处理首条非封面视频流，输出边长不超过 8192 且像素数不超过 8192 × 4320。导出 SDR BT.709 MP4。HDR10 和 HLG 输入进行色调映射，需要带 zscale 和 tonemap 的 FFmpeg。
- 默认保留音频。AAC、MP3、ALAC 尝试直接复制，其他音轨转 AAC。可关闭「保留音轨」生成静音视频。字幕、额外视频流和附件不导出。来源时间戳异常、流损坏或输出校验失败时，任务会明确报错。
- 导出优先使用 libx264。Windows 随包 FFmpeg 没有 libx264，宽高均为偶数时会按目标分辨率试编码一帧，依次尝试 NVENC、OpenH264 和 Media Foundation。缺少可用的 H.264 编码器或该构建不支持目标尺寸时，保留 MPEG-4 Part 2 兼容路径。这种 MP4 可能只能在系统播放器中显示画面。
- 「轻度帧间降噪」按 FFmpeg 的滤镜列表选择实现。支持 hqdn3d 时沿用原处理方式，Windows 随包版本使用 5 帧窗口的 atadenoise。两者都不可用时会提示关闭降噪或更换 FFmpeg。
- 两个入口共享一个 GPU 处理位，每个文件单独排队，支持逐个或整批取消。正常失败、取消和退出时清理工作目录。重名策略默认自动编号，也能选择跳过或覆盖已有成品。
- NCNN 引擎需要可用的 Vulkan 设备。若 Upscayl 安装位置特殊，可在「设置与环境」指定 `upscayl-bin`，或在「更多设置」中添加包含可信同名 `.bin`、`.param` 文件的目录。自定义模型需兼容 NCNN Real-ESRGAN 接口，名称建议包含 `2x`、`3x` 或 `4x`。未标注倍率时按 4× 处理。这里不直接加载 PyTorch 或任意 ONNX 模型。

## 开发者说明

```bash
npm ci
npm run prepare:ffmpeg
npm run prepare:upscale
npm run typecheck
npm test
npm run build
```

安装包构建命令已包含两项准备步骤。官方 Real-ESRGAN 压缩包与解压后的运行文件都有固定 SHA-256 校验。如已下载与目标平台相符的官方压缩包，可执行 `npm run prepare:upscale -- --archive=/path/to/realesrgan.zip`。macOS 14 及以上的 Apple Silicon 构建可通过 Xcode 编译 Core ML 加速模块，也可用 `npm run prepare:coreml` 单独执行。无法使用 Core ML 时自动回退到 ONNX Runtime，先尝试 GPU 后尝试 CPU。用户运行时无需安装 Python。

NanoVSR 644K 的基础模型已放在 `resources/upscale` 和 `resources/coreml`，许可文件在 `resources/upscale`。如需重建，准备[上游代码](https://github.com/filippawlicki/nanovsr/tree/feab9d259977ace3be4fca659394c3043bcc34c5)与对应官方检查点，使用 Python 3.12、PyTorch 2.16.0、ONNX 1.24.0。可选的 Core ML 转换使用 coremltools 9.0，转换器提示该 PyTorch 版本超出其已测范围。脚本会验证原始权重摘要，并将中心帧输出与完整参考推理对比。Core ML 与通用模型之间存在浮点精度及边缘填充差异。

```bash
python scripts/export-nanovsr.py /path/to/nanovsr /path/to/checkpoints --only 644k --output /tmp/rebuilt-models --coreml
```

已在 Apple Silicon Mac 和 Windows 11 x64 真机上运行打包版。Windows 的原生构建流程、测试覆盖和实测结果见 [Windows 验证记录](windows-verification.md)。
