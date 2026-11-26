// sources 事件的解析契约。零依赖，用 node 直接跑：
//   node miniprogram/tests/stream-sources.test.js
//
// 小程序里 wx.request 是全局对象，这里造一个最小桩，把分块喂进去，
// 断言 onSources 被调用、且顺序在 onDone 之前。
const path = require('path')

let pass = 0, fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log('  ok   ' + label) }
  else { fail++; console.log('  FAIL ' + label) }
}

// ── wx 桩 ──────────────────────────────────────────────────────────────
let chunkHandler = null
let successHandler = null
const task = {
  onChunkReceived(fn) { chunkHandler = fn },
  abort() {},
}
global.wx = {
  getStorageSync: () => 'token',
  request: (opts) => {
    successHandler = opts.success
    return task
  },
}

const { streamNdjson } = require(path.join(__dirname, '..', 'utils', 'stream.js'))

function feed(lines) {
  for (const line of lines) {
    chunkHandler({ data: Buffer.from(line + '\n', 'utf8') })
  }
}

// ── A. onSources 收到 items ───────────────────────────────────────────
console.log('A. onSources')
let received = null
let doneCalled = false
let sourcesBeforeDone = null
streamNdjson({
  url: '/ai/chat/stream',
  data: {},
  onDelta: () => {},
  onSources: (items) => { received = items; sourcesBeforeDone = !doneCalled },
  onDone: () => { doneCalled = true },
  onError: () => { fail++ },
})

feed([
  JSON.stringify({ type: 'delta', text: '答案' }),
  JSON.stringify({ type: 'sources', items: [
    { content_id: 7, title: '党章', heading: '党章 / 第九条', text: '片段', score: 0.82 },
  ] }),
  JSON.stringify({ type: 'done' }),
])

ok(Array.isArray(received), 'onSources 收到数组')
ok(received && received.length === 1, '数组长度 1')
ok(received && received[0].content_id === 7, 'content_id 正确')
ok(received && received[0].heading === '党章 / 第九条', 'heading 正确')
ok(sourcesBeforeDone === true, 'sources 在 done 之前回调')

// ── B. 没有 sources 事件时不回调 ───────────────────────────────────────
console.log('B. 没有 sources 时不回调')
let called = false
streamNdjson({
  url: '/ai/chat/stream',
  data: {},
  onDelta: () => {},
  onSources: () => { called = true },
  onDone: () => {},
  onError: () => {},
})
feed([JSON.stringify({ type: 'delta', text: '答案' }), JSON.stringify({ type: 'done' })])
ok(called === false, '没有 sources 事件时 onSources 不被调用')

// ── C. items 不是数组时忽略（脏数据不崩） ─────────────────────────────
console.log('C. 脏数据')
let badCalled = false
streamNdjson({
  url: '/ai/chat/stream',
  data: {},
  onDelta: () => {},
  onSources: () => { badCalled = true },
  onDone: () => {},
  onError: () => {},
})
feed([JSON.stringify({ type: 'sources', items: 'oops' }), JSON.stringify({ type: 'done' })])
ok(badCalled === false, 'items 非数组时忽略')

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
