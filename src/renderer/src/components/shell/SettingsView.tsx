import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, FolderOpen, RefreshCw, XCircle } from 'lucide-react'
import type { ConflictPolicy, OutputLocationMode } from '@shared/core/task-types'
import type { ThemeMode } from '@shared/core/settings'
import type { DependencyId } from '@shared/core/tool-manifest'
import { useWorkbenchStore } from '@renderer/stores/workbench-store'

const SOURCE_LABELS: Record<string, string> = {
  override: '手动指定',
  bundled: '应用内置',
  'common-path': '本机常见目录',
  'env-path': '系统 PATH'
}

export function SettingsView() {
  const appInfo = useWorkbenchStore((s) => s.appInfo)
  const settings = useWorkbenchStore((s) => s.settings)
  const dependencies = useWorkbenchStore((s) => s.dependencies)
  const updateSettings = useWorkbenchStore((s) => s.updateSettings)
  const refreshDependencies = useWorkbenchStore((s) => s.refreshDependencies)
  const setDependencyOverride = useWorkbenchStore((s) => s.setDependencyOverride)

  const [checkingDeps, setCheckingDeps] = useState(false)
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({})
  const [expandedDepIds, setExpandedDepIds] = useState<Record<string, boolean>>({})
  const [savingDepId, setSavingDepId] = useState<string | null>(null)
  const [savedDepId, setSavedDepId] = useState<string | null>(null)
  const savedTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  useEffect(() => {
    return () => {
      for (const timer of Object.values(savedTimersRef.current)) {
        clearTimeout(timer)
      }
      savedTimersRef.current = {}
    }
  }, [])

  const handleRefreshDeps = async () => {
    setCheckingDeps(true)
    try {
      await refreshDependencies(true)
    } finally {
      setCheckingDeps(false)
    }
  }

  const handlePickDefaultDir = async () => {
    const dir = await window.workbench.openDirectoryDialog(
      '选择默认输出目录',
      settings.defaultOutputDir || undefined
    )
    if (dir) {
      await updateSettings({ defaultOutputDir: dir, defaultOutputMode: 'custom-dir' })
    }
  }

  const clearOverrideDraft = (id: DependencyId) => {
    setOverrideDrafts((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleSaveOverride = async (id: DependencyId, explicitVal?: string) => {
    const val = explicitVal ?? overrideDrafts[id] ?? settings.binaryOverrides[id] ?? ''
    setSavingDepId(id)
    try {
      await setDependencyOverride(id, val)
      clearOverrideDraft(id)
      if (savedTimersRef.current[id]) {
        clearTimeout(savedTimersRef.current[id])
      }
      setSavedDepId(id)
      savedTimersRef.current[id] = setTimeout(() => {
        delete savedTimersRef.current[id]
        setSavedDepId((cur) => (cur === id ? null : cur))
      }, 2200)
    } finally {
      setSavingDepId((cur) => (cur === id ? null : cur))
    }
  }

  const handlePickBinary = async (id: DependencyId) => {
    const picked = await window.workbench.openFilesDialog({
      title: `选择 ${id} 可执行文件`,
      multiple: false
    })
    if (picked[0]?.path) {
      setOverrideDrafts((prev) => ({ ...prev, [id]: picked[0].path }))
      await handleSaveOverride(id, picked[0].path)
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-3xl space-y-6">
        {/* Appearance & Performance */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">外观与性能</h2>
          <div className="mt-4 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">界面主题</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  支持跟随系统深浅色自动切换
                </p>
              </div>
              <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
                {(
                  [
                    ['system', '跟随系统'],
                    ['light', '浅色'],
                    ['dark', '深色']
                  ] as Array<[ThemeMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void updateSettings({ theme: mode })}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                      settings.theme === mode
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  批处理最大并发数
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  限制同时处理的任务数，防止大量图片把 CPU 占满
                </p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min={1}
                  max={8}
                  value={settings.maxConcurrency}
                  onChange={(e) =>
                    void updateSettings({ maxConcurrency: Number(e.target.value) })
                  }
                  className="w-28 accent-indigo-600"
                />
                <span className="w-6 text-right text-sm font-semibold text-indigo-600 dark:text-indigo-400">
                  {settings.maxConcurrency}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Default Output Strategy */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">默认输出策略</h2>
          <div className="mt-4 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">输出位置</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  各工具默认继承此设置，也可在工具页单独覆写
                </p>
              </div>
              <select
                value={settings.defaultOutputMode}
                onChange={(e) =>
                  void updateSettings({
                    defaultOutputMode: e.target.value as OutputLocationMode
                  })
                }
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="source-dir">源文件同目录</option>
                <option value="custom-dir">指定自定义目录</option>
              </select>
            </div>

            {settings.defaultOutputMode === 'custom-dir' && (
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={settings.defaultOutputDir || '尚未选择目录'}
                  className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                />
                <button
                  type="button"
                  onClick={() => void handlePickDefaultDir()}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>浏览</span>
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  同名文件冲突策略
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  默认自动编号，绝不意外覆盖原始文件
                </p>
              </div>
              <select
                value={settings.defaultConflictPolicy}
                onChange={(e) =>
                  void updateSettings({
                    defaultConflictPolicy: e.target.value as ConflictPolicy
                  })
                }
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="auto-rename">自动递增序号（推荐）</option>
                <option value="skip">跳过已存在文件</option>
                <option value="overwrite">覆盖同名文件</option>
              </select>
            </div>
            {settings.defaultConflictPolicy === 'overwrite' && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                注意：开启覆盖模式后，目标目录中的同名旧文件将被直接替换且不可恢复。
              </p>
            )}
          </div>
        </section>

        {/* Environment & External Binary Diagnostics */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                音视频引擎依赖探测（FFmpeg / FFprobe）
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                「图片处理」「PDF 转图片」与「音频无损解锁直出」均零外部依赖开箱即用；音频格式转码与采样率/码率调节由 FFmpeg 驱动（正式安装包已内置静态编译版并以独立子进程调用，也可在此手动覆写路径）。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleRefreshDeps()}
              disabled={checkingDeps}
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingDeps ? 'animate-spin' : ''}`} />
              <span>重新探测</span>
            </button>
          </div>

          <div className="mt-4 space-y-3">
            {dependencies.map((dep) => {
              const savedVal = settings.binaryOverrides[dep.id] ?? ''
              const draft = overrideDrafts[dep.id] ?? savedVal
              const showOverrideEditor =
                !dep.available || Boolean(savedVal.trim()) || Boolean(expandedDepIds[dep.id])
              return (
                <div
                  key={dep.id}
                  className="rounded-xl border border-slate-200/70 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {dep.available ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <XCircle className="h-4 w-4 text-slate-400" />
                      )}
                      <span className="font-mono text-sm font-semibold text-slate-800 dark:text-slate-200">
                        {dep.id}
                      </span>
                      {dep.source && (
                        <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                          {SOURCE_LABELS[dep.source] ?? dep.source}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-500">
                        {dep.available ? '已就绪' : '未检测到'}
                      </span>
                      {dep.available && !savedVal.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            if (showOverrideEditor) {
                              clearOverrideDraft(dep.id)
                            }
                            setExpandedDepIds((prev) => ({ ...prev, [dep.id]: !prev[dep.id] }))
                          }}
                          className="rounded-md px-2 py-0.5 text-[11px] font-medium text-indigo-600 transition hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/50"
                        >
                          {showOverrideEditor ? '收起' : '自定义路径'}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                    {dep.path ?? dep.error ?? '未配置'}
                  </p>
                  {dep.version && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">{dep.version}</p>
                  )}

                  {showOverrideEditor && (
                    <div className="mt-2.5 flex items-center gap-2">
                      <input
                        value={draft}
                        onChange={(e) =>
                          setOverrideDrafts((prev) => ({ ...prev, [dep.id]: e.target.value }))
                        }
                        placeholder={`留空则自动探测，或点击右侧浏览选择 ${dep.id}`}
                        className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-700 outline-none focus:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickBinary(dep.id)}
                        className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>浏览</span>
                      </button>
                      <button
                        type="button"
                        disabled={savingDepId === dep.id}
                        onClick={() => void handleSaveOverride(dep.id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white transition disabled:opacity-50 ${
                          savedDepId === dep.id
                            ? 'bg-emerald-600'
                            : 'bg-slate-800 hover:bg-indigo-600 dark:bg-slate-700 dark:hover:bg-indigo-600'
                        }`}
                      >
                        {savedDepId === dep.id ? '已保存 ✓' : '保存'}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        {/* Runtime info */}
        {appInfo && (
          <section className="rounded-2xl border border-slate-200/80 bg-white px-5 py-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>版本：v{appInfo.version}</span>
              <span>
                平台：{appInfo.platform} ({appInfo.arch})
              </span>
              <span>Electron：{appInfo.electronVersion}</span>
              <span>Node：{appInfo.nodeVersion}</span>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
