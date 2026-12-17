/**
 * AI 跳转按钮的路径白名单（前端）。
 *
 *  必须与后端 `backend/app/services/ai_pages.py` 的 PAGES 完全一致（路径 + 参数名）。
 *    `miniprogram/tests/definitions.test.js` 的 D 段会比对两边，防止只改一边造成漂移。
 *
 * 为什么单独成文件、而不是写在各组件里：
 *   标准版（ai-float）和关怀版（care-ai-sheet）都要用这份白名单。
 *    早先它硬编码在 ai-float 里，D 段也只能从那个文件抠路径 ——
 *    加第二个组件时 D 段会**静默失效**（还在抠旧文件，新组件的白名单没人管）。
 *    抽到这里之后，D 段只需读这一个文件。
 *
 *  后端已经校验过一次，前端**必须再校验一次**：
 *    后端漏了、或响应被缓存，非法路径都可能到这里 —— 而用户点下去就是空白页。
 */

/** 所有允许跳转的页面（与后端 PAGES 一致） */
const AI_PATHS = [
  '/pages/index/index',
  '/pages/learning/learning',
  '/pages/exams/exams',
  '/pages/profile/profile',
  '/subpkg-learning/task-detail/index',
  '/subpkg-learning/leaderboard/index',
  '/subpkg-exam/test-taking/index',
  '/subpkg-learning/review/index',
  '/subpkg-learning/records/index',
  '/subpkg-exam/results/index',
  '/subpkg-ai/evaluation/index',
  '/subpkg-ai/recommendations/index',
  '/subpkg-learning/content-detail/index'
]

/**
 * 每个页面接受哪些 query 参数（与后端 `params` 声明一致）。
 *  没列出来的页面 = 不接受任何参数。
 *
 * 为什么要有这张表：模型给的 params 是**不可信输入**。原样拼进 URL 等于开放任意 query 注入
 * （它能塞 redirect、admin 之类）。所以只放行这里声明过的键。
 * 后端 `sanitize_actions` 已经过滤过一轮，这里是**第二道**。
 */
const AI_PARAMS = {
  '/subpkg-learning/content-detail/index': ['content_id', 'task_id'],
  '/subpkg-learning/task-detail/index': ['task_id'],
  '/subpkg-exam/test-taking/index': ['mode'],
  '/subpkg-learning/review/index': ['tab']
}

/** 底部 tab 页要用 switchTab，子包页用 navigateTo —— 用错 API 会直接失败 */
const AI_TAB_PATHS = [
  '/pages/index/index',
  '/pages/learning/learning',
  '/pages/exams/exams',
  '/pages/profile/profile'
]

/** 路径是否在白名单里 */
function isAllowed(path) {
  return AI_PATHS.indexOf(path) >= 0
}

/**
 * 过滤参数：只留该页面声明过的键，且只收标量（字符串/数字）。
 * 返回空对象表示"这个页面不该带参数"。
 */
function cleanParams(path, params) {
  const ok = AI_PARAMS[path]
  if (!ok || !params || typeof params !== 'object') return {}
  const out = {}
  for (const k in params) {
    if (ok.indexOf(k) < 0) continue
    const v = params[k]
    if (k === 'mode' && v !== 'practice' || k === 'tab' && v !== 'quiz') continue
    if (typeof v === 'number' && isFinite(v)) out[k] = v
    else if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 64)
  }
  return out
}

/** 用过滤后的参数拼 query（没有有效参数时返回空串） */
function buildQuery(path, params) {
  const clean = cleanParams(path, params)
  const keys = Object.keys(clean)
  if (!keys.length) return ''
  return '?' + keys.map((k) => k + '=' + encodeURIComponent(clean[k])).join('&')
}

/**
 * 跳转到白名单里的页面。**会先校验路径与参数**，非法路径直接返回 false。
 * @returns {boolean} 是否发起了跳转
 */
function goto(path, params) {
  if (!isAllowed(path)) return false
  const url = path + buildQuery(path, params)
  if (AI_TAB_PATHS.indexOf(path) >= 0) {
    wx.switchTab({ url: path })
    return true
  }
  wx.navigateTo({
    url,
    fail: () => wx.showToast({ title: '页面暂时打不开', icon: 'none' })
  })
  return true
}

module.exports = { AI_PATHS, AI_PARAMS, AI_TAB_PATHS, isAllowed, cleanParams, buildQuery, goto }
