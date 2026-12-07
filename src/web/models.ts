import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { run } from '../core/proc.js'
import { ConfigSchema, type CrewConfig } from '../core/config.js'

export interface ModelOption {
  id: string
  label?: string
}

export interface KindCatalog {
  /** Suggested models; any other name can still be typed in. */
  models: ModelOption[]
  efforts: string[]
  /** What the CLI uses when crew passes no model / effort, if it can be read from its own config. */
  defaultModel?: string
  defaultEffort?: string
}

const CLAUDE_MODELS: ModelOption[] = [
  { id: 'opus', label: 'Opus（最新）' },
  { id: 'sonnet', label: 'Sonnet（最新）' },
  { id: 'haiku', label: 'Haiku（最新）' },
  { id: 'fable', label: 'Fable（最新）' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
]
const CODEX_MODELS: ModelOption[] = [
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
]
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const CODEX_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh']

function readJson(path: string): Record<string, any> | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** Reads `key = "value"` at the top level of a TOML file (enough for codex's config). */
function tomlTopLevel(path: string, key: string): string | undefined {
  if (!existsSync(path)) return undefined
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim().startsWith('[')) break
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)
    if (m) return m[1]
  }
  return undefined
}

let agyCache: { at: number; models: ModelOption[] } | undefined

async function agyModels(command = 'agy'): Promise<ModelOption[]> {
  if (agyCache && Date.now() - agyCache.at < 10 * 60_000) return agyCache.models
  try {
    const r = await run(command, ['models'], { timeoutMs: 30_000 })
    const models = r.stdout
      .split('\n')
      .map((l) => l.split('\t'))
      .filter((p) => p.length >= 2 && /^[\w.-]+$/.test(p[0]!.trim()))
      .map(([id, label]) => ({ id: id!.trim(), label: label!.trim() }))
    if (models.length) agyCache = { at: Date.now(), models }
    return models
  } catch {
    return []
  }
}

export async function catalog(kind: string, command?: string): Promise<KindCatalog> {
  switch (kind) {
    case 'claude': {
      const s = readJson(join(homedir(), '.claude', 'settings.json'))
      return { models: CLAUDE_MODELS, efforts: EFFORTS, defaultModel: s?.model, defaultEffort: s?.effortLevel }
    }
    case 'codex': {
      const cfg = join(homedir(), '.codex', 'config.toml')
      const defaultModel = tomlTopLevel(cfg, 'model')
      const models = [...CODEX_MODELS]
      if (defaultModel && !models.some((m) => m.id === defaultModel)) models.unshift({ id: defaultModel })
      return { models, efforts: CODEX_EFFORTS, defaultModel, defaultEffort: tomlTopLevel(cfg, 'model_reasoning_effort') }
    }
    case 'agy':
      return { models: await agyModels(command), efforts: EFFORTS }
    default:
      return { models: [], efforts: [] }
  }
}

export const HUB_KEY = '__hub'
const NAME = /^[\w.:/-]{1,80}$/

/**
 * Sets (or clears, when empty) the model and effort of a role, or of the hub when `role` is HUB_KEY,
 * in crew.yaml. Only the affected lines change, so comments and layout stay as the user wrote them;
 * a role written in flow style (`advisor: { agent: x }`) is rewritten through the YAML library instead.
 * Returns the new parsed config.
 */
export function saveMemberSettings(configPath: string, role: string, settings: { model?: string; effort?: string }): CrewConfig {
  const before = readFileSync(configPath, 'utf8')
  for (const field of ['model', 'effort'] as const) {
    const v = settings[field]?.trim()
    if (v && !NAME.test(v)) throw new Error(`${field === 'model' ? '模型' : '思考强度'}名称不合法：${v}`)
  }
  const keys = role === HUB_KEY ? { model: 'hubModel', effort: 'hubEffort' } : { model: 'model', effort: 'effort' }
  let text = editLines(before, role, keys, settings) ?? editDocument(before, role, keys, settings)
  const config = ConfigSchema.parse(parseDocument(text).toJS() ?? {})
  writeFileSync(configPath, text)
  return config
}

type Keys = { model: string; effort: string }
type Settings = { model?: string; effort?: string }

/** Line edits inside the role's block (or at top level for the hub). Undefined when the layout is not block style. */
function editLines(text: string, role: string, keys: Keys, settings: Settings): string | undefined {
  const lines = text.split('\n')
  let from: number, to: number, indent: string, anchor: number
  if (role === HUB_KEY) {
    from = 0
    to = lines.length
    indent = ''
    anchor = lines.findIndex((l) => /^hub\s*:/.test(l))
  } else {
    const rolesAt = lines.findIndex((l) => /^roles\s*:\s*(#.*)?$/.test(l))
    if (rolesAt < 0) return undefined
    const esc = role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    from = lines.findIndex((l, i) => i > rolesAt && new RegExp(`^  ${esc}\\s*:\\s*(#.*)?$`).test(l))
    if (from < 0) {
      if (lines.some((l, i) => i > rolesAt && new RegExp(`^  ${esc}\\s*:`).test(l))) return undefined // flow style
      throw new Error(`未定义角色: ${role}`)
    }
    to = lines.findIndex((l, i) => i > from && l.trim() !== '' && !l.trim().startsWith('#') && !/^ {3,}/.test(l))
    if (to < 0) to = lines.length
    indent = '    '
    anchor = lines.findIndex((l, i) => i > from && i < to && /^    agent\s*:/.test(l))
    if (anchor < 0) anchor = from
  }
  for (const field of ['model', 'effort'] as const) {
    const value = settings[field]?.trim()
    if (value === undefined) continue
    const re = new RegExp(`^${indent}${keys[field]}\\s*:`)
    const at = lines.findIndex((l, i) => i >= from && i < to && re.test(l))
    if (!value) {
      if (at >= 0) {
        lines.splice(at, 1)
        to--
        if (anchor > at) anchor--
      }
    } else if (at >= 0) {
      const comment = /\s+#.*$/.exec(lines[at]!.slice(lines[at]!.indexOf(':')))?.[0] ?? ''
      lines[at] = `${indent}${keys[field]}: ${value}${comment}`
    } else {
      // New keys go right after the agent line (or `hub:`), model before effort.
      const pos = anchor + 1 + (field === 'effort' && lines[anchor + 1]?.startsWith(`${indent}${keys.model}:`) ? 1 : 0)
      lines.splice(pos, 0, `${indent}${keys[field]}: ${value}`)
      to++
    }
  }
  return lines.join('\n')
}

function editDocument(text: string, role: string, keys: Keys, settings: Settings): string {
  const doc = parseDocument(text)
  const base = role === HUB_KEY ? [] : ['roles', role]
  if (role !== HUB_KEY && !doc.hasIn(base)) throw new Error(`未定义角色: ${role}`)
  for (const field of ['model', 'effort'] as const) {
    const value = settings[field]?.trim()
    if (value === undefined) continue
    if (!value) doc.deleteIn([...base, keys[field]])
    else doc.setIn([...base, keys[field]], value)
  }
  return doc.toString()
}
