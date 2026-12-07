import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createAdapter } from '../adapters/index.js'
import { sendFeishuCard } from '../notify/feishu.js'
import { loadConfig, resolveRole, type LoadedConfig, type ResolvedRole } from './config.js'
import { JobStore, type Job, type JobKind } from './jobs.js'
import { git } from './proc.js'
import { DUAL_PLAN_MERGE_GUIDE, advisorPrompt, reviewPrompt, workerPrompt } from './prompts.js'
import {
  ReviewLedger,
  formatFindings,
  isSensitive,
  parseFindings,
  reviewDiff,
  type ReviewRound,
} from './review.js'
import { createWorktree, removeWorktree, repoRoot, worktreeDiff } from './worktree.js'

const MAX_INLINE_FILE = 50_000
const MAX_RETURNED_DIFF = 30_000

export interface AskInput {
  question: string
  role?: string
  background?: string
  files?: string[]
  blind?: boolean
  /** Aborting stops the agent process; the job then fails as stopped. */
  signal?: AbortSignal
}

export interface DispatchInput {
  task: string
  role?: string
  interface?: string
  acceptance?: string
  related?: string
  base?: string
}

export class Crew {
  readonly jobs: JobStore

  private constructor(
    readonly loaded: LoadedConfig,
    readonly root: string,
  ) {
    this.jobs = new JobStore(root, loaded.config.maxParallel)
  }

  static async open(cwd = process.cwd()): Promise<Crew> {
    const loaded = loadConfig(cwd)
    const root = await repoRoot(loaded.root).catch(() => loaded.root)
    return new Crew(loaded, root)
  }

  get config() {
    return this.loaded.config
  }

  team() {
    return Object.keys(this.config.roles).map((name) => {
      const r = resolveRole(this.config, name)
      return {
        role: name,
        displayName: r.role.displayName ?? name,
        avatar: r.role.avatar,
        description: r.role.description,
        agent: r.agentName,
        kind: r.agent.kind,
        model: r.model,
        effort: r.effort,
        access: r.role.access,
      }
    })
  }

  private role(name: string, access?: 'readonly' | 'worktree'): ResolvedRole {
    const r = resolveRole(this.config, name)
    if (access === 'worktree' && r.role.access !== 'worktree') {
      throw new Error(`角色 ${name} 是只读角色，不能派写代码的活（在 crew.yaml 里设 access: worktree）`)
    }
    return r
  }

  private filesBlock(files: string[] | undefined, inline: boolean): string | undefined {
    if (!files?.length) return undefined
    if (!inline) return files.map((f) => `- ${f}`).join('\n')
    return files
      .map((f) => {
        const p = resolve(this.root, f)
        if (!existsSync(p)) return `### ${f}\n（文件不存在）`
        const text = readFileSync(p, 'utf8')
        return `### ${f}\n\`\`\`\n${text.length > MAX_INLINE_FILE ? text.slice(0, MAX_INLINE_FILE) + '\n…（已截断）' : text}\n\`\`\``
      })
      .join('\n\n')
  }

  private newJob(kind: JobKind, r: ResolvedRole, prompt: string, extra: Partial<Job> = {}): Job {
    return {
      id: this.jobs.newId(r.name),
      kind,
      role: r.name,
      agent: r.agentName,
      status: 'queued',
      createdAt: new Date().toISOString(),
      cwd: this.root,
      prompt,
      ...extra,
    }
  }

  /** Ask a read-only role (advisor, copy reviewer…). Returns the started job. */
  ask(input: AskInput, kind: JobKind = 'ask'): { job: Job; done: Promise<Job> } {
    const r = this.role(input.role ?? 'advisor')
    const adapter = createAdapter(r.agent)
    const prompt = advisorPrompt({
      question: input.question,
      background: input.background,
      files: this.filesBlock(input.files, !adapter.canReadFiles),
      blind: input.blind,
      instructions: r.role.instructions,
    })
    const job = this.newJob(kind, r, prompt)
    const done = this.jobs.start(job, async () => {
      try {
        const res = await adapter.run({
          prompt,
          cwd: this.root,
          access: 'readonly',
          model: r.model,
          effort: r.effort,
          timeoutMs: r.role.timeoutSec * 1000,
          signal: input.signal,
        })
        return { result: res.text, sessionId: res.sessionId }
      } catch (e) {
        if (input.signal?.aborted) throw new Error('已停止')
        throw e
      }
    })
    return { job, done }
  }

  /** Independent second plan: the advisor only sees the user's original words and background. */
  dualPlan(input: { request: string; background?: string; role?: string }) {
    const started = this.ask(
      { question: input.request, background: input.background, role: input.role ?? 'advisor', blind: true },
      'dual_plan',
    )
    return { ...started, guide: DUAL_PLAN_MERGE_GUIDE }
  }

  /** Dispatch a self-contained coding task to a worker in a fresh git worktree. */
  async dispatch(input: DispatchInput): Promise<{ job: Job; done: Promise<Job> }> {
    const r = this.role(input.role ?? 'worker', 'worktree')
    const adapter = createAdapter(r.agent)
    if (!adapter.canWrite) throw new Error(`agent ${r.agentName}（${r.agent.kind}）不能写代码，不能用作执行者`)
    const prompt = workerPrompt({ ...input, instructions: r.role.instructions })
    const id = this.jobs.newId(r.name)
    const wt = await createWorktree(this.root, id, input.base)
    const job = { ...this.newJob('dispatch', r, prompt), id, cwd: wt.path, worktree: wt.path, branch: wt.branch, baseSha: wt.baseSha }
    const done = this.jobs.start(job, (j) => this.runWorker(j, r, prompt))
    return { job, done }
  }

  /** Follow-up instruction to a finished worker: same session, same worktree. */
  resume(jobId: string, message: string): { job: Job; done: Promise<Job> } {
    const prev = this.jobs.get(jobId)
    if (prev.kind !== 'dispatch' || !prev.worktree) throw new Error('只能追加派活类任务')
    if (prev.status === 'running' || prev.status === 'queued') throw new Error(`任务 ${jobId} 还在运行`)
    const r = this.role(prev.role, 'worktree')
    const job: Job = {
      ...this.newJob('dispatch', r, message),
      parentId: prev.id,
      cwd: prev.worktree,
      worktree: prev.worktree,
      branch: prev.branch,
      baseSha: prev.baseSha,
      sessionId: prev.sessionId,
    }
    const done = this.jobs.start(job, (j) => this.runWorker(j, r, message, prev.sessionId))
    return { job, done }
  }

  private async runWorker(job: Job, r: ResolvedRole, prompt: string, resumeId?: string): Promise<Partial<Job>> {
    const res = await createAdapter(r.agent).run({
      prompt,
      cwd: job.worktree!,
      access: 'worktree',
      model: r.model,
      effort: r.effort,
      resumeId,
      timeoutMs: r.role.timeoutSec * 1000,
    })
    const diffStat = (await worktreeDiff(job.worktree!, job.baseSha!, true)).trim()
    return { result: res.text, sessionId: res.sessionId ?? resumeId, diffStat: diffStat || '（没有改动）' }
  }

  async jobDetail(id: string, waitSeconds = 0, withDiff = true) {
    const job = await this.jobs.wait(id, waitSeconds)
    let diff: string | undefined
    if (withDiff && job.kind === 'dispatch' && job.status === 'done' && job.worktree && existsSync(job.worktree)) {
      const full = await worktreeDiff(job.worktree, job.baseSha!)
      diff = full.length > MAX_RETURNED_DIFF ? full.slice(0, MAX_RETURNED_DIFF) + `\n…（diff 共 ${full.length} 字符，已截断，可在工作树中查看）` : full
    }
    return { job, diff }
  }

  async cleanup(id: string, deleteBranch = false) {
    const job = this.jobs.get(id)
    if (!job.worktree || !job.branch) throw new Error('该任务没有工作树')
    if (existsSync(job.worktree)) await removeWorktree(this.root, { path: job.worktree, branch: job.branch }, deleteBranch)
    else if (deleteBranch) await git(this.root, ['branch', '-D', job.branch])
    return { removed: job.worktree, branchDeleted: deleteBranch ? job.branch : undefined }
  }

  /** Review gate: severity-tiered, round-limited, escalates to a human when rounds run out. */
  async review(input: { cwd?: string; base?: string; key?: string } = {}) {
    const cfg = this.config.review
    const cwd = input.cwd ? resolve(this.root, input.cwd) : this.root
    const base = input.base ?? cfg.base
    const key = input.key ?? (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    const { diff, files } = await reviewDiff(cwd, base)
    const ledger = new ReviewLedger(this.root, key)
    const history = ledger.rounds()
    const round = history.length + 1

    if (!diff.trim()) {
      const r: ReviewRound = { round, at: new Date().toISOString(), verdict: 'pass', summary: '没有改动', blocking: [], suggestions: [] }
      return { key, ...r, sensitiveFiles: [], notified: false }
    }

    const r = this.role(cfg.role)
    const sensitiveFiles = isSensitive(files, cfg.sensitivePaths)
    const effort = sensitiveFiles.length && cfg.sensitiveEffort ? cfg.sensitiveEffort : r.effort
    const truncated = diff.length > cfg.maxDiffChars
    const last = history.at(-1)
    const prompt = reviewPrompt({
      diff: truncated ? diff.slice(0, cfg.maxDiffChars) : diff,
      categories: cfg.blockingCategories,
      round,
      maxRounds: cfg.maxRounds,
      previous: last?.blocking.length ? formatFindings(last.blocking) : undefined,
      truncated,
      instructions: r.role.instructions,
    })
    const job = this.newJob('review', r, prompt, { cwd })
    const finished = await this.jobs.start(job, async () => {
      const res = await createAdapter(r.agent).run({
        prompt,
        cwd,
        access: 'readonly',
        model: r.model,
        effort,
        timeoutMs: r.role.timeoutSec * 1000,
      })
      return { result: res.text }
    })
    if (finished.status === 'failed') throw new Error(`审查失败：${finished.error}`)

    const { summary, findings } = parseFindings(finished.result!)
    const blocking = findings.filter((f) => f.severity === 'blocking')
    const suggestions = findings.filter((f) => f.severity === 'suggestion')
    const verdict = !blocking.length ? 'pass' : round >= cfg.maxRounds ? 'escalated' : 'changes_requested'
    const record: ReviewRound = { round, at: new Date().toISOString(), verdict, summary, blocking, suggestions }
    ledger.append(record)

    let notified = false
    let notifyError: string | undefined
    if (verdict === 'escalated') {
      try {
        notified = await this.notify(
          `审查 ${cfg.maxRounds} 轮仍未通过：${key}`,
          `**${summary ?? ''}**\n\n仍有 ${blocking.length} 个阻断问题：\n${formatFindings(blocking)}\n\n请决定：允许上线，还是继续修改。`,
        )
      } catch (e) {
        notifyError = (e as Error).message
      }
    }
    return { key, ...record, jobId: job.id, effort, sensitiveFiles, notified, notifyError }
  }

  /** Push a decision card to the configured IM. Returns false when no channel is configured. */
  async notify(title: string, markdown: string): Promise<boolean> {
    const feishu = this.config.notify.feishu
    const webhook = feishu && process.env[feishu.webhookEnv]
    if (!feishu || !webhook) return false
    await sendFeishuCard(webhook, { title, markdown, color: 'red' }, feishu.secretEnv ? process.env[feishu.secretEnv] : undefined)
    return true
  }
}
