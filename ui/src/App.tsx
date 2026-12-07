import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'
import { Avatar, timeAgo } from './bits'
import { Composer } from './Composer'
import { MessageView } from './Messages'
import { AddProjectDialog, ProjectSwitcher, SystemBar } from './Projects'
import { JobDrawer, SidePanel, type SettingsTarget } from './SidePanel'
import { ModelDialog } from './ModelDialog'
import type { AppState, Chat, ChatSummary, JobSummary, Member, PermissionMode, ProjectEntry, SystemInfo } from './types'

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  acceptEdits: '自动接受编辑',
  auto: '自动判断',
  bypassPermissions: '跳过权限确认',
}
const PERMISSION_HINT: Record<PermissionMode, string> = {
  acceptEdits: '可以读文件、改项目里的文件、调用团队；运行命令等需要确认的操作会被拒绝',
  auto: '由 Claude Code 的自动模式逐个判断是否放行',
  bypassPermissions: '所有操作都不再确认，包括运行任意命令。只在你信任的项目里用',
}

/** Location hash: #/<projectId>/<chatId> */
function readHash(): { pid?: string; cid?: string } {
  const [pid, cid] = location.hash.replace(/^#\/?/, '').split('/')
  return { pid: pid || undefined, cid: cid || undefined }
}

export function App() {
  const [projects, setProjects] = useState<ProjectEntry[]>()
  const [pid, setPid] = useState<string | undefined>(() => readHash().pid)
  const [state, setState] = useState<AppState>()
  const [loadError, setLoadError] = useState<string>()
  const [chats, setChats] = useState<ChatSummary[]>([])
  const [jobs, setJobs] = useState<JobSummary[]>([])
  const [chatId, setChatId] = useState<string | undefined>(() => readHash().cid)
  const [chat, setChat] = useState<Chat>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string>()
  const [jobOpen, setJobOpen] = useState<string>()
  const [insert, setInsert] = useState<{ text: string; n: number }>()
  const [connected, setConnected] = useState(true)
  const [adding, setAdding] = useState(false)
  const [phase, setPhase] = useState<string>()
  const [settingsFor, setSettingsFor] = useState<SettingsTarget>()
  const pidRef = useRef(pid)
  pidRef.current = pid
  const chatIdRef = useRef(chatId)
  chatIdRef.current = chatId
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const p = (path: string) => `/p/${pidRef.current}${path}`

  // Project list, then pick one: from the URL, the folder crew ui started in, or the first.
  useEffect(() => {
    api
      .get<{ projects: ProjectEntry[]; defaultId?: string }>('/projects')
      .then((r) => {
        setProjects(r.projects)
        setPid((cur) => (cur && r.projects.some((x) => x.id === cur) ? cur : (r.defaultId ?? r.projects[0]?.id)))
      })
      .catch((e) => setLoadError(e.message))
  }, [])

  const loadState = useCallback(() => {
    if (!pidRef.current) return
    const want = pidRef.current
    api
      .get<AppState>(p('/state'))
      .then((s) => {
        if (pidRef.current !== want) return
        setState(s)
        setChats(s.chats)
        setJobs(s.jobs)
        setLoadError(undefined)
      })
      .catch((e) => setLoadError(e.message))
  }, [])

  useEffect(() => {
    setState(undefined)
    setChats([])
    setJobs([])
    setJobOpen(undefined)
    if (pid) loadState()
  }, [pid, loadState])

  const loadChat = (id: string) =>
    api
      .get<{ chat: Chat; running: boolean }>(p(`/chats/${id}`))
      .then((r) => {
        if (chatIdRef.current !== id) return
        setChat(r.chat)
        setRunning(r.running)
      })
      .catch(() => setChatId(undefined))

  // Live updates: chat changes, streamed text, job progress, project list, restarts.
  useEffect(() => {
    let es: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    const open = () => {
      es = new EventSource('/api/events')
      es.onopen = () => {
        setConnected(true)
        if (chatIdRef.current && pidRef.current) loadChat(chatIdRef.current)
      }
      es.onerror = () => {
        setConnected(false)
        es?.close()
        retry = setTimeout(open, 1500)
      }
      es.onmessage = (ev) => {
        const e = JSON.parse(ev.data)
        if (e.type === 'projects') return setProjects(e.projects)
        if (e.type === 'system') return setPhase(e.phase === 'build_failed' ? undefined : e.phase)
        if (e.project !== pidRef.current) return
        if (e.type === 'chats') setChats(e.chats)
        else if (e.type === 'jobs') setJobs(e.jobs)
        else if (e.type === 'reloaded') loadState()
        else if (e.type === 'chat' && e.chat.id === chatIdRef.current) {
          setChat(e.chat)
          setRunning(e.running)
        } else if (e.type === 'delta' && e.chatId === chatIdRef.current) {
          setChat((c) => c && { ...c, messages: c.messages.map((m) => (m.id === e.msgId ? { ...m, text: m.text + e.text } : m)) })
        }
      }
    }
    open()
    return () => {
      es?.close()
      clearTimeout(retry)
    }
  }, [])

  useEffect(() => {
    setChat(undefined)
    setRunning(false)
    setError(undefined)
    stick.current = true
    if (pid) history.replaceState(null, '', `#/${pid}${chatId ? `/${chatId}` : ''}`)
    if (chatId && pid) loadChat(chatId)
  }, [chatId, pid])

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat])

  const selectProject = (id: string) => {
    if (id === pid) return
    setChatId(undefined)
    setPid(id)
  }

  const send = async (text: string) => {
    setError(undefined)
    try {
      let id = chatId
      if (!id) {
        const c = await api.post<Chat>(p('/chats'))
        id = c.id
        chatIdRef.current = id
        setChatId(id)
      }
      stick.current = true
      setRunning(true)
      await api.post(p(`/chats/${id}/messages`), { text })
    } catch (e) {
      setRunning(false)
      setError((e as Error).message)
    }
  }

  const stop = () => chatId && api.post(p(`/chats/${chatId}/stop`)).catch((e) => setError(e.message))

  const setPermission = async (perm: PermissionMode) => {
    if (!chatId) return
    if (perm === 'bypassPermissions' && !confirm(`${PERMISSION_LABEL[perm]}：${PERMISSION_HINT[perm]}。确定吗？`)) return
    try {
      setChat(await api.patch<Chat>(p(`/chats/${chatId}`), { permission: perm }))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const removeChat = async (id: string) => {
    if (!confirm('删除这个对话？（只删除网页里的记录，不影响代码和任务）')) return
    try {
      await api.del(p(`/chats/${id}`))
      if (id === chatId) setChatId(undefined)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const reloadConfig = async () => {
    try {
      const s = await api.post<AppState>(`/projects/${pid}/reload`)
      setState(s)
      setChats(s.chats)
      setJobs(s.jobs)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const removeProject = async (proj: ProjectEntry) => {
    if (!confirm(`从列表移除「${proj.name}」？（不会删除任何文件，之后可以再添加）`)) return
    try {
      await api.del(`/projects/${proj.id}`)
      const rest = (projects ?? []).filter((x) => x.id !== proj.id)
      setProjects(rest)
      setChatId(undefined)
      setPid(rest[0]?.id)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const restart = async (build: boolean) => {
    setError(undefined)
    const before = await api.get<SystemInfo>('/system').catch(() => undefined)
    const go = async (force: boolean) => {
      setPhase(build ? 'building' : 'restarting')
      await api.post('/system/restart', { build, force })
    }
    try {
      await go(false)
    } catch (e) {
      setPhase(undefined)
      if (e instanceof ApiError && e.status === 409) {
        if (!confirm(`${e.message}。仍然重启吗？`)) return
        try {
          await go(true)
        } catch (e2) {
          setPhase(undefined)
          return setError((e2 as Error).message)
        }
      } else return setError((e as Error).message)
    }
    setPhase('restarting')
    // Wait for the new process, then reload so the page picks up the new build too.
    const t0 = Date.now()
    const poll = async () => {
      const info = await api.get<SystemInfo>('/system').catch(() => undefined)
      if (info && info.pid !== before?.pid) return location.reload()
      if (Date.now() - t0 > 60_000) {
        setPhase(undefined)
        return setError('等了一分钟还没重启好，看看运行 crew ui 的终端里有没有报错')
      }
      setTimeout(poll, 700)
    }
    setTimeout(poll, 700)
  }

  const mention = (m: Member) => setInsert((x) => ({ text: `@${m.displayName} `, n: (x?.n ?? 0) + 1 }))

  const current = projects?.find((x) => x.id === pid)
  const permission = chat?.permission ?? 'acceptEdits'
  const messages = chat?.messages ?? []

  const nav = (
    <nav className="nav">
      <div className="brand">
        <span className="logo">◆</span> crew
      </div>
      <ProjectSwitcher
        projects={projects ?? []}
        current={current}
        onSelect={selectProject}
        onAdd={() => setAdding(true)}
        onReload={reloadConfig}
        onRemove={removeProject}
      />
      <button className="nav-new" disabled={!state} onClick={() => setChatId(undefined)}>
        ＋ 新对话
      </button>
      <div className="nav-label">对话</div>
      <div className="nav-list">
        {state && chats.length === 0 && <div className="dim small pad">还没有对话</div>}
        {chats.map((c) => (
          <div key={c.id} className={`nav-item ${c.id === chatId ? 'on' : ''}`} onClick={() => setChatId(c.id)}>
            {c.running && <span className="spinner" />}
            <span className="ellipsis">{c.title}</span>
            <span className="nav-time">{timeAgo(c.updatedAt)}</span>
            <button
              className="nav-del"
              title="删除"
              onClick={(e) => {
                e.stopPropagation()
                removeChat(c.id)
              }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <SystemBar phase={phase} onRestart={restart} />
    </nav>
  )

  let main: React.ReactNode
  if (projects && projects.length === 0) {
    main = (
      <main className="main">
        <div className="empty">
          <h1>先添加一个项目</h1>
          <p className="dim">每个项目是一个文件夹，里面的 crew.yaml 定义了团队。</p>
          <button className="btn primary" onClick={() => setAdding(true)}>
            ＋ 添加项目
          </button>
        </div>
      </main>
    )
  } else if (!state) {
    main = (
      <main className="main">
        <div className="fatal">
          {loadError ? (
            <>
              <h2>打不开这个项目</h2>
              <p className="dim">{loadError}</p>
              <button className="btn" onClick={loadState}>
                重试
              </button>
            </>
          ) : (
            <span className="dim">加载中…</span>
          )}
        </div>
      </main>
    )
  } else {
    main = (
      <main className="main">
        <header className="topbar">
          <div className="ellipsis title">{chat?.title ?? '新对话'}</div>
          {!connected && <span className="offline">连接已断开，正在重连…</span>}
        </header>

        <div
          className="scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          {messages.length === 0 ? (
            <div className="empty">
              <Avatar name={state.hub.name} seed="hub-总指挥" size={52} />
              <h1>在「{state.project.name}」里做点什么？</h1>
              <p className="dim">你在和总指挥说话。需要谁参与，就 @ 谁：</p>
              <div className="chips">
                {state.members.map((m) => (
                  <button key={m.role} className="chip" onClick={() => mention(m)}>
                    <Avatar name={m.displayName} avatar={m.avatar} seed={m.role} size={20} />
                    {m.displayName}
                    <span className="dim">{m.description ?? m.kindLabel}</span>
                  </button>
                ))}
              </div>
              <p className="dim small">只 @ 一位只读成员并且放在开头时，消息会直接发给它，不经过总指挥。</p>
            </div>
          ) : (
            <div className="thread">
              {messages.map((m) => (
                <MessageView key={m.id} msg={m} hub={state.hub} members={state.members} onOpenJob={setJobOpen} />
              ))}
            </div>
          )}
        </div>

        {error && (
          <div className="banner-error" onClick={() => setError(undefined)}>
            {error}
          </div>
        )}

        <Composer
          members={state.members}
          disabled={running}
          running={running}
          onSend={send}
          onStop={stop}
          insert={insert}
          footer={
            <>
              <span className="dim">
                总指挥 · {state.hub.model ?? '默认模型'} · {state.hub.kindLabel}
              </span>
              <label className={`perm ${permission}`} title={PERMISSION_HINT[permission]}>
                <select value={permission} disabled={!chatId || running} onChange={(e) => setPermission(e.target.value as PermissionMode)}>
                  {(Object.keys(PERMISSION_LABEL) as PermissionMode[]).map((x) => (
                    <option key={x} value={x}>
                      {PERMISSION_LABEL[x]}
                    </option>
                  ))}
                </select>
              </label>
            </>
          }
        />
      </main>
    )
  }

  return (
    <div className="app">
      {nav}
      {main}
      {state ? (
        <SidePanel root={state.root} hub={state.hub} members={state.members} jobs={jobs} onMention={mention} onOpenJob={setJobOpen} onSettings={setSettingsFor} />
      ) : (
        <aside className="side" />
      )}
      {jobOpen && state && <JobDrawer id={jobOpen} pid={pid!} members={state.members} onClose={() => setJobOpen(undefined)} />}
      {settingsFor && pid && (
        <ModelDialog
          pid={pid}
          member={settingsFor}
          onClose={() => setSettingsFor(undefined)}
          onSaved={(s) => {
            setState(s)
            setSettingsFor(undefined)
          }}
        />
      )}
      {adding && (
        <AddProjectDialog
          onClose={() => setAdding(false)}
          onAdded={(proj) => {
            setAdding(false)
            setProjects((list) => (list?.some((x) => x.id === proj.id) ? list : [...(list ?? []), proj]))
            selectProject(proj.id)
          }}
        />
      )}
    </div>
  )
}
