/**
 * 语音输入 Behavior 护栏(零依赖)。
 * 运行: node miniprogram/tests/voice-input.test.js
 *
 * 分工:
 *   utils/asr.js             —— 录音/授权/上传/截断(有 asr.test.js 盯着)
 *   behaviors/voice-input.js —— 三页共用的"事件编排":点一下开始、再点一下停、
 *                               太短不上传、切后台丢弃、识别结果怎么回填
 * 这里用假的 utils/asr 替身,只断言"编排对不对"——不重复测 asr.js 自己的事。
 */
const path = require('path')

const ASR_PATH = require.resolve(path.join(__dirname, '..', 'utils', 'asr.js'))
const BEHAVIOR_PATH = path.join(__dirname, '..', 'behaviors', 'voice-input.js')

let calls = []
let fake = null

/** 装一个假的 utils/asr:记录调用,并把回调交出来供测试手动触发。 */
function installFakeAsr(overrides) {
  calls = []
  fake = Object.assign({
    startRecord(hooks) { calls.push(['startRecord']); fake.hooks = hooks },
    stopRecord(discard) { calls.push(['stopRecord', !!discard]) },
    ensureRecordAuth(hooks) { calls.push(['ensureRecordAuth']); fake.auth = hooks },
    transcribe(filePath, hooks) { calls.push(['transcribe', filePath, hooks.maxLen]); fake.upload = hooks },
    cleanupFile(filePath) { calls.push(['cleanupFile', filePath]) },
  }, overrides || {})
  require.cache[ASR_PATH] = { id: ASR_PATH, filename: ASR_PATH, loaded: true, exports: fake }
}

// wx 桩:只记 toast / loading
const toasts = []
global.wx = {
  showToast: (o) => toasts.push(o.title),
  showLoading: () => {},
  hideLoading: () => {},
}

let captured = null
let behavior = null
global.Behavior = (def) => { captured = def; return def }
require(BEHAVIOR_PATH)

/** 组装一个假宿主:data + methods,setData 直接合并。 */
function makeHost(data) {
  const host = {
    data: Object.assign({}, behavior.data, data || {}),
    setData(patch) { Object.assign(this.data, patch) },
  }
  Object.keys(behavior.methods || {}).forEach((k) => { host[k] = behavior.methods[k].bind(host) })
  return host
}

let failed = 0
const ok = (m) => console.log('  ok   ' + m)
const bad = (m) => { failed++; console.log('  FAIL ' + m) }
const has = (needle) => calls.some((c) => String(c[0]) === needle)
const count = (needle) => calls.filter((c) => String(c[0]) === needle).length

function fresh(overrides, data) {
  installFakeAsr(overrides)
  delete require.cache[require.resolve(BEHAVIOR_PATH)]
  captured = null
  require(BEHAVIOR_PATH)
  behavior = captured            // ⚠️ 必须刷新:旧定义闭包住的是上一个 asr 替身
  return makeHost(data)
}

console.log('A. 生成中不许录音(与输入框 disabled 保持一致)')
{
  const host = fresh()
  host.setData({ sending: true })
  toasts.length = 0
  host.onMicTap()
  if (!calls.length) ok('sending=true 时点击话筒:一个调用都不发')
  else bad('生成中仍然动了录音: ' + JSON.stringify(calls))
}

console.log('B. 点一下开始说 → 识别 → 回填(默认写 draft)')
{
  const host = fresh(null, { maxLen: 300 })
  toasts.length = 0
  host.onMicTap()
  if (has('ensureRecordAuth')) ok('先要权限')
  else bad('没有走权限检查')

  fake.auth.onGranted()
  if (has('startRecord')) ok('授权通过后开始录音')
  else bad('授权通过但没开始录音')

  fake.hooks.onStart()
  if (host.data.recording === true) ok('onStart → recording=true(话筒变红)')
  else bad('onStart 后 recording 不是 true')

  fake.hooks.onDone({ tempFilePath: 'wxfile://f.wav', duration: 2000, fileSize: 9999 })
  const t = calls.find((c) => c[0] === 'transcribe')
  if (t && t[1] === 'wxfile://f.wav' && t[2] === 300) ok('onDone → 上传并把 maxLen 传下去')
  else bad('上传参数不对: ' + JSON.stringify(t))
  if (host.data.recording === false) ok('上传期间 recording 复位')
  else bad('上传时 recording 没有复位')

  fake.upload.onDone('我的成绩')
  if (host.data.draft === '我的成绩') ok('识别结果默认回填到 draft')
  else bad('没有回填 draft: ' + JSON.stringify(host.data.draft))
  if (has('cleanupFile')) ok('识别完成后删除本地临时录音')
  else bad('没有删除本地临时录音')
}

console.log('C. 录音中再点一下 = 停止并识别(不是丢弃)')
{
  const host = fresh()
  host.setData({ recording: true })
  host.onMicTap()
  const s = calls.find((c) => c[0] === 'stopRecord')
  if (s && s[1] === false) ok('stopRecord(false):结果照常识别')
  else bad('再点一下的语义不对: ' + JSON.stringify(s))
}

console.log('D. 太短的录音不上传(腾讯云会报错,不如本地挡掉)')
{
  const host = fresh()
  toasts.length = 0
  host.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://short.wav', duration: 300 })
  if (!has('transcribe')) ok('300ms 录音不发请求')
  else bad('太短的录音仍然上传了')
  if (has('cleanupFile')) ok('太短的录音文件同样删掉')
  else bad('太短的录音文件没有清理')
  if (toasts.some((t) => /太短/.test(t))) ok('提示文案说"太短": ' + toasts.join(' / '))
  else bad('没有给出太短提示: ' + JSON.stringify(toasts))
}

console.log('E. 切后台/卸载 = 丢弃,不能悄悄上传')
{
  const host = fresh()
  host.setData({ recording: true })
  host.abortRecording()
  const s = calls.find((c) => c[0] === 'stopRecord')
  if (s && s[1] === true) ok('abortRecording → stopRecord(true) 丢弃结果')
  else bad('丢弃语义不对: ' + JSON.stringify(s))

  const host2 = fresh()
  host2.abortRecording()   // 本来就没在录音
  if (!calls.length) ok('没在录音时 abortRecording 是空操作')
  else bad('没录音也动了录音器: ' + JSON.stringify(calls))
}

console.log('F. 录音器报错 / 识别失败都给"人话"')
{
  const host = fresh(null, {})
  toasts.length = 0
  host.beginRecord()
  fake.hooks.onError('需要麦克风权限才能说话')
  if (host.data.recording === false && toasts[0] === '需要麦克风权限才能说话') ok('onError → 复位 + toast 原文')
  else bad('onError 处理不对: ' + JSON.stringify({ rec: host.data.recording, toasts }))

  const host2 = fresh(null, {})
  toasts.length = 0
  host2.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://f.wav', duration: 2000 })
  fake.upload.onFail('网络异常，语音识别暂不可用')
  if (toasts[0] === '网络异常，语音识别暂不可用' && has('cleanupFile')) ok('onFail → toast 人话 + 清理文件')
  else bad('onFail 处理不对: ' + JSON.stringify(toasts))

  // 识别出空文本:不能把空串写进输入框(否则用户以为识别成功了)
  const host3 = fresh(null, {})
  toasts.length = 0
  host3.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://f.wav', duration: 2000 })
  fake.upload.onDone('')
  if (host3.data.draft === undefined && /没听清/.test(toasts[0] || '')) ok('空结果 → 提示"没听清",不回填空串')
  else bad('空结果处理不对: ' + JSON.stringify({ draft: host3.data.draft, toasts }))
}

console.log('G. 回填字段可覆写(AI 助教页用的是 input,不是 draft)')
{
  const host = fresh(null, {})
  host.applyVoiceText = (text) => host.setData({ input: text })   // 页面覆写
  host.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://f.wav', duration: 2000 })
  fake.upload.onDone('用三句话总结这份材料')
  if (host.data.input === '用三句话总结这份材料' && host.data.draft === undefined) {
    ok('覆写 applyVoiceText 生效(助教页写 input)')
  } else bad('覆写没生效: ' + JSON.stringify(host.data))
}

console.log('H. 按住说话(关怀版):按下开始 / 松开识别 / 滑出丢弃')
{
  const host = fresh()
  if (typeof host.onMicStart !== 'function' || typeof host.onMicEnd !== 'function'
      || typeof host.onMicCancel !== 'function') {
    bad('behavior 缺少 onMicStart/onMicEnd/onMicCancel(关怀版「按住 说话」要用)')
  } else {
    host.onMicStart()
    if (has('ensureRecordAuth') && !has('startRecord')) ok('按下 → 先要权限,还没开始录')
    else bad('按下分支不对: ' + JSON.stringify(calls))

    fake.auth.onGranted()
    if (count('startRecord') === 1) ok('授权通过 → 开始录音')
    else bad('授权后没有开始录音: ' + JSON.stringify(calls))

    fake.hooks.onStart()
    host.onMicEnd()
    const s = calls.find((c) => c[0] === 'stopRecord')
    if (s && s[1] === false) ok('松开 → stopRecord(false):照常识别')
    else bad('松开语义不对: ' + JSON.stringify(s))

    // 滑出按钮/来电中断 = 取消
    const host2 = fresh()
    host2.onMicStart()
    fake.auth.onGranted()
    fake.hooks.onStart()
    host2.onMicCancel()
    const s2 = calls.find((c) => c[0] === 'stopRecord')
    if (s2 && s2[1] === true) ok('滑出 → stopRecord(true):丢弃结果')
    else bad('取消语义不对: ' + JSON.stringify(s2))

    // 生成中 / 已在录音:按下不能再开一次
    const host3 = fresh()
    host3.setData({ sending: true })
    host3.onMicStart()
    if (!calls.length) ok('生成中按下:一个调用都不发')
    else bad('生成中也动了录音: ' + JSON.stringify(calls))

    const host4 = fresh()
    host4.setData({ recording: true })
    host4.onMicStart()
    if (!has('startRecord')) ok('已在录音时按下:不会重复 start(否则录音器串台)')
    else bad('重复 start 了: ' + JSON.stringify(calls))
  }
}

console.log('I. beforeVoiceStart 钩子(关怀版用它先停语音播报,免得抢麦克风)')
{
  const host = fresh()
  let stopped = 0
  host.beforeVoiceStart = () => { stopped++ }
  if (typeof host.onMicStart === 'function') host.onMicStart()
  fake.auth.onGranted()
  if (stopped === 1 && has('startRecord')) ok('开始录音前调用了 beforeVoiceStart')
  else bad('钩子没生效: ' + JSON.stringify({ stopped, calls }))

  // 没实现钩子的页面(标准版/助教页)不能因此报错
  const host2 = fresh()
  let crashed = false
  try {
    host2.onMicTap()
    fake.auth.onGranted()
  } catch (e) {
    crashed = true
  }
  if (!crashed && has('startRecord')) ok('未实现钩子时照常工作(可选钩子)')
  else bad('没有钩子就崩了')
}

console.log('J. 静音/空文件不上传(模拟器没录到声音时踩过)')
{
  // 真机录到了、腾讯云却回 "audio data empty":模拟器/没有麦克风时 fileSize 是 0,
  // 而代码只挡了"太短",空文件照样上传 → 用户看到的是腾讯云的原始错误码。
  const host = fresh()
  toasts.length = 0
  host.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://empty.mp3', duration: 2000, fileSize: 0 })
  if (!has('transcribe')) ok('fileSize=0 不发请求')
  else bad('空文件仍然上传了')
  if (has('cleanupFile')) ok('空文件同样清理掉')
  else bad('空文件没有清理')
  if (toasts.some((t) => /没录到声音|麦克风/.test(t))) ok('提示指向麦克风: ' + toasts.join(' / '))
  else bad('空文件提示不清楚: ' + JSON.stringify(toasts))

  // 正常大小 → 照常上传
  const host2 = fresh()
  host2.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://ok.mp3', duration: 2000, fileSize: 8000 })
  if (has('transcribe')) ok('fileSize 正常 → 照常上传')
  else bad('正常文件被拦住了')

  // 拿不到 fileSize(某些平台不给)→ 不能误拦
  const host3 = fresh()
  host3.beginRecord()
  fake.hooks.onDone({ tempFilePath: 'wxfile://unknown.mp3', duration: 2000 })
  if (has('transcribe')) ok('没有 fileSize 时不误拦(平台差异)')
  else bad('缺 fileSize 把正常录音拦了')
}

console.log('K. 语音/打字模式切换(标准版与 AI 助教共用)')
{
  const host = fresh()
  if (typeof host.onToggleVoiceMode !== 'function') {
    bad('behavior 缺少 onToggleVoiceMode')
  } else {
    const before = host.data.voiceMode
    host.onToggleVoiceMode()
    if (host.data.voiceMode === !before) ok('切换后 voiceMode 取反: ' + before + ' → ' + host.data.voiceMode)
    else bad('voiceMode 没取反: ' + JSON.stringify(host.data))

    // 正在录音时切换:必须先停掉并**丢弃**,不能带着半句上传
    const host2 = fresh()
    host2.setData({ recording: true })
    host2.onToggleVoiceMode()
    const s = calls.find((c) => c[0] === 'stopRecord')
    if (s && s[1] === true) ok('录音中切换 → stopRecord(true) 丢弃')
    else bad('切换时没有丢弃录音: ' + JSON.stringify(s))
    if (host2.data.voiceMode === true) ok('切换同时完成了模式翻转')
    else bad('切换后模式不对')

    // 没在录音时切换:不该碰录音器
    const host3 = fresh()
    host3.onToggleVoiceMode()
    if (!calls.length) ok('没在录音时切换是空操作(只翻状态)')
    else bad('没录音也动了录音器: ' + JSON.stringify(calls))
  }
}

console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
process.exit(failed ? 1 : 0)
