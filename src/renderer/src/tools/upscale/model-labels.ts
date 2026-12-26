export const models: Record<string, [string, string]> = {
  'nanovsr-644k': ['NanoVSR 644K', '结合前后帧恢复细节，适合低分辨率实拍视频。'],
  'nanovsr-1.7m': ['NanoVSR 1.7M', '结合前后帧恢复纹理。细节优先，长片耗时较多。'],
  'nanovsr-5.4m': ['NanoVSR 5.4M', '用相邻帧恢复复杂纹理，处理较慢，建议先预览短片。'],
  'nomos8ksc-4x': ['Nomos8kSC', '适合实拍照片，修复轻微模糊和 JPEG 压缩痕迹。'],
  'hfa2k-4x': ['HFA2k', '适合动漫和插画，突出线条与纹理细节。'],
  'upscayl-standard-4x': ['Upscayl Standard · 通用', 'Real-ESRGAN x4plus，适合日常照片与实拍画面。'],
  'upscayl-lite-4x': ['Real-ESRGAN Lite', '适合快速试片和批量处理。'],
  'high-fidelity-4x': ['High Fidelity · 高保真', '适合优先保留原有纹理的照片。'],
  'digital-art-4x': ['Digital Art · 插画', 'Real-ESRGAN 动漫版，适合平涂插画和清晰线条。'],
  'ultrasharp-4x': ['UltraSharp · 锐利', '强调边缘与细节，可能同时放大噪点。'],
  'ultramix-balanced-4x': ['UltraMix · 均衡', '适合同时包含文字、图形和实拍的画面。'],
  'remacri-4x': ['Remacri · 细节', '适合风景、材质和细节丰富的画面。'],
  'realesrgan-x4plus': ['Real-ESRGAN x4plus', '适合日常照片与实拍画面，细节丰富，推理较慢。'],
  'realesrgan-x4plus-anime': ['Real-ESRGAN x4plus Anime', '适合平涂插画、动漫和清晰线条。'],
  'realesr-animevideov3': ['AnimeVideo v3', '适合动画和长片，支持原生 2×、3× 和 4×。']
}
