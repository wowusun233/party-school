const store = require('../stores/userStore')
const { authorized } = require('../services/session')
const config = require('../config/index')

// 一个汉字 3 字节，会被拆到两个分片里：用字节缓冲 + 手动 UTF-8 解码，
// 遇到不完整的多字节序列就留到下一片，避免分片边界丢字。
function utf8Decode(bytes) {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    if (b < 0x80) {
      out += String.fromCharCode(b)
      i += 1
    } else if ((b & 0xE0) === 0xC0) {
      out += String.fromCharCode(((b & 0x1F) << 6) | (bytes[i + 1] & 0x3F))
      i += 2
    } else if ((b & 0xF0) === 0xE0) {
      out += String.fromCharCode(
        ((b & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F)
      )
      i += 3
    } else {
      const cp =
        ((b & 0x07) << 18) |
        ((bytes[i + 1] & 0x3F) << 12) |
        ((bytes[i + 2] & 0x3F) << 6) |
        (bytes[i + 3] & 0x3F)
      const u = cp - 0x10000
      out += String.fromCharCode(0xD800 + (u >> 10), 0xDC00 + (u & 0x3FF))
      i += 4
    }
  }
  return out
}

function createUtf8Decoder() {
  let pending = []
  return function decode(data) {
    let incoming
    if (typeof data === 'string') {
      incoming = []
      for (let i = 0; i < data.length; i++) incoming.push(data.charCodeAt(i) & 0xFF)
    } else {
      incoming = Array.prototype.slice.call(new Uint8Array(data))
    }

    const bytes = pending.concat(incoming)
    let cut = bytes.length
    let i = bytes.length - 1
    let back = 0
    while (i >= 0 && back < 4 && (bytes[i] & 0xC0) === 0x80) {
      i -= 1
      back += 1
    }
    if (i >= 0 && (bytes[i] & 0x80) !== 0) {
      const lead = bytes[i]
      let need = 2
      if ((lead & 0xF0) === 0xF0) need = 4
      else if ((lead & 0xE0) === 0xE0) need = 3
      cut = bytes.length - i >= need ? bytes.length : i
    }

    pending = bytes.slice(cut)
    return utf8Decode(bytes.slice(0, cut))
  }
}

const FLUSH_INTERVAL = 60 // 增量攒 60ms 再回调一次，避免每个 token 都 setData

/**
 * 以 NDJSON 分块方式请求后端的流式接口。
 *
 * 约定：服务端每行一个 JSON ——
 *   {"type":"delta","text":…}                     文本增量
 *   {"type":"action","label":…,"path":…}          跳转按钮（正文发完后、done 之前发出）
 *   {"type":"sources","items":[…]}                参考资料来源（正文发完后、done 之前）
 *   {"type":"done",…}                             本轮结束（**总是最后一行**）
 *   {"type":"error","message":…}                  出错
 *
 * @param {object} options
 * @param {string} options.url        接口路径（不含 apiBase）
 * @param {object} options.data       请求体
 * @param {function} options.onDelta  收到文本增量（已按 60ms 合批）
 * @param {function} options.onAction 收到跳转按钮（{label, path}）
 * @param {function} options.onSources 收到参考资料来源
 *        （`[{content_id, title, heading, text, score}]`，正文发完后、done 之前）
 * @param {function} options.onDone   服务端 done（带 cached / has_bank_analysis 等）
 * @param {function} options.onError  出错（{message, statusCode}）
 * @returns {{abort: function, unsupported: boolean}}
 *          unsupported = true 表示当前基础库不支持分块，调用方应回退非流式接口
 */
function streamNdjson(options) {
  const { url, data, onDelta, onAction, onSources, onDone, onError } = options
  const decoder = createUtf8Decoder()
  const generation = store.generation

  let lineBuffer = ''
  let pendingText = ''
  let flushTimer = null
  let aborted = false
  let done = false

  const flush = () => {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (!pendingText || generation !== store.generation) return
    const text = pendingText
    pendingText = ''
    if (onDelta) onDelta(text)
  }

  const scheduleFlush = () => {
    if (flushTimer) return
    flushTimer = setTimeout(flush, FLUSH_INTERVAL)
  }

  const task = authorized({
    url: `${config.apiBase}${url}`,
    method: 'POST',
    data,
    header: {
      'Content-Type': 'application/json',
    },
    timeout: 60000,
    enableChunked: true,
    success: (res) => {
      if (aborted || generation !== store.generation || done) return
      flush()
      if (res && res.statusCode >= 400) {
        if (onError) {
          onError({
            statusCode: res.statusCode,
            message: res.statusCode === 401 ? '登录已过期，请重新进入' : 'AI 暂时不可用，请稍后再试',
          })
        }
        return
      }
      if (!done && onError) onError({ message: '连接中断，请重试' })
    },
    fail: (err) => {
      if (aborted || generation !== store.generation || done) return
      if (onError) onError({ message: /timeout/i.test(err && err.errMsg || '') ? '回答超时，请稍后重试。' : '网络连接中断，请检查网络后重试。' })
    },
  })

  if (typeof task.onChunkReceived !== 'function') {
    // 老基础库不支持分块：立刻中断，交给调用方走非流式
    aborted = true
    try {
      task.abort()
    } catch (e) {
      // 忽略
    }
    return { abort() {}, unsupported: true }
  }

  task.onChunkReceived((res) => {
    if (aborted || generation !== store.generation || done) return
    lineBuffer += decoder(res.data)
    const lines = lineBuffer.split('\n')
    lineBuffer = lines.pop() || '' // 末段可能是半行，留到下次

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue
      let payload
      try {
        payload = JSON.parse(line)
      } catch (e) {
        continue // 脏分片直接跳过
      }
      if (done) return
      if (payload.type === 'delta' && payload.text) {
        pendingText += payload.text
        scheduleFlush()
      } else if (payload.type === 'action' && payload.path) {
        // 动作按钮：由后端在正文发完之后、done 之前单独发出（不在正文里放标记）。
        // 路径已经过后端白名单校验，前端还会再校验一次（见 ai-float 的 AI_PATHS）。
        flush() // 先把已攒的正文吐出去，保证"文字在前、按钮在后"的视觉顺序
        if (onAction) onAction({ label: payload.label || '', path: payload.path, params: payload.params })
      } else if (payload.type === 'sources' && Array.isArray(payload.items)) {
        // 参考资料来源：[{content_id, title, heading, text, score}]
        // 与 action 同理，正文先吐出去，保证「文字在前、资料在后」的顺序。
        // items 不是数组就直接忽略 —— 脏数据不该让整轮对话中断。
        flush()
        if (onSources) onSources(payload.items)
      } else if (payload.type === 'done') {
        done = true
        flush()
        if (onDone) onDone(payload)
      } else if (payload.type === 'error') {
        done = true
        flush()
        if (onError) onError({ message: payload.message || 'AI 生成中断，请重试' })
      }
    }
  })

  return {
    abort() {
      aborted = true
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      pendingText = ''
      try {
        task.abort()
      } catch (e) {
        // 忽略：请求可能已经结束
      }
    },
    unsupported: false,
  }
}

module.exports = { streamNdjson }
