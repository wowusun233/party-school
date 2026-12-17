const credentials = require('../services/session-credentials')
const { authorized } = require('../services/session')
/**
 * 语音识别(ASR)客户端工具 —— 三个入口共用:
 *   标准版 components/ai-float、关怀版 components/care-ai-sheet、AI 助教 subpkg-ai/agent。
 *
 * 链路:wx.getRecorderManager() 录音(16k / 单声道 / wav,≤60s)
 *      → wx.uploadFile → 后端 POST /api/v1/asr/transcribe(后端零落盘)
 *      → 腾讯云一句话识别 → 文本回填输入框(再由用户点发送)
 *
 * 几个刻意的决定(都有护栏测试盯着,tests/asr.test.js):
 *  1) **录音器是模块级单例**:wx.getRecorderManager() 重复创建会串台、回调错乱;
 *     但**回调每次 startRecord 覆盖** —— 谁在录音,谁的 onDone 生效。
 *     ⚠️ Task 22:单例也意味着"一次失败会传染给所有入口"（真机上语音答题与 AI 助手一起挂）。
 *     所以每次开录前 / 失败后重试前都调 resetRecorder() 自愈,并丢掉它那次 stop 的迟到回调。
 *  2) **录音参数是硬契约**:腾讯云一句话识别上限 60s,16k 单声道识别率最好。
 *     把采样率改成 44100、声道改成 2 不会报错,只会"悄悄变差",所以钉进测试。
 *  3) **取消录音必须丢弃结果**:手指滑出按钮、来电话中断都走 stopRecord(true),
 *     否则用户"取消了"却照样上传、照样把文字塞进输入框。
 *  4) **回填前按 maxLen 截断**:小程序 input 的 maxlength 只约束手动输入,
 *     setData 回填不受它管 —— 不截断就能塞进 300 字以上(助教页有 300 上限)。
 *  5) **上传后删本地临时录音**:音频含个人信息,手机上也不该长期留着。
 *  6) 文案一律走 errorText / recordErrorText:后端 detail 已经是人话就直接用,
 *     其余情况给"能用得上"的提示(而不是把 HTTP 码甩给老人)。
 */
const config = require('../config/index')

const ENDPOINT = '/asr/transcribe'

// ── 录音参数(与腾讯云一句话识别的硬契约,勿随手改) ──────────────────────
const RECORD_OPTIONS = {
  duration: 60000,        // 上限 60 秒:超了腾讯云报 ErrorVoicedataTooLong
  sampleRate: 16000,      // 16k:8k 是电话场景,识别率明显更差
  numberOfChannels: 1,    // 单声道(ASR 基本都只吃单声道)
  encodeBitRate: 48000,   // 16k 采样率下 mp3 的合法区间是 24000~96000
  // ⚠️ 这里**必须是 mp3**(或 aac),不能写 wav —— 2026-10-01 真机实测踩过:
  //   微信录音原生只支持 mp3/aac;官方文档明确"设置不合法的采样率或编码码率会导致录音失败",
  //   wav/PCM + encodeBitRate 在真机上就是不合法组合 → 点话筒直接报"录音失败,请重试";
  //   开发者工具上录音能成,但产出的字节被腾讯云判为"音频数据无效"。
  //   mp3 在腾讯云支持列表内,60 秒约 360KB,远小于 2.2MB 上限。
  format: 'mp3',
}

// 后缀 → 腾讯云 VoiceFormat。声明给腾讯云的格式必须与实际字节一致,
// 所以按录音文件后缀推断;平台偶尔换后缀(工具上是 http://tmp/xxx.mp3,
// 真机是 wxfile://xxx.mp3),写死一种就会在某一端翻车。
const FORMAT_BY_EXT = {
  mp3: 'mp3',
  aac: 'aac',
  m4a: 'm4a',
  wav: 'wav',
  pcm: 'pcm',
  amr: 'amr',
  ogg: 'ogg-opus',
  opus: 'ogg-opus',
  spx: 'speex',
  speex: 'speex',
  silk: 'silk',
}

const MAX_LEN_DEFAULT = 300

// 模块级单例:recorder 只创建一次;session 记录"当前这次录音"的回调与取消标记
let recorder = null
let session = null
// ⚠️ Task 22:resetRecorder() 发出的那次 stop() 的回调是**迟到**的 —— 真机上往往要等下一轮
//    录音都已经 start() 了它才到。用这个标记把它认出来丢掉,免得它冒充新一轮录音的结果
//    (那会让用户"一按住就被告知没有录到声音")。
let pendingResetStop = false

/** 小程序内取 apiBase(与 services/api.js 同一套兜底规则);单测环境没有 getApp 就走 config。 */
function apiBase() {
  try {
    if (typeof getApp === 'function') {
      const app = getApp()
      if (app && app.globalData && app.globalData.apiBase) return app.globalData.apiBase
    }
  } catch (e) {
    // 单测/异常环境:忽略,退回 config
  }
  return config.apiBase
}

// ── 纯函数(护栏测试直接钉这几个) ────────────────────────────────────────

/** 识别结果回填输入框之前必须过这一道:去掉两端空白 + 按 maxLen 截断。 */
function clampText(text, max) {
  const s = String(text == null ? '' : text).trim()
  const limit = Number(max) > 0 ? Number(max) : MAX_LEN_DEFAULT
  return s.length > limit ? s.slice(0, limit) : s
}

/** 按录音文件后缀推断要声明给腾讯云的音频格式(拿不到就用 fallback)。 */
function formatFromPath(filePath, fallback) {
  const m = String(filePath || '').match(/\.([a-z0-9]+)(?:[?#]|$)/i)
  const ext = m ? m[1].toLowerCase() : ''
  return FORMAT_BY_EXT[ext] || fallback || RECORD_OPTIONS.format
}

/** 上传/识别失败时给用户看什么。后端 detail 已经是人话,优先用它。 */
function errorText(statusCode, detail) {
  const msg = String(detail == null ? '' : detail).trim()
  if (msg) return msg
  if (statusCode === 401) return '登录已过期，请重新进入'
  if (!statusCode) return '网络异常，语音识别暂不可用'
  return '语音识别暂时不可用，先用打字吧'
}

/** 录音器自身报错(权限、被占用等)时给用户看什么。 */
function recordErrorText(err) {
  const raw = String((err && err.errMsg) || '').toLowerCase()
  if (/deny|denied|permission|auth/.test(raw)) return '需要麦克风权限才能说话'
  return '录音失败，请重试'
}

// ── 录音 ────────────────────────────────────────────────────────────────

function ensureRecorder() {
  if (recorder) return recorder
  recorder = wx.getRecorderManager()
  // 只注册一次:每次都按 session 分发,避免历史上"上一个页面的回调还在响"
  recorder.onStart(() => {
    // ⚠️ Task 22:平台按 stop → start 的顺序回调,所以 onStart 到了就说明上一次
    //    resetRecorder 的迟到 onStop 不会再来 —— 解开标记,别让"自愈"吞掉这一轮自己的结果。
    pendingResetStop = false
    if (session && session.handlers.onStart) session.handlers.onStart()
  })
  recorder.onStop((res) => {
    // ⚠️ Task 22:resetRecorder() 那次 stop 的迟到回调**不属于当前这一轮**录音,直接丢掉。
    //    只有"当前这一轮自己请求过 stop"才放行(否则会误伤停止录音拿到的结果)。
    if (pendingResetStop && !(session && session.stopRequested)) {
      pendingResetStop = false
      return
    }
    pendingResetStop = false
    const s = session
    session = null                      // 先清,避免回调里又 startRecord 时被打断
    if (!s || s.discard) return         // 取消:结果丢弃,不上传
    if (s.handlers.onDone) s.handlers.onDone(res || {})
  })
  recorder.onError((err) => {
    pendingResetStop = false            // 出错了就没有"迟到的 onStop"可言(见 resetRecorder)
    const s = session
    session = null
    // 原始 errMsg 是排查"真机上录不了音"的唯一线索(界面上只给人话),
    // 真机调试的 Console 里能看到这一行
    console.log('[ASR] recorder error:', err)
    if (s && s.handlers.onError) s.handlers.onError(recordErrorText(err))
  })
  return recorder
}

/**
 * 开始录音。必须传回调:hooks.onStart / onDone(res) / onError(人话文案)。
 * 调用前请先 ensureRecordAuth(否则首次会因未授权直接失败)。
 */
function startRecord(hooks) {
  session = { handlers: hooks || {}, discard: false }
  ensureRecorder().start(RECORD_OPTIONS)
}

/** 结束录音。discard = true 表示取消(手指滑出/中断),结果丢弃、不上传。 */
function stopRecord(discard) {
  if (session) {
    // ⚠️ Task 22:标记"这次 stop 是本轮自己请求的" —— onStop 用它把自己和
    //    resetRecorder 的迟到回调区分开(见 ensureRecorder 里的 onStop)。
    session.stopRequested = true
    if (discard) session.discard = true
  }
  if (recorder) recorder.stop()
}

/**
 * ⚠️ Task 22(真机 2026-10-01 20:26,用户):语音答题与 AI 助手**同时**弹「录音失败,请重试」。
 *   两条路用的是**同一个** `wx.getRecorderManager()` 单例:一次失败 / 被系统打断(来电话、
 *   其它 App/语音输入法占用麦克风)会留下"仍在录"的状态,之后每次 `start()` 都
 *   `operateRecorder:fail` —— 表现就是"按住了,但它说录音失败"。
 *   所以自愈必须做在 asr 这一层:**每次开录前**、**失败后重试前**各调一次,把单例解开。
 *   即使没在录音也安全(可重复调用 —— 反正下一次开录前都会调)。
 */
function resetRecorder() {
  try {
    const r = ensureRecorder()
    // 这次 stop 的回调(若有)属于**上一段**录音:标记它,别让它冒充新一轮的结果
    pendingResetStop = true
    if (r && r.stop) r.stop()
  } catch (e) {
    // 拿不到录音器(单测/极老基础库):没有 stop 就没有迟到回调,标记也别设
  }
  session = null                        // 清掉"在录"标志(isRecording() 随之变 false)
}

/** 是否正在录音(页面用来决定按钮态;不看 session 是因为 stop 之后回调还没到)。 */
function isRecording() {
  return !!session && !session.discard
}

// ── 授权 ────────────────────────────────────────────────────────────────

/**
 * 保证有 scope.record 权限。
 * 被拒后**弹框说明并提供退路**(按钮用打字),用户点「去设置」才 openSetting ——
 * 微信要求 openSetting 必须由用户点击触发,不能在 fail 回调里直接调,所以中间必须有这个 modal。
 */
function ensureRecordAuth(hooks) {
  const h = hooks || {}
  const grant = () => { if (h.onGranted) h.onGranted() }
  const deny = () => {
    wx.showModal({
      title: '需要麦克风权限',
      content: '语音输入要用到麦克风。可以在设置里打开，或者直接用键盘打字。',
      confirmText: '去设置',
      cancelText: '用打字',
      success: (res) => {
        if (res && res.confirm) wx.openSetting({})
        if (h.onDenied) h.onDenied()
      },
      fail: () => { if (h.onDenied) h.onDenied() },
    })
  }
  wx.getSetting({
    success: (res) => {
      const auth = (res && res.authSetting) || {}
      if (auth['scope.record']) return grant()
      wx.authorize({ scope: 'scope.record', success: grant, fail: deny })
    },
    // getSetting 本身失败(极少数):不拦着用户,让他直接试录音
    fail: grant,
  })
}

// ── 上传识别 ────────────────────────────────────────────────────────────

/**
 * 把录音文件发给后端识别。
 * hooks.onDone(text) 拿到的是**已按 maxLen 截断**的文本;hooks.onFail(文案) 拿到人话。
 */
function transcribe(filePath, hooks) {
  const h = hooks || {}
  const maxLen = h.maxLen || MAX_LEN_DEFAULT
  const token = credentials.getAccess()
  // 声明给腾讯云的格式必须与上传的字节一致 → 按实际后缀走,不写死
  const formData = { format: formatFromPath(filePath, RECORD_OPTIONS.format) }
  if (h.engine) formData.engine = h.engine

  authorized({
    url: `${apiBase()}${ENDPOINT}`,
    filePath,
    name: 'file',                                      // 必须与后端 UploadFile 参数名一致
    formData,
    header: token ? { Authorization: `Bearer ${token}` } : {},
    success: (res) => {
      let data = null
      try {
        data = JSON.parse((res && res.data) || '')
      } catch (e) {
        data = null                                    // 网关错误页/空响应都落这里
      }
      const status = (res && res.statusCode) || 0
      if (status >= 200 && status < 300 && data && typeof data.text === 'string') {
        if (h.onDone) h.onDone(clampText(data.text, maxLen))
        return
      }
      if (h.onFail) h.onFail(errorText(status, data && data.detail))
    },
    fail: () => { if (h.onFail) h.onFail(errorText(0, '')) },
  }, true)
}

/** 删掉本地临时录音文件(音频是个人信息,不留在手机上)。失败静默忽略。 */
function cleanupFile(filePath) {
  if (!filePath) return
  try {
    wx.getFileSystemManager().unlink({ filePath, fail: () => {} })
  } catch (e) {
    // 老基础库没有 getFileSystemManager:忽略
  }
}

module.exports = {
  RECORD_OPTIONS,
  clampText,
  formatFromPath,
  errorText,
  recordErrorText,
  startRecord,
  stopRecord,
  resetRecorder,
  isRecording,
  ensureRecordAuth,
  transcribe,
  cleanupFile,
}
