const { storageKey } = require('./session-credentials')
const store = require('../stores/userStore')
const { request } = require('./request')
const { durationText, legacyStudy } = require('./study')
const cache = new Map()
let hidden = []
let owner = ''
let revision = 0
let legacySnapshot

const listeners = new Set()
function afterLearning() {
  invalidate()
  listeners.forEach(fn => fn())
}

function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function invalidate() {
  cache.clear()
  legacySnapshot = null
  revision++
}

// 不把 token 写进反馈键。登录会话更替时，连未完成的旧请求也一并作废。
function session() {
  const user = store.data.userInfo || (getApp().globalData || {}).userInfo
  const key = user && user.id ? 'hiddenRecommendations.' + user.id : ''
  const id = store.generation + ':' + key
  if (owner !== id) {
    owner = id
    const value = key && wx.getStorageSync(storageKey(key))
    hidden = Array.isArray(value) ? value.map(Number) : []
    invalidate()
  }
  return { id, key, revision, hiddenId: hidden[0] || 0 }
}

function feedback(id, remove) {
  const { key } = session()
  hidden = hidden.filter(i => i !== Number(id))
  if (!remove) hidden.unshift(Number(id))
  invalidate()
  if (key) {
    try { wx.setStorageSync(storageKey(key), hidden) } catch (_) {
      wx.showToast({ title: '存储空间不足，本次登录内生效', icon: 'none' })
    }
  }
}

function rows(data) {
  if (Array.isArray(data)) return data
  if (data && typeof data === 'object') return rows(data.recommendations || data.items || data.data)
  throw new Error('推荐数据格式异常')
}

function normalize(data, exclude, kind, topic) {
  const seen = new Set([...hidden, ...exclude])
  const result = []
  for (const raw of rows(data)) {
    const id = Number(raw.content_id || raw.id)
    const title = raw.title || raw.content_title
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    // 旧接口可能忽略分类或返回未经核对的模型文案。没有证据时只展示可验证的字段。
    const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter(v => v && (raw.required_seconds != null || !/\d+分钟/.test(v))) : []
    const progress = raw.progress_percent == null ? null : Math.min(100, Math.max(0, Number(raw.progress_percent)))
    const type = raw.kind || (progress === 100 ? 'consolidate' : progress > 0 ? 'continue' : 'all')
    if ((!evidence.length || raw.legacy) && topic && !(title + (raw.category_name || '') + (raw.summary || '')).includes(topic)) continue
    if (kind !== 'all' && type !== kind && !(kind === 'weak' && topic && !raw.kind)) continue
    if (progress === 100 && kind !== 'consolidate' && (!evidence.length || raw.legacy)) continue
    let reason = evidence[0]
    if (!reason) {
      if (progress > 0 && progress < 100) reason = '上次学到' + Math.floor(progress) + '%，可以接着学。'
      else if (type === 'continue') reason = '这项学习还未完成，可以继续。'
      else if (type === 'consolidate') reason = '回顾《' + title + '》中的要点。'
      else reason = '从《' + title + '》了解' + (raw.category_name || '这个主题') + '。'
    }
    result.push({ ...raw, content_id: id, title, kind: type, progress_percent: progress, reason,
      legacy: raw.legacy || !evidence.length,
      evidence: evidence.length ? evidence : [reason] })
  }
  return result
}

// 旧版推荐没有记录、时长时，按内容 ID 对照公开目录和本人的学习记录。
// 只在展示卡片或接口降级时补取，整批复用一份快照，避免逐条请求详情。
async function legacyData(fetch, revisionAtStart) {
  if (legacySnapshot && legacySnapshot.until > Date.now()) return legacySnapshot.promise
  async function allRecords() {
    const history = new Map()
    for (let page = 1; ; page++) {
      if (session().revision !== revisionAtStart) throw new Error('学习数据已更新')
      const records = await fetch('/records/my', { page, page_size: 100 })
      const list = rows(records)
      list.forEach(r => {
        history.set(r.content_id + ':' + (r.task_id || 0), r)
        if (!history.has(r.content_id) || r.status === 'completed') history.set(r.content_id, r)
      })
      if (!list.length || !(page < records.total_pages)) return history
    }
  }
  const promise = Promise.all([fetch('/contents/public/list', { page: 1, page_size: 100 }), allRecords()])
    .then(([catalog, history]) => ({ catalog: rows(catalog), history }))
    .catch(err => {
      if (legacySnapshot && legacySnapshot.promise === promise) legacySnapshot = null
      throw err
    })
  legacySnapshot = { promise, until: Date.now() + 300000 }
  return promise
}

function supplement({ catalog, history }, kind, topic, remote) {
  const contents = new Map(catalog.map(c => [c.id, c]))
  const list = (remote || catalog).map(c => {
    const id = Number(c.content_id || c.id)
    const meta = contents.get(id) || {}
    const r = c.task_id ? history.get(id + ':' + c.task_id) : history.get(id)
    const done = r && r.status === 'completed'
    const started = r && (r.progress_percent || r.duration_seconds)
    const type = done ? 'consolidate' : started ? 'continue' : 'explore'
    const video = (c.content_type || meta.content_type) === 'video'
    const study = legacyStudy({ ...meta, video_duration: meta.video_duration || c.video_duration }, r || (c.progress_percent > 0 ? { duration_seconds: c.studied_seconds } : null), video)
    const progress = done ? 100 : r ? r.progress_percent : c.progress_percent == null ? null : c.progress_percent
    const facts = []
    if (r && !done && progress > 0) facts.push('上次学到' + Math.floor(progress) + '%，' + durationText(study) + '。')
    const row = remote ? c : { title: c.title, summary: (c.summary || '').slice(0, 120) }
    return { ...row, content_id: id, content_type: c.content_type || meta.content_type, kind: c.kind || (topic && !done && kind === 'weak' ? 'weak' : type),
      ...study, video_duration: c.video_duration || meta.video_duration,
      cover_image_url: c.cover_image_url || meta.cover_image_url, category_name: c.category_name || meta.category_name,
      legacy: true, evidence: facts, remaining_minutes: null, progress_percent: progress, task_id: c.task_id || r && r.task_id }
  })
  return list.sort((a, b) => b.progress_percent - a.progress_percent)
}

async function load({ kind = 'all', topic = '', exclude = [], refresh = false } = {}) {
  const current = session()
  const key = JSON.stringify([kind, topic])
  const cached = cache.get(key)
  if (!exclude.length && !refresh && cached && cached.until > Date.now()) return cached.items
  const fetch = (url, data) => request({ url, data, method: 'GET', quiet: true, scope: current.revision })
  const omitted = Array.from(new Set([...exclude, ...hidden])).slice(0, 120)
  let items
  try {
    const data = await fetch('/ai/recommendations', {
      kind, topic, exclude: omitted.join(','), hidden: hidden.slice(0, 120).join(',')
    })
    if (session().revision !== current.revision) throw new Error('学习数据已更新')
    const original = rows(data)
    items = normalize(original, exclude, kind, topic)
    if (listeners.size && original.some(r => !r.evidence || r.required_seconds == null && r.remaining_minutes)) {
      try {
        const snapshot = await legacyData(fetch, current.revision)
        items = normalize(supplement(snapshot, kind, topic, original), exclude, kind, topic)
        if (items.length < 5 && (kind !== 'all' || exclude.length || hidden.length || items.length < original.length)) {
          const skip = exclude.concat(items.map(r => r.content_id))
          const extra = normalize(supplement(snapshot, kind, topic), skip, kind, topic)
          items = items.concat(extra).slice(0, 5)
        }
      } catch (_) { /* 旧接口的辅助数据不可用时，仍保留可核对的标题和分类。 */ }
    }
  } catch (error) {
    if (session().revision !== current.revision || [401, 403].includes(error.statusCode)) throw error
    const snapshot = await legacyData(fetch, current.revision)
    items = normalize(supplement(snapshot, kind, topic), exclude, kind, topic).slice(0, 5)
  }
  if (session().revision !== current.revision) throw new Error('学习数据已更新')
  if (!exclude.length) save(kind, topic, items)
  return items
}

function save(kind, topic, items, seen = []) {
  cache.set(JSON.stringify([kind, topic]), { items, seen, until: Date.now() + 300000 })
}

async function rotate(kind, topic, current, replaceId) {
  const snapshot = session()
  const key = JSON.stringify([kind, topic])
  const previous = cache.get(key) || { items: [], seen: [] }
  const ids = current.map(r => r.content_id)
  const exclude = Array.from(new Set(ids.concat(previous.seen))).slice(0, 40)
  let candidates = previous.items.filter(r => !exclude.includes(r.content_id))
  if (!replaceId || !candidates.length) {
    let more = await load({ kind, topic, exclude })
    if (!more.length && !candidates.length && exclude.length > ids.length) {
      more = await load({ kind, topic, exclude: ids })
    }
    candidates = normalize([...candidates, ...more], ids, kind, topic)
  }
  if (snapshot.revision !== session().revision || cache.has(key) && cache.get(key) !== previous) return null
  if (!candidates.length) {
    previous.seen = []
    wx.showToast({ title: '暂时没有更多内容', icon: 'none' })
    return previous.items.length ? previous.items : current
  }
  const items = replaceId
    ? current.map(r => r.content_id === replaceId ? candidates[0] : r).concat(candidates.slice(1))
    : candidates
  save(kind, topic, items.slice(0, 5), (replaceId ? [replaceId].concat(previous.seen) : exclude).slice(0, 35))
  return items.slice(0, 5)
}

// 旧版助手没有推荐证据接口。用真实进度和目录构造主体，只请助手就给定资料补充一个导读问题。
async function legacyAnswer(rec, source) {
  const owner = session().id
  const answer = (rec.ids.length > 1 ? '今天可以按下面的顺序学。\n' : '') + rec.fallback
  const content = rec.question + '\n当前推荐与学习记录如下。\n' + rec.fallback.slice(0, 700) +
    '\n推荐依据已展示。请仅根据这些资料，补充一个学习时可以思考的问题。只写一句问句，不推测成绩、进度或个人能力。'
  try {
    const res = await request({ url: '/ai/chat', method: 'POST', quiet: true,
      data: { messages: [{ role: 'user', content }], source, recommendation_ids: rec.ids } })
    if (session().id !== owner) return ''
    const question = String(res && res.reply || '').trim()
    if (/^[^。！!？?\n]{4,90}[？?]$/.test(question) && !/得分|考试|编号|片段|进度|%|正确率/.test(question)) {
      return answer + '\n学习时可以想一想，' + question
    }
  } catch (_) { /* AI 请求失败时仍可说明卡片依据。 */ }
  return session().id === owner ? answer : ''
}

function hiddenIds() {
  session()
  return hidden.slice(0, 120)
}

module.exports = { legacyAnswer, hiddenIds, afterLearning, subscribe, load, rotate, session, hide: id => feedback(id, false), undo: id => feedback(id, true), invalidate }
