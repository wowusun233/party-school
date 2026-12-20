import assert from 'node:assert/strict'
import test from 'node:test'
import { greeting } from '../src/pages/Dashboard/greeting.ts'

test('仪表盘问候随北京时间切换', () => {
  for (const [time, expected] of [
    ['04:59', '夜深了'], ['05:00', '早上好'], ['10:59', '早上好'],
    ['11:00', '中午好'], ['13:59', '中午好'], ['14:00', '下午好'],
    ['17:59', '下午好'], ['18:00', '晚上好'], ['23:59', '晚上好'],
  ]) {
    assert.equal(greeting(new Date(`2026-06-01T${time}:00+08:00`)).salutation, expected, time)
  }
})

test('北京时间跨年时一并更新问候、日期和星期', () => {
  assert.deepEqual(greeting(new Date('2025-12-31T16:00:00Z')), {
    salutation: '夜深了', date: '2026年1月1日星期四',
  })
})
