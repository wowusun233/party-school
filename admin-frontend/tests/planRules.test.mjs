// Run from admin-frontend using Node 24: node --test tests/planRules.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import dayjs from 'dayjs'
import { inScope, initialRange, intent, organizationFor, requestedCount, sameWork, scheduleError } from '../src/pages/AIQuery/planRules.ts'

const orgs = [{ id: 1, name: '25级学生党支部' }, { id: 2, name: '智科25' }, { id: 3, name: '智科251' }]
const now = dayjs('2026-12-19 12:00')

test('仅预选唯一组织，拒绝按年级、重名或混合范围猜测', () => {
  assert.equal(organizationFor('二五级学生支部', orgs), 1)
  assert.equal(organizationFor('给智科251安排考试', orgs), 3)
  assert.equal(organizationFor('本支部', orgs, 2), 2)
  assert.equal(organizationFor('给25级学生布置任务', orgs), undefined)
  assert.equal(organizationFor('本支部和智科251', orgs, 2), undefined)
  assert.equal(organizationFor('本组织', orgs, 8), undefined)
  assert.equal(organizationFor('智科25', [...orgs, { id: 4, name: '智科25' }]), undefined)
})

test('分辨先组卷、用现有试卷考试和发布已有草稿', () => {
  assert.equal(intent('根据本支部错题组卷，再安排下周考试'), 'paper')
  assert.equal(intent('用本组织的试卷安排考试'), 'exam')
  assert.equal(intent('发布上次保存的试卷草稿'), 'paper')
  assert.equal(intent('根据本支部阅读人数最少的文章发布学习任务'), 'task')
  assert.equal(intent('本周考试成绩如何'), undefined)
  for (const query of ['本月创建了几场考试', '已发布考试成绩如何', '不要发布学习任务', '学习任务管理完成率'])
    assert.equal(intent(query), undefined)
})

test('查数据、看安排、咨询操作和否定要求都不打开方案', () => {
  for (const query of [
    '本月本支部学习完成率', '本月各支部学习完成率', '本月本支部逾期未完成的必修任务',
    '查看本周考试安排', '下周考试安排', '查询试卷草稿', '上周已发布的学习任务',
    '学习任务管理情况', '根据已发布的学习任务统计完成率', '本月创建的试卷列表',
    '如何组卷', '怎么创建考试', '我想知道如何发布学习任务', '考试什么时候结束',
    '发布学习任务需要哪些步骤？', '本支部阅读人数最少的文章与学习任务有什么关系',
    '不要帮我生成试卷', '先不安排考试', '暂时不用根据错题组卷', '只看《发布学习任务》的阅读人数',
    '组卷需要什么权限', '统计本月安排考试', '可以安排考试吗？', '管理人员的学习任务',
    '生成本月学习任务完成率报表', '学习任务', '试卷草稿', '拟定方案', '',
  ]) assert.equal(intent(query), undefined, query)
})

test('明确要求办理时按动作选择方案，区分依据和目标', () => {
  for (const [query, expected] of [
    ['可以帮我安排考试吗？', 'exam'], ['请给我出一套题', 'paper'], ['为本支部组织一场考试', 'exam'],
    ['为本支部安排考试', 'exam'], ['用已发布的试卷安排下周考试', 'exam'],
    ['请帮我布置一个学习任务', 'task'], ['根据考试成绩布置学习任务', 'task'],
    ['根据本支部学习情况发布学习任务', 'task'], ['帮我把这个学习任务关闭', 'task'],
    ['从题库抽题生成试卷', 'paper'], ['请 根据 本支部 的 错题 组卷！', 'paper'],
    ['帮我组一套练习卷', 'paper'], ['为本支部新建《考试安排》学习任务', 'task'],
  ]) assert.equal(intent(query), expected, query)
})

test('题量和文章数量支持语音数字与全角输入，不混用单位', () => {
  assert.equal(requestedCount('选十二道错题', 'paper'), 12)
  assert.equal(requestedCount('选二十五道题', 'paper'), 25)
  assert.equal(requestedCount('选２０题', 'paper'), 20)
  assert.equal(requestedCount('两篇文章、三道题', 'task'), 2)
  assert.equal(requestedCount('两篇文章、三道题', 'paper'), 3)
})

test('下周按周一为首日，识别指定星期、半点及跨周日时间', () => {
  assert.equal(initialRange('下周三下午两点半', 'exam', now)[0].format('YYYY-MM-DD HH:mm'), '2026-12-23 14:30')
  assert.equal(initialRange('下周五9:30', 'exam', now)[0].format('YYYY-MM-DD HH:mm'), '2026-12-25 09:30')
  assert.equal(initialRange('下周', 'task', now.add(1, 'day'))[0].format('YYYY-MM-DD'), '2026-12-21')
})

test('校验实际可用考试时长和过期日期，允许当天学习任务', () => {
  assert.ok(scheduleError('exam', [now.subtract(1, 'hour'), now.add(20, 'minute')], 30, now))
  assert.equal(scheduleError('exam', [now, now.add(30, 'minute')], 30, now), undefined)
  assert.ok(scheduleError('task', [now, now.subtract(1, 'day')], 0, now))
  assert.equal(scheduleError('task', [now, now], 0, now), undefined)
})

test('复核全部发放对象，拒绝空范围、个人或混合越界组织', () => {
  const assigned = (...ids) => ({ assignments: ids.map(assignee_id => ({ assignee_type: 'org', assignee_id })) })
  assert.equal(inScope('exam', assigned(1, 3), orgs), true)
  assert.equal(inScope('exam', assigned(1, 9), orgs), false)
  assert.equal(inScope('exam', assigned(), orgs), false)
  assert.equal(inScope('exam', { assignments: [{ assignee_type: 'user', assignee_id: 1 }] }, orgs), false)
  assert.equal(inScope('task', { org_id: 3, content_items: [] }, orgs), false)
})

test('等待五秒后仍能确认同一任务，组织、资料、日期或必修设置变更则需重新核对', () => {
  const task = {
    id: 6, title: '阅读任务', status: 'active', org_id: 2, assigned_by: 8, is_mandatory: true,
    start_date: '2026-12-19', end_date: '2026-12-25', remaining_seconds: 100,
    task_state: { remaining_seconds: 100 }, content_items: [{ content_id: 12, title: '专题', study: { remaining_seconds: 60 } }],
  }
  const later = { ...task, remaining_seconds: 95, task_state: { remaining_seconds: 95 },
    content_items: [{ ...task.content_items[0], study: { remaining_seconds: 55 } }] }
  assert.equal(sameWork('task', task, later), true)
  for (const change of [{ org_id: 1 }, { content_items: [] }, { end_date: '2026-12-26' }, { is_mandatory: false }])
    assert.equal(sameWork('task', task, { ...later, ...change }), false)
})

test('复核试题与考试分配，忽略发放顺序并识别改题、换卷和范围变化', () => {
  const paper = { id: 8, questions: [{ question_id: 1, stem: '题目', score: 5 }] }
  assert.equal(sameWork('paper', paper, { ...paper, questions: [{ ...paper.questions[0], score: 8 }] }), false)
  const a = { assignee_type: 'org', assignee_id: 4 }, b = { ...a, assignee_id: 5 }
  const exam = { id: 9, paper_id: 8, assignments: [a, b] }
  assert.equal(sameWork('exam', exam, { ...exam, assignments: [b, a] }), true)
  assert.equal(sameWork('exam', exam, { ...exam, assignments: [a] }), false)
  assert.equal(sameWork('exam', exam, { ...exam, paper_id: 9 }), false)
})
