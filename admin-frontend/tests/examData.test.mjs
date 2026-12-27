import test from 'node:test'
import assert from 'node:assert/strict'
import { examMaximum, paperOptions, parallelLabel, scoreDistribution } from '../src/pages/Tests/examData.ts'

test('选卷每页只取已发布试卷，能选到第 101 份旧卷', async () => {
  const { signal } = new AbortController()
  const papers = Array.from({ length: 101 }, (_, i) => ({ id: 101 - i }))
  const options = await paperOptions(async ({ page, page_size, status }, passedSignal) => {
    assert.equal(passedSignal, signal)
    assert.equal(status, 'published')
    assert.equal(page_size, 100)
    return { items: papers.slice((page - 1) * page_size, page * page_size), total: papers.length }
  }, signal, 'published')
  assert.deepEqual(options, papers)
})

test('切换组织或试卷模式后停止读取后续选项页', async () => {
  const controller = new AbortController()
  await assert.rejects(paperOptions(async ({ page }) => {
    assert.equal(page, 1)
    controller.abort()
    return { items: [{ id: 1 }], total: 2 }
  }, controller.signal), { name: 'AbortError' })
})

test('直接指定多份试卷和试卷组均展示平行套数，单卷不显示', () => {
  assert.equal(parallelLabel({ paper_ids: [11, 2, 1] }), '平行 3 套')
  assert.equal(parallelLabel({ paper_group_id: 3, paper_group_count: 2 }), '平行 2 套')
  assert.equal(parallelLabel({ parallel_count: 4 }), '平行 4 套')
  assert.equal(parallelLabel({ paper_ids: [], parallel_count: 0 }), '')
})

test('成绩分布优先使用答卷满分，兼容缺少满分的旧记录及各分段边界', async () => {
  const rows = [{ score: 10, submit_time: '2026-01-01' }, { score: 50, max_score: 50, submit_time: '2026-01-02' }]
  const maximum = await examMaximum(rows, 9, () => assert.fail('有满分快照时不再查试卷'))
  assert.equal(maximum, 50)
  assert.deepEqual(scoreDistribution(rows, maximum), {
    categories: ['0-10', '10-20', '20-30', '30-40', '40-50'],
    values: [1, 0, 0, 0, 1], axisName: '分数段',
  })
  assert.equal(await examMaximum(rows.slice(0, 1), 9, async id => {
    assert.equal(id, 9)
    return { total_score: 120 }
  }), 120)
  assert.equal(await examMaximum(rows.slice(0, 1), 9, async () => { throw new Error('已删除') }), 100)
})

test('同场试卷满分不同，按各答卷的得分率分段', () => {
  const chart = scoreDistribution([{ score: 15, max_score: 25 }, { score: 30, max_score: 50 }], 25)
  assert.equal(chart.axisName, '得分率 (%)')
  assert.deepEqual(chart.values, [0, 0, 2, 0, 0])
})
