import assert from 'node:assert/strict'
import test from 'node:test'
import { careSizes, parsePreference } from '../src/components/panelPreferences.ts'

test('首次选择版本时关怀版默认用第 2 档，异常偏好也能安全回退', () => {
  assert.deepEqual(parsePreference(null, null), { mode: null, level: 2 })
  assert.deepEqual(parsePreference('unknown', 'invalid'), { mode: null, level: 2 })
  for (const value of [null, '0', '1.5', '7', 'NaN', 'Infinity']) {
    assert.deepEqual(parsePreference('care', value), { mode: 'care', level: 2 })
  }
})

test('关怀版六档逐级放大，切到普通版仍保留选中的档位', () => {
  assert.deepEqual(careSizes, [16, 18, 20, 22, 24, 26])
  for (let level = 1; level <= careSizes.length; level++) {
    for (const mode of ['normal', 'care']) {
      assert.deepEqual(parsePreference(mode, String(level)), { mode, level })
    }
  }
})

test('兼容原关怀版大字和特大字，旧主键优先于历史字号', () => {
  assert.deepEqual(parsePreference('large', 'larger'), { mode: 'care', level: 2 })
  assert.deepEqual(parsePreference('larger', 'large'), { mode: 'care', level: 4 })
  assert.deepEqual(parsePreference('normal', 'large'), { mode: 'normal', level: 2 })
  assert.deepEqual(parsePreference('normal', 'larger'), { mode: 'normal', level: 4 })
})
