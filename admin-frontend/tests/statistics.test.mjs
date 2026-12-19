import { test } from 'node:test'
import assert from 'node:assert/strict'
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
