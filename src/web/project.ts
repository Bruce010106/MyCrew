import type { ChildProcess } from 'node:child_process'
import { Crew } from '../core/crew.js'
import type { Job } from '../core/jobs.js'
import { hubRules } from '../core/rules.js'
import { localOps, type CrewOps } from '../core/ops.js'
import { ChatStore, newId, type Chat, type ChatMessage } from './chats.js'
import { runHub } from './hub.js'
import { KIND_LABEL, directQuestion, findMentions, mentionNote, type Member } from './mentions.js'
import type { ProjectEntry } from './projects.js'
import { HUB_KEY, catalog, saveMemberSettings, type KindCatalog } from './models.js'

const WEB_NOTE = `\n\n## 当前环境\n你在 crew 网页里和用户对话，回答会按 Markdown 渲染。用户可以用 @ 点名团队成员；点名时消息末尾会附上成员和对应工具。派出去的任务进度会显示在网页右栏，汇报时不用重复贴完整 diff。`

export type JobSummary = Pick<Job, 'id' | 'kind' | 'role' | 'agent' | 'status' | 'createdAt' | 'startedAt' | 'finishedAt' | 'branch' | 'diffStat' | 'parentId'> & {
  error?: string
}

function summarizeJob(j: Job): JobSummary {
  const { id, kind, role, agent, status, createdAt, startedAt, finishedAt, branch, diffStat, parentId } = j
  return { id, kind, role, agent, status, createdAt, startedAt, finishedAt, branch, diffStat, parentId, error: j.error?.slice(0, 300) }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

type Running = { kind: 'hub'; child: ChildProcess } | { kind: 'direct'; abort: AbortController }

/** One opened project: its crew, chats, running turns and job polling. Events go out through `send`. */
export class Project {
  readonly chats: ChatStore
  readonly ops: CrewOps
  private running = new Map<string, Running>()
  private lastJobs = ''
  private timer: NodeJS.Timeout

  private constructor(
    readonly entry: ProjectEntry,
    readonly crew: Crew,
    private host: { baseUrl: string; token: string },
    private emit: (event: object) => void,
  ) {
    this.chats = new ChatStore(crew.root)
    this.ops = localOps(crew)
    // Jobs may be written by an MCP server inside a hub turn (another process), so poll the store.
    this.timer = setInterval(() => this.pollJobs(), 1500)
  }

  static async open(entry: ProjectEntry, host: { baseUrl: string; token: string }, emit: (event: object) => void) {
    const crew = await Crew.open(entry.root)
    return new Project(entry, crew, host, emit)
  }

  get id() {
    return this.entry.id
  }

  close() {
    clearInterval(this.timer)
  }

  get hub() {
    const a = this.crew.config.agents[this.crew.config.hub]
    return {
      name: '总指挥',
      kind: a?.kind ?? 'claude',
      kindLabel: KIND_LABEL[a?.kind ?? 'claude'],
      model: this.crew.config.hubModel ?? a?.model,
      effort: this.crew.config.hubEffort ?? a?.effort,
      command: a?.kind === 'claude' ? a.command : undefined,
    }
  }

  members(): (Member & ReturnType<Crew['team']>[number] & { kindLabel: string })[] {
    return this.crew.team().map((m) => ({ ...m, kindLabel: KIND_LABEL[m.kind] ?? m.kind }))
  }

  /** Chats or jobs in flight: a reload or restart now would cut them off. */
  busy(): string[] {
    const out: string[] = []
    if (this.running.size) out.push(`${this.running.size} 个对话正在进行`)
    const jobs = this.crew.jobs.list().filter((j) => j.status === 'running' || j.status === 'queued')
    if (jobs.length) out.push(`${jobs.length} 个任务正在运行`)
    return out
  }

  isRunning(chatId: string) {
    return this.running.has(chatId)
  }

  summaries() {
    return this.chats.list().map((c) => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, running: this.running.has(c.id) }))
  }

  jobs(): JobSummary[] {
    return this.crew.jobs.list().slice(0, 50).map(summarizeJob)
  }

  state() {
    return {
      project: this.entry,
      root: this.crew.root,
      configPath: this.crew.loaded.path,
      hub: this.hub,
      members: this.members(),
      chats: this.summaries(),
      jobs: this.jobs(),
    }
  }

  private send(event: object) {
    this.emit({ ...event, project: this.id })
  }

  pushChats() {
    this.send({ type: 'chats', chats: this.summaries() })
  }

  pushChat(chat: Chat) {
    this.send({ type: 'chat', chat, running: this.running.has(chat.id) })
    this.pushChats()
  }

  pollJobs() {
    const list = this.jobs()
    const json = JSON.stringify(list)
    if (json !== this.lastJobs) {
      this.lastJobs = json
      this.send({ type: 'jobs', jobs: list })
    }
  }

  postMessage(chatId: string, text: string) {
    if (this.running.has(chatId)) throw new HttpError(409, '这个对话还在进行中，等它结束或先停止')
    if (this.hub.kind !== 'claude') throw new HttpError(400, `网页版的总指挥目前只支持 Claude Code（crew.yaml 里 hub 指向的 agent 是 ${this.hub.kind}）`)
    const chat = this.chats.get(chatId)
    chat.messages.push({ id: newId('m'), role: 'user', text, status: 'done', at: new Date().toISOString() })
    if (chat.messages.filter((m) => m.role === 'user').length === 1) chat.title = text.replace(/\s+/g, ' ').trim().slice(0, 30) || '新对话'
    const mentions = findMentions(text, this.members())
    const direct = directQuestion(text, mentions)
    if (direct) this.askMember(chat, direct.member, direct.question)
    else this.askHub(chat, text, mentions)
  }

  stop(chatId: string): boolean {
    const r = this.running.get(chatId)
    if (!r) return false
    if (r.kind === 'hub') r.child.kill('SIGTERM')
    else r.abort.abort()
    return true
  }

  private askMember(chat: Chat, member: Member, question: string) {
    const reply: ChatMessage = { id: newId('m'), role: 'member', member: member.role, text: '', status: 'streaming', at: new Date().toISOString() }
    const recent = chat.messages
      .slice(-7, -1)
      .map((m) => `${m.role === 'user' ? '用户' : m.role === 'hub' ? '总指挥' : `@${m.member}`}：${m.text.slice(0, 1500)}`)
      .join('\n\n')
    const abort = new AbortController()
    const { job, done } = this.crew.ask({ question, role: member.role, background: recent ? `最近的对话：\n${recent}` : undefined, signal: abort.signal })
    reply.jobId = job.id
    chat.messages.push(reply)
    this.running.set(chat.id, { kind: 'direct', abort })
    this.pushChat(this.chats.save(chat))
    this.pollJobs()
    done.then((j) => {
      const c = this.chats.get(chat.id)
      const m = c.messages.find((x) => x.id === reply.id)!
      m.status = j.status === 'done' ? 'done' : 'error'
      m.text = j.result ?? ''
      m.error = j.error
      this.running.delete(chat.id)
      this.pushChat(this.chats.save(c))
      this.pollJobs()
    })
  }

  private askHub(chat: Chat, text: string, mentions: Member[]) {
    const reply: ChatMessage = { id: newId('m'), role: 'hub', text: '', tools: [], status: 'streaming', at: new Date().toISOString() }
    chat.messages.push(reply)
    this.pushChat(this.chats.save(chat))
    const hub = this.hub

    let pendingSave: NodeJS.Timeout | undefined
    const flush = () => {
      clearTimeout(pendingSave)
      pendingSave = undefined
      this.chats.save(chat)
    }
    const child = runHub(
      {
        cwd: this.crew.root,
        prompt: text + mentionNote(mentions, this.crew.config.review.role),
        resumeId: chat.hubSessionId,
        model: hub.model,
        effort: hub.effort,
        command: hub.command,
        system: hubRules(this.crew.config) + WEB_NOTE,
        permission: chat.permission,
        configPath: this.crew.loaded.path,
        host: { url: this.host.baseUrl, token: this.host.token },
      },
      (e) => {
        switch (e.type) {
          case 'session':
            chat.hubSessionId = e.sessionId
            return
          case 'model':
            reply.model = e.model
            this.pushChat(this.chats.save(chat))
            return
          case 'text':
            reply.text += e.text
            this.send({ type: 'delta', chatId: chat.id, msgId: reply.id, text: e.text })
            pendingSave ??= setTimeout(flush, 1000)
            return
          case 'tool_use':
            reply.tools!.push({ id: e.id, name: e.name, input: e.input, offset: reply.text.length })
            this.pushChat(this.chats.save(chat))
            return
          case 'tool_result': {
            const t = reply.tools!.find((x) => x.id === e.id)
            if (t) Object.assign(t, { result: e.result.slice(0, 20_000), isError: e.isError })
            this.pushChat(this.chats.save(chat))
            this.pollJobs()
            return
          }
          case 'done':
            if (e.sessionId) chat.hubSessionId = e.sessionId
            reply.status = e.isError ? 'error' : 'done'
            reply.error = e.error
            this.running.delete(chat.id)
            flush()
            this.pushChat(chat)
            this.pollJobs()
            return
        }
      },
    )
    this.running.set(chat.id, { kind: 'hub', child })
  }

  /** Model choices per agent kind used in this project, plus what each member is set to. */
  async modelSettings() {
    const kinds = new Map<string, Promise<KindCatalog>>()
    const cat = (kind: string, command?: string) => {
      if (!kinds.has(kind)) kinds.set(kind, catalog(kind, command))
      return kinds.get(kind)!
    }
    const cfg = this.crew.config
    const hubAgent = cfg.agents[cfg.hub]
    const entries = [
      {
        key: HUB_KEY,
        kind: hubAgent?.kind ?? 'claude',
        // What is written where: the hub's own setting, else its agent's.
        model: cfg.hubModel,
        effort: cfg.hubEffort,
        inherited: { model: hubAgent?.model, effort: hubAgent?.effort },
        command: hubAgent?.command,
      },
      ...Object.entries(cfg.roles).map(([name, role]) => {
        const agent = cfg.agents[role.agent]!
        return { key: name, kind: agent.kind, model: role.model, effort: role.effort, inherited: { model: agent.model, effort: agent.effort }, command: agent.command }
      }),
    ]
    const out: Record<string, unknown> = {}
    for (const e of entries) {
      const { command, ...rest } = e
      out[e.key] = { ...rest, catalog: await cat(e.kind, command) }
    }
    return out
  }

  /** Changes a member's (or the hub's) model and effort in crew.yaml and applies it right away. */
  setMemberSettings(role: string, settings: { model?: string; effort?: string }) {
    this.crew.loaded.config = saveMemberSettings(this.crew.loaded.path, role, settings)
  }

  /** Stops every running turn (used on shutdown). */
  stopAll() {
    for (const id of [...this.running.keys()]) this.stop(id)
  }
}
