// Node 24: node --test tests/managementCommands.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { canUseTool, managementCommand, toolFor, toolTitles } from '../src/pages/AIQuery/managementCommands.ts'

test('菜单名称、惯用指令和语音停顿都能定位到指定页面', () => {
  for (const [text, tool] of [
    ['管理组织与人员', 'organization'], ['管理内容', 'content'], ['题库管理', 'questions'],
    ['请帮我打开一下 数据统计 吧！', 'statistics'], ['学习任务管理', 'tasks'],
    ['进入试卷管理页面', 'papers'], ['考试管理。', 'tests'],
  ]) assert.equal(toolFor(text), tool, text)
})

test('学习分析、否定指令和拟定方案不打开管理面板', () => {
  for (const text of [
    '题库中哪道题错得最多', '本月采集了多少篇文章', '新增人员的学习情况', '本周新增用户学习进度',
    '统计管理人员本月活跃度', '不要打开题库', '请先不要导入人员', '如何添加人员？',
    '根据本支部错题组卷，再安排下周考试', '从题库抽题生成试卷', '新建学习计划，提醒所有人员',
    '根据内容库中阅读人数最少的文章发布学习任务', '新建二支部的考试', '查看本月试卷管理情况',
  ]) assert.equal(toolFor(text), undefined, text)
})

test('查询和咨询中提到管理动作时，不打开抽屉', () => {
  for (const text of [
    '本月本支部学习完成率', '请问怎么导入人员', '可以导入人员吗？', '导入人员的流程',
    '导入人员的记录', '查一下新增人员', '帮我看看新增成员', '新增党员的学习数据',
    '已发布的文章', '本支部导入过的成员', '题库上传结果', '导入人员了吗？', '本支部新增用户情况', '暂不导入试题',
  ]) assert.equal(toolFor(text), undefined, text)
  for (const text of ['可以帮我导入人员吗？', '请导入本支部人员名单']) {
    assert.deepEqual(managementCommand(text), { tool: 'organization', action: 'importPeople' }, text)
  }
})

test('区分 Excel 批量导入、文档识别、手工录题以及新增内容', () => {
  for (const [text, action] of [
    ['批量导入 Excel 试题', 'import'], ['导入 Word 题目', 'recognize'],
    ['AI 识别试题', 'recognize'], ['在题库添加一道选择题', 'new'],
  ]) assert.deepEqual(managementCommand(text), { tool: 'questions', action }, text)
  assert.deepEqual(managementCommand('上传一段视频'), { tool: 'content', create: 'video' })
  assert.deepEqual(managementCommand('新增文章'), { tool: 'content', create: 'article' })
})

test('采集预填保留引号内主题，遵循接口的 40 字限制', () => {
  for (const [text, topic] of [
    ['打开 AI 智能采集', ''], ['智能采集党章学习相关文章，放入学习内容库', '党章学习'],
    ['采集五篇关于党史的文章', '党史'], ['请搜集一些“理论学习 与实践”相关文章', '理论学习 与实践'],
    ['智能采集《如何管理学习任务》相关文章', '如何管理学习任务'],
    ['采集《' + '文'.repeat(41) + '》', '文'.repeat(40)],
  ]) assert.deepEqual(managementCommand(text), { tool: 'content', topic }, text)
})

test('组织与人员分清查看、编辑档案和管理员专属操作', () => {
  for (const [text, action, allowed] of [
    ['管理组织与人员', 'tree', true], ['查看人员名单', 'people', true], ['修改成员资料', 'people', true],
    ['新增人员', 'newPerson', false], ['创建学生支部', 'newOrg', false],
    ['创建支部书记账号', 'secretary', false], ['导入本支部成员', 'importPeople', false],
    ['调动成员', 'move', false], ['修改成员所属组织', 'move', false], ['修改组织名称', 'editOrg', false],
  ]) {
    assert.deepEqual(managementCommand(text), { tool: 'organization', action }, text)
    assert.equal(canUseTool('branch_secretary', 'organization', text), allowed, text)
    assert.equal(canUseTool('admin', 'organization', text), true, text)
  }
})

test('工具可见范围与管理后台路由一致', () => {
  for (const tool of Object.keys(toolTitles)) {
    assert.equal(canUseTool('branch_secretary', tool), !['content', 'questions'].includes(tool))
    assert.equal(canUseTool('super_admin', tool), true)
    assert.equal(canUseTool('admin', tool), true)
    assert.equal(canUseTool('member', tool), false)
    assert.equal(canUseTool(undefined, tool), false)
  }
})
