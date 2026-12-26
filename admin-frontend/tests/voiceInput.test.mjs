import test from 'node:test'
import assert from 'node:assert/strict'
import { transcript, inputLevel } from '../src/pages/AIQuery/voiceInput.ts'

test('仅在明确的时间范围和统计指标组合中纠正同音字', () => {
  for (const [speech, expected] of [
    ['进 三十 天 的 学习 情况', '近30天的学习情况'],
    ['进 七 天 的 学习 情况', '近7天的学习情况'],
    ['请帮我查看本支部进十四天的学习时长', '请帮我查看本支部近14天的学习时长'],
    ['查询进30天各支部学习完成率', '查询近30天各支部学习完成率'],
    ['最进七天自主练习正确率？', '最近7天自主练习正确率？'],
  ]) assert.equal(transcript(speech), expected, speech)
})

test('不猜测缺失的时间、含糊的指令，也不修改普通句、标题和人名', () => {
  for (const speech of [
    '进山的', '山的学习情况', '进三十天', '进三十的学习情况', '三十天的学习情况',
    '进三十天的学习计划', '进三十天的学习情况汇报群', '进七天酒店', '进一年级',
    '跟进七天的学习情况', '推进三十天的学习情况', '改进七天学习进度',
    '查看《进七天的学习情况》', '王进七天的学习情况', '进三百天的学习情况',
    '那数据统计开数据统计啊啊啊',
  ]) assert.equal(transcript(speech), speech)
})

test('原有日期、名次、题量与时长整理规则仍可用', () => {
  for (const [speech, expected] of [
    ['近 三十 天 的 学习 情况', '近30天的学习情况'],
    ['打开 数据 统计', '打开数据统计'],
    ['前 十 名 和 第 二十一 名', '前10名和第21名'],
    ['两 篇 文章 十五 道题 二十 分钟', '2篇文章15道题20分钟'],
    ['三名学员用七天完成一百二十道题', '三名学员用七天完成一百二十道题'],
  ]) assert.equal(transcript(speech), expected, speech)
})

test('音量显示反映持续的输入强度，静默或单点微弱脉冲不点亮音量条', () => {
  const samples = new Float32Array(2048)
  assert.equal(inputLevel(samples), 0)
  samples[0] = 0.004
  assert.equal(inputLevel(samples), 0)
  const soft = inputLevel(samples.fill(0.01))
  const louder = inputLevel(samples.fill(0.05))
  assert.ok(soft > 0 && soft < louder)
  assert.equal(inputLevel(samples.fill(1)), 100)
})
