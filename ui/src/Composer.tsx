import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Avatar, MentionText, memberLine } from './bits'
import type { Member } from './types'

interface Props {
  members: Member[]
  disabled: boolean
  running: boolean
  onSend: (text: string) => void
  onStop: () => void
  insert?: { text: string; n: number }
  footer: React.ReactNode
}

/** The @query right before the caret, if the user is typing a mention. */
function mentionQuery(text: string, caret: number): { start: number; query: string } | undefined {
  const m = /(^|[\s(（，。,.])@([^\s@]*)$/.exec(text.slice(0, caret))
  if (!m) return undefined
  return { start: caret - m[2]!.length - 1, query: m[2]! }
}

export function Composer({ members, disabled, running, onSend, onStop, insert, footer }: Props) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | undefined>()
  const area = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const composing = useRef(false)

  const q = mentionQuery(text, caret)
  const options = useMemo(() => {
    if (!q || dismissed === q.start) return []
    const s = q.query.toLowerCase()
    return members.filter(
      (m) => !s || m.displayName.toLowerCase().includes(s) || m.role.toLowerCase().includes(s) || m.kindLabel.toLowerCase().includes(s),
    )
  }, [q?.start, q?.query, members, dismissed])

  useEffect(() => setActive(0), [q?.query])

  // Members clicked elsewhere on the page are inserted at the caret.
  useLayoutEffect(() => {
    if (!insert) return
    const el = area.current!
    const at = el.selectionStart ?? text.length
    const pad = at > 0 && !/\s$/.test(text.slice(0, at)) ? ' ' : ''
    const next = text.slice(0, at) + pad + insert.text + text.slice(at)
    setText(next)
    const pos = at + pad.length + insert.text.length
    // Focus now, so keys typed right after the click land in the box; place the caret once React has rendered.
    el.focus()
    requestAnimationFrame(() => {
      el.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }, [insert?.n])

  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`
    if (mirror.current) mirror.current.style.height = el.style.height
  }, [text])

  const pick = (m: Member) => {
    if (!q) return
    const before = text.slice(0, q.start)
    const after = text.slice(caret)
    const ins = `@${m.displayName} `
    const next = before + ins + after.replace(/^\s+/, '')
    setText(next)
    const pos = before.length + ins.length
    requestAnimationFrame(() => {
      area.current!.focus()
      area.current!.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  const submit = () => {
    const t = text.trim()
    if (!t || disabled) return
    onSend(t)
    setText('')
    setCaret(0)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || e.nativeEvent.isComposing) return
    if (options.length) {
      if (e.key === 'ArrowDown') return e.preventDefault(), setActive((a) => (a + 1) % options.length)
      if (e.key === 'ArrowUp') return e.preventDefault(), setActive((a) => (a - 1 + options.length) % options.length)
      if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), pick(options[active]!)
      if (e.key === 'Escape') return e.preventDefault(), setDismissed(q!.start)
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  const sync = () => {
    const el = area.current!
    setCaret(el.selectionStart ?? 0)
    if (mirror.current) mirror.current.scrollTop = el.scrollTop
  }

  return (
    <div className="composer-wrap">
      {options.length > 0 && (
        <div className="mention-menu" role="listbox">
          {options.map((m, i) => (
            <button
              key={m.role}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(m)
              }}
            >
              <Avatar name={m.displayName} avatar={m.avatar} seed={m.role} size={24} />
              <span className="mm-name">{m.displayName}</span>
              <span className="mm-meta">{memberLine(m)}</span>
              {m.description && <span className="mm-desc">{m.description}</span>}
              <span className={`tag ${m.access}`}>{m.access === 'worktree' ? '可改代码' : '只读'}</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer">
        <div className="input-stack">
          <div className="mirror" ref={mirror} aria-hidden>
            <MentionText text={text} members={members} />
            {'​'}
          </div>
          <textarea
            ref={area}
            value={text}
            rows={1}
            placeholder="和总指挥说话，输入 @ 点名团队成员"
            onChange={(e) => {
              setText(e.target.value)
              setCaret(e.target.selectionStart ?? 0)
              setDismissed(undefined)
            }}
            onKeyDown={onKey}
            onKeyUp={sync}
            onClick={sync}
            onScroll={sync}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={(e) => {
              composing.current = false
              setCaret(e.currentTarget.selectionStart ?? 0)
            }}
          />
        </div>
        {running ? (
          <button className="send stop" title="停止" onClick={onStop}>
            <span className="stop-square" />
          </button>
        ) : (
          <button className="send" title="发送（Enter）" disabled={disabled || !text.trim()} onClick={submit}>
            ↑
          </button>
        )}
      </div>
      <div className="composer-footer">{footer}</div>
    </div>
  )
}
