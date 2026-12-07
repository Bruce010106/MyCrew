import { request } from 'node:http'
import type { Crew } from './crew.js'
import type { Job } from './jobs.js'
import { hubRules } from './rules.js'

/**
 * The crew operations behind the MCP tools, each returning the text the hub reads.
 * `localOps` runs them in this process. `remoteOps` forwards them to a long-lived host (the crew web
 * server), so background jobs survive the end of a hub turn: a headless `claude -p` exits after each
 * reply and would take an in-process job down with it.
 */
export interface CrewOps {
  team(): Promise<string>
  ask(a: { question: string; role?: string; background?: string; files?: string[]; wait_seconds: number }): Promise<string>
  dual_plan(a: { request: string; background?: string; role?: string }): Promise<string>
  dispatch(a: { task: string; interface?: string; acceptance?: string; related?: string; base?: string; role?: string; wait_seconds: number }): Promise<string>
  resume(a: { job_id: string; message: string; wait_seconds: number }): Promise<string>
  job(a: { job_id: string; wait_seconds: number }): Promise<string>
  jobs(a: { limit: number }): Promise<string>
  review(a: { base?: string; cwd?: string; key?: string }): Promise<string>
  cleanup(a: { job_id: string; delete_branch: boolean }): Promise<string>
}

export type OpName = keyof CrewOps
export const OP_NAMES: OpName[] = ['team', 'ask', 'dual_plan', 'dispatch', 'resume', 'job', 'jobs', 'review', 'cleanup']

export function describeJob(job: Job, diff?: string): string {
  const lines = [`任务 ${job.id}  [${job.status}]  角色 ${job.role} → ${job.agent}`]
  if (job.parentId) lines.push(`追加自：${job.parentId}`)
  if (job.branch) lines.push(`分支：${job.branch}  工作树：${job.worktree}`)
  if (job.status === 'queued' || job.status === 'running') lines.push('还在运行，稍后用 crew_job 再取（可设 wait_seconds 等待）。')
  if (job.error) lines.push(`\n失败原因：\n${job.error}`)
  if (job.result) lines.push(`\n## 回复\n${job.result}`)
  if (job.diffStat) lines.push(`\n## 改动统计\n${job.diffStat}`)
  if (diff) lines.push(`\n## Diff\n\`\`\`diff\n${diff}\n\`\`\``)
  return lines.join('\n')
}

export function localOps(crew: Crew): CrewOps {
  const settle = async (job: Job, waitSeconds: number) => {
    const d = await crew.jobDetail(job.id, waitSeconds)
    return describeJob(d.job, d.diff)
  }
  return {
    async team() {
      return `${JSON.stringify(crew.team(), null, 2)}\n\n${hubRules(crew.config)}`
    },
    async ask(a) {
      const { job } = crew.ask({ question: a.question, role: a.role, background: a.background, files: a.files })
      return settle(job, a.wait_seconds)
    },
    async dual_plan(a) {
      const { job, guide } = crew.dualPlan(a)
      return `已在后台启动：${job.id}（${job.role} → ${job.agent}）\n\n${guide}`
    },
    async dispatch(a) {
      const { wait_seconds, ...input } = a
      const { job } = await crew.dispatch(input)
      return settle(job, wait_seconds)
    },
    async resume(a) {
      const { job } = crew.resume(a.job_id, a.message)
      return settle(job, a.wait_seconds)
    },
    async job(a) {
      const d = await crew.jobDetail(a.job_id, a.wait_seconds)
      return describeJob(d.job, d.diff)
    },
    async jobs(a) {
      return (
        crew.jobs
          .list()
          .slice(0, a.limit)
          .map((j) => `${j.id}  ${j.status.padEnd(7)}  ${j.kind.padEnd(9)} ${j.role}→${j.agent}  ${j.createdAt}`)
          .join('\n') || '（暂无任务）'
      )
    },
    async review(a) {
      const r = await crew.review(a)
      const verdictText = { pass: '✅ 通过', changes_requested: '❌ 需要修改', escalated: '⏸ 已到轮数上限，交给用户拍板' }[r.verdict]
      const lines = [`第 ${r.round} 轮审查：${verdictText}`, r.summary ?? '']
      if ('effort' in r && r.sensitiveFiles.length) lines.push(`涉及敏感文件，审查深度提高到 ${r.effort}：${r.sensitiveFiles.join(', ')}`)
      if (r.blocking.length) {
        lines.push(`\n## 阻断问题\n${r.blocking.map((f, i) => `${i + 1}. ${f.title}（${f.file ?? ''}）\n   触发：${f.scenario}\n   建议：${f.fix ?? ''}`).join('\n')}`)
      }
      if (r.suggestions.length) lines.push(`\n## 建议（不挡上线）\n${r.suggestions.map((f, i) => `${i + 1}. ${f.title}（${f.file ?? ''}）`).join('\n')}`)
      if (r.verdict === 'escalated') {
        lines.push(
          r.notified ? '\n已推送飞书，请停下等待用户决定。' : `\n未能推送通知${'notifyError' in r && r.notifyError ? `（${r.notifyError}）` : '（未配置）'}，请直接询问用户。`,
        )
      }
      return lines.filter(Boolean).join('\n')
    },
    async cleanup(a) {
      return JSON.stringify(await crew.cleanup(a.job_id, a.delete_branch))
    },
  }
}

/** Forwards every operation to `<url>/crew/<op>` on the crew host (no client timeout: crew_ask may wait for minutes). */
export function remoteOps(url: string, token: string): CrewOps {
  const call = (op: OpName) => (args: unknown) =>
    new Promise<string>((resolve, reject) => {
      const body = JSON.stringify(args ?? {})
      const req = request(
        new URL(`crew/${op}`, url.endsWith('/') ? url : `${url}/`),
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-crew-token': token, 'content-length': Buffer.byteLength(body) } },
        (res) => {
          let raw = ''
          res.setEncoding('utf8')
          res.on('data', (c) => (raw += c))
          res.on('end', () => {
            let data: { text?: string; error?: string } = {}
            try {
              data = JSON.parse(raw)
            } catch {}
            if (res.statusCode === 200 && typeof data.text === 'string') resolve(data.text)
            else reject(new Error(data.error ?? `crew 网页服务返回 ${res.statusCode}`))
          })
        },
      )
      req.on('error', (e) => reject(new Error(`连不上 crew 网页服务（${e.message}），它可能已经关闭`)))
      req.end(body)
    })
  return Object.fromEntries(OP_NAMES.map((op) => [op, call(op)])) as unknown as CrewOps
}
