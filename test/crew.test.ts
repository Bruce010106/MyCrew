import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Crew } from '../src/core/crew.ts'
import { parseFindings } from '../src/core/review.ts'

const CONFIG = `
version: 1
agents:
  demo: { kind: mock }
roles:
  advisor: { agent: demo, access: readonly }
  worker: { agent: demo, access: worktree }
  reviewer: { agent: demo, access: readonly }
review:
  base: main
  maxRounds: 2
  sensitivePaths: ["**/auth/**"]
  sensitiveEffort: xhigh
`

function repo() {
  const dir = mkdtempSync(join(process.env.CREW_TEST_TMP ?? tmpdir(), 'crew-'))
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir })
  g('init', '-q', '-b', 'main')
  g('config', 'user.email', 'test@example.com')
  g('config', 'user.name', 'test')
  writeFileSync(join(dir, 'crew.yaml'), CONFIG)
  writeFileSync(join(dir, 'README.md'), '# demo\n')
  g('add', '.')
  g('commit', '-qm', 'init')
  return { dir, g }
}

test('blocking finding without a trigger scenario is downgraded', () => {
  const { findings } = parseFindings(
    '```json\n{"findings":[{"severity":"blocking","title":"a"},{"severity":"blocking","title":"b","scenario":"x"}]}\n```',
  )
  assert.deepEqual(findings.map((f) => f.severity), ['suggestion', 'blocking'])
})

test('ask / dispatch / resume / cleanup with mock agents', async () => {
  const { dir } = repo()
  const crew = await Crew.open(dir)

  const asked = await crew.ask({ question: '要不要用 SQLite？' }).done
  assert.equal(asked.status, 'done')
  assert.match(asked.prompt, /要不要用 SQLite/)
  assert.match(asked.result!, /^MOCK/)

  const plan = crew.dualPlan({ request: '重做存储层' })
  assert.equal((await plan.done).kind, 'dual_plan')
  assert.match(plan.guide, /需要用户拍板/)

  const { job, done } = await crew.dispatch({ task: '写一个模块', acceptance: '有文件' })
  const finished = await done
  assert.equal(finished.status, 'done', finished.error)
  assert.ok(existsSync(join(job.worktree!, 'CREW_MOCK.md')))
  const detail = await crew.jobDetail(job.id)
  assert.match(detail.diff!, /CREW_MOCK\.md/)
  assert.ok(!existsSync(join(dir, 'CREW_MOCK.md')), 'main checkout must stay untouched')

  const resumed = await crew.resume(job.id, '再补充一点').done
  assert.equal(resumed.parentId, job.id)
  assert.equal(resumed.sessionId, finished.sessionId)

  await crew.cleanup(job.id, true)
  assert.ok(!existsSync(job.worktree!))
  assert.match(readFileSync(join(dir, '.git/info/exclude'), 'utf8'), /\/\.crew\//)
})

test('review gate: suggestions pass, blocking escalates after max rounds', async () => {
  const { dir, g } = repo()
  const crew = await Crew.open(dir)
  g('checkout', '-qb', 'feature')

  writeFileSync(join(dir, 'ok.ts'), 'export const ok = 1\n')
  const pass = await crew.review()
  assert.equal(pass.verdict, 'pass')
  assert.equal(pass.suggestions.length, 1)

  execFileSync('mkdir', ['-p', join(dir, 'src/auth')])
  writeFileSync(join(dir, 'src/auth/login.ts'), '// MOCK_BLOCK\n')
  const r2 = await crew.review()
  assert.equal(r2.verdict, 'escalated', 'round 2 of 2 with a blocking finding must escalate')
  assert.equal(r2.round, 2)
  assert.deepEqual(r2.sensitiveFiles, ['src/auth/login.ts'])
  assert.equal(r2.notified, false)
})
