import { test } from 'node:test'
import assert from 'node:assert/strict'
import { directQuestion, findMentions, mentionNote, type Member } from '../src/web/mentions.js'

const members: Member[] = [
  { role: 'advisor', displayName: '点子王', access: 'readonly', kind: 'agy' },
  { role: 'worker', displayName: '后端大师', access: 'worktree', kind: 'codex' },
  { role: 'reviewer', displayName: '审查官', access: 'readonly', kind: 'codex' },
]

test('mentions are found by display or role name, in order', () => {
  const m = findMentions('先让@后端大师写，再请 @advisor 和 @审查官 看', members)
  assert.deepEqual(m.map((x) => x.role), ['worker', 'advisor', 'reviewer'])
  assert.deepEqual(findMentions('没有点名', members), [])
})

test('a leading single read-only mention goes straight to that member', () => {
  const t = '@点子王 这个名字怎么样？'
  assert.deepEqual(directQuestion(t, findMentions(t, members)), { member: members[0], question: '这个名字怎么样？' })
  const w = '@后端大师 把接口写了'
  assert.equal(directQuestion(w, findMentions(w, members)), undefined, 'worktree members go through the hub')
  const two = '@点子王 和 @审查官 怎么看'
  assert.equal(directQuestion(two, findMentions(two, members)), undefined)
  const mid = '你看看，然后 @点子王 出方案'
  assert.equal(directQuestion(mid, findMentions(mid, members)), undefined)
})

test('the hub note names the tool for each mentioned member', () => {
  const note = mentionNote(members, 'reviewer')
  assert.match(note, /@点子王.*crew_dual_plan\(role=advisor\)/)
  assert.match(note, /@后端大师.*crew_dispatch\(role=worker\)/)
  assert.match(note, /@审查官.*crew_review/)
  assert.equal(mentionNote([], 'reviewer'), '')
})
