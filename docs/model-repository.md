---
license: other
tags:
- super-resolution
- image-super-resolution
- video-super-resolution
- onnx
- ncnn
- coreml
---

# TinkerBox 超分模型

本仓库提供 TinkerBox 的可选推理模型。图片和视频均在用户设备上处理，无需将素材上传到 ModelScope。安装包中的 Real-ESRGAN Lite 和 NanoVSR 644K 可离线使用。

| 模型 | 适用素材 | 格式 |
| --- | --- | --- |
| Nomos8kSC | 实拍照片、轻微模糊和 JPEG 压缩 | NCNN |
| HFA2k | 动漫画面、插画和线条 | NCNN |
| Real-ESRGAN x4plus | 照片、实拍画面 | NCNN |
| Real-ESRGAN x4plus anime | 插画、线稿与动画 | NCNN |
| Real-ESRGAN AnimeVideo v3 | 动画视频，原生 2×、3× 和 4× | NCNN |
| NanoVSR 1.7M | 需要参考相邻帧的实拍视频 | ONNX、Core ML |
| NanoVSR 5.4M | 可接受更长处理时间的视频 | ONNX、Core ML |

## 使用

在 TinkerBox 的「模型管理」中选择图片或视频，按需下载并设为当前模型。现有用户可点击「检查更新」。已安装的权重可保留在本机离线使用。NCNN 模型逐帧处理，NanoVSR 结合相邻帧推理。建议使用预览比较具体素材的效果。

版本和文件校验值见 `catalog.json`。应用使用内置公钥验证清单签名，并在安装前校验下载文件的字节数与 SHA-256。每个版本的文件保存在 `models/<模型名>/<版本>/`。本仓库仅提供模型数据，不含推理程序。

## 来源与许可

- Philip Hofmann 的 [4xNomos8kSC](https://github.com/Phhofm/models/tree/main/4xNomos8kSC) 和 [4xHFA2k](https://github.com/Phhofm/models/tree/main/4xHFA2k) 采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。TinkerBox 保留了原始 FP16 权重，仅调整文件名和输入张量名称。详见[署名与改动说明](LICENSES/Hofmann-LICENSE.txt)。
- [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0) 的 NCNN 文件取自作者发布的便携版，保留原始权重及参数文件。请参阅 [BSD 3-Clause 许可](LICENSES/Real-ESRGAN-LICENSE.txt) 和 [NCNN 相关许可](LICENSES/Real-ESRGAN-ncnn-LICENSE.txt)。
- [NanoVSR](https://github.com/filippawlicki/nanovsr/releases/tag/v1.0) 的权重由 Filip Pawlicki、Marcel Kańduła、Marcin Pucek 和 Kamil Dobies 发布。TinkerBox 将其转换为七帧输入、三帧输出的 ONNX 和 Core ML 推理模型。请参阅 [MIT 许可](LICENSES/NanoVSR-LICENSE.txt)。

模型版权归各原作者所有，本仓库由 TinkerBox 维护。
