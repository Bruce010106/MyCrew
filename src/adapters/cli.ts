import { run } from '../core/proc.js'
import type { AgentConfig } from '../core/config.js'
import { AgentError, tail, type Adapter, type RunRequest, type RunResult } from './types.js'

async function exec(cmd: string, args: string[], req: RunRequest, input?: string) {
  const r = await run(cmd, args, { cwd: req.cwd, timeoutMs: req.timeoutMs, signal: req.signal, input })
  if (r.timedOut) throw new AgentError(`${cmd} 超时（${Math.round(req.timeoutMs / 1000)}s）`, tail(r.stderr))
  return r
}

function lastJsonObject(text: string): Record<string, unknown> | undefined {
  const lines = text.trim().split('\n').reverse()
  for (const line of lines) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    try {
      return JSON.parse(t)
    } catch {}
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}

/** Claude Code headless: `claude -p --output-format json`, prompt on stdin. */
export class ClaudeAdapter implements Adapter {
  readonly kind = 'claude'
  readonly canWrite = true
  readonly canReadFiles = true
  constructor(private cfg: AgentConfig) {}

  async run(req: RunRequest): Promise<RunResult> {
    const args = ['-p', '--output-format', 'json']
    if (req.model) args.push('--model', req.model)
    if (req.effort) args.push('--effort', req.effort)
    if (req.resumeId) args.push('--resume', req.resumeId)
    if (req.system) args.push('--append-system-prompt', req.system)
    if (req.access === 'readonly') {
      args.push('--allowedTools', 'Read', 'Grep', 'Glob')
      args.push('--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash')
    } else {
      args.push('--permission-mode', 'acceptEdits')
      args.push('--disallowedTools', 'WebFetch', 'WebSearch')
    }
    args.push(...this.cfg.extraArgs)
    const r = await exec(this.cfg.command ?? 'claude', args, req, req.prompt)
    const out = lastJsonObject(r.stdout)
    if (!out || typeof out.result !== 'string') {
      throw new AgentError(`claude 返回无法解析（exit ${r.code}）`, tail(r.stderr || r.stdout))
    }
    if (out.is_error) throw new AgentError(`claude 执行出错: ${out.result}`)
    return { text: out.result, sessionId: out.session_id as string | undefined }
  }
}

/**
 * Codex CLI: `codex exec --json`, prompt on stdin ("-").
 * readonly → sandbox `read-only`; worktree → `workspace-write` (no network by default).
 * `approval_policy="never"`: exec mode rejects approval requests anyway, so commands run inside
 * the sandbox without asking and anything that would escape it fails instead.
 * `exec resume` takes neither -C nor -s, so cwd comes from the spawned process and the sandbox from -c.
 */
export class CodexAdapter implements Adapter {
  readonly kind = 'codex'
  readonly canWrite = true
  readonly canReadFiles = true
  constructor(private cfg: AgentConfig) {}

  async run(req: RunRequest): Promise<RunResult> {
    const sandbox = req.access === 'readonly' ? 'read-only' : 'workspace-write'
    const args = ['exec']
    if (req.resumeId) args.push('resume')
    args.push('--json', '--skip-git-repo-check', '-c', 'approval_policy="never"')
    if (req.resumeId) args.push('-c', `sandbox_mode="${sandbox}"`)
    else args.push('-C', req.cwd, '-s', sandbox)
    if (req.model) args.push('-m', req.model)
    if (req.effort) args.push('-c', `model_reasoning_effort="${req.effort}"`)
    args.push(...this.cfg.extraArgs)
    if (req.resumeId) args.push(req.resumeId)
    args.push('-')
    const prompt = req.system ? `${req.system}\n\n${req.prompt}` : req.prompt
    const r = await exec(this.cfg.command ?? 'codex', args, req, prompt)
    let sessionId: string | undefined
    let text = ''
    for (const line of r.stdout.split('\n')) {
      if (!line.trim().startsWith('{')) continue
      let ev: Record<string, any>
      try {
        ev = JSON.parse(line)
      } catch {
        continue
      }
      sessionId ??= ev.thread_id ?? ev.session_id ?? ev.msg?.session_id
      const item = ev.item ?? ev.msg
      if (item && (item.type === 'agent_message' || item.item_type === 'assistant_message')) {
        text = item.text ?? item.message ?? text
      }
    }
    if (r.code !== 0 && !text) throw new AgentError(`codex 失败（exit ${r.code}）`, tail(r.stderr || r.stdout))
    return { text: text || tail(r.stdout, 8000), sessionId }
  }
}

/**
 * Gemini CLI: `gemini -p <prompt> --output-format json`.
 * readonly → `--approval-mode plan` (read-only); worktree → `--approval-mode auto_edit`.
 * `--skip-trust` is required: in an untrusted folder Gemini silently falls back to the "default"
 * approval mode. It also loads the repo's own .gemini settings, so only use crew on repos you trust.
 * Use `command` to point at another Gemini harness.
 */
export class GeminiAdapter implements Adapter {
  readonly kind = 'gemini'
  readonly canWrite = true
  readonly canReadFiles = true
  constructor(private cfg: AgentConfig) {}

  async run(req: RunRequest): Promise<RunResult> {
    const prompt = req.system ? `${req.system}\n\n${req.prompt}` : req.prompt
    const args = ['--output-format', 'json', '--skip-trust', '--approval-mode', req.access === 'readonly' ? 'plan' : 'auto_edit']
    if (req.model) args.push('-m', req.model)
    if (req.resumeId) args.push('--resume', req.resumeId)
    args.push(...this.cfg.extraArgs, '-p', prompt)
    const r = await exec(this.cfg.command ?? 'gemini', args, req)
    const out = lastJsonObject(r.stdout)
    const text = out?.response as string | undefined
    if (!text) {
      const err = (out ?? lastJsonObject(r.stderr))?.error as { message?: string } | undefined
      throw new AgentError(`gemini 失败: ${err?.message ?? `exit ${r.code}`}`, err ? undefined : tail(r.stderr || r.stdout))
    }
    return { text, sessionId: (out?.session_id ?? out?.sessionId) as string | undefined }
  }
}

/**
 * Antigravity CLI: `agy -p <prompt> --output-format json` (one JSON line: response, conversation_id, status, error).
 * Shares the Antigravity desktop sign-in. The mode is always pinned, because headless `agy -p`
 * otherwise defaults to `auto` where available. No --disable-slash-commands: it silently disables --mode plan.
 * readonly → `--mode plan`; worktree → `--mode accept-edits`. Tool calls that need an approval
 * are soft-denied in headless mode, so a worker cannot run shell commands unless settings allow them.
 */
export class AgyAdapter implements Adapter {
  readonly kind = 'agy'
  readonly canWrite = true
  readonly canReadFiles = true
  constructor(private cfg: AgentConfig) {}

  async run(req: RunRequest): Promise<RunResult> {
    const prompt = req.system ? `${req.system}\n\n${req.prompt}` : req.prompt
    let attempt = await this.once(req, prompt, req.resumeId)
    // Transient Google endpoint failures ("…: EOF") are retried once.
    if (attempt.kind === 'error' && /\bEOF\b|ECONNRESET|503|UNAVAILABLE/.test(attempt.message)) {
      attempt = await this.once(req, prompt, req.resumeId)
    }
    // A command the model wanted was soft-denied, leaving an empty answer: ask it to answer without commands.
    if (attempt.kind === 'denied' && attempt.conversationId) {
      attempt = await this.once(req, AGY_NO_COMMANDS_NUDGE, attempt.conversationId)
    }
    if (attempt.kind === 'ok') return { text: attempt.text, sessionId: attempt.conversationId }
    if (attempt.kind === 'denied') {
      throw new AgentError('agy 没有给出回答：它需要运行终端命令，但无界面模式下命令会被自动拒绝', attempt.detail)
    }
    throw new AgentError(`agy 失败: ${attempt.message}`, attempt.detail)
  }

  private async once(req: RunRequest, prompt: string, conversation?: string): Promise<AgyAttempt> {
    const args = ['--output-format', 'json', '--mode', req.access === 'readonly' ? 'plan' : 'accept-edits']
    if (req.model) args.push('--model', req.model)
    if (req.effort) args.push('--effort', req.effort)
    if (conversation) args.push('--conversation', conversation)
    args.push(...this.cfg.extraArgs, '-p', prompt)
    const r = await exec(this.cfg.command ?? 'agy', args, req)
    const out = lastJsonObject(r.stdout)
    const conversationId = out?.conversation_id as string | undefined
    const text = (out?.response as string | undefined)?.trim()
    if (out?.status === 'SUCCESS' && text) return { kind: 'ok', text, conversationId }
    if (/auto-denied|cannot prompt/i.test(r.stderr)) return { kind: 'denied', conversationId, detail: tail(r.stderr) }
    const err = out?.error as string | { message?: string } | undefined
    const msg = typeof err === 'string' ? err : err?.message
    return {
      kind: 'error',
      message: msg ?? (out?.status && out.status !== 'SUCCESS' ? String(out.status) : `没有输出（exit ${r.code}）`),
      detail: msg ? undefined : tail(r.stderr || r.stdout),
    }
  }
}

const AGY_NO_COMMANDS_NUDGE =
  '这个模式下不能运行终端命令（会被自动拒绝）。请不要再运行任何命令，只根据已经读到的文件内容和你的知识，直接给出完整回答；没核实的地方标注「（推测）」。'

type AgyAttempt =
  | { kind: 'ok'; text: string; conversationId?: string }
  | { kind: 'denied'; conversationId?: string; detail?: string }
  | { kind: 'error'; message: string; detail?: string }
