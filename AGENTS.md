# TinkerBox 开发与发布

## Windows 版本必须在指定主机上完成

每次构建和验收 Windows 版本，都要从维护者工作区通过 SSH 登录同一台指定的 Windows x64 真机。安装版和便携版都要在该机原生构建、启动并处理真实文件。禁止用 macOS 交叉构建、GitHub 托管的 Windows runner、旧包改名或只检查解压目录来代替。连不上指定主机时，报告阻塞并暂停 Windows 发布。

仓库公开，指定的 `用户名@地址` 保存在维护者工作区的本地 Git 配置中。先读取已有值并验证 SSH 身份。新克隆缺少配置时，从维护者的受信工作区恢复原值，不要自行更换主机、关闭主机密钥校验或把登录信息写进 Git。

```bash
WIN_HOST="$(git config --local --get tinkerbox.windowsHost)" || exit 1
test -n "$WIN_HOST" || exit 1
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no "$WIN_HOST" \
  'whoami && ver && node -v && npm.cmd -v && nvidia-smi --query-gpu=name,driver_version --format=csv,noheader'
```

### 固定源码

1. 核对 GitHub 现有标签和 Release。新功能使用新版本，同步 `package.json` 和 `package-lock.json`。保留所有已发布标签和附件。
2. 在本地对待发布提交执行 `git rev-parse HEAD`、`git archive --format=zip -o "$STAGE/source.zip" HEAD` 和 `shasum -a 256 "$STAGE/source.zip"`。`STAGE` 是本次新建的临时目录。记录提交号和摘要。
3. 在指定主机的用户目录下新建本次独占的短路径。用 SCP 传入源码包，用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 比对后解压。也可直接在独立目录检出相同的提交并核对 HEAD。不要复制 macOS 的 `node_modules`、`out`、`dist` 或用户配置。源码变化后须重新构建和验收。

### 在 SSH 会话中原生构建

在远端源码根目录使用 PowerShell。每条原生命令都要检查退出码，任一步失败就停止。

```powershell
$ErrorActionPreference = 'Stop'
if (-not $env:SSH_CONNECTION -or (node -p "process.platform + '-' + process.arch") -ne 'win32-x64') {
    throw 'Expected the designated Windows x64 SSH session'
}
function Invoke-NpmChecked {
    & npm.cmd @args
    if ($LASTEXITCODE -ne 0) { throw "npm failed with exit code $LASTEXITCODE" }
}
Invoke-NpmChecked ci
Invoke-NpmChecked run prepare:ffmpeg
Invoke-NpmChecked run prepare:upscale
Invoke-NpmChecked run typecheck
$env:TEST_MODELSCOPE = '1'
Invoke-NpmChecked test
Invoke-NpmChecked run package:win
Get-FileHash -Algorithm SHA256 -Path .\dist\TinkerBox-*-x64.exe
```

先准备 FFmpeg、FFprobe 和 NCNN，再跑测试，避免真实媒体用例因工具缺失而跳过。外部下载不稳定时可以预置经过项目或上游 SHA-256 校验的官方缓存。Sharp、ONNX Runtime 和 Electron 必须匹配 Windows x64。核实测试报告，记录任何跳过项及原因。

### 验收两个最终 EXE

- 在独立测试目录和独立用户数据目录操作。先确认现有安装、进程、配置和快捷方式不会被覆盖。实际安装并启动 `TinkerBox-Setup-<版本>-x64.exe` 安装出的应用，再直接运行 `TinkerBox-Portable-<版本>-x64.exe`。分别核对应用显示的版本、架构和运行路径。
- 两个版本都要用**内置模型**批量导出至少两张图片和两段视频。覆盖中文或空格路径、透明 PNG、MP4、可变帧率、多音轨和帧间降噪。核对尺寸、透明度、逐帧时间戳、音轨和源文件完整性。用随包 FFprobe 检查并在应用内播放成片，确认画面可见、播放时间推进。
- 在安装版验证可选模型的在线检查、下载、切换、重启保留、修复、删除和回退。验证任务取消、4K 输出和 GPU 推理。分别记录推理后端与实际编码器。对本次改动的其他功能做回归检查。参考 [Windows 实机验收记录](docs/windows-verification.md)。
- 保留版本、提交号、机器环境、测试结果、样片和两份 EXE 的 SHA-256。仅卸载本次测试安装并清理本次创建的临时文件，保留验收通过的原始产物。失败时先修复并重新验收。

## 发布到 GitHub

1. macOS arm64 在 Mac 上从同一提交执行 `npm ci`、`npm run typecheck`、`npm test`、`npm run package:mac`，检查 DMG 和 ZIP 中的应用。用 SCP 取回实测的两份 Windows EXE，逐个比对远端摘要。
2. 核对发布差异，不提交凭证、私钥、连接地址、用户素材、下载模型、验证日志或构建输出。确认获得发布授权后，推送已验收的提交及对应的 `v<版本>` 标签。GitHub Actions 只验证源码，无权生成或替换 Windows 发布包。
3. 在干净目录只放本版本的 DMG、ZIP、安装版 EXE 和便携版 EXE。为这四个文件生成使用纯文件名的 `SHA256SUMS.txt`。用 `gh release create --draft --verify-tag` 建立草稿，写清功能、平台和签名情况。上传这五个文件，核对标签指向、文件名、大小和 SHA-256 后再发布。
4. 复查 GitHub 上的正式 Release、下载链接和摘要。向用户提供直接下载链接、实测结果和未覆盖的限制。
