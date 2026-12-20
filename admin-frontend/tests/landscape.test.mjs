import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseLandscape } from '../src/theme/landscape.ts'

function storage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  }
}

test('新标签页和刷新均避开上一张，刷新还避开本标签页用过的背景', () => {
  const localStorage = storage()
  const tab = { sessionStorage: storage(), localStorage }
  const first = chooseLandscape(tab)
  const second = chooseLandscape({ sessionStorage: storage(), localStorage })
  const refreshed = chooseLandscape(tab)
  assert.equal(new Set([first, second, refreshed]).size, 3)
})

test('浏览器拒绝存储访问时仍能选择背景', () => {
  const blocked = { get sessionStorage() { throw new Error('Access denied') } }
  assert.ok(chooseLandscape(blocked))
})
