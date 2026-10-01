/**
 * AI 悬浮窗的状态与几何计算（纯函数，不依赖 wx.*，可在 node 里直接测）。
 *
 * 为什么状态不放在组件里：小程序每个页面是独立的组件树，
 * <ai-float /> 在新页面是**新实例**，组件内部 state 无法跨页保持。
 * 所以状态统一放在 app.globalData.aiFloat，本文件只提供纯函数来读写它。
 */

/** 小球直径(px)。与 ai-float/index.wxss 的 .af-robot.s2 尺寸必须一致。 */
const BALL_SIZE = 56
/** 离屏幕边缘的最小间距(px) */
const MARGIN = 12
/** 默认落点：右侧偏上，避开右下角的操作区(成绩/记录卡片、答题按钮、语音胶囊) */
const DEFAULT_Y = 200

function defaultState() {
  return {
    open: false,
    collapsed: true,
    dismissed: false,              // 球旁边那个小 ✕ 点了之后为 true:球和面板都不显示
    pos: { x: 0, y: DEFAULT_Y },   // x 由 clampPos 按实际屏宽补上
    messages: [],
    lastAnswer: '',
    sending: false
  }
}

/**
 * 把小球位置夹进可达范围。x/y 都会夹。
 *  位置是持久化的(globalData)，换机型(屏更窄/更矮)后旧坐标可能落到屏幕外，必须夹紧。
 * 默认落点取**右下**贴边(x=maxX)，因为这里有屏宽信息、比固定 x 更稳。
 */
function clampPos(pos, geo) {
  const g = geo || {}
  const w = Number(g.areaW) || 375
  const h = Number(g.areaH) || 700
  const size = Number(g.ballSize) || BALL_SIZE
  const m = g.margin == null ? MARGIN : Number(g.margin)
  const maxX = Math.max(m, w - size - m)
  const maxY = Math.max(m, h - size - m)

  const rawX = pos && Number(pos.x)
  const rawY = pos && Number(pos.y)
  const x = Number.isFinite(rawX) ? Math.min(Math.max(rawX, m), maxX) : maxX
  const y = Number.isFinite(rawY) ? Math.min(Math.max(rawY, m), maxY) : DEFAULT_Y
  return { x: Math.round(x), y: Math.round(y) }
}

/**
 * 松手吸附:按球的**中心**落在屏幕左半还是右半,吸到对应的边。
 * 只改 x,y 仍按 clampPos 夹紧(用户拖动的高度要保留)。
 */
function snapPos(pos, geo) {
  const g = geo || {}
  const w = Number(g.areaW) || 375
  const size = Number(g.ballSize) || BALL_SIZE
  const m = g.margin == null ? MARGIN : Number(g.margin)
  const maxX = Math.max(m, w - size - m)
  const rawX = pos && Number(pos.x)
  const center = (Number.isFinite(rawX) ? rawX : maxX) + size / 2
  const snappedX = center < w / 2 ? m : maxX
  return clampPos({ x: snappedX, y: pos && pos.y }, g)
}

/** 追加一条消息，返回**新** state（不改原对象，避免 setData 前后引用相同导致不刷新） */
function appendMessage(state, msg) {
  const s = state || defaultState()
  const messages = (s.messages || []).concat([msg])
  const next = Object.assign({}, s, { messages })
  if (msg && msg.role === 'assistant') next.lastAnswer = msg.content || ''
  return next
}

/** 最后一条助手回复的文本（收起成小球时气泡里显示它） */
function lastAssistantText(state) {
  const list = (state && state.messages) || []
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].role === 'assistant' && list[i].content) return list[i].content
  }
  return ''
}

/** 展开/收起。收起 = collapsed=true(球)，展开 = open=true(面板) */
function toggleOpen(state, open) {
  const s = state || defaultState()
  return Object.assign({}, s, { open: !!open, collapsed: !open })
}

/**
 * 完全关闭（球旁边那个小 ✕）。
 *  与"收起"是两件事：收起 → 回到球；关闭 → 球和面板都不显示。
 * **不清空对话** —— 再从底部 AI 按钮打开时，之前的问答还在。
 */
function dismiss(state) {
  const s = state || defaultState()
  return Object.assign({}, s, { open: false, collapsed: true, dismissed: true })
}

/** 重新打开（底部中间的 AI 按钮调用）：取消关闭标记并直接展开面板 */
function reopen(state) {
  const s = state || defaultState()
  return Object.assign({}, s, { open: true, collapsed: false, dismissed: false })
}

/* ── 跨页唤醒:订阅 / 通知 ────────────────────────────────────────────
   为什么需要它:custom-tab-bar 在 page 之外渲染,`getCurrentPages()` 拿不到页面
   (本项目已确认过),所以 tabBar 点中间那格时**没法直接调页面/组件的方法**。
   改用订阅:每页的 <ai-float> attached 时订阅,组件改状态时 notify,
   这样"点底部 AI 按钮 → 当前页的面板打开"就成立了,且不依赖 switchTab 的时机。 */
const _subs = []

/** 订阅状态变化,返回退订函数。组件 attached 订阅、detached 退订。 */
function subscribe(fn) {
  if (typeof fn !== 'function') return function () {}
  _subs.push(fn)
  return function unsubscribe() {
    const i = _subs.indexOf(fn)
    if (i >= 0) _subs.splice(i, 1)
  }
}

/** 把新状态推给所有订阅者。某个订阅者抛错不能连累其他订阅者。 */
function notify(state) {
  _subs.slice().forEach((fn) => {
    try {
      fn(state)
    } catch (e) {
      // 单个订阅者出错不影响其余订阅者
    }
  })
}

module.exports = {
  BALL_SIZE,
  MARGIN,
  DEFAULT_Y,
  defaultState,
  clampPos,
  snapPos,
  appendMessage,
  lastAssistantText,
  toggleOpen,
  dismiss,
  reopen,
  subscribe,
  notify
}
