import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, matchesGlob } from 'node:path'
import { git } from './proc.js'
import { STATE_DIR } from './worktree.js'

export interface Finding {
  severity: 'blocking' | 'suggestion'
  category?: string
  file?: string
  title: string
  scenario?: string
  fix?: string
}

export type Verdict = 'pass' | 'changes_requested' | 'escalated'

export interface ReviewRound {
  round: number
  at: string
  verdict: Verdict
  summary?: string
  blocking: Finding[]
  suggestions: Finding[]
}

export async function reviewDiff(cwd: string, base: string) {
  const mergeBase = (await git(cwd, ['merge-base', base, 'HEAD'])).trim()
  await git(cwd, ['add', '-A', '-N', '.'])
  const diff = await git(cwd, ['diff', mergeBase])
  const files = (await git(cwd, ['diff', '--name-only', mergeBase])).split('\n').filter(Boolean)
  return { mergeBase, diff, files }
}

export function isSensitive(files: string[], globs: string[]): string[] {
  return files.filter((f) => globs.some((g) => matchesGlob(f, g)))
}

export function parseFindings(text: string): { summary?: string; findings: Finding[] } {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidate = fenced?.[1] ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  let parsed: { summary?: string; findings?: Partial<Finding>[] }
  try {
    parsed = JSON.parse(candidate)
  } catch {
    throw new Error(`审查结果不是合法 JSON：\n${text.slice(0, 1000)}`)
  }
  const findings = (parsed.findings ?? []).map((f): Finding => {
    // A blocking finding without a concrete trigger scenario is downgraded to a suggestion.
    const blocking = f.severity === 'blocking' && !!f.scenario?.trim()
    return {
      severity: blocking ? 'blocking' : 'suggestion',
      category: f.category,
      file: f.file,
      title: f.title ?? '(未命名问题)',
      scenario: f.scenario,
      fix: f.fix,
    }
  })
  return { summary: parsed.summary, findings }
}

export class ReviewLedger {
  private file: string
  constructor(root: string, key: string) {
    const dir = join(root, STATE_DIR, 'reviews')
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, `${key.replace(/[^\w.-]+/g, '_')}.json`)
  }
  rounds(): ReviewRound[] {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : []
  }
  append(r: ReviewRound) {
    writeFileSync(this.file, JSON.stringify([...this.rounds(), r], null, 2))
  }
}

export function formatFindings(list: Finding[]): string {
  return list
    .map((f, i) => `${i + 1}. [${f.category ?? f.severity}] ${f.title}${f.file ? `（${f.file}）` : ''}${f.scenario ? `\n   触发：${f.scenario}` : ''}${f.fix ? `\n   建议：${f.fix}` : ''}`)
    .join('\n')
}
