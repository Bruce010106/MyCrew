import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { findConfig } from '../core/config.js'
import { OP_NAMES, type OpName } from '../core/ops.js'
import { run } from '../core/proc.js'
import type { PermissionMode } from './hub.js'
import { HttpError, Project } from './project.js'
import { NeedsInit, ProjectRegistry } from './projects.js'

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PUBLIC_DIR = join(PACKAGE_ROOT, 'dist', 'public')
const PERMISSIONS: PermissionMode[] = ['acceptEdits', 'auto', 'bypassPermissions']
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}
/** Exit code that asks the `crew ui` supervisor to start the server again. */
export const RESTART_EXIT_CODE = 75

export interface UiOptions {
  port: number
  host?: string
  cwd?: string
}

/** Newest modification time under the given paths (files only). */
function newestMtime(paths: string[]): number {
  let newest = 0
  const walk = (p: string) => {
    if (!existsSync(p)) return
    const st = statSync(p)
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) if (name !== 'node_modules' && !name.startsWith('.')) walk(join(p, name))
    } else newest = Math.max(newest, st.mtimeMs)
  }
  paths.forEach(walk)
  return newest
}

function systemInfo() {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const builtFile = join(PACKAGE_ROOT, 'dist', 'cli.js')
  const builtAt = existsSync(builtFile) ? statSync(builtFile).mtimeMs : 0
  const sourceAt = newestMtime(['src', 'ui/src', 'templates', 'ui/index.html'].map((p) => join(PACKAGE_ROOT, p)))
  return {
    version: pkg.version as string,
    packageRoot: PACKAGE_ROOT.replace(/\/$/, ''),
    builtAt: builtAt ? new Date(builtAt).toISOString() : undefined,
    sourceNewer: sourceAt > builtAt + 1000,
    supervised: process.env.CREW_UI_SUPERVISED === '1',
    pid: process.pid,
    startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
  }
}

export async function startUiServer(opts: UiOptions) {
  const host = opts.host ?? '127.0.0.1'
  const registry = new ProjectRegistry()
  const clients = new Set<ServerResponse>()
  const projects = new Map<string, Project>()
  // MCP servers started inside hub turns forward crew tool calls here, authenticated by this token.
  const token = randomBytes(24).toString('hex')

  const send = (event: object) => {
    const data = `data: ${JSON.stringify(event)}\n\n`
    for (const c of clients) c.write(data)
  }

  // The folder `crew ui` was started in becomes a project (and the default one) when it has crew.yaml.
  let defaultId: string | undefined
  const startConfig = findConfig(opts.cwd ?? process.cwd())
  if (startConfig) defaultId = registry.add(dirname(startConfig)).id
  // CREW_CONFIG would make every project load the same file; it only picks the starting project.
  delete process.env.CREW_CONFIG

  async function project(id: string): Promise<Project> {
    const open = projects.get(id)
    if (open) return open
    const entry = registry.get(id)
    if (!existsSync(join(entry.root, 'crew.yaml'))) throw new HttpError(400, `${entry.root} 里的 crew.yaml 不见了`)
    const p = await Project.open(entry, { baseUrl: `http://127.0.0.1:${opts.port}/api/p/${id}/`, token }, send)
    projects.set(id, p)
    registry.touch(id)
    return p
  }

  const projectList = () =>
    registry.list().map((e) => ({
      ...e,
      hasConfig: existsSync(join(e.root, 'crew.yaml')),
      opened: projects.has(e.id),
      busy: projects.get(e.id)?.busy() ?? [],
    }))

  const pushProjects = () => send({ type: 'projects', projects: projectList() })

  const busyAll = () => [...projects.values()].flatMap((p) => p.busy().map((b) => `${p.entry.name}：${b}`))

  type Handler = (req: IncomingMessage, res: ServerResponse, params: string[]) => Promise<void> | void
  const routes: [string, RegExp, Handler][] = []
  const on = (method: string, pattern: string, h: Handler) =>
    routes.push([method, new RegExp(`^${pattern.replace(/:\w+/g, '([\\w-]+)')}$`), h])

  on('GET', '/api/events', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    res.write(': connected\n\n')
    clients.add(res)
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
    req.on('close', () => {
      clearInterval(ping)
      clients.delete(res)
    })
  })

  on('GET', '/api/system', (_req, res) => json(res, { ...systemInfo(), busy: busyAll() }))

  // Rebuild (optionally) and restart: how crew picks up changes made to its own code.
  on('POST', '/api/system/restart', async (req, res) => {
    const body = await readJson(req)
    const info = systemInfo()
    if (!info.supervised) throw new HttpError(400, '当前进程不是由 `crew ui` 启动的，无法自动重启')
    const busy = busyAll()
    if (busy.length && !body.force) throw new HttpError(409, `还有工作在进行：${busy.join('；')}。重启会中断它们`)
    if (body.build) {
      send({ type: 'system', phase: 'building' })
      const r = await run('npm', ['run', 'build'], { cwd: PACKAGE_ROOT, timeoutMs: 5 * 60_000 })
      if (r.code !== 0) {
        send({ type: 'system', phase: 'build_failed' })
        throw new HttpError(500, `构建失败，没有重启：\n${(r.stdout + r.stderr).trim().split('\n').slice(-25).join('\n')}`)
      }
    }
    send({ type: 'system', phase: 'restarting' })
    json(res, { ok: true })
    setTimeout(() => {
      shutdown()
      process.exit(RESTART_EXIT_CODE)
    }, 200)
  })

  on('GET', '/api/projects', (_req, res) => json(res, { projects: projectList(), defaultId }))

  on('POST', '/api/projects', async (req, res) => {
    const body = await readJson(req)
    if (typeof body.path !== 'string' || !body.path.trim()) throw new HttpError(400, '请填写文件夹路径')
    try {
      const entry = registry.add(body.path, body.init === true)
      pushProjects()
      json(res, { project: entry })
    } catch (e) {
      if (e instanceof NeedsInit) return json(res, { needsInit: true, root: e.root, error: e.message }, 422)
      throw new HttpError(400, (e as Error).message)
    }
  })

  on('DELETE', '/api/projects/:pid', (_req, res, [pid]) => {
    const p = projects.get(pid!)
    if (p?.busy().length) throw new HttpError(409, `项目还有工作在进行：${p.busy().join('；')}`)
    p?.close()
    projects.delete(pid!)
    registry.remove(pid!)
    pushProjects()
    json(res, { ok: true })
  })

  // Re-read crew.yaml (after editing the team) without restarting the server.
  on('POST', '/api/projects/:pid/reload', async (_req, res, [pid]) => {
    const p = projects.get(pid!)
    if (p?.busy().length) throw new HttpError(409, `项目还有工作在进行：${p.busy().join('；')}`)
    p?.close()
    projects.delete(pid!)
    const fresh = await project(pid!)
    send({ type: 'reloaded', project: pid })
    json(res, fresh.state())
  })

  on('GET', '/api/p/:pid/state', async (_req, res, [pid]) => json(res, (await project(pid!)).state()))

  on('POST', '/api/p/:pid/chats', async (_req, res, [pid]) => {
    const p = await project(pid!)
    const chat = p.chats.create()
    p.pushChats()
    json(res, chat)
  })

  on('GET', '/api/p/:pid/chats/:cid', async (_req, res, [pid, cid]) => {
    const p = await project(pid!)
    json(res, { chat: p.chats.get(cid!), running: p.isRunning(cid!) })
  })

  on('PATCH', '/api/p/:pid/chats/:cid', async (req, res, [pid, cid]) => {
    const p = await project(pid!)
    const body = await readJson(req)
    const chat = p.chats.get(cid!)
    if (typeof body.title === 'string' && body.title.trim()) chat.title = body.title.trim().slice(0, 60)
    if (body.permission !== undefined) {
      if (!PERMISSIONS.includes(body.permission)) throw new HttpError(400, '未知的权限模式')
      if (p.isRunning(cid!)) throw new HttpError(409, '对话进行中，结束后再切换权限')
      chat.permission = body.permission
    }
    p.pushChat(p.chats.save(chat))
    json(res, chat)
  })

  on('DELETE', '/api/p/:pid/chats/:cid', async (_req, res, [pid, cid]) => {
    const p = await project(pid!)
    if (p.isRunning(cid!)) throw new HttpError(409, '对话还在进行中')
    p.chats.remove(cid!)
    p.pushChats()
    json(res, { ok: true })
  })

  on('POST', '/api/p/:pid/chats/:cid/messages', async (req, res, [pid, cid]) => {
    const p = await project(pid!)
    const body = await readJson(req)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) throw new HttpError(400, '消息不能为空')
    p.postMessage(cid!, text)
    json(res, { ok: true })
  })

  on('POST', '/api/p/:pid/chats/:cid/stop', async (_req, res, [pid, cid]) => {
    const p = await project(pid!)
    json(res, { ok: true, stopped: p.stop(cid!) })
  })

  on('GET', '/api/p/:pid/models', async (_req, res, [pid]) => json(res, await (await project(pid!)).modelSettings()))

  on('POST', '/api/p/:pid/members/:role/settings', async (req, res, [pid, role]) => {
    const p = await project(pid!)
    const body = await readJson(req)
    const pick = (v: unknown) => (typeof v === 'string' ? v : undefined)
    try {
      p.setMemberSettings(role!, { model: pick(body.model), effort: pick(body.effort) })
    } catch (e) {
      throw new HttpError(400, (e as Error).message)
    }
    send({ type: 'reloaded', project: pid })
    json(res, p.state())
  })

  on('GET', '/api/p/:pid/jobs/:jid', async (_req, res, [pid, jid]) => json(res, await (await project(pid!)).crew.jobDetail(jid!)))

  // crew tool calls forwarded by the MCP server inside a hub turn.
  on('POST', '/api/p/:pid/crew/:op', async (req, res, [pid, op]) => {
    const given = Buffer.from(String(req.headers['x-crew-token'] ?? ''))
    if (given.length !== token.length || !timingSafeEqual(given, Buffer.from(token))) throw new HttpError(401, '无效的 crew 令牌')
    if (!OP_NAMES.includes(op as OpName)) throw new HttpError(404, `未知操作 ${op}`)
    const p = await project(pid!)
    const args = await readJson(req)
    // Starting a job changes the task list; poll right away so the page shows it.
    setTimeout(() => p.pollJobs(), 300)
    const out = await (p.ops[op as OpName] as (a: unknown) => Promise<string>)(args)
    p.pollJobs()
    json(res, { text: out })
  })

  const server = createServer(async (req, res) => {
    try {
      if (!allowedRequest(req, host, opts.port)) throw new HttpError(403, '只接受本机页面的请求')
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res)
      for (const [method, re, h] of routes) {
        const m = re.exec(url.pathname)
        if (m && method === req.method) return await h(req, res, m.slice(1))
      }
      throw new HttpError(404, `没有这个接口：${req.method} ${url.pathname}`)
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500
      if (!res.headersSent) json(res, { error: (err as Error).message }, status)
      else res.end()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, host, resolve)
  })
  const shutdown = () => {
    for (const p of projects.values()) {
      p.stopAll()
      p.close()
    }
    server.close()
    for (const c of clients) c.end()
  }
  return {
    url: `http://${host === '127.0.0.1' ? 'localhost' : host}:${opts.port}`,
    defaultProject: defaultId ? registry.get(defaultId).root : undefined,
    close: shutdown,
  }
}

/**
 * The server can start agents, so it only answers pages it serves itself: the Host header must be a
 * loopback name (blocks DNS rebinding) and a cross-origin Origin is refused (blocks other sites' forms).
 */
function allowedRequest(req: IncomingMessage, host: string, port: number): boolean {
  const okHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `${host}:${port}`])
  if (!req.headers.host || !okHosts.has(req.headers.host)) return false
  const origin = req.headers.origin
  if (origin && !okHosts.has(origin.replace(/^https?:\/\//, ''))) return false
  if (req.method !== 'GET' && req.method !== 'HEAD' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return false
  return true
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 1_000_000) throw new HttpError(413, '请求太大')
  }
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    throw new HttpError(400, '请求不是合法的 JSON')
  }
}

function serveStatic(pathname: string, res: ServerResponse) {
  if (!existsSync(PUBLIC_DIR)) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('网页还没有构建：在 agent-crew 目录运行 npm run build')
  }
  const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '')
  let file = join(PUBLIC_DIR, rel)
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC_DIR, 'index.html')
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  res.end(readFileSync(file))
}

