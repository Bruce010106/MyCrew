import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'
import { duration } from './bits'
import type { ProjectEntry, SystemInfo } from './types'

const short = (root: string) => root.replace(/^\/Users\/[^/]+/, '~')

export function ProjectSwitcher({
  projects,
  current,
  onSelect,
  onAdd,
  onReload,
  onRemove,
}: {
  projects: ProjectEntry[]
  current?: ProjectEntry
  onSelect: (id: string) => void
  onAdd: () => void
  onReload: () => void
  onRemove: (p: ProjectEntry) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div className="proj-switch" ref={ref}>
      <button className="proj-current" onClick={() => setOpen(!open)} title={current?.root}>
        <span className="proj-icon">▣</span>
        <span className="proj-text">
          <span className="ellipsis proj-name">{current?.name ?? '选择项目'}</span>
          {current && <span className="ellipsis dim small">{short(current.root)}</span>}
        </span>
        <span className="chev">▾</span>
      </button>
      {open && (
        <div className="proj-menu">
          <div className="menu-label">项目</div>
          {projects.map((p) => (
            <button
              key={p.id}
              className={`proj-item ${p.id === current?.id ? 'on' : ''}`}
              onClick={() => {
                setOpen(false)
                onSelect(p.id)
              }}
            >
              <span className="proj-text">
                <span className="ellipsis">
                  {p.name}
                  {p.busy?.length ? <span className="busy-dot" title={p.busy.join('；')} /> : null}
                  {p.hasConfig === false && <span className="warn small"> 缺少 crew.yaml</span>}
                </span>
                <span className="ellipsis dim small">{short(p.root)}</span>
              </span>
            </button>
          ))}
          <div className="menu-sep" />
          <button
            className="menu-act"
            onClick={() => {
              setOpen(false)
              onAdd()
            }}
          >
            ＋ 添加项目…
          </button>
          {current && (
            <>
              <button
                className="menu-act"
                onClick={() => {
                  setOpen(false)
                  onReload()
                }}
              >
                ↻ 重新读取 crew.yaml
              </button>
              <button
                className="menu-act danger"
                onClick={() => {
                  setOpen(false)
                  onRemove(current)
                }}
              >
                从列表移除这个项目
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function AddProjectDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (p: ProjectEntry) => void }) {
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [needsInit, setNeedsInit] = useState<string>()

  const submit = async (init = false) => {
    setBusy(true)
    setError(undefined)
    try {
      const r = await api.post<{ project: ProjectEntry }>('/projects', { path, init })
      onAdded(r.project)
    } catch (e) {
      if (e instanceof ApiError && e.data.needsInit) setNeedsInit(e.data.root)
      else setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>添加项目</h3>
        <p className="dim small">填项目文件夹的绝对路径。文件夹里需要有 crew.yaml（团队配置）；没有的话可以用模板新建一份。</p>
        <input
          autoFocus
          value={path}
          placeholder="例如 ~/Work/Job/agent-crew"
          onChange={(e) => {
            setPath(e.target.value)
            setNeedsInit(undefined)
          }}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && path.trim() && submit()}
        />
        {needsInit && (
          <div className="notice">
            <div>
              <b>{needsInit}</b> 里还没有 crew.yaml。
            </div>
            <div className="small dim">新建后默认的团队是：Gemini 当顾问和文案、Codex 当执行者和审查者。之后可以直接改这个文件，再在项目菜单里「重新读取 crew.yaml」。</div>
          </div>
        )}
        {error && <div className="msg-error">{error}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          {needsInit ? (
            <button className="btn primary" disabled={busy} onClick={() => submit(true)}>
              用模板新建 crew.yaml 并添加
            </button>
          ) : (
            <button className="btn primary" disabled={busy || !path.trim()} onClick={() => submit()}>
              添加
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Version, unbuilt-changes hint, and rebuild + restart: the loop for crew developing itself. */
export function SystemBar({ phase, onRestart }: { phase?: string; onRestart: (build: boolean) => void }) {
  const [info, setInfo] = useState<SystemInfo>()
  const [, tick] = useState(0)
  useEffect(() => {
    const load = () => api.get<SystemInfo>('/system').then(setInfo).catch(() => {})
    load()
    const t = setInterval(() => {
      load()
      tick((n) => n + 1)
    }, 10_000)
    return () => clearInterval(t)
  }, [])
  if (!info) return null
  const label = phase === 'building' ? '正在构建…' : phase === 'restarting' ? '正在重启…' : undefined
  return (
    <div className="sysbar">
      <div className="sys-line">
        <span className="dim small">
          crew v{info.version} · 已运行 {duration(info.startedAt)}
        </span>
      </div>
      {info.sourceNewer && !label && <div className="sys-warn small">crew 自己的代码有改动还没构建</div>}
      {label ? (
        <div className="sys-line small">
          <span className="spinner" /> {label}
        </div>
      ) : info.supervised ? (
        <div className="sys-actions">
          <button className={`btn small ${info.sourceNewer ? 'primary' : ''}`} onClick={() => onRestart(true)} title={`在 ${info.packageRoot} 运行 npm run build，成功后重启网页服务`}>
            构建并重启
          </button>
          <button className="btn small" onClick={() => onRestart(false)}>
            仅重启
          </button>
        </div>
      ) : (
        <div className="dim small">用 crew ui 启动后可在这里重启</div>
      )}
    </div>
  )
}
