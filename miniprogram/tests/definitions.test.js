/**
 * 定义合法性护栏(零依赖)。
 * 运行:node miniprogram/tests/definitions.test.js
 *
 * 规则:
 *  A. Behavior 定义里只有 data / properties / methods / observers / 生命周期名 是合法字段,
 *     顶层自定义函数会被框架静默丢弃 —— 本项目因此出过 this.refreshCare is not a function。
 *  B. Component 的自定义方法必须写在 methods 里。
 *  C. care-speak-bar 契约:4 个文件齐全、json 声明 component、properties 齐全、方法在 methods 里。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

const ALLOWED_KEYS = new Set([
  'data', 'properties', 'methods', 'behaviors', 'observers', 'options', 'relations',
  'externalClasses', 'lifetimes', 'pageLifetimes', 'definitionFilter',
  'created', 'attached', 'ready', 'moved', 'detached', 'error',
  'onLoad', 'onShow', 'onReady', 'onHide', 'onUnload', 'onRouteDone',
  'onPullDownRefresh', 'onReachBottom', 'onPageScroll', 'onResize',
  'onTabItemTap', 'onShareAppMessage', 'onShareTimeline', 'onAddToFavorites',
  'onSaveExitState',
])

// 小程序的 Component() 是全局注册、不写 module.exports,require 拿到的是空对象,
// 所以要在桩里把定义捕获下来再断言。
let lastComponentDef = null

function stubGlobals() {
  global.Behavior = (def) => def
  global.Component = (def) => { lastComponentDef = def; return def }
  global.wx = new Proxy({}, { get: () => () => undefined })
}

let failed = 0
const ok = (m) => console.log('  ok   ' + m)
const bad = (m) => { failed++; console.log('  FAIL ' + m) }

function scanJs(dir, out) {
  out = out || []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') scanJs(p, out) }
    else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}

console.log('A. Behavior 顶层字段白名单')
stubGlobals()
const behaviorFiles = new Set()
for (const f of scanJs(ROOT)) {
  const src = fs.readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')   // 去注释:文档注释里也有 require 示例
  if (!/\bPage\s*\(/.test(src) || !/behaviors\s*:/.test(src)) continue
  for (const m of src.matchAll(/require\(\s*['"]([^'"]*behaviors\/[^'"]+)['"]\s*\)/g)) {
    behaviorFiles.add(path.resolve(path.dirname(f), m[1]))
  }
}
if (!behaviorFiles.size) bad('没有扫描到任何被页面引用的 Behavior')
for (const bf of behaviorFiles) {
  const def = require(bf)
  const illegal = Object.keys(def).filter((k) => !ALLOWED_KEYS.has(k))
  const rel = path.relative(ROOT, bf)
  if (illegal.length) bad(rel + ' 顶层非法字段(会被框架丢弃): ' + illegal.join(', '))
  else ok(rel + ' 字段合法: ' + Object.keys(def).join(', '))
}

console.log('B. care-speak-bar 组件契约')
const COMP = path.join(ROOT, 'components', 'care-speak-bar')
for (const f of ['index.js', 'index.json', 'index.wxml', 'index.wxss']) {
  if (fs.existsSync(path.join(COMP, f))) ok('存在 ' + f)
  else bad('缺少 components/care-speak-bar/' + f)
}
if (fs.existsSync(path.join(COMP, 'index.json'))) {
  const json = JSON.parse(fs.readFileSync(path.join(COMP, 'index.json'), 'utf8'))
  if (json.component === true) ok('index.json 声明 "component": true')
  else bad('index.json 缺少 "component": true')
}
if (fs.existsSync(path.join(COMP, 'index.js'))) {
  lastComponentDef = null
  require(path.join(COMP, 'index.js'))
  const def = lastComponentDef
  if (!def) {
    bad('组件文件没有调用 Component()')
  } else {
    const illegal = Object.keys(def).filter((k) => !ALLOWED_KEYS.has(k))
    if (illegal.length) bad('组件顶层非法字段: ' + illegal.join(', '))
    else ok('组件顶层字段合法: ' + Object.keys(def).join(', '))
    if (!def.properties || !def.properties.text) bad('缺少 properties.text')
    else ok('properties.text 已声明')
    if (!def.methods || typeof def.methods.onToggle !== 'function') bad('methods.onToggle 不是函数')
    else ok('methods.onToggle 已声明')
    if (!def.methods || typeof def.methods.refreshVisible !== 'function') bad('methods.refreshVisible 不是函数')
    else ok('methods.refreshVisible 已声明')
  }
}

console.log('C. WXML 属性写法')
function scanFiles(dir, ext, out) {
  out = out || []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') scanFiles(p, ext, out) }
    else if (e.name.endsWith(ext)) out.push(p)
  }
  return out
}
for (const f of scanFiles(ROOT, '.wxml')) {
  const src = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f)
  // ① 裸 mustache 属性:<view class="x" {{...}}> —— WXML 编译不过,必须是 class="x {{...}}"
  //    (批量加高亮时踩过:三个页面的 mustache 写到了引号外面,整个页面编译失败)
  if (/["']\s+\{\{/.test(src)) {
    bad(rel + ' 存在"裸 mustache 属性",mustache 必须写在 class="..." 引号内')
  }
  // ② view 标签配对(自闭合的情况本项目没有)
  const open = (src.match(/<view(?=[\s>/])/g) || []).length
  const close = (src.match(/<\/view>/g) || []).length
  if (open !== close) bad(rel + ' view 标签不配对: <view>=' + open + ' </view>=' + close)
  if (!/["']\s+\{\{/.test(src) && open === close) ok(rel + ' 属性写法与标签配对正常')
}

console.log('C2. ai-float 组件契约')
//  这一段必须单独查 ai-float：上面 B 段查的是 care-speak-bar，
//    曾经把 ai-float 的方法断言错加到 B 段里，结果一直红（踩过）。
const AIF = path.join(ROOT, 'components', 'ai-float', 'index.js')
if (!fs.existsSync(AIF)) {
  bad('缺少 components/ai-float/index.js')
} else {
  lastComponentDef = null
  require(AIF)
  const def = lastComponentDef
  if (!def) {
    bad('ai-float 没有调用 Component()')
  } else {
    const m = def.methods || {}
    //  这份名单是 ai-float 自己的（onToggle 是 care-speak-bar 的方法,别抄错）
    for (const name of ['onOpen', 'onClose', 'onDismiss', 'onSend', 'onBallMove', 'onBallEnd',
                        'onPickSuggestion', 'attachAction', 'onActionTap',
                        'patchLastAssistant', 'finishAssistant', 'fallbackChat']) {
      if (typeof m[name] !== 'function') bad('ai-float 缺少 methods.' + name)
    }
    ok('ai-float 方法齐全: ' + Object.keys(m).length + ' 个')
  }
}

console.log('C3. 微信样式编译兼容性')
for (const file of scanFiles(ROOT, '.wxss')) {
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rel = path.relative(ROOT, file)
  // wcsc 会拒绝 > *，同一分包的其他页面也会无法打开。仅检查选择器，跳过 calc 乘法。
  for (const [, selector] of css.matchAll(/([^{};]+)\{/g)) {
    if (/>\s*\*/.test(selector)) bad(rel + ' 不支持通配子选择器 ' + selector.trim())
    if (path.basename(file) === 'index.wxss' && path.dirname(rel).split(path.sep)[0] === 'components'
        && /(?:^|[\s>,+~])text\b/.test(selector)) {
      bad(rel + ' 自定义组件请用类选择器替代 text 标签选择器 ' + selector.trim())
    }
  }
}

console.log('D. 前后端页面白名单一致')
// AI 跳转按钮的路径白名单有两份：后端 ai_pages.PAGES 与前端 utils/ai-pages.js。
// 只改一边就会漂移 —— 后端放行、前端拒绝（按钮点了没反应），或反过来（点到空白页）。
//  前端白名单**只从 utils/ai-pages.js 读**。早先它硬编码在 ai-float 组件里，
//    加第二个组件（care-ai-sheet）时这个测试会静默失效（还在抠旧文件）。
const FE_JS = fs.readFileSync(path.join(ROOT, 'utils', 'ai-pages.js'), 'utf8')
const BE_PY = (() => {
  const p = path.join(ROOT, '..', 'backend', 'app', 'services', 'ai_pages.py')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
})()
function pathsFrom(text) {
  const set = new Set()
  const re = /['"](\/[\w\-/]+)['"]/g
  let m
  while ((m = re.exec(text))) set.add(m[1])
  return set
}
if (!BE_PY) {
  bad('读不到后端 ai_pages.py —— 白名单一致性无法校验')
} else {
  const feBlock = FE_JS.slice(FE_JS.indexOf('const AI_PATHS'), FE_JS.indexOf('const AI_TAB_PATHS'))
  const beBlock = BE_PY.slice(BE_PY.indexOf('PAGES: list[dict]'), BE_PY.indexOf('TAB_PATHS: set[str]'))
  const fe = pathsFrom(feBlock)
  const be = pathsFrom(beBlock)
  const onlyFe = [...fe].filter((p) => !be.has(p))
  const onlyBe = [...be].filter((p) => !fe.has(p))
  if (onlyFe.length || onlyBe.length) {
    bad('白名单漂移 —— 前端多: [' + onlyFe.join(', ') + '] 后端多: [' + onlyBe.join(', ') + ']')
  } else {
    ok('前后端路径集合一致（共 ' + fe.size + ' 个）')
  }

  // 参数声明也要一致：页面声明了哪些 query 参数，两边必须对得上。
  // 只对路径不对参数的话，"前端放行、后端不放行"（按钮点了参数丢了）依然会漂。
  //
  //  两边格式**不一样**，必须分开抽：
  //    后端 ai_pages.py：  {"path": "/x", ..., "params": ["a"]}
  //    前端 ai-pages.js：  const AI_PARAMS = { '/x': ['a'] }
  //    第一版用同一个正则抽两边 → 前端抽不到 → 两边都空 → **假 PASS**。
  //    检查自己坏了还报 ok 是最危险的，所以这里分开写并各自断言"至少抽到一个"。
  const beParams = (() => {
    const out = {}
    const chunks = beBlock.split(/"path":/)
    for (let i = 1; i < chunks.length; i++) {
      const path = (chunks[i].match(/"(\/[\w\-/]+)"/) || [])[1]
      if (!path) continue
      const pm = chunks[i].match(/"params":\s*\[([^\]]*)\]/)
      out[path] = pm ? (pm[1].match(/"[^"]+"/g) || []).map((s) => s.slice(1, -1)).sort().join(',') : ''
    }
    return out
  })()
  const feParams = (() => {
    const out = {}
    const start = FE_JS.indexOf('const AI_PARAMS')
    if (start < 0) return out
    const block = FE_JS.slice(start, FE_JS.indexOf('\n}', start))
    const re = /'([^']+)':\s*\[([^\]]*)\]/g
    let m
    while ((m = re.exec(block))) {
      out[m[1]] = (m[2].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1)).sort().join(',')
    }
    return out
  })()
  if (!Object.keys(feParams).length) {
    bad('抽不到前端 AI_PARAMS —— 参数一致性无法校验（检查本身失效了）')
  } else if (!Object.keys(beParams).length) {
    bad('抽不到后端 params —— 参数一致性无法校验（检查本身失效了）')
  } else {
    const withParams = Object.keys(beParams).filter((p) => beParams[p])
    if (!withParams.length) {
      bad('后端没有任何页面声明参数 —— 那文章页(需要 content_id)不可能打开，检查可能失效')
    } else {
      const mismatch = Object.keys(beParams).filter((p) => (feParams[p] || '') !== beParams[p])
      if (mismatch.length) {
        bad('参数声明漂移: ' + mismatch.map((p) => p + '(前端[' + (feParams[p] || '') + '] 后端[' + beParams[p] + '])').join(' '))
      } else {
        ok('前后端参数声明一致（' + withParams.length + ' 个页面带参数: ' + withParams.join(', ') + '）')
      }
    }
  }
}

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
