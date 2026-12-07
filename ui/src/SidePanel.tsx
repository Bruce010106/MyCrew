import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from './api'
import { Avatar, HUB_SEED, duration, memberLine, timeAgo } from './bits'
import type { Hub, JobDetail, JobSummary, Member } from './types'

export type SettingsTarget = { key: string; name: string; avatar?: string; seed: string; kindLabel: string }

const KIND: Record<JobSummary['kind'], string> = { ask: '提问', dual_plan: '独立方案', dispatch: '派活', review: '审查' }
const STATUS: Record<JobSummary['status'], string> = { queued: '排队', running: '进行中', done: '完成', failed: '失败' }

export function SidePanel({
  root,
  hub,
  members,
  jobs,
  onMention,
  onOpenJob,
  onSettings,
}: {
  root: string
  hub: Hub
  members: Member[]
  jobs: JobSummary[]
  onMention: (m: Member) => void
  onOpenJob: (id: string) => void
  onSettings: (m: SettingsTarget) => void
}) {
  const [, tick] = useState(0)
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued')
  useEffect(() => {
    if (!active.length) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [active.length])
  const byRole = (role: string) => members.find((m) => m.role === role)

  return (
    <aside className="side">
      <section>
        <h3>项目</h3>
        <div className="env-row" title={root}>
          <span className="env-ico">▣</span>
          <span className="ellipsis">{root.split('/').filter(Boolean).at(-1)}</span>
          <span className="dim ellipsis">{root.replace(/^\/Users\/[^/]+/, '~')}</span>
        </div>
      </section>

      <section>
        <h3>团队</h3>
        <div className="member-row hub-row">
          <Avatar name={hub.name} seed={HUB_SEED} size={26} />
          <div className="member-info">
            <div className="member-name">{hub.name}</div>
            <div className="dim small">{`${hub.model ?? '默认模型'}${hub.effort ? ` · ${hub.effort}` : ''} · ${hub.kindLabel}`}</div>
          </div>
          <button className="gear" title="设置模型" onClick={() => onSettings({ key: '__hub', name: hub.name, seed: HUB_SEED, kindLabel: hub.kindLabel })}>
            ⚙
          </button>
        </div>
        {members.map((m) => {
          const busy = active.some((j) => j.role === m.role)
          return (
            <div key={m.role} className="member-row clickable" onClick={() => onMention(m)} title={`点名 @${m.displayName}`}>
              <Avatar name={m.displayName} avatar={m.avatar} seed={m.role} size={26} />
              <div className="member-info">
                <div className="member-name">
                  {m.displayName}
                  {busy && <span className="busy-dot" title="正在干活" />}
                </div>
                <div className="dim small">{memberLine(m)}{m.effort ? ` · ${m.effort}` : ''}</div>
              </div>
              <span className={`tag ${m.access}`}>{m.access === 'worktree' ? '可改代码' : '只读'}</span>
              <button
                className="gear"
                title="设置模型"
                onClick={(e) => {
                  e.stopPropagation()
                  onSettings({ key: m.role, name: m.displayName, avatar: m.avatar, seed: m.role, kindLabel: m.kindLabel })
                }}
              >
                ⚙
              </button>
            </div>
          )
        })}
      </section>

      <section className="jobs">
        <h3>
          任务 {active.length > 0 && <span className="count">{active.length} 进行中</span>}
        </h3>
        {jobs.length === 0 && <div className="dim small">还没有任务。点名成员后，他们接的活会出现在这里。</div>}
        {jobs.slice(0, 30).map((j) => {
          const m = byRole(j.role)
          return (
            <button key={j.id} className={`job-row ${j.status}`} onClick={() => onOpenJob(j.id)}>
              <Avatar name={m?.displayName ?? j.role} avatar={m?.avatar} seed={j.role} size={22} />
              <div className="job-info">
                <div className="job-title">
                  <span>{m?.displayName ?? j.role}</span>
                  <span className="dim">· {KIND[j.kind]}</span>
                </div>
                <div className="dim small">
                  {j.status === 'running' ? `已运行 ${duration(j.startedAt)}` : j.status === 'queued' ? '排队中' : `${timeAgo(j.finishedAt ?? j.createdAt)}${j.startedAt && j.finishedAt ? ` · 用时 ${duration(j.startedAt, j.finishedAt)}` : ''}`}
                </div>
              </div>
              <span className={`status ${j.status}`}>{j.status === 'running' ? <span className="spinner" /> : STATUS[j.status]}</span>
            </button>
          )
        })}
      </section>
    </aside>
  )
}

export function JobDrawer({ id, pid, members, onClose }: { id: string; pid: string; members: Member[]; onClose: () => void }) {
  const [detail, setDetail] = useState<JobDetail>()
  const [error, setError] = useState<string>()
  const [tab, setTab] = useState<'result' | 'diff' | 'prompt'>('result')

  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .get<JobDetail>(`/p/${pid}/jobs/${id}`)
        .then((d) => {
          if (!alive) return
          setDetail(d)
          if (d.job.status === 'running' || d.job.status === 'queued') timer = setTimeout(load, 2000)
        })
        .catch((e) => alive && setError(e.message))
    let timer: ReturnType<typeof setTimeout> | undefined
    load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id, pid])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const job = detail?.job
  const m = job && members.find((x) => x.role === job.role)
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          {job && <Avatar name={m?.displayName ?? job.role} avatar={m?.avatar} seed={job.role} size={30} />}
          <div className="drawer-title">
            <div>
              {m?.displayName ?? job?.role ?? ''} {job && <span className="dim">· {KIND[job.kind]}</span>}
            </div>
            <div className="dim small mono">{id}</div>
          </div>
          {job && <span className={`status ${job.status}`}>{STATUS[job.status]}</span>}
          <button className="icon-btn" onClick={onClose} title="关闭（Esc）">
            ✕
          </button>
        </div>
        {error && <div className="msg-error">{error}</div>}
        {job && (
          <>
            <div className="drawer-meta small">
              {m && <span>{memberLine(m)}</span>}
              {job.branch && <span className="mono">分支 {job.branch}</span>}
              {job.parentId && <span className="mono">追加自 {job.parentId}</span>}
              {job.startedAt && <span>用时 {duration(job.startedAt, job.finishedAt)}</span>}
            </div>
            <div className="tabs">
              <button className={tab === 'result' ? 'on' : ''} onClick={() => setTab('result')}>
                回复
              </button>
              {job.kind === 'dispatch' && (
                <button className={tab === 'diff' ? 'on' : ''} onClick={() => setTab('diff')}>
                  改动
                </button>
              )}
              <button className={tab === 'prompt' ? 'on' : ''} onClick={() => setTab('prompt')}>
                交给它的提示词
              </button>
            </div>
            <div className="drawer-body">
              {tab === 'result' &&
                (job.status === 'failed' ? (
                  <pre className="msg-error">{job.error}</pre>
                ) : job.result ? (
                  <div className="md">
                    <Markdown remarkPlugins={[remarkGfm]}>{job.result}</Markdown>
                  </div>
                ) : (
                  <div className="thinking">
                    <span className="spinner" /> 还在进行…
                  </div>
                ))}
              {tab === 'diff' && (
                <>
                  {job.diffStat && <pre className="diffstat">{job.diffStat}</pre>}
                  {detail?.diff ? <DiffView diff={detail.diff} /> : <div className="dim">{job.status === 'done' ? '没有改动或工作树已清理' : '完成后显示'}</div>}
                </>
              )}
              {tab === 'prompt' && <pre className="prompt">{job.prompt}</pre>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="diff">
      {diff.split('\n').map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? 'd-file' : l.startsWith('+') ? 'd-add' : l.startsWith('-') ? 'd-del' : l.startsWith('@@') ? 'd-hunk' : ''
          }
        >
          {l || ' '}
        </div>
      ))}
    </pre>
  )
}
