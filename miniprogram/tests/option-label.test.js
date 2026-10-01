/**
 * 选项字母 A/B/C/D 的护栏(零依赖)。
 *
 * 为什么单独抽出来测:真机上**选项圈里是空的**(用户截图),而代码看着没问题 ——
 * `String.fromCharCode(65 + index)` 只要 index 是字符串就会炸:
 *     65 + '0' === '650'  →  fromCharCode(650) === 'ʊ'(字体里没有 → 圈里空白)
 * WXML 里 `{{getOptionLabel(optIdx)}}` 的下标来源不止一处(选项数组、Object.keys、后端原样返回),
 * 拿到的可能是 '0' 这种字符串,所以必须**先转数字再算**。
 *
 * 追加(2026-10-01 真机二轮反馈,见 Task 20):即使下标修对了、还包了 `<text>`,真机上圈里**还是空的** ——
 * 结论是"在 WXML 里现算字母"这条路本身不可靠。字母现在一律由 `withLabels()` 在 JS 侧算好写进 `_label`,
 * WXML 只渲染 `{{item._label}}`,并给 `<text class="option-label-text">` 显式设 display/line-height/color。
 * D/E 两段就是这条路的护栏(含"页面里每一处 _options 都必须走 withLabels"的源码扫描)。
 */

const fs = require('fs')
const path = require('path')
const { optionLabel, withLabels } = require('../utils/option-label')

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

console.log('D. 选项数据必须自带字母(不再依赖 WXML 表达式)')
// 真机两轮修复都没让圈里出现字母:根因是 `{{getOptionLabel(optIdx)}}` 这条 WXML 表达式在真机不生效。
// 结论:字母在 JS 里算好写进选项数据,WXML 只做 `{{item._label}}` 的哑渲染。
const two = withLabels([{ key: 'A', text: '甲' }, { text: '乙' }])
is(two[1]._label, 'B', '第二个选项 _label = B')
is(two[0]._label, 'A', '第一个选项 _label = A')
is(withLabels([]).length, 0, '空数组不炸')
is(withLabels(null).length, 0, 'null 不炸')
is(withLabels(undefined).length, 0, 'undefined 不炸')
is(withLabels('不是数组').length, 0, '非数组不炸')
is(withLabels([{ text: 'x' }])[0]._label, 'A', '没有 key 的选项也照样有字母')
is(withLabels([{ key: 'A', text: '甲', _selected: true }])[0]._selected, true, '原有字段不能被吃掉(_selected)')
is(withLabels([{ key: 'A', text: '甲' }])[0].key, 'A', '原有字段不能被吃掉(key)')
is(withLabels([{ key: 'D' }, { key: 'D' }, { key: 'D' }])[2]._label, 'C', '字母按位置算,与后端返回的 key 无关')
is(withLabels(['甲', '乙'])[1]._label, 'B', '字符串选项也要有字母')
is(withLabels(['甲', '乙'])[1].text, '乙', '字符串选项被包成 {text},WXML 才渲染得出文字(否则 [object Object])')
const raw = [{ key: 'A', text: '甲' }]
withLabels(raw)
is('_label' in raw[0], false, '不污染入参数组(返回新数组)')

console.log('E. 页面契约:所有 _options 构造点都走 withLabels,WXML 只渲染 item._label')
const PAGE = path.resolve(__dirname, '../subpkg-exam/test-taking')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const pageJs = strip(fs.readFileSync(path.join(PAGE, 'index.js'), 'utf8'))
const pageWxml = fs.readFileSync(path.join(PAGE, 'index.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
const pageWxss = fs.readFileSync(path.join(PAGE, 'index.wxss'), 'utf8')

const builderLines = pageJs.split('\n').filter((l) => /_options\s*:/.test(l))
is(builderLines.length >= 5, true, '答题页至少有 5 处构造 _options(实际 ' + builderLines.length + ')')
const missed = builderLines.filter((l) => !/withLabels\s*\(/.test(l))
is(missed.length, 0, '每一处 _options 都包 withLabels' + (missed.length ? ' —— 漏了: ' + JSON.stringify(missed) : ''))
is(/<text class="option-label-text">\{\{item\._label\}\}<\/text>/.test(pageWxml), true,
  'WXML 渲染 {{item._label}} 且带 option-label-text 类')
is(/getOptionLabel\s*\(/.test(pageWxml), false, 'WXML 里不能再出现 getOptionLabel() 表达式')
is(/\.option-label-text\s*\{[^}]*display:\s*block[^}]*\}/.test(pageWxss), true, '.option-label-text 显式 display:block')
is(/\.option-label-text\s*\{[^}]*line-height:\s*1[;\s]/.test(pageWxss), true, '.option-label-text 显式 line-height:1')
is(/\.option-label-text\s*\{[^}]*color:\s*#6B665C/.test(pageWxss), true, '.option-label-text 显式 color')
is(/\.option-item\.selected\s+\.option-label-text\s*\{[^}]*color:\s*#fff/.test(pageWxss), true, '选中态字母为白字')
is(/\.option-item\.revealed-correct\s+\.option-label-text\s*\{[^}]*color:\s*#fff/.test(pageWxss), true, '核对正确态字母为白字')

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
