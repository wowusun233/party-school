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

module.exports = { optionLabel }
