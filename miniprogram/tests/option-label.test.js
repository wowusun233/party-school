/**
 * 选项字母 A/B/C/D 的护栏(零依赖)。
 *
 * 为什么单独抽出来测:真机上**选项圈里是空的**(用户截图),而代码看着没问题 ——
 * `String.fromCharCode(65 + index)` 只要 index 是字符串就会炸:
 *     65 + '0' === '650'  →  fromCharCode(650) === 'ʊ'(字体里没有 → 圈里空白)
 * WXML 里 `{{getOptionLabel(optIdx)}}` 的下标来源不止一处(选项数组、Object.keys、后端原样返回),
 * 拿到的可能是 '0' 这种字符串,所以必须**先转数字再算**。
 */

const { optionLabel } = require('../utils/option-label')

let passed = 0, failed = 0
function is(actual, expected, msg) {
  if (actual === expected) { passed++; console.log('  ok   ' + msg) }
  else { failed++; console.log('  FAIL ' + msg + '  期望 ' + JSON.stringify(expected) + ' 实际 ' + JSON.stringify(actual)) }
}

console.log('A. 正常下标')
is(optionLabel(0), 'A', '0 -> A')
is(optionLabel(1), 'B', '1 -> B')
is(optionLabel(3), 'D', '3 -> D')
is(optionLabel(9), 'J', '9 -> J(超过四个也照常往后排)')

console.log('B. ⚠️ 字符串下标(真机空白圈的元凶)')
is(optionLabel('0'), 'A', "字符串 '0' -> A(不能再变成 fromCharCode(650))")
is(optionLabel('2'), 'C', "字符串 '2' -> C")
is(optionLabel(' 1 '), 'B', '带空格的字符串也要能认')

console.log('C. 脏数据不崩、不出怪字符')
is(optionLabel(undefined), 'A', 'undefined -> A(兜底第一项)')
is(optionLabel(null), 'A', 'null -> A')
is(optionLabel(''), 'A', '空串 -> A')
is(optionLabel(NaN), 'A', 'NaN -> A')
is(optionLabel(-1), 'A', '负数 -> A(不产生 @ 之类的怪字符)')
is(optionLabel({}), 'A', '对象 -> A')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
