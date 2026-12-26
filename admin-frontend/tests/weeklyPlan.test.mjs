import test from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { candidates, checkPlan, propose, weeklyFields, weeklyNow, weeklyPublication } from '../src/pages/AIQuery/weeklyRules.ts'

const topic = { id: 'point:5', name: '考点', questions: [{ id: 20, stem: '第一题？', wrong_option: 'B' }] }
const facts = {
  weekly_scope: { org_id: 2, topic_id: topic.id }, members: 3, windows: [],
  audience_key: 'a'.repeat(64), audience_count: 5,
  articles: [{ id: 1, name: '其他', linked: false, unread: 3 }, { id: 2, name: '教材', linked: true, unread: 2 }],
  questions: [{ id: 20, name: '原题' }, { id: 21, name: '第一 题!' }, { id: 22, name: '新题' }],
}
const range = [dayjs('2050-07-01 09:00'), dayjs('2050-07-02 12:00')]
const draft = { title: '专题', orgId: 2, ids: [22], members: 3, topic, range, paper: 9,
  audienceKey: facts.audience_key, audienceCount: facts.audience_count,
  description: '阅读', minutes: 25, mandatory: false }

test('周报日期与日程以北京时间为准，跨年不受浏览器时区影响', () => {
  assert.equal(weeklyNow(Date.parse('2026-12-31T17:22:33Z')).format('YYYY-MM-DD HH:mm:ss'), '2027-01-01 01:22:33')
})

test('周报组卷排除跨组织原题和重复题干，组织不符或服务器未支持时不回落到普通题库', () => {
  assert.deepEqual(candidates('paper', facts, 2, topic).map(x => x.id), [22])
  assert.deepEqual(candidates('paper', facts, 3, topic), [])
  assert.deepEqual(candidates('paper', facts, 2), [])
  assert.deepEqual(candidates('task', {...facts, weekly_scope: undefined}, 2, topic), [])
})

test('只默认选中关联且有人未读的教材，允许手动替换，候选不足时不补无关题', () => {
  assert.deepEqual(propose('task', facts.articles, topic), [2])
  assert.deepEqual(propose('task', facts.articles.slice(0, 1), topic), [])
  assert.deepEqual(propose('paper', candidates('paper', facts, 2, topic), topic), [22])
  assert.equal(checkPlan('task', { ...draft, ids: [1] }, facts), undefined)
})

test('发布前核对影响人数、候选和组织日程，变更、范围错误及重复选题均需停止', () => {
  assert.equal(checkPlan('exam', draft, facts), undefined)
  assert.ok(checkPlan('exam', draft, {...facts, members: 4}))
  assert.ok(checkPlan('paper', {...draft, orgId: 9}, facts))
  assert.ok(checkPlan('paper', {...draft, ids: [22, 22]}, facts))
  assert.ok(checkPlan('exam', draft, {...facts, questions: []}))
  assert.ok(checkPlan('exam', draft, {...facts, windows: [{start:'2050-07-02 10:00',end:'2050-07-02 13:00'}]}))
  assert.equal(checkPlan('exam', draft, {...facts, windows: [{start:'2050-07-02 12:00',end:'2050-07-02 13:00'}]}), undefined)
})

test('可见账号与评估学员分开核对，人数相同但名单变化或缺少范围信息时也停止发布', () => {
  for (const [kind, plan] of [['task', { ...draft, ids: [2] }], ['exam', draft]]) {
    assert.equal(checkPlan(kind, plan, facts), undefined)
    assert.ok(checkPlan(kind, plan, { ...facts, audience_count: 6 }))
    assert.ok(checkPlan(kind, plan, { ...facts, audience_key: 'b'.repeat(64) }))
    assert.ok(checkPlan(kind, { ...plan, audienceKey: 'bad' }, { ...facts, audience_key: 'bad' }))
    assert.ok(checkPlan(kind, { ...plan, audienceKey: undefined }, { ...facts, audience_key: undefined }))
    assert.ok(checkPlan(kind, { ...plan, audienceCount: undefined }, { ...facts, audience_count: undefined }))
    assert.ok(checkPlan(kind, { ...plan, audienceCount: 1 }, { ...facts, audience_count: 1 }))
  }
})

test('无论是否跟踪，周报发布都提交原始名单指纹和经核对的完整草稿条件', () => {
  for (const track of [false, true]) {
    const expected = { org_id: 2, expected_members: 3, expected_audience: facts.audience_key, confirmed: true, track }
    const task = { ...draft, title: ' 专题 ', ids: [2, 1], mandatory: true }
    assert.deepEqual(weeklyPublication('task', 7, task, null, track), {
      ...expected, kind: 'task', activity_id: 7, topic_id: null,
      preview: { title: '专题', ids: [2, 1], start: '2050-07-01', end: '2050-07-02', description: '阅读', mandatory: true },
    })
    assert.deepEqual(weeklyPublication('exam', 8, draft, topic.id, track), {
      ...expected, kind: 'exam', activity_id: 8, topic_id: topic.id,
      preview: { title: '专题', ids: [22], start: '2050-07-01 09:00:00', end: '2050-07-02 12:00:00', paper_id: 9, minutes: 25 },
    })
  }
})

test('周报默认保存草稿，只有一个指定组织，试卷发布与安排练习严格分开', () => {
  const task = weeklyFields('task', {...draft, ids:[2]})
  assert.equal(task.org_id, 2)
  assert.equal(task.is_mandatory, false)
  assert.ok(!('status' in task))
  const paper = weeklyFields('paper', draft)
  assert.deepEqual(paper.question_ids, [{question_id:22,score:5}])
  assert.ok(!('org_id' in paper || 'assignee_ids' in paper || 'status' in paper))
  const exam = weeklyFields('exam', draft)
  assert.equal(exam.test_type, 'practice')
  assert.equal(exam.assignee_type, 'org')
  assert.deepEqual(exam.assignee_ids, [2])
  assert.equal(exam.paper_id, 9)
  assert.equal(exam.max_attempts, 1)
  assert.ok(!('status' in exam))
})
