import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export type PermissionMode = 'acceptEdits' | 'auto' | 'bypassPermissions'

export interface HubRunOptions {
  cwd: string
  prompt: string
  resumeId?: string
  model?: string
  effort?: string
  system: string
  permission: PermissionMode
  configPath: string
  /** The crew web server the MCP tools forward to, so jobs outlive this turn. */
  host: { url: string; token: string }
  command?: string
}

export type HubEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'model'; model: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; result: string; isError: boolean }
  | { type: 'done'; sessionId?: string; isError: boolean; error?: string }

const CLI_PATH = fileURLToPath(new URL('../cli.js', import.meta.url))

/** Builds the argv for one hub turn: Claude Code headless, streaming, with the crew MCP attached. */
export function hubArgs(o: HubRunOptions): string[] {
  // In dev (tsx) the compiled cli.js may be stale or missing; the MCP server always runs the built one.
  const mcp = { mcpServers: { crew: { command: process.execPath, args: [CLI_PATH.replace(/\/src\/cli\.(ts|js)$/, '/dist/cli.js'), 'mcp'], env: { CREW_CONFIG: o.configPath, CREW_HOST_URL: o.host.url, CREW_HOST_TOKEN: o.host.token } } } }
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  args.push('--mcp-config', JSON.stringify(mcp))
  args.push('--permission-mode', o.permission)
  // crew tools never need a prompt: they only start read-only asks or isolated worktrees.
  args.push('--allowedTools', 'mcp__crew')
  args.push('--append-system-prompt', o.system)
  if (o.model) args.push('--model', o.model)
  if (o.effort) args.push('--effort', o.effort)
  if (o.resumeId) args.push('--resume', o.resumeId)
  return args
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : '')).join('\n')
  }
  return ''
}

/** Runs one hub turn and reports events as they stream. Returns the child so the caller can stop it. */
export function runHub(o: HubRunOptions, onEvent: (e: HubEvent) => void): ChildProcess {
  const child = spawn(o.command ?? 'claude', hubArgs(o), { cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin!.end(o.prompt)

  let buf = ''
  let stderr = ''
  let sessionId: string | undefined
  let finished = false
  let sawText = false
  let lastModel: string | undefined
  const finish = (e: Extract<HubEvent, { type: 'done' }>) => {
    if (finished) return
    finished = true
    onEvent(e)
  }

  const handle = (line: string) => {
    let ev: Record<string, any>
    try {
      ev = JSON.parse(line)
    } catch {
      return
    }
    if (ev.session_id && ev.session_id !== sessionId) {
      sessionId = ev.session_id
      onEvent({ type: 'session', sessionId: sessionId! })
    }
    // Events from subagents carry a parent tool id; only the hub's own turn goes to the chat.
    if (ev.parent_tool_use_id) return
    if (ev.type === 'stream_event') {
      const e = ev.event
      if (e?.type === 'message_start' && e.message?.model && e.message.model !== lastModel) {
        lastModel = e.message.model
        onEvent({ type: 'model', model: lastModel! })
      }
      if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && sawText) onEvent({ type: 'text', text: '\n\n' })
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
        sawText = true
        onEvent({ type: 'text', text: e.delta.text })
      }
      return
    }
    if (ev.type === 'assistant') {
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'tool_use') onEvent({ type: 'tool_use', id: b.id, name: b.name, input: b.input })
      }
      return
    }
    if (ev.type === 'user') {
      for (const b of ev.message?.content ?? []) {
        if (b.type === 'tool_result') onEvent({ type: 'tool_result', id: b.tool_use_id, result: toolResultText(b.content), isError: !!b.is_error })
      }
      return
    }
    if (ev.type === 'result') {
      finish({ type: 'done', sessionId: ev.session_id ?? sessionId, isError: !!ev.is_error, error: ev.is_error ? String(ev.result ?? ev.subtype ?? '出错') : undefined })
    }
  }

  child.stdout!.setEncoding('utf8')
  child.stdout!.on('data', (chunk: string) => {
    buf += chunk
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (line.startsWith('{')) handle(line)
    }
  })
  child.stderr!.setEncoding('utf8')
  child.stderr!.on('data', (c: string) => (stderr = (stderr + c).slice(-4000)))
  child.on('error', (err: NodeJS.ErrnoException) => {
    finish({ type: 'done', sessionId, isError: true, error: err.code === 'ENOENT' ? `找不到命令 ${o.command ?? 'claude'}` : err.message })
  })
  child.on('close', (code, signal) => {
    if (buf.trim().startsWith('{')) handle(buf.trim())
    if (signal) return finish({ type: 'done', sessionId, isError: true, error: '已停止' })
    finish({ type: 'done', sessionId, isError: code !== 0, error: code !== 0 ? stderr.trim() || `claude 退出码 ${code}` : undefined })
  })
  return child
}
