/**
 * ⚠️ 契约测试：**真 asr.transcribe + 真 behavior.upload()**，只桩掉 `wx.uploadFile`。
 *
 * 为什么必须有这个文件（2026-10-01 真机事故）：
 *   `utils/asr.js:234` 的契约是 `hooks.onDone(text)` —— **字符串**；
 *   而 `behaviors/voice-quiz.js` 里写成了 `onDone(res) { const text = res.text }`，
 *   `res` 是字符串 → `res.text` 恒为 `undefined` → **每次识别结果都被当成空丢掉**，
 *   真机上永远显示「（没听到声音）」，用户反复说 A/C 都没用。
 *
 *   更值得记住的是**它为什么没被测试抓到**：voice-quiz.test.js 里的假 asr 按
 *   **错误契约**回调（传 `{text:'B'}` 对象），于是"调用方读错字段"这件事被假实现完美掩盖。
 *   ⇒ 结论：假实现必须**按真模块的契约**派生/回调；关键接缝要有一条**跑真实现**的测试。
 */

// ── 桩:微信全局(只桩这次要用的) ─────────────────────────────────────────
let uploadCalls = []
let unlinkCalls = []
let toasts = []
global.wx = {
  getStorageSync: (k) => (k === 'accessToken' ? 'tok' : ''),
  getRecorderManager: () => ({ onStop() {}, onError() {}, start() {}, stop() {} }),
  getFileSystemManager: () => ({ unlink: (o) => { unlinkCalls.push(o.filePath); if (o.success) o.success() } }),
  showToast: (o) => toasts.push(o && o.title),
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667 }),
  uploadFile: (opt) => {
    uploadCalls.push({ url: opt.url, name: opt.name, formData: opt.formData })
    // 后端真实响应形状:{ text, duration_ms, engine, request_id }
    opt.success({ statusCode: 200, data: JSON.stringify({ text: '选C。', duration_ms: 1500, engine: '16k_zh' }) })
  },
}
global.Behavior = (def) => def

const asr = require('../utils/asr')
const def = require('../behaviors/voice-quiz')

let passed = 0, failed = 0
function is(actual, expected, msg) {
  if (actual === expected) { passed++; console.log('  ok   ' + msg) }
  else { failed++; console.log('  FAIL ' + msg + '  期望 ' + JSON.stringify(expected) + ' 实际 ' + JSON.stringify(actual)) }
}

const OPTIONS = [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }, { key: 'D', text: '丁' }]

function makeHost() {
  const events = []
  const host = {
    data: { voiceHeard: '', voiceReplayPath: '', voicePress: false, voicePhase: 'recognizing', voiceMode: true, showStem: true },
    setData(o) { Object.assign(this.data, o) },
    voiceOptions: () => OPTIONS,
    voiceQtype: () => 'single_choice',
    voiceTexts: () => ({}),
    dispatch(ev) { events.push(ev) },
    _events: events,
  }
  for (const k of Object.keys(def.methods)) host[k] = def.methods[k].bind(host)
  // ⚠️ 必须在绑定**之后**再挂 spy:behavior 自己也有 dispatch(状态机入口),会被上面的循环覆盖掉。
  host.dispatch = (ev) => { events.push(ev) }
  return host
}

console.log('A. asr.transcribe 的契约就是 onDone(字符串)')
{
  let got = null, gotType = null
  asr.transcribe('wxfile://tmp_x.mp3', {
    onDone: (t) => { got = t; gotType = typeof t },
    onFail: () => {},
  })
  is(gotType, 'string', 'onDone 拿到的是字符串(不是对象)')
  is(got, '选C。', '文本原样透出')
  is(uploadCalls.length, 1, '确实发了一次 uploadFile')
  is(uploadCalls[0].name, 'file', '表单字段名必须叫 file(后端 UploadFile 参数名)')
  is(uploadCalls[0].formData.format, 'mp3', '声明给腾讯云的格式跟着文件后缀走')
}

console.log('B. ⚠️ 真 behavior.upload() 必须把这段文本落到答案上(真机事故的回归钉子)')
{
  uploadCalls = []; unlinkCalls = []
  const host = makeHost()
  host._lastFile = 'wxfile://tmp_c.mp3'
  host._uploadPending = false
  host.upload()

  is(host.data.voiceHeard, '选C。', "⚠️ voiceHeard = 识别原文(以前这里恒为「（没听到声音）」)")
  const rec = host._events.find((e) => e.type === 'recognized')
  is(!!rec, true, '派发了 recognized 事件')
  is(rec && JSON.stringify(rec.indexes), '[2]', '「选C」解析成第 3 个选项(下标 2)')
  is(unlinkCalls.length, 1, '识别成功 → 音频立刻删(隐私)')
  is(host.data.voiceReplayPath, '', '识别成功 → 不留「重听录音」入口')
}

console.log('C. 识别为空时:留文件给「重听录音」,且不落答案')
{
  uploadCalls = []; unlinkCalls = []
  global.wx.uploadFile = (opt) => {
    uploadCalls.push(opt)
    opt.success({ statusCode: 200, data: JSON.stringify({ text: '' }) })
  }
  const host = makeHost()
  host._lastFile = 'wxfile://tmp_empty.mp3'
  host._uploadPending = false
  host.upload()
  is(host.data.voiceHeard, '（没听到声音）', '空文本 → 明确说「没听到声音」')
  is(unlinkCalls.length, 0, '⚠️ 空识别不删文件(删了重听会播失败)')
  is(host.data.voiceReplayPath, 'wxfile://tmp_empty.mp3', '留下路径供重听')
}

console.log('D. 单选听到多个选项:不猜,但要说清楚为什么(Task 26)')
{
  global.wx.uploadFile = (opt) => {
    opt.success({ statusCode: 200, data: JSON.stringify({ text: 'A.C.' }) })
  }
  const host = makeHost()
  host._lastFile = 'wxfile://tmp_ac.mp3'
  host._uploadPending = false
  host.upload()
  is(host.data.voiceHeard, 'A.C.', '原文照旧显示(用户能看到它听到了 A.C.)')
  const rec = host._events.find((e) => e.type === 'recognized')
  is(!!rec && rec.kind, 'unknown', '单选多字母 → unknown(不猜)')
  is(rec && rec.reason, 'multi_letters', '带上 multi_letters 判据')
  is(host.data.voiceHint, '听到多个选项，请只说一个',
    '⚠️ 界面要说清"为什么没选"(而不是让用户以为识别又坏了)')
}

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
