/**
 * 适老化「关怀模式」状态与映射中枢。
 *
 * 设计要点:
 * - 全部状态存本地 storage,无需后端参与,切换即时生效;
 * - 页面调用 applyCare(page) 应用状态,往根元素挂 `care care-fs-N` 类,
 *   由 care-mode.wxss 里的 --care-scale 变量驱动全站字号缩放;
 *    applyCare 是普通模块函数,由调用方显式传入页面实例,不依赖 Behavior 的方法合并
 *   ——Behavior 定义里只有 data / properties / methods / 生命周期名是"合法字段",
 *   顶层写的自定义函数会被框架丢弃(踩过一次:this.refreshCare is not a function);
 * - 语音音色/语速由本模块映射为 edge-tts 的 rate 字符串。
 */

const STORAGE_KEY_MODE = 'careMode'
const STORAGE_KEY_FONT = 'careFontScale'
const STORAGE_KEY_RATE = 'careSpeechRate'
const STORAGE_KEY_AUTOREAD = 'careAutoRead'
const STORAGE_KEY_MSG_SEEN = 'careMsgLastSeen'
const STORAGE_KEY_HINT = 'careHintShown'

// 字号五档:倍率
const FONT_SCALES = [1, 1.15, 1.3, 1.45, 1.6]
const FONT_LABELS = ['标准', '较大', '大', '特大', '超大']

// 语速五档:对应 edge-tts 的 rate 参数
const RATE_STRINGS = ['-40%', '-20%', '+0%', '+20%', '+40%']
const RATE_LABELS = ['最慢', '较慢', '正常', '较快', '最快']

const DEFAULT_LEVEL = 3   // 默认第 3 档(标准 / 正常)

// 底部 tab 的**列表项**由 custom-tab-bar 组件自己维护(TAB_LIST)——
// 那里需要 {pagePath,text,iconPath} 对象;本模块只负责算"当前该选第几个"(见 TAB_KEYS)。
// 关怀模式下整条 tabBar 不渲染,所以本模块在关怀模式下不参与 tab 状态。

function clampLevel(v) {
  const n = parseInt(v, 10)
  if (!n || n < 1) return DEFAULT_LEVEL
  if (n > 5) return 5
  return n
}

/** 读取当前关怀模式状态 */
function getCareState() {
  return {
    careMode: !!wx.getStorageSync(STORAGE_KEY_MODE),
    fontScale: clampLevel(wx.getStorageSync(STORAGE_KEY_FONT)),
    speechRate: clampLevel(wx.getStorageSync(STORAGE_KEY_RATE)),
    autoRead: wx.getStorageSync(STORAGE_KEY_AUTOREAD) !== false, // 默认开启
  }
}

function setCareMode(on) {
  wx.setStorageSync(STORAGE_KEY_MODE, !!on)
}

function setFontScale(level) {
  wx.setStorageSync(STORAGE_KEY_FONT, clampLevel(level))
}

function setSpeechRate(level) {
  wx.setStorageSync(STORAGE_KEY_RATE, clampLevel(level))
}

function setAutoRead(on) {
  wx.setStorageSync(STORAGE_KEY_AUTOREAD, !!on)
}

/** 字号倍率(用于 rich-text 等无法用 CSS 变量缩放的地方) */
function scaleOf(fontScale) {
  return FONT_SCALES[clampLevel(fontScale) - 1]
}

/** edge-tts 语速字符串 */
function rateStringOf(speechRate) {
  return RATE_STRINGS[clampLevel(speechRate) - 1]
}

/** 根元素 class:关怀模式返回 "care care-fs-3",否则空串 */
function getRootClass(state) {
  const s = state || getCareState()
  return s.careMode ? `care care-fs-${s.fontScale}` : ''
}

// 页面标识 → 标准模式下的 tab 下标(-1 表示该页不在底部导航里)
// 关怀模式没有 tabBar(整条不渲染),所以只有 standard 一列
//
//  下标是**含 AI 助手那格**的 5 格布局:0 首页 / 1 学习 / **2 AI助手(动作,不是页面)** / 3 考试 / 4 我的。
//    中间插格之后 考试 与 我的 各后移一位 —— 忘了改这里会让它们高亮到别的格子上(插格时踩过)。
const TAB_KEYS = {
  index: { standard: 0 },
  learning: { standard: 1 },
  exams: { standard: 3 },
  profile: { standard: 4 },
}

/**
 * 同步标准模式自定义 tabBar 的选中项。
 *
 * 为什么用"显式页名"而不是按路由反查:
 * 自定义 tabBar 组件内部 getCurrentPages() 实测返回空数组(组件在页面树之外),
 * 组件自身无法得知当前是哪一页,必须由页面告诉它。
 *
 *  这里只推 selected,**绝不要推 list**:
 * 组件渲染要的是对象数组({pagePath,text,iconPath}),list 由组件内部的 TAB_LIST 提供。
 * 曾经从页面推过字符串路径数组,把组件列表覆盖成字符串,
 * 导致底部图标与文字全部消失、点击也跳不动。
 *
 * @param {object} page     页面实例(page.getTabBar() 由框架提供)
 * @param {string} [pageKey] index|learning|exams|profile
 * @returns {boolean} 是否拿到 tabBar 实例(拿不到需调用方重试)
 */
function syncTabBar(page, pageKey) {
  if (!page || typeof page.getTabBar !== 'function') return false
  const bar = page.getTabBar()
  if (!bar) return false

  //  careMode 必须**每次都推**:关怀模式下整条 tabBar 靠它决定是否渲染。
  // applyCare() 调的是不带 pageKey 的版本,若这里只在有 pageKey 时才 setData,
  // 组件那份 careMode 会永远停在初始值 false —— tab 栏就藏不掉(踩过)。
  const payload = { careMode: getCareState().careMode }
  const map = pageKey && TAB_KEYS[pageKey]
  if (map) payload.selected = map.standard

  if (!bar.data || Object.keys(payload).some(k => bar.data[k] !== payload[k])) bar.setData(payload)
  return true
}

/**
 * 把当前关怀模式状态应用到某个页面实例。
 *
 * 为什么不写成 Behavior 的方法:Behavior 里顶层定义的自定义函数不会被合并到 Page 上
 * (组件/behavior 的 schema 只认 data / properties / methods / 生命周期名),
 * 页面里 this.refreshCare() 会直接抛 "is not a function"。
 * 这里改成"调用方把页面实例传进来"的普通函数,与框架的合并规则彻底解耦。
 *
 * 幂等:重复调用只是重复 setData,无副作用。
 *
 * @param {object} page 页面实例(在页面方法里就是 this)
 */
function applyCare(page) {
  if (!page || typeof page.setData !== 'function') return
  const s = getCareState()
  const patch = {
    careMode: s.careMode,
    careFontScale: s.fontScale,
    careSpeechRate: s.speechRate,
    careAutoRead: s.autoRead,
    careRootClass: getRootClass(s),
  }
  if (!page.data || Object.keys(patch).some(k => page.data[k] !== patch[k])) page.setData(patch)
  // 自定义 tabBar 可能尚未挂载完成,拿不到实例就稍后重试一次
  if (!syncTabBar(page)) {
    setTimeout(() => syncTabBar(page), 120)
  }
}

// ── 关键结论高亮 ──────────────────────────────────────────────────

// 党建语料里表示"结论 / 要求 / 重点"的高频词
const KEYWORD_RE = /(总之|因此|所以|必须|应当|要求|核心|关键|重点|要义|务必|严禁|指出|强调|牢记|坚持|宗旨|底线|根本|首要)/
// 分句:句末标点或换行
const SENTENCE_RE = /[^。！？；!?;\n]+[。！？；!?;\n]?/g

/**
 * 把 HTML/纯文本中的"关键句"包成红色加粗。
 * 只处理不含 < > 的纯文本片段,避免破坏标签与属性。
 */
function highlightKeySentences(html) {
  const src = String(html || '')
  if (!src) return src
  return src.replace(/([^<>]+)/g, (run) => {
    if (!KEYWORD_RE.test(run)) return run
    return run.replace(SENTENCE_RE, (sent) => {
      if (!sent || !KEYWORD_RE.test(sent)) return sent
      if (!sent.trim()) return sent
      return `<strong style="color:#A32A29;font-weight:bold;">${sent}</strong>`
    })
  })
}

// ── 消息中心 lastSeen(聚合型消息的"新"徽章)────────────────────

function getMsgLastSeen() {
  return wx.getStorageSync(STORAGE_KEY_MSG_SEEN) || {}
}

/** 标记某类消息已读 */
function markMsgSeen(category) {
  const seen = getMsgLastSeen()
  seen[category] = Date.now()
  wx.setStorageSync(STORAGE_KEY_MSG_SEEN, seen)
  return seen
}

module.exports = {
  STORAGE_KEY_MODE,
  STORAGE_KEY_FONT,
  STORAGE_KEY_RATE,
  STORAGE_KEY_AUTOREAD,
  STORAGE_KEY_MSG_SEEN,
  STORAGE_KEY_HINT,
  FONT_SCALES,
  FONT_LABELS,
  RATE_STRINGS,
  RATE_LABELS,
  getCareState,
  setCareMode,
  setFontScale,
  setSpeechRate,
  setAutoRead,
  scaleOf,
  rateStringOf,
  getRootClass,
  syncTabBar,
  applyCare,
  highlightKeySentences,
  getMsgLastSeen,
  markMsgSeen,
}
