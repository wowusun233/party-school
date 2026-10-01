/**
 * 选项字母:A/B/C/D…(纯函数,零依赖)。
 *
 * ⚠️ 必须先把下标转成数字:
 *     `String.fromCharCode(65 + '0')` === `String.fromCharCode('650')` === 'ʊ'
 *     —— 字体里没有这个字符,真机上就表现为**选项圈里空白**(用户 2026-10-01 真机截图)。
 *     WXML 传进来的下标可能是字符串(不同来源:选项数组 / Object.keys / 后端原样返回),所以统一 Number()。
 */
function optionLabel(index) {
  const i = Number(index)
  const n = Number.isFinite(i) && i >= 0 ? Math.floor(i) : 0
  return String.fromCharCode(65 + n)
}

/**
 * 给选项数组的每一项算好字母,**写进数据**(`_label`)。
 *
 * 为什么不让 WXML 去算:真机上 `{{getOptionLabel(optIdx)}}` 这条路试了两轮(几何、包 `<text>`)都还是空圈,
 * 所以字母一律在 JS 侧算好,WXML 退化成 `{{item._label}}` 的哑渲染。
 *
 * 返回**新数组**,不改入参;`null` / `undefined` / 非数组 / 空数组一律给 `[]`(页面里这些来源都可能是空的)。
 * 字符串选项会被包成 `{ text }` —— 直接 spread 一个字符串会得到 `{0:'甲',…}`,
 * WXML 的 `{{item.text || … || item}}` 就会渲染成 `[object Object]`。
 */
function withLabels(options) {
  if (!Array.isArray(options)) return []
  return options.map((opt, i) => {
    const base = (opt && typeof opt === 'object') ? opt : { text: opt }
    return Object.assign({}, base, { _label: optionLabel(i) })
  })
}

module.exports = { optionLabel, withLabels }
