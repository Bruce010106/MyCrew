import { memo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Avatar, HUB_SEED, MentionText, memberLine, toolLabel } from './bits'
import type { ChatMessage, Hub, Member, ToolCall } from './types'

const Md = memo(({ text }: { text: string }) => (
  <div className="md">
    <Markdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noreferrer" /> }}>
      {text}
    </Markdown>
  </div>
))

function Tool({ t, members, onOpenJob }: { t: ToolCall; members: Member[]; onOpenJob: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const { who, text } = toolLabel(t, members)
  const pending = t.result === undefined
  const jobId = t.result?.match(/\b([a-zA-Z][\w-]*-\d{3,4}-\d{4}-[0-9a-f]{4})\b/)?.[1]
  return (
    <div className={`tool ${t.isError ? 'err' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        {who ? <Avatar name={who.displayName} avatar={who.avatar} seed={who.role} size={18} /> : <span className="tool-dot" />}
        <span className="tool-text">{text}</span>
        {pending ? <span className="spinner" /> : t.isError ? <span className="tool-state err">失败</span> : null}
        {jobId && (
          <span
            className="tool-job"
            onClick={(e) => {
              e.stopPropagation()
              onOpenJob(jobId)
            }}
          >
            {jobId}
          </span>
        )}
        <span className="chev">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-sec">参数</div>
          <pre>{JSON.stringify(t.input, null, 2)}</pre>
          {t.result !== undefined && (
            <>
              <div className="tool-sec">结果</div>
              <pre>{t.result}</pre>
            </>
          )}
        </div>
      )}
    </div>
  )
}

type Segment = { kind: 'text'; text: string } | { kind: 'tools'; tools: ToolCall[] }

/** Interleaves text and tool calls in the order they happened. */
function segments(msg: ChatMessage): Segment[] {
  const out: Segment[] = []
  let pos = 0
  const pushText = (t: string) => t.trim() && out.push({ kind: 'text', text: t })
  for (const t of msg.tools ?? []) {
    const at = Math.min(t.offset ?? 0, msg.text.length)
    if (at > pos) {
      pushText(msg.text.slice(pos, at))
      pos = at
    }
    const last = out.at(-1)
    if (last?.kind === 'tools') last.tools.push(t)
    else out.push({ kind: 'tools', tools: [t] })
  }
  pushText(msg.text.slice(pos))
  return out
}

export function MessageView({
  msg,
  hub,
  members,
  onOpenJob,
}: {
  msg: ChatMessage
  hub: Hub
  members: Member[]
  onOpenJob: (id: string) => void
}) {
  if (msg.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">
          <MentionText text={msg.text} members={members} />
        </div>
      </div>
    )
  }
  const member = msg.role === 'member' ? members.find((m) => m.role === msg.member) : undefined
  const name = member?.displayName ?? (msg.role === 'member' ? msg.member! : hub.name)
  const meta = member ? memberLine(member) : `${msg.model ?? hub.model ?? '默认模型'} · ${hub.kindLabel}`
  const empty = !msg.text && !msg.tools?.length
  return (
    <div className="msg agent">
      <Avatar name={name} avatar={member?.avatar} seed={member?.role ?? HUB_SEED} size={30} />
      <div className="msg-main">
        <div className="msg-head">
          <span className="msg-name">{name}</span>
          <span className="msg-meta">{meta}</span>
          {msg.jobId && (
            <button className="link" onClick={() => onOpenJob(msg.jobId!)}>
              {msg.jobId}
            </button>
          )}
        </div>
        {segments(msg).map((seg, i) =>
          seg.kind === 'text' ? (
            <Md key={i} text={seg.text} />
          ) : (
            <div className="tools" key={i}>
              {seg.tools.map((t) => (
                <Tool key={t.id} t={t} members={members} onOpenJob={onOpenJob} />
              ))}
            </div>
          ),
        )}
        {msg.status === 'streaming' && empty && (
          <div className="thinking">
            <span className="spinner" /> 正在想…
          </div>
        )}
        {msg.status === 'streaming' && !empty && <span className="cursor" />}
        {msg.status === 'error' && <div className="msg-error">{msg.error ?? '出错了'}</div>}
      </div>
    </div>
  )
}
