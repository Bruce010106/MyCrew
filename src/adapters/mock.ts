import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Adapter, RunRequest, RunResult } from './types.js'

/** Offline adapter for tests and demos. Reviewer prompts containing MOCK_BLOCK yield a blocking finding. */
export class MockAdapter implements Adapter {
  readonly kind = 'mock'
  readonly canWrite = true
  readonly canReadFiles = true

  async run(req: RunRequest): Promise<RunResult> {
    const sessionId = req.resumeId ?? `mock-${Date.now().toString(36)}`
    if (req.prompt.includes('"findings"')) {
      const blocking = req.prompt.includes('MOCK_BLOCK')
      const findings = blocking
        ? [{ severity: 'blocking', category: '丢数据', file: 'x', title: '模拟阻断', scenario: '同时写入时覆盖' }]
        : [{ severity: 'suggestion', file: 'x', title: '模拟建议' }]
      return { text: '```json\n' + JSON.stringify({ summary: 'mock review', findings }) + '\n```', sessionId }
    }
    if (req.access === 'worktree') {
      writeFileSync(join(req.cwd, 'CREW_MOCK.md'), `# mock worker\n\n${req.prompt.slice(0, 500)}\n`)
      return { text: '已在工作树写入 CREW_MOCK.md（mock）', sessionId }
    }
    return { text: `MOCK 回答：${req.prompt.split('\n').find((l) => l.trim()) ?? ''}`, sessionId }
  }
}
