import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { HUB_KEY, saveMemberSettings } from '../src/web/models.js'

const YAML = `# team
version: 1
agents:
  claude: { kind: claude }
  codex: { kind: codex }
roles:
  advisor:            # keeps this comment
    agent: codex
    effort: high
`

test('member settings are written to crew.yaml, comments kept, empty clears', () => {
  const dir = mkdtempSync(join(process.env.CREW_TEST_TMP ?? tmpdir(), 'crew-models-'))
  const file = join(dir, 'crew.yaml')
  writeFileSync(file, YAML)
  let cfg = saveMemberSettings(file, 'advisor', { model: 'gpt-6.2-sol', effort: '' })
  assert.equal(cfg.roles.advisor!.model, 'gpt-6.2-sol')
  assert.equal(cfg.roles.advisor!.effort, undefined)
  const text = readFileSync(file, 'utf8')
  assert.match(text, /# keeps this comment/)
  assert.match(text, /# team/)
  cfg = saveMemberSettings(file, HUB_KEY, { model: 'opus', effort: 'xhigh' })
  assert.equal(cfg.hubModel, 'opus')
  assert.equal(cfg.hubEffort, 'xhigh')
  assert.throws(() => saveMemberSettings(file, 'nobody', { model: 'x' }), /未定义角色/)
  assert.throws(() => saveMemberSettings(file, 'advisor', { model: 'bad name; rm -rf' }), /不合法/)
})

test('only the changed lines differ; flow-style roles still work', () => {
  const dir = mkdtempSync(join(process.env.CREW_TEST_TMP ?? tmpdir(), 'crew-models-'))
  const file = join(dir, 'crew.yaml')
  const src = `version: 1
hub: claude   # lead
agents:
  claude: { kind: claude }
  codex: { kind: codex }
# roles below
roles:
  advisor:            # keeps this comment
    agent: codex
    effort: high      # why high
  worker: { agent: codex, access: worktree }
`
  writeFileSync(file, src)
  saveMemberSettings(file, 'advisor', { model: 'gpt-6.2-sol', effort: 'xhigh' })
  saveMemberSettings(file, HUB_KEY, { model: 'opus' })
  assert.equal(readFileSync(file, 'utf8'), src
    .replace('    agent: codex\n    effort: high      # why high', '    agent: codex\n    model: gpt-6.2-sol\n    effort: xhigh      # why high')
    .replace('hub: claude   # lead\n', 'hub: claude   # lead\nhubModel: opus\n'))
  saveMemberSettings(file, 'advisor', { model: '', effort: '' })
  assert.doesNotMatch(readFileSync(file, 'utf8'), /gpt-6.2-sol|xhigh/)
  const cfg = saveMemberSettings(file, 'worker', { model: 'gpt-6.2-astra' })
  assert.equal(cfg.roles.worker!.model, 'gpt-6.2-astra')
})
