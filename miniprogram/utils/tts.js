/**
 * 语音朗读客户端(关怀模式)。
 *
 * 职责:调后端 /tts/synthesize 合成 → 用 innerAudioContext 播放。
 * 全局同一时刻只允许一路语音:每次 play/playChunks 前会先 stopAll(),
 * 旧播放器按 token 失效,其回调静默丢弃,避免"停止后又响一声"。
 *
 * 长文本按 500 字分块(约 2 分钟音频/块),播完一块再取下一块,降低首包等待。
 */

const api = require('../services/api')
const config = require('../config/index')
const careMode = require('./care-mode')

const CHUNK_SIZE = 500          // 每块最大字数
const MAX_TEXT = 1500           // 与后端上限一致

// 模块级单例播放器状态
let active = null               // { token, audio } —— 当前正在响的那一个
//  合成是异步的:从调用 play/playChunks 到 audio 真正创建之间有一段等待,
//    这段时间 active 还是 null。若 stopAll() 只看 active,就**作废不了在途的合成**,
//    合成回来后照样播音 —— 表现是"点了暂停/继续没反应或声音错乱"(踩过)。
//    所以额外持有 token 引用,只要发起过播放就能随时作废。
let currentToken = null


/* ── 文本处理 ───────────────────────────────────────────────────── */

/** 去掉 HTML 标签与常见实体,得到可朗读的纯文本 */
function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 按句边界切块(单句超长才硬切),便于逐块合成播放 */
function splitForTTS(text, chunkSize) {
  const size = chunkSize || CHUNK_SIZE
  const src = String(text || '').trim()
  if (!src) return []
  // 用 match 而非 split+lookbehind,兼容旧 JS 引擎
  const sentences = src.match(/[^。!?;!?;\n]+[。!?;!?;\n]?/g) || [src]

  const chunks = []
  let buf = ''
  sentences.forEach((s) => {
    if (s.length > size) {
      if (buf) { chunks.push(buf); buf = '' }
      for (let i = 0; i < s.length; i += size) chunks.push(s.slice(i, i + size))
      return
    }
    if ((buf + s).length > size) { chunks.push(buf); buf = s }
    else buf += s
  })
  if (buf) chunks.push(buf)
  return chunks
}

/** 相对路径 /api/v1/tts/audio/x.mp3 → 可播放的完整地址 */
function resolveAudioUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  // config.apiBase 形如 http://host:8001/api/v1,需去掉 /api/v1 再拼
  return config.apiBase.replace(/\/api\/v1\/?$/, '') + path
}

/* ── 播放控制 ───────────────────────────────────────────────────── */

/** 合成一段文本,返回可播放 URL(失败抛错,由调用方提示) */
async function synthesize(text) {
  const rate = careMode.rateStringOf(careMode.getCareState().speechRate)
  const res = await api.synthesizeTts({ text: String(text).slice(0, MAX_TEXT), rate })
  const url = resolveAudioUrl(res && res.url)
  if (!url) throw new Error('语音合成失败')
  return url
}

/** 停止当前所有语音(含"已发起但还在合成中"的那一段) */
function stopAll() {
  if (currentToken) currentToken.stopped = true
  if (active) {
    try { active.audio.stop() } catch (e) {}
    try { active.audio.destroy() } catch (e) {}
  }
  active = null
  currentToken = null
}

/** 播放单段文本 */
function play(text, opts) {
  const options = opts || {}
  stopAll()
  const token = { stopped: false }
  currentToken = token
  return synthesize(text)
    .then((url) => {
      if (token.stopped) return
      const audio = wx.createInnerAudioContext()
      active = { token, audio }
      try { audio.obeyMuteSwitch = false } catch (e) {}
      audio.src = url
      audio.autoplay = true
      try { audio.play() } catch (e) {}
      audio.onEnded(() => {
        if (token.stopped) return
        active = null
        audio.destroy()
        options.onEnd && options.onEnd()
      })
      audio.onError(() => {
        if (token.stopped) return
        active = null
        audio.destroy()
        options.onError && options.onError('语音播放失败')
      })
    })
    .catch((e) => {
      if (token.stopped) return
      active = null
      options.onError && options.onError((e && e.message) || '语音服务暂不可用')
    })
}

/** 顺序播放多段(播完一块自动取下一块) */
function playChunks(chunks, opts) {
  const options = opts || {}
  const list = (chunks || []).filter((c) => c && c.trim())
  if (!list.length) {
    options.onError && options.onError('没有可朗读的内容')
    return
  }
  stopAll()
  const token = { stopped: false }
  currentToken = token
  let index = 0

  const next = () => {
    if (token.stopped) return
    if (index >= list.length) {
      active = null
      if (currentToken === token) currentToken = null
      options.onEnd && options.onEnd()
      return
    }
    const piece = list[index++]
    synthesize(piece)
      .then((url) => {
        if (token.stopped) return
        const audio = wx.createInnerAudioContext()
        active = { token, audio }
        //  iOS 上 obeyMuteSwitch 默认为 true —— 手机拨到静音就整个没声音。
        //   关怀模式是给老人用的,必须无视静音开关。必须在 play() 之前设。
        try { audio.obeyMuteSwitch = false } catch (e) {}
        audio.src = url
        audio.autoplay = true
        //  autoplay 写在 src 之后,部分内核不会真的启动 —— 必须显式 play()。
        //   实测:只靠 autoplay 时 duration 能拿到、onPlay 也会触发,但 currentTime 永远是 0,
        //   表现就是"点了播报没声音"(排查记录见设计文档 §9)。
        try { audio.play() } catch (e) {}
        audio.onEnded(() => {
          if (token.stopped) return
          try { audio.destroy() } catch (e) {}
          next()
        })
        audio.onError(() => {
          if (token.stopped) return
          try { audio.destroy() } catch (e) {}
          active = null
          options.onError && options.onError('语音播放失败')
        })
      })
      .catch((e) => {
        if (token.stopped) return
        active = null
        options.onError && options.onError((e && e.message) || '语音服务暂不可用')
      })
  }
  next()
}

/** 当前是否正在朗读 */
function isPlaying() {
  return !!active
}

module.exports = {
  stripHtml,
  splitForTTS,
  resolveAudioUrl,
  synthesize,
  play,
  playChunks,
  stopAll,
  isPlaying,
}
