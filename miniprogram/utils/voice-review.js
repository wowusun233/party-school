/**
 * 复习队列 → 语音复习脚本(纯函数,零依赖,可单测)。
 *
 * 输入是「我的复习」页拿到的分组队列 `groups`(回顾 index.js:load 里的形状),
 * 输出是一条可直接顺序朗读/作答的脚本:
 *   { type:'card', id, source_id, title, text }            —— 要点卡片
 *   { type:'quiz', id, title, stem, options, question_type } —— 微测验
 *
 * ⚠️ 卡片必须带上 source_id:页面上「去读原文」跳的是文章详情页
 *    (subpkg-learning/review/index.js onGoContent → /subpkg-learning/content-detail/index?content_id=<source_id>),
 *    语音说「查看原文」走的是同一个动作 —— 丢了 source_id 就跳不了。
 *
 * ⚠️ 微测验的题面有两处来源,必须都认:
 *    ① 单测/纯数据:题干直接挂在队列项上(it.stem / it.options)—— 见 tests/voice-review.test.js A 段;
 *    ② 真实接口(backend/app/services/review_service.py:386):题面嵌在 it.quiz 里,
 *       队列项只有 title/summary。所以第二个参数 quizById 是 `{ [队列项id]: question }`。
 *    缺了 ②,真机上微测验会只念标题、没有选项 —— 语音根本答不了(实测会踩)。
 */

/** 选项键兜底:接口没给 key 时按 A/B/C/D 编(A 段测试就是这种纯数据) */
function optionKey(o, i) {
  return (o && o.key) || String.fromCharCode(65 + i)
}

function buildQueueScript(groups, quizById) {
  const out = []
  ;(groups || []).forEach((g) => {
    (g.items || []).forEach((it) => {
      if (it.action === 'quiz') {
        const q = (quizById && quizById[it.id]) || it
        const rawOptions = (it.options && it.options.length ? it.options : (q && q.options)) || []
        out.push({
          type: 'quiz',
          id: it.id,
          title: it.title || '',
          stem: it.stem || (q && q.stem) || it.title || '',
          options: rawOptions.map((o, i) => ({ key: optionKey(o, i), text: (o && o.text) || '' })),
          question_type: it.question_type || (q && q.question_type) || 'single_choice',
        })
      } else {
        const text = [it.title, it.summary].filter(Boolean).join('。')
        out.push({ type: 'card', id: it.id, source_id: it.source_id, title: it.title || '', text: text })
      }
    })
  })
  return out
}

/**
 * 队列走完后的总结一句话。
 * ⚠️ 「明天再来」= **答错的**(它们被 reset 回 1 天),不是"没答的" ——
 *    计划原稿写的是 `total - right - mastered`,与本任务自己的断言对不上
 *    ({total:6,right:4,wrong:2,mastered:1} 会算出 1,断言要 2),按语义取 wrong。
 */
function summarize(r) {
  const s = r || {}
  const tomorrow = Math.max(s.wrong || 0, 0)
  return '今天复习完成：' + (s.total || 0) + ' 项过了一遍，答对 ' + (s.right || 0) +
    ' 题、答错 ' + (s.wrong || 0) + ' 题，' + tomorrow + ' 题明天再来，' +
    (s.mastered || 0) + ' 项已掌握移出队列'
}

/**
 * 卡片的开场白:先点题,再说明可以跳过。
 * ⚠️ Task 10(真机反馈「你要点卡片就读个标题是什么意思,要么不读,要么可以读文章」):
 *    原来卡片的朗读稿是 `title + summary`,而真机上多数卡片**没有 summary**
 *    (review/index.wxml 的 `wx.if="{{it.summary}}"`),于是语音只念了一句标题 —— 等于没念。
 *    所以卡片改成「开场白(本函数) → 正文(pickBodyText + 分块朗读)」,
 *    标题只在开场白里点一下题,不再是朗读的全部。
 */
function cardIntroText(title) {
  return '要点卡片：' + (title || '') + '。下面读正文，说「下一项」可以跳过。'
}

/**
 * 从 content 详情里取可朗读的正文(与 subpkg-learning/content-detail/index.js:91 同一口径:
 * `body_text || body || content`)。
 * ⚠️ 这里**故意不 require utils/tts.js** 去复用它的 stripHtml:tts.js 依赖 services/api 与
 *    wx.*,一引进来本文件就不再是"零依赖纯函数",voice-review.test.js 也就跑不起来了。
 *    所以只留去标签/去实体/trim 这份最小等价实现。
 * 返回 '' 时调用方**必须跳过这一项**,绝不回退成"念标题"。
 */
function pickBodyText(content) {
  const raw = (content && (content.body_text || content.body || content.content)) || ''
  return String(raw).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
}

module.exports = { buildQueueScript, summarize, cardIntroText, pickBodyText }
