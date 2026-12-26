import { test } from 'node:test'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { branchOptions } from '../src/pages/Statistics/branchOptions.ts'
import { previewStatistics } from '../assistant-statistics.ts'
import { activitySeries, beijingTime, scoreBands } from '../src/pages/Statistics/chartData.ts'

test('按北京时间跨年补齐近 7 天，缺失日期不沿用前一天人数', () => {
  const now = Date.parse('2026-12-31T16:01:00Z')
  const series = activitySeries([
    { date: '2026-12-31', count: 2 },
    { date: '2026-12-26', count: 7 },
    { date: '2026-12-25', count: 20 },
  ], 7, now)
  assert.deepEqual(series.map(row => row.count), [7, 0, 0, 0, 0, 2, 0])
  assert.equal(series.at(-1).date, '2027-01-01')
  assert.equal(activitySeries([], 30, now).length, 30)
})

test('成绩分布保持五档，空档补零，成绩按分数段顺序显示', () => {
  const rows = scoreBands([{ range: '90-100', count: 2 }, { range: '0-59', count: 3 }])
  assert.deepEqual(rows.map(row => row.count), [3, 0, 0, 0, 2])
})

test('服务端 UTC 创建时间和预览带时区时间一致', () => {
  assert.equal(beijingTime('2026-02-01T16:02:01'), '2026-02-02 00:02')
  assert.equal(beijingTime('2026-02-02T00:02:01+08:00'), '2026-02-02 00:02')
  assert.equal(beijingTime(null), '—')
})

const scope = {
  root_id: 2,
  orgs: [
    { id: 1, name: '上级', parent_id: null },
    { id: 2, name: '本支部', parent_id: 1 },
    { id: 3, name: '另一个支部', parent_id: 1 },
    { id: 8, name: '第一组', parent_id: 4 },
    { id: 4, name: '甲班', parent_id: 2 },
    { id: 5, name: '乙班', parent_id: 2 },
    { id: 9, name: '第一组', parent_id: 5 },
  ],
}

test('书记可选汇总、本级直属或任意深度下级，同名下级带上级路径', () => {
  const choices = branchOptions(scope, 2)
  assert.deepEqual(choices.map(o => o.value), ['all', 2, 4, 5, 8, 9])
  assert.match(choices[0].label, /本级及全部下级/)
  assert.match(choices[1].label, /仅本级/)
  assert.match(choices[4].label, /甲班.*第一组/)
  assert.match(choices[5].label, /乙班.*第一组/)
})

test('未绑定、身份或根组织变化时不展示旧范围，异常组织环不会导致死循环', () => {
  assert.deepEqual(branchOptions(null, 2), [])
  assert.deepEqual(branchOptions(scope, undefined), [])
  assert.deepEqual(branchOptions(scope, 3), [])
  assert.deepEqual(branchOptions({ ...scope, orgs: [] }, 2), [])
  const cyclic = { ...scope, orgs: scope.orgs.map(o => o.id === 2 ? { ...o, parent_id: 8 } : o) }
  assert.equal(branchOptions(cyclic, 2).length, 6)
})

test('离线预览书记汇总和直属范围分别统计，明细、资源和热门内容不越界', () => {
  const db = {
    orgs: scope.orgs,
    users: scope.orgs.map(o => ({ id: o.id + 100, org_id: o.id, role: 'member', status: 'active', username: String(o.id) })),
    tasks: [], contents: [{ id: 1, status: 'published', title: '学习资料', view_count: 109, is_public: true }],
    tests: [], questions: [{ id: 1 }], papers: [{ id: 1 }],
  }
  const stats = (suffix, params) => previewStatistics(db, dayjs(), '/statistics/' + suffix, params)
  const all = { scopeIds: [2, 4, 5, 8, 9] }
  const one = { ...all, org_id: 4 }
  assert.equal(stats('overview', all).total_users, 5)
  assert.equal(stats('overview', { ...all, org_id: 2 }).total_users, 1)
  assert.equal(stats('overview', one).total_users, 1)
  assert.equal(stats('students', one).items[0].user_id, 104)
  assert.throws(() => stats('students/108', one), /未找到/)
  assert.throws(() => stats('students/103', all), /未找到/)
  assert.equal(stats('resources', all).question_total, null)
  assert.equal(stats('resources', {}).question_total, 1)
  assert.equal(stats('learning', {}).top_contents[0].view_count, 109)
  assert.equal(stats('learning', all).top_contents[0].view_count, undefined)
  assert.ok(stats('learning', all).top_contents[0].learner_count <= 5)
})
