import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const base = mkdtempSync(join(process.env.CREW_TEST_TMP ?? tmpdir(), 'crew-projects-'))
process.env.CREW_HOME = join(base, 'home')
const { NeedsInit, ProjectRegistry, expandPath, projectId } = await import('../src/web/projects.js')

test('projects need crew.yaml unless initialised from the template', () => {
  const reg = new ProjectRegistry()
  const dir = join(base, 'app')
  mkdirSync(dir)
  assert.throws(() => reg.add(dir), NeedsInit)
  const p = reg.add(dir, true)
  assert.ok(existsSync(join(dir, 'crew.yaml')))
  assert.equal(p.id, projectId(dir))
  assert.equal(reg.add(dir).id, p.id, 'adding twice keeps one entry')
  assert.equal(reg.list().length, 1)
  reg.remove(p.id)
  assert.equal(reg.list().length, 0)
})

test('paths must be absolute; ~ expands; missing folders are refused', () => {
  assert.throws(() => expandPath('relative/dir'), /绝对路径/)
  assert.ok(!expandPath('~/x').startsWith('~'))
  const reg = new ProjectRegistry()
  assert.throws(() => reg.add(join(base, 'nope')), /不存在/)
  const f = join(base, 'file.txt')
  writeFileSync(f, '')
  assert.throws(() => reg.add(f), /不存在/)
})
