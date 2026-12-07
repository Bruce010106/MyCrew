export interface Member {
  role: string
  displayName: string
  access: 'readonly' | 'worktree'
  kind: string
  model?: string
}

export const KIND_LABEL: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  gemini: 'Gemini CLI',
  openai: 'OpenAI 兼容',
  mock: '演示',
}

/** Members @mentioned in the text, by display name or role name, in order of first appearance. */
export function findMentions(text: string, members: Member[]): Member[] {
  const hits: { m: Member; at: number }[] = []
  for (const m of members) {
    const at = Math.min(
      ...[m.displayName, m.role].map((n) => {
        const i = text.indexOf(`@${n}`)
        return i < 0 ? Infinity : i
      }),
    )
    if (at !== Infinity) hits.push({ m, at })
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.m)
}

/**
 * A message that opens with a single read-only member's @ and mentions no one else goes straight to
 * that member: no hub turn, faster and cheaper. Returns the question without the leading mention.
 */
export function directQuestion(text: string, mentions: Member[]): { member: Member; question: string } | undefined {
  if (mentions.length !== 1) return undefined
  const m = mentions[0]!
  if (m.access !== 'readonly') return undefined
  const t = text.trimStart()
  for (const n of [m.displayName, m.role]) {
    if (t.startsWith(`@${n}`)) {
      const question = t.slice(n.length + 1).trim()
      return question ? { member: m, question } : undefined
    }
  }
  return undefined
}

/** Note appended to the hub prompt so that mentioned members really take part. */
export function mentionNote(mentions: Member[], reviewRole: string): string {
  if (!mentions.length) return ''
  const lines = mentions.map((m) => {
    const who = `@${m.displayName}：角色 ${m.role}（${m.access === 'worktree' ? '可在独立工作树里改代码' : '只读'}，${m.model ?? '默认模型'} · ${KIND_LABEL[m.kind] ?? m.kind}）`
    let how: string
    if (m.role === reviewRole) how = '审查用 crew_review；单独提问用 crew_ask(role=' + m.role + ')'
    else if (m.access === 'worktree') how = `派活用 crew_dispatch(role=${m.role})，追加用 crew_resume`
    else how = `出方案用 crew_dual_plan(role=${m.role})，提问或改稿用 crew_ask(role=${m.role})`
    return `- ${who} → ${how}`
  })
  return [
    '',
    '---',
    '（crew 网页附注）用户在这条消息里点名了下面的团队成员。他们必须真的参与，用对应的 crew 工具调用，不要自己代劳；汇报时说清楚哪部分是谁做的。',
    ...lines,
  ].join('\n')
}
