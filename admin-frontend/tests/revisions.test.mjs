import assert from 'node:assert/strict'
import test from 'node:test'
import { compareText, choiceKeys } from '../src/pages/Revisions/diff.ts'

test('条文对比单独标出数字和否定词，保留相同语句', () => {
  const [before, after] = compareText('须在15日内提交，不允许延期。', '须在30日内提交，允许延期。')
  assert.deepEqual(before.filter(r => r.changed).map(r => r.text), ['15', '不'])
  assert.deepEqual(after.filter(r => r.changed).map(r => r.text), ['30'])
})

test('增删、重排、长条款和 HTML 原文可以无损还原', () => {
  for (const [a, b] of [
    ['甲乙', '乙甲'], ['', '新增'], ['废止', ''], ['', ''], ['相同', '相同'],
    ['<p>𠮷</p>', '<p>𠮸</p>'], ['开始' + '长'.repeat(8000), '开始' + '短'.repeat(8000)],
  ]) {
    const [before, after] = compareText(a, b)
    assert.equal(before.map(r => r.text).join(''), a)
    assert.equal(after.map(r => r.text).join(''), b)
    const unchanged = rows => rows.filter(r => !r.changed).map(r => r.text).join('')
    assert.equal(unchanged(before), unchanged(after))
  }
})

test('兼容题库中以逗号分隔和紧凑格式存储的多选答案', () => {
  for (const answer of ['AC', 'A,C', 'A， C', ['A', 'C']]) {
    assert.deepEqual(choiceKeys(answer, 'multi_choice'), ['A', 'C'])
  }
  assert.deepEqual(choiceKeys('正确', 'true_false'), ['正确'])
})

test('发布前应有同义改写、条件反转和独立延迟复测', async () => {
  const { quizProblem } = await import('../src/pages/Revisions/diff.ts')
  const group = ['正确', '正确', '错误', '错误'].map((answer, i) => ({ stem: '判断题' + i, answer, analysis: '依据' }))
  assert.equal(quizProblem(group), undefined)
  assert.ok(quizProblem(group.slice(1)))
  assert.ok(quizProblem([group[0], group[2], group[1], group[3]]))
  assert.ok(quizProblem([group[0], group[0], group[2], group[3]]))
})

test('跨套试卷按考试去重，已领卷场次冻结，尚无领卷者的已发布场次单独提示', async () => {
  const { impactSummary } = await import('../src/pages/Revisions/paperImpact.ts')
  const frozen = { id: 5, status: 'published', frozen: true }
  const upcoming = { id: 6, status: 'published', frozen: false }
  const ended = { id: 7, status: 'ended', frozen: false }
  assert.deepEqual(impactSummary([
    { status: 'published', exams: [frozen, upcoming] },
    { status: 'published', exams: [frozen, ended] },
  ]), { exams: 3, frozen: 1, needsCheck: true })
  assert.equal(impactSummary([{ status: 'published', exams: [frozen, ended] }]).needsCheck, false)
  assert.equal(impactSummary([{ status: 'published', exams: [] }]).needsCheck, true)
  assert.equal(impactSummary([]).needsCheck, false)
})
