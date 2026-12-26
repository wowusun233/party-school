import assert from 'node:assert/strict'
import test from 'node:test'
import { difficultyLabel, excludedParents, irtValue, pct, primaryTopic, rankTopics, revisionLimit, selectPool, studyAdvice, validateTarget } from '../src/pages/Adaptive/data.ts'

const topics = [
  { id: 'point:1', kind: 'manual', prerequisites: [], question_ids: [41], rules: [], mastery: null },
  { id: 'point:2', kind: 'manual', prerequisites: ['point:1'], question_ids: [42], rules: [], mastery: 0.72 },
  { id: 'point:3', kind: 'manual', prerequisites: ['point:2'], question_ids: [], rules: [], mastery: 0, due: 1 },
  { id: 'rule:1', kind: 'rule', prerequisites: [], question_ids: [43], rules: [{ question_id: 30, active_question_id: 43 }], mastery: .5 },
]
const items = [
  { id: 41, topic_ids: ['point:1', 'point:2'], question_type: 'single_choice', revised: true },
  { id: 42, topic_ids: ['point:2'], question_type: 'multi_choice', revised: false },
  { id: 44, topic_ids: ['point:1'], question_type: 'true_false', held: true, revised: true },
  { id: 43, topic_ids: ['rule:1'], question_type: 'single_choice', revised: true },
]
const target = {
  counts: { single_choice: 1, multi_choice: 1, true_false: 0 },
  target_difficulty: 0, seed: 42, min_revised: 1,
}

test('知识图谱排除自身与所有下游节点，防止间接先修环', () => {
  assert.deepEqual([...excludedParents(topics, 'point:1')], ['point:1', 'point:2', 'point:3'])
  assert.deepEqual([...excludedParents(topics, 'point:3')], ['point:3'])
  assert.equal(excludedParents(topics).size, 0)
})

test('从新旧题号均可定位修订考点，不将未知题号指向无关知识点', () => {
  for (const qid of [30, 43]) assert.equal(primaryTopic(topics, null, qid).id, 'rule:1')
  assert.equal(primaryTopic(topics, 'point:1', 0).id, 'point:1')
  assert.equal(primaryTopic(topics, null, 12), undefined)
})

test('学情按掌握概率由低到高排列，保留零值并区分无证据', () => {
  assert.deepEqual(rankTopics(topics).map(t => t.mastery), [0, 0.5, 0.72, null])
  assert.equal(irtValue(-0.001), '0.00')
  assert.equal(irtValue(-0.012), '-0.01')
  assert.equal(pct(0), '0%')
  assert.equal(pct(null), '暂无数据')
})

test('多知识点取并集且不重复计题，隔离题不纳入组卷数量', () => {
  const selected = selectPool(items, ['point:1', 'point:2'])
  assert.equal(selected.total, 2)
  assert.deepEqual(selected.counts, target.counts)
  assert.equal(selected.revised.single_choice, 1)
  assert.equal(selectPool(items, []).total, 3)
  assert.equal(validateTarget(target, selected), undefined)
})

test('遗传组卷的总数、题型、修订题下限和种子均需满足约束', () => {
  const pool = selectPool(items, [])
  assert.match(validateTarget({ ...target, min_revised: 2 }, pool), /修订题/)
  assert.match(validateTarget({ ...target, seed: -1 }, pool), /种子/)
  assert.match(validateTarget({ ...target, target_difficulty: 2.1 }, pool), /难度/)
  assert.match(validateTarget({ ...target, counts: { ...target.counts, true_false: 1 } }, pool), /判断题/)
  assert.match(validateTarget({ ...target, counts: { ...target.counts, true_false: 100 } }, pool), /总题数/)
})

test('难度按题库三档展示，保留精确值供查看', () => {
  assert.deepEqual([-2, -.5, -.49, 0, .49, .5, 2].map(difficultyLabel),
    ['较易', '较易', '适中', '适中', '适中', '较难', '较难'])
  assert.equal(irtValue(-1.23), '-1.23')
})

test('练习建议区分未作答、版本变更、单人数据、需多练和到期复习', () => {
  const t = { question_count: 4, learners: 20, mastery: .35, due: 0 }
  assert.match(studyAdvice({ ...t, mastery: null }), /还没有作答/)
  assert.match(studyAdvice({ ...t, mastery: null, previous_mastery: 0 }), /更新后/)
  assert.match(studyAdvice({ ...t, learners: 1, mastery: 0 }), /仅 1 人/)
  assert.match(studyAdvice(t), /掌握程度偏低/)
  assert.match(studyAdvice({ ...t, mastery: .9, due: 3 }), /到复习时间/)
  assert.match(studyAdvice({ ...t, question_count: 0 }), /暂无可组卷/)
})

test('按题型和范围提示最多能选的修订题，忽略等待审核的旧题', () => {
  const scope = selectPool(items, ['point:1'])
  assert.equal(revisionLimit({ ...target.counts, single_choice: 0, true_false: 1 }, scope), 0)
  assert.equal(revisionLimit({ ...target.counts, single_choice: 2 }, scope), 1)
  assert.equal(revisionLimit({ ...target.counts, single_choice: 2 }, selectPool(items, [])), 2)
})
