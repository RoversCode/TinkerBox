# 超分模型管理

## 从哪里下载

在侧栏打开「模型管理」，或从「图片超分」「视频超分」点击「管理与下载模型」。切换页面时，已导入的文件和处理队列都会保留。选择「图片模型」或「视频模型」，下载所需模型后点击「使用此模型」。从管理页打开对应工具即可继续原来的批次。

模型托管在 [ChengHee/TinkerBox-Upscale-Models](https://modelscope.cn/models/ChengHee/TinkerBox-Upscale-Models)，支持匿名下载。模型管理只在用户主动检查更新、下载、更新或修复时向 ModelScope 请求清单和权重。应用不需要 ModelScope 账号、Python 或访问令牌，不向模型仓库上传图片、视频、任务内容或本地路径。

### 随安装包提供

| 模型 | 用途 |
| --- | --- |
| Real-ESRGAN Lite | 图片默认模型，亦可逐帧处理视频。采用 RealESRGAN General x4 v3 的 NCNN 权重 |
| NanoVSR 644K | 视频默认模型，多帧推理。Windows 使用 ONNX，支持的 Apple Silicon 设备优先使用 Core ML |

基础模型可以离线使用，不在模型管理中删除。安装包还包含本地推理程序、媒体编解码工具、版本清单、公钥和许可文件。安装包中不含可选模型权重。

### 按需下载

| 模型 | 适合的素材 | Windows x64 | macOS 14+ Apple Silicon |
| --- | --- | ---: | ---: |
| Nomos8kSC | 实拍照片，轻度失焦或 JPEG 压缩 | 31.98 MiB | 31.98 MiB |
| HFA2k | 动漫插画、纹理细节 | 31.98 MiB | 31.98 MiB |
| Real-ESRGAN x4plus | 日常照片和实拍视频 | 31.99 MiB | 31.99 MiB |
| Real-ESRGAN x4plus Anime | 平涂、漫画、清晰边缘 | 8.56 MiB | 8.56 MiB |
| AnimeVideo v3 | 逐帧处理动画，原生 2×、3×、4× | 3.58 MiB | 3.58 MiB |
| NanoVSR 1.7M | 多帧视频，兼顾细节与速度 | 6.64 MiB | 10.21 MiB |
| NanoVSR 5.4M | 多帧视频，优先细节与时序稳定性 | 20.95 MiB | 31.79 MiB |

表内为模型数据大小，不计清单和文件系统开销。macOS 14 及以上的 Apple Silicon 设备会一并下载 Core ML 数据与 ONNX 权重，其他设备只下载 ONNX 权重。NanoVSR 仅用于视频。其余模型可以处理图片或逐帧处理视频。建议先查看[选型、对照实测和使用限制](super-resolution.md)。

## 存放位置和日常维护

点击「打开模型目录」查看当前配置的真实位置。下载内容保存在 Electron 的用户数据目录，更新或替换应用时不需要复制权重。常规安装默认使用以下路径。

| 平台 | 下载目录 |
| --- | --- |
| macOS | `~/Library/Application Support/tinkerbox/models/upscale/` |
| Windows | `%APPDATA%\tinkerbox\models\upscale\` |

- 已安装的 Upscayl 和「更多设置」中选择的自定义 NCNN 模型目录均为只读来源。对于 Upscayl Standard 和 Digital Art，可直接使用本机版，或下载独立副本以便日后移除 Upscayl。
- 「检查更新」只刷新签名清单。出现新版本后，点击对应模型的「更新」。离线时仍然可以使用已有模型。图片和视频各自保存模型选择。
- 下载中可随时取消。应用在临时目录中逐个校验文件大小和 SHA-256，完全通过后再替换，失败时保留可用旧版。文件缺失或校验失败时可「修复」。如果任务已在使用该模型或正在排队，更新和删除需要等该批任务结束再执行。
- 点击垃圾桶并确认可删除本机下载的副本。使用该副本的工具会切回各自的基础模型，保留其他处理参数。已导出的图片和视频不受影响。不要把个人文件放进模型子目录，检测到额外文件时应用会停止删除或替换。

## 维护者发布流程

当前仓库快照为 [v1.1.0](https://modelscope.cn/models/ChengHee/TinkerBox-Upscale-Models/resolve/v1.1.0/catalog.json)。单个模型使用独立版本号，首次发布均为 `1.0.0`。运行时从 `master/catalog.json` 检查更新，断网时使用客户端内置或最近通过验证的缓存清单。每个模型目录包含当时的签名安装记录。旧记录不会因为新增其他模型而失效。

### 准备模型数据

1. 在 `src/main/tools/upscale/model-files.json` 中维护模型 ID、独立版本和允许的相对路径。新权重使用更高的三段数字版本号，保留原版本路径，防止旧客户端失去下载能力。
2. 每个模型按清单的文件名准备在同一输入目录中。不要把它放进 `resources/bin` 或 `resources/upscale`。不变的文件可以复用已发布版本。构建客户端只需要基础模型。
3. 复核权重许可、署名和来源。公开说明来自 `docs/model-repository.md`，许可文件来自 `resources/upscale/*LICENSE.txt`。添加全新模型时还应维护界面名称、适用范围与推理兼容性。仅新增远程文件不会让旧应用运行未适配的模型。

现有数据的来源如下。

- Real-ESRGAN 来自[官方 NCNN 发布包](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0)。维护者可通过 `node scripts/prepare-upscale.mjs --model-output=dist/model-assets` 将经校验的可选权重提取到 `dist/model-assets/models`。
- NanoVSR 来自[官方 v1.0 检查点](https://github.com/filippawlicki/nanovsr/releases/tag/v1.0)。使用 `scripts/export-nanovsr.py` 和 `--only 1.7m` 或 `--only 5.4m` 生成 ONNX 及 Core ML 源文件。将 ONNX 复制到模型输入目录，在 Mac 上执行 `xcrun coremlcompiler compile 模型.mlpackage 模型输入目录`。发布编译后的模型数据，原生加载模块始终由客户端提供。
- [Philip Hofmann 的原始 NCNN 权重](https://github.com/Phhofm/models/tree/43a9792f0b7fda901216fbcceb925af9885eafbd) 来自 `4xHFA2k` 和 `4xNomos8kSC` 下的 `*_fp16.bin` 及 `*_fp16.param`。保留原始二进制文件，将参数文件中输入层的输出和第一层卷积的输入从 `input` 改为 `data`。许可与变更见 [Hofmann-LICENSE.txt](../resources/upscale/Hofmann-LICENSE.txt)。

### 生成与核验

```bash
node scripts/prepare-model-release.mjs \
  --source dist/model-assets/models \
  --output dist/model-assets/release-next \
  --key "$HOME/.config/tinkerbox-publisher/upscale-ed25519.pem"
```

生成脚本只在本机工作。输出目录必须是新目录，只会出现模型数据、README、许可和 Ed25519 签名清单。脚本会与内置清单核对签名密钥、已有模型和版本，拒绝在同一版本号下替换权重。若线上版本更新，可用 `--baseline 旧版清单路径` 指定已核验的最新清单。签名私钥单独保存在发布机器上，权限为 0600，请在安全位置备份。不要把私钥或 ModelScope 凭证放入应用、源码库、公开目录或构建产物。更新已有客户端的清单必须使用其信任的发布密钥。

- 检查清单签名公钥与 `src/main/tools/upscale/model-catalog.json` 相同，确认未修改同版本文件的摘要。新版本的文件位于 `models/<模型 ID>/<模型版本>/<相对路径>`。
- 用获授权的维护账号把审核后的输出文件提交到指定 ModelScope 仓库。保留原版本，先发布权重再更新清单，或在同一个提交中完成。不要同步删除远端的历史版本。对已核验的仓库快照创建独立标签。
- 将已验证的签名清单同步到 `src/main/tools/upscale/model-catalog.json`，供后续安装包首次离线启动使用。应用仅访问固定仓库，不从远程清单加载脚本、原生模块或任意网址。

### 验证

```bash
npm run typecheck
npm test
npm run build
# 下述两项需要已准备的媒体工具和本地推理引擎
TEST_MODEL_DIR="$PWD/dist/model-assets/models" TEST_COREML=1 npm test
TEST_MODELSCOPE=1 npm test -- tests/upscale-media.test.ts -t "installs the signed packs"
```

常规测试不会访问模型托管服务。最后一项会以匿名客户端请求线上清单和每个适用的模型，使用临时素材执行真实超分和预览，结束时清理测试目录。Windows 离线构建时可以用 `node scripts/prepare-ffmpeg.mjs --platform=win32 --arch=x64 --archive=官方压缩包路径` 预置已固定校验值的 FFmpeg 和 FFprobe。
