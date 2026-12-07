import type { Member, ToolCall } from './types'

export function hue(seed: string): number {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)!) % 360
  return h
}

export function Avatar({ name, avatar, seed, size = 28 }: { name: string; avatar?: string; seed?: string; size?: number }) {
  const h = hue(seed ?? name)
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: avatar ? size * 0.55 : size * 0.45,
        background: `hsl(${h} 70% 92%)`,
        color: `hsl(${h} 45% 32%)`,
        borderColor: `hsl(${h} 50% 82%)`,
      }}
    >
      {avatar ?? [...name][0]}
    </span>
  )
}

export const HUB_SEED = 'hub-总指挥'

export function memberLine(m: Pick<Member, 'model' | 'kindLabel'>) {
  return `${m.model ?? '默认模型'} · ${m.kindLabel}`
}

/** Splits text into plain parts and @mentions of known members. */
export function withMentions(text: string, members: Member[]) {
  const names = members.flatMap((m) => [m.displayName, m.role]).filter(Boolean).sort((a, b) => b.length - a.length)
  if (!names.length) return [text]
  const re = new RegExp(`@(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g')
  const out: (string | { mention: string })[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index))
    out.push({ mention: m[0] })
    last = m.index! + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function MentionText({ text, members }: { text: string; members: Member[] }) {
  return (
    <>
      {withMentions(text, members).map((p, i) => (typeof p === 'string' ? p : <span key={i} className="mention">{p.mention}</span>))}
    </>
  )
}

const base = (p?: string) => (p ? p.split('/').filter(Boolean).at(-1) : '')

/** Human words for a tool call, so the chat reads like teamwork rather than a log. */
export function toolLabel(t: ToolCall, members: Member[]): { who?: Member; text: string } {
  const name = t.name.replace(/^mcp__crew__/, '')
  const input = t.input ?? {}
  const member = (role?: string, fallback?: string) => members.find((m) => m.role === (role ?? fallback))
  switch (name) {
    case 'crew_ask': {
      const who = member(input.role, 'advisor')
      return { who, text: `请 @${who?.displayName ?? input.role ?? 'advisor'} 看看` }
    }
    case 'crew_dual_plan': {
      const who = member(input.role, 'advisor')
      return { who, text: `请 @${who?.displayName ?? 'advisor'} 独立出一份方案` }
    }
    case 'crew_dispatch': {
      const who = member(input.role, 'worker')
      return { who, text: `派活给 @${who?.displayName ?? 'worker'}` }
    }
    case 'crew_resume':
      return { text: `给任务 ${input.job_id} 追加指令` }
    case 'crew_job':
      return { text: `查看任务 ${input.job_id}` }
    case 'crew_jobs':
      return { text: '查看任务列表' }
    case 'crew_team':
      return { text: '查看团队' }
    case 'crew_review':
      return { who: member('reviewer'), text: '送审' }
    case 'crew_cleanup':
      return { text: `清理任务 ${input.job_id} 的工作树` }
    case 'Read':
      return { text: `读取 ${base(input.file_path)}` }
    case 'Edit':
    case 'MultiEdit':
      return { text: `修改 ${base(input.file_path)}` }
    case 'Write':
      return { text: `写入 ${base(input.file_path)}` }
    case 'Bash':
      return { text: `运行 ${String(input.description ?? input.command ?? '').slice(0, 60)}` }
    case 'Grep':
      return { text: `搜索「${input.pattern ?? ''}」` }
    case 'Glob':
      return { text: `查找文件 ${input.pattern ?? ''}` }
    case 'Task':
    case 'Agent':
      return { text: `子任务：${input.description ?? ''}` }
    case 'ToolSearch':
      return { text: '加载工具' }
    case 'TodoWrite':
      return { text: '更新待办' }
    case 'WebFetch':
      return { text: `读取网页 ${input.url ?? ''}` }
    case 'WebSearch':
      return { text: `搜索网页「${input.query ?? ''}」` }
    default:
      return { text: name }
  }
}

export function timeAgo(iso?: string) {
  if (!iso) return ''
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  return `${Math.floor(s / 86400)} 天前`
}

export function duration(from?: string, to?: string) {
  if (!from) return ''
  const s = Math.max(0, ((to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime()) / 1000)
  if (s < 60) return `${Math.round(s)} 秒`
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`
}
