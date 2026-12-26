import assert from 'node:assert/strict'
import test from 'node:test'
import { teachingNavigation } from '../src/layouts/teachingNavigation.ts'

function panel(url, role = 'admin') {
  const { pathname, search } = new URL(url, 'https://test.invalid')
  return teachingNavigation(pathname, search, role)
}

test('原列表默认不打开工具，题目和修订链接打开题库中的侧栏', () => {
  for (const path of ['/question-bank', '/exam-papers', '/statistics']) assert.equal(panel(path), undefined)
  assert.deepEqual(panel('/revisions/9?question=3'), { path: '/question-bank', tool: 'revisions' })
  assert.equal(panel('/revisions/new').path, '/question-bank')
  assert.deepEqual(panel('/adaptive?question=7'), { path: '/question-bank', tool: 'graph' })
  assert.equal(panel('/adaptive?tab=unknown').tool, 'graph')
  assert.equal(panel('/REVISIONS//').tool, 'revisions')
  assert.equal(panel('/ADAPTIVE///?tab=paper').path, '/exam-papers')
})

test('按薄弱知识点组卷和查看学习情况均保留试卷列表', () => {
  assert.deepEqual(panel('/adaptive?tab=paper&topic=point%3A16', 'super_admin'), { path: '/exam-papers', tool: 'paper' })
  assert.deepEqual(panel('/adaptive?tab=diagnostics'), { path: '/exam-papers', tool: 'diagnostics' })
})

test('书记和学员没有管理题库和智能组卷的侧栏权限', () => {
  for (const url of ['/revisions', '/adaptive', '/adaptive?tab=paper', '/adaptive?tab=diagnostics']) {
    assert.equal(panel(url, 'branch_secretary'), undefined)
    assert.equal(panel(url, 'member'), undefined)
  }
})
