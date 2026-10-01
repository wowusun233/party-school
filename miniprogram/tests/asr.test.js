/**
 * ASR 语音识别工具护栏(零依赖)。
 * 运行: node miniprogram/tests/asr.test.js
 *
 * 为什么单测这些点:
 *  A clampText —— 小程序 input 的 maxlength 只约束手动输入,setData 回填不受它管。
 *    识别结果回填前必须自己截断,否则能把 300 字以上塞进去、后端也跟着超限。
 *  B RECORD_OPTIONS —— 与腾讯云一句话识别的硬契约(≤60s / 16k / 单声道 / wav)。
 *    有人把采样率改成 44100 或声道改成 2,识别会变差甚至报格式错,而肉眼看代码看不出来。
 *  C/D 错误文案 —— 不能把 errMsg / HTTP 码原样甩给用户。
 *  E 录音器生命周期 —— 最容易错的两处:取消录音(手指滑出)必须丢弃结果;错误要落到回调。
 *  F 上传与回填 —— maxLen 截断必须真的接上;后端 detail 要透传。
 */
const path = require('path')

const ASR_PATH = path.join(__dirname, '..', 'utils', 'asr.js')

let failed = 0
const ok = (m) => console.log('  ok   ' + m)
const bad = (m) => { failed++; console.log('  FAIL ' + m) }

/** 换一个干净的 wx 桩并重新加载 asr.js(模块内缓存了录音器单例,必须清缓存)。 */
function freshAsr(stub) {
  global.wx = stub
  delete require.cache[require.resolve(ASR_PATH)]
  return require(ASR_PATH)
}

/** 所有测试共用的桩:录音器可编程触发回调,上传结果可指定。 */
function makeWxStub() {
  const recorder = { startCalls: [], stopCalls: 0, cb: {} }
  const stub = {
    recorder,
    uploadCalls: [],
    unlinkCalls: [],
    uploadResult: { statusCode: 200, data: '{"text":"我的成绩"}' },
    authSetting: {},
    authorizeOk: true,
    modalConfirm: false,
    authorizeCalls: 0,
    openSettingCalls: 0,
    modalCalls: [],
    getRecorderManager: () => ({
      start: (o) => recorder.startCalls.push(o),
      stop: () => { recorder.stopCalls++ },
      onStart: (cb) => { recorder.cb.start = cb },
      onStop: (cb) => { recorder.cb.stop = cb },
      onError: (cb) => { recorder.cb.error = cb },
    }),
    uploadFile: (o) => {
      stub.uploadCalls.push(o)
      setTimeout(() => o.success && o.success(stub.uploadResult), 0)
    },
    getStorageSync: () => 'token-abc',
    getFileSystemManager: () => ({ unlink: (o) => { stub.unlinkCalls.push(o) } }),
    getSetting: (o) => o.success && o.success({ authSetting: stub.authSetting }),
    authorize: (o) => {
      stub.authorizeCalls++
      if (stub.authorizeOk) o.success && o.success()
      else o.fail && o.fail({ errMsg: 'authorize:fail auth deny' })
    },
    showModal: (o) => {
      stub.modalCalls.push(o)
      if (o.success) o.success({ confirm: stub.modalConfirm, cancel: !stub.modalConfirm })
    },
    openSetting: () => { stub.openSettingCalls++ },
  }
  return stub
}

const asr0 = freshAsr(new Proxy({}, { get: () => () => undefined }))

console.log('A. clampText —— 识别结果回填前按 maxLen 截断')
{
  const cases = [
    ['一二三四五', 3, '一二三', '超长按 maxLen 截断'],
    ['  你好  ', 300, '你好', '两端空白先去掉'],
    ['', 300, '', '空串仍是空串'],
    [null, 10, '', 'null 不炸,返回空串'],
    ['刚刚好', 3, '刚刚好', '正好等于上限不截断'],
  ]
  for (const [input, max, want, name] of cases) {
    const got = asr0.clampText(input, max)
    if (got === want) ok(`${name}: clampText(${JSON.stringify(input)}, ${max}) = ${JSON.stringify(got)}`)
    else bad(`${name}: 期望 ${JSON.stringify(want)}, 实际 ${JSON.stringify(got)}`)
  }
}

console.log('B. RECORD_OPTIONS —— 与腾讯云一句话识别的硬契约')
{
  const o = asr0.RECORD_OPTIONS
  const checks = [
    ['duration', 60000, '录音上限 60 秒(腾讯云一句话识别上限)'],
    ['sampleRate', 16000, '16k 采样率(8k 是电话场景,识别率明显更差)'],
    ['numberOfChannels', 1, '单声道'],
    ['format', 'mp3', 'mp3 格式:微信原生只支持 mp3/aac,腾讯云支持列表内(wav 真机会录音失败)'],
  ]
  for (const [key, want, name] of checks) {
    if (o[key] === want) ok(`${name}: ${key} = ${JSON.stringify(o[key])}`)
    else bad(`${name}: 期望 ${key} = ${JSON.stringify(want)}, 实际 ${JSON.stringify(o[key])}`)
  }
}

console.log('C. errorText —— 上传/识别失败时给用户看什么')
{
  const cases = [
    [503, '语音识别未部署(缺少 TENCENT_SECRET_ID / TENCENT_SECRET_KEY)',
      '语音识别未部署(缺少 TENCENT_SECRET_ID / TENCENT_SECRET_KEY)', '后端已给出人话就直接用'],
    [400, '录音过长(超过 60 秒),请说短一点', '录音过长(超过 60 秒),请说短一点', '后端 400 的 detail 照用'],
    [401, '', '登录已过期，请重新进入', '401 给可操作提示'],
    [0, '', '网络异常，语音识别暂不可用', '没有响应时给兜底文案'],
    [500, '', '语音识别暂时不可用，先用打字吧', '5xx 给兜底并给退路'],
  ]
  for (const [code, detail, want, name] of cases) {
    const got = asr0.errorText(code, detail)
    if (got === want) ok(`${name}: ${code} → ${got}`)
    else bad(`${name}: 期望 ${JSON.stringify(want)}, 实际 ${JSON.stringify(got)}`)
  }
}

console.log('D. recordErrorText —— 录音器本身报错时给用户看什么')
{
  const cases = [
    [{ errMsg: 'operateRecorder:fail auth deny' }, '需要麦克风权限才能说话', '未授权 → 提示权限'],
    [{ errMsg: 'operateRecorder:fail system permission denied' }, '需要麦克风权限才能说话', '系统拒绝 → 同样是权限'],
    [{ errMsg: 'operateRecorder:fail' }, '录音失败，请重试', '其它错误 → 通用提示'],
    [{}, '录音失败，请重试', '空错误对象也不炸'],
  ]
  for (const [err, want, name] of cases) {
    const got = asr0.recordErrorText(err)
    if (got === want) ok(`${name}: ${got}`)
    else bad(`${name}: 期望 ${JSON.stringify(want)}, 实际 ${JSON.stringify(got)}`)
  }
}

;(async () => {
  console.log('E. 录音器生命周期')
  {
    const stub = makeWxStub()
    const asr = freshAsr(stub)
    let done = null, errText = null, started = false

    asr.startRecord({
      onStart: () => { started = true },
      onDone: (info) => { done = info },
      onError: (msg) => { errText = msg },
    })
    const passed = stub.recorder.startCalls[0] || {}
    if (JSON.stringify(passed) === JSON.stringify(asr.RECORD_OPTIONS)) ok('start() 收到完整录音参数(不是只传一部分)')
    else bad('start() 参数不对: ' + JSON.stringify(passed))

    stub.recorder.cb.start()
    if (started) ok('onStart 回调接通')
    else bad('onStart 没被调用')

    stub.recorder.cb.stop({ tempFilePath: 'wxfile://tmp_x.mp3', fileSize: 12345, duration: 2100 })
    if (done && done.tempFilePath === 'wxfile://tmp_x.mp3' && done.fileSize === 12345) {
      ok('onDone 拿到 tempFilePath 与 fileSize(供大小/时长自检)')
    } else bad('onDone 内容不对: ' + JSON.stringify(done))

    // 手指滑出按钮 = 取消:必须丢弃结果,不能再走上传
    let cancelled = null
    asr.startRecord({ onDone: (info) => { cancelled = info }, onError: () => {} })
    asr.stopRecord(true)
    stub.recorder.cb.stop({ tempFilePath: 'wxfile://tmp_y.wav', fileSize: 999, duration: 800 })
    if (cancelled === null) ok('stopRecord(true) 之后的结果被丢弃(取消不会误上传)')
    else bad('取消后仍然回调了 onDone: ' + JSON.stringify(cancelled))

    // 录音器报错要走 onError,且文案是人话
    let recErr = null
    asr.startRecord({ onDone: () => {}, onError: (msg) => { recErr = msg } })
    stub.recorder.cb.error({ errMsg: 'operateRecorder:fail auth deny' })
    if (recErr === '需要麦克风权限才能说话') ok('录音器 onError → 权限提示')
    else bad('录音器 onError 文案不对: ' + JSON.stringify(recErr))
  }

  console.log('F. 上传与回填')
  {
    // ① 正常:文本回填
    let stub = makeWxStub()
    let asr = freshAsr(stub)
    let text = null, failText = null
    asr.transcribe('wxfile://tmp_x.mp3', {
      maxLen: 300,
      onDone: (t) => { text = t },
      onFail: (m) => { failText = m },
    })
    await new Promise((r) => setTimeout(r, 5))
    if (text === '我的成绩' && failText === null) ok('200 + text → onDone("我的成绩")')
    else bad('正常回填不对: text=' + JSON.stringify(text) + ' fail=' + JSON.stringify(failText))

    const call = stub.uploadCalls[0] || {}
    if (call.name === 'file' && call.filePath === 'wxfile://tmp_x.mp3') ok('uploadFile 用 name="file"(与后端 UploadFile 参数名一致)')
    else bad('uploadFile 参数不对: ' + JSON.stringify({ name: call.name, filePath: call.filePath }))
    if (call.header && call.header.Authorization === 'Bearer token-abc') ok('上传带上了 Authorization')
    else bad('上传没带 token: ' + JSON.stringify(call.header))
    if (call.formData && call.formData.format === 'mp3') ok('按录音文件后缀声明 format=mp3(不是写死 wav)')
    else bad('formData 的 format 不对: ' + JSON.stringify(call.formData))

    // ② maxLen 截断必须真的接上(本项目最容易漏的坑)
    stub = makeWxStub()
    stub.uploadResult = { statusCode: 200, data: '{"text":"一二三四五"}' }
    asr = freshAsr(stub)
    text = null
    asr.transcribe('wxfile://tmp_x.mp3', { maxLen: 3, onDone: (t) => { text = t }, onFail: () => {} })
    await new Promise((r) => setTimeout(r, 5))
    if (text === '一二三') ok('回填前按 maxLen 截断(setData 不受 maxlength 约束)')
    else bad('没有按 maxLen 截断: ' + JSON.stringify(text))

    // ③ 后端的 detail 要透传给用户
    stub = makeWxStub()
    stub.uploadResult = { statusCode: 503, data: '{"detail":"语音识别未部署(缺少 TENCENT_SECRET_ID / TENCENT_SECRET_KEY)"}' }
    asr = freshAsr(stub)
    failText = null
    asr.transcribe('wxfile://tmp_x.mp3', { maxLen: 300, onDone: () => {}, onFail: (m) => { failText = m } })
    await new Promise((r) => setTimeout(r, 5))
    if (failText === '语音识别未部署(缺少 TENCENT_SECRET_ID / TENCENT_SECRET_KEY)') ok('503 的 detail 原样透传')
    else bad('503 文案不对: ' + JSON.stringify(failText))

    // ④ 响应不是 JSON(网关错误页)也要给人话,不能抛异常
    stub = makeWxStub()
    stub.uploadResult = { statusCode: 502, data: '<html>bad gateway</html>' }
    asr = freshAsr(stub)
    failText = null
    asr.transcribe('wxfile://tmp_x.mp3', { maxLen: 300, onDone: () => {}, onFail: (m) => { failText = m } })
    await new Promise((r) => setTimeout(r, 5))
    if (failText === '语音识别暂时不可用，先用打字吧') ok('非 JSON 响应 → 兜底人话')
    else bad('非 JSON 响应文案不对: ' + JSON.stringify(failText))

    // ⑤ 本地临时录音要删掉:音频不在手机上长期留存
    stub = makeWxStub()
    asr = freshAsr(stub)
    asr.cleanupFile('wxfile://tmp_x.mp3')
    if (stub.unlinkCalls.length === 1 && stub.unlinkCalls[0].filePath === 'wxfile://tmp_x.mp3') {
      ok('cleanupFile 删除本地临时录音')
    } else bad('cleanupFile 没有删除: ' + JSON.stringify(stub.unlinkCalls))
  }

  console.log('G. ensureRecordAuth —— 授权与被拒后的退路')
  {
    // ① 已授权:直接放行,不再打扰
    let stub = makeWxStub()
    stub.authSetting = { 'scope.record': true }
    let asr = freshAsr(stub)
    let granted = 0, denied = 0
    asr.ensureRecordAuth({ onGranted: () => granted++, onDenied: () => denied++ })
    await new Promise((r) => setTimeout(r, 5))
    if (granted === 1 && denied === 0 && stub.authorizeCalls === 0 && stub.modalCalls.length === 0) {
      ok('已授权 → 直接放行,不重复弹授权框')
    } else bad(`已授权分支不对: granted=${granted} denied=${denied} authorize=${stub.authorizeCalls} modal=${stub.modalCalls.length}`)

    // ② 未授权但用户同意了 → 放行
    stub = makeWxStub()
    asr = freshAsr(stub)
    granted = 0; denied = 0
    asr.ensureRecordAuth({ onGranted: () => granted++, onDenied: () => denied++ })
    await new Promise((r) => setTimeout(r, 5))
    if (granted === 1 && denied === 0 && stub.authorizeCalls === 1) ok('未授权 + 同意 → 放行')
    else bad(`同意分支不对: granted=${granted} denied=${denied} authorize=${stub.authorizeCalls}`)

    // ③ 用户拒绝 → 弹说明框,并回调 onDenied 让页面亮出打字退路;点「去设置」才 openSetting
    stub = makeWxStub()
    stub.authorizeOk = false
    stub.modalConfirm = true
    asr = freshAsr(stub)
    granted = 0; denied = 0
    asr.ensureRecordAuth({ onGranted: () => granted++, onDenied: () => denied++ })
    await new Promise((r) => setTimeout(r, 5))
    if (denied === 1 && granted === 0 && stub.modalCalls.length === 1) {
      ok('被拒 → 弹说明框 + onDenied(页面据此保留打字退路)')
    } else bad(`拒绝分支不对: granted=${granted} denied=${denied} modal=${stub.modalCalls.length}`)
    if (stub.openSettingCalls === 1) ok('用户点「去设置」才调 openSetting(必须在用户点击里调)')
    else bad('openSetting 调用次数不对: ' + stub.openSettingCalls)
  }

  console.log('H. 音频格式:按录音文件的实际后缀声明给腾讯云')
  {
    // 为什么要这一节:微信录音原生只有 mp3/aac,而开发者工具与真机的路径/后缀还不一样
    // (工具上 http://tmp/xxx.mp3,真机 wxfile://xxx.mp3)。写死一种格式必然出事:
    //   wav 写死 → 真机录音直接失败(采样率/码率组合不合法)、模拟器被腾讯云判"音频数据无效"。
    const cases = [
      ['wxfile://tmp_a.mp3', 'mp3', '真机 mp3'],
      ['http://tmp/a.mp3', 'mp3', '开发者工具 http 路径'],
      ['wxfile://tmp_b.aac', 'aac', 'aac(微信另一种原生格式)'],
      ['wxfile://tmp_c.wav', 'wav', '万一平台给了 wav 也照样声明'],
      ['wxfile://tmp_d.m4a', 'm4a', 'm4a'],
      ['wxfile://tmp_noext', 'mp3', '没有后缀 → 用 RECORD_OPTIONS.format 兜底'],
      ['', 'mp3', '空路径 → 兜底'],
    ]
    for (const [p, want, name] of cases) {
      const got = asr0.formatFromPath(p, 'mp3')
      if (got === want) ok(`${name}: formatFromPath(${JSON.stringify(p)}) = ${got}`)
      else bad(`${name}: 期望 ${want}, 实际 ${got}`)
    }

    const stub = makeWxStub()
    const asr = freshAsr(stub)
    asr.transcribe('wxfile://tmp_z.aac', { maxLen: 300, onDone: () => {}, onFail: () => {} })
    const call = stub.uploadCalls[0] || {}
    if (call.formData && call.formData.format === 'aac') ok('上传时用的是实际后缀(aac),不是写死值')
    else bad('上传的 format 没有跟着后缀走: ' + JSON.stringify(call.formData))
  }

  console.log('J. Task 22 录音器自愈:resetRecorder(单例"卡住"要能自己解开)')
  {
    // 现场(2026-10-01 20:26,用户):语音答题与 AI 助手**同时**弹「录音失败,请重试」——
    //   两条路用的是同一个 wx.getRecorderManager() 单例:一次失败/被系统打断会留下
    //   "仍在录"的状态,之后每次 start() 都 operateRecorder:fail(手机麦克风被别的会话占用
    //   也是同一表现)。所以自愈必须做在 asr 这一层,而不是某一个页面里。
    const stub = makeWxStub()
    const asr = freshAsr(stub)
    const stopBefore = stub.recorder.stopCalls
    asr.resetRecorder()
    if (stub.recorder.stopCalls > stopBefore) ok('resetRecorder 会 stop 一次(清掉卡住的单例状态)')
    else bad('resetRecorder 没有调 stop():卡住的录音器清不掉')
    if (asr.isRecording() === false) ok('resetRecorder 之后 isRecording() = false(在录标志清掉)')
    else bad('resetRecorder 没有清掉"在录"标志')

    // 它会在"每次开录前"被调用 —— 没在录的时候也必须安全、可重复
    let threw = null
    try { asr.resetRecorder(); asr.resetRecorder() } catch (e) { threw = e }
    if (!threw) ok('resetRecorder 可以安全重复调用(没在录也不抛错)')
    else bad('重复调用 resetRecorder 抛错: ' + (threw && threw.message))

    // ⚠️ reset 里那次 stop() 的 onStop 是**迟到**的:它属于上一段(卡住的)录音,
    //    绝不能冒充下一轮录音的结果 —— 否则用户一按住就被告知"没有录到声音"。
    const stub2 = makeWxStub()
    const asr2 = freshAsr(stub2)
    let done = null
    asr2.resetRecorder()                                     // 迟到的 onStop 由此产生
    asr2.startRecord({ onDone: (info) => { done = info } })  // 紧接着开始新一轮
    stub2.recorder.cb.stop({ tempFilePath: 'wxfile://stale.mp3', duration: 100 })  // 迟到的那次
    if (done === null) ok('resetRecorder 那次 stop 的迟到 onStop 不会冒充新一轮录音的结果')
    else bad('迟到的 onStop 冒充了新一轮录音: ' + JSON.stringify(done))
    stub2.recorder.cb.start()                                // 新一轮真的录起来了
    stub2.recorder.cb.stop({ tempFilePath: 'wxfile://real.mp3', duration: 1600 })
    if (done && done.tempFilePath === 'wxfile://real.mp3') ok('新一轮自己的 onStop 照常交付(自愈不吞真结果)')
    else bad('新一轮的 onStop 被自愈逻辑吞掉了: ' + JSON.stringify(done))
  }

  console.log('\n' + (failed ? 'FAIL (' + failed + ')' : 'PASS'))
  process.exit(failed ? 1 : 0)
})()
