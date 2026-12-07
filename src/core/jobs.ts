import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { STATE_DIR } from './worktree.js'

export type JobKind = 'ask' | 'dual_plan' | 'dispatch' | 'review'
export type JobStatus = 'queued' | 'running' | 'done' | 'failed'

export interface Job {
  id: string
  kind: JobKind
  role: string
  agent: string
  status: JobStatus
  createdAt: string
  startedAt?: string
  finishedAt?: string
  cwd: string
  prompt: string
  parentId?: string
  sessionId?: string
  worktree?: string
  branch?: string
  baseSha?: string
  result?: string
  diffStat?: string
  error?: string
}

class Semaphore {
  private waiters: (() => void)[] = []
  constructor(private free: number) {}
  async acquire() {
    if (this.free > 0) return void this.free--
    await new Promise<void>((r) => this.waiters.push(r))
  }
  release() {
    const next = this.waiters.shift()
    if (next) next()
    else this.free++
  }
}

export class JobStore {
  private dir: string
  private running = new Map<string, Promise<Job>>()
  private sem: Semaphore

  constructor(root: string, maxParallel: number) {
    this.dir = join(root, STATE_DIR, 'jobs')
    mkdirSync(this.dir, { recursive: true })
    this.sem = new Semaphore(maxParallel)
  }

  newId(prefix: string): string {
    const d = new Date()
    const stamp = `${d.getMonth() + 1}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
    return `${prefix}-${stamp}-${randomBytes(2).toString('hex')}`
  }

  save(job: Job): Job {
    writeFileSync(join(this.dir, `${job.id}.json`), JSON.stringify(job, null, 2))
    return job
  }

  get(id: string): Job {
    const p = join(this.dir, `${id}.json`)
    if (!existsSync(p)) throw new Error(`找不到任务 ${id}`)
    return JSON.parse(readFileSync(p, 'utf8'))
  }

  list(): Job[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as Job)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** Runs `work` under the parallelism limit, persisting status transitions. */
  start(job: Job, work: (job: Job) => Promise<Partial<Job>>): Promise<Job> {
    this.save({ ...job, status: 'queued' })
    const p = (async () => {
      await this.sem.acquire()
      let current: Job = this.save({ ...job, status: 'running', startedAt: new Date().toISOString() })
      try {
        const patch = await work(current)
        current = { ...current, ...patch, status: 'done' }
      } catch (err) {
        const e = err as Error & { detail?: string }
        current = { ...current, status: 'failed', error: e.detail ? `${e.message}\n${e.detail}` : e.message }
      } finally {
        this.sem.release()
      }
      current.finishedAt = new Date().toISOString()
      this.running.delete(job.id)
      return this.save(current)
    })()
    this.running.set(job.id, p)
    return p
  }

  /** Waits up to `seconds` for a job started in this process; returns the latest record. */
  async wait(id: string, seconds: number): Promise<Job> {
    const p = this.running.get(id)
    if (p && seconds > 0) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([p, new Promise((r) => (timer = setTimeout(r, seconds * 1000)))])
      clearTimeout(timer)
    }
    const job = this.get(id)
    if ((job.status === 'running' || job.status === 'queued') && !this.running.has(id)) {
      return { ...job, status: 'failed', error: '执行该任务的进程已退出（任务随 MCP 服务一起结束），请重新派发' }
    }
    return job
  }
}
