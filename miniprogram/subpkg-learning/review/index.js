const api = require('../../services/api')
const speak = require('../../utils/speak-text')
const careModeUtil = require('../../utils/care-mode')

const GROUP_LABEL = { overdue: '已逾期', today: '今天到期', upcoming: '未来 3 天' }
const GROUP_ORDER = ['overdue', 'today', 'upcoming']

// WXML 的表达式不支持方法调用（写 quiz.selected.indexOf(x) 不会生效），
// 所以选中态/正确态一律在 JS 里算成布尔字段，模板只做属性读取。
function parseAnswerKeys(answer, questionType) {
  const s = String(answer || '').trim()
  if (!s) return []
  if (s.indexOf(',') >= 0 || s.indexOf('，') >= 0) {
    return s.replace(/，/g, ',').split(',').map(function (x) { return x.trim() }).filter(Boolean)
  }
  if (questionType === 'multi_choice') return s.split('')
  return [s]
}

function markOptions(options, selectedKeys, correctAnswer, questionType, showRight) {
  const keys = parseAnswerKeys(correctAnswer, questionType)
  const raw = String(correctAnswer || '').trim()
  return (options || []).map(function (o) {
    const key = String(o.key)
    const text = String(o.text)
    let right = false
    if (showRight) {
      right = keys.indexOf(key) >= 0
      // 判断题库里可能直接存中文（正确/错误），而选项键是 A/B，用文本兜底比对
      if (!right && questionType === 'true_false') right = text === raw
    }
    return { key: key, text: text, on: selectedKeys.indexOf(key) >= 0, right: right }
  })
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    loading: true,
    error: '',
    dueToday: 0,
    overdue: 0,
    upcoming: 0,
    totalPending: 0,
    groups: [],
    quiz: null,   // 微测验弹层状态，null = 未打开
    speakParts: [],
    speakIndex: -1,
    speakText: ''
  },

  onLoad() {
    this.load()
  },

  onPullDownRefresh() {
    this.load(() => wx.stopPullDownRefresh())
  },

  load(done) {
    this.setData({ loading: true, error: '' })
    api
      .getReviewToday(3)
      .then((res) => {
        const items = res.items || []
        this._items = {}
        items.forEach((it) => {
          this._items[it.id] = it
        })
        const groups = GROUP_ORDER.map((key) => ({
          key,
          label: GROUP_LABEL[key],
          items: items.filter((it) => it.group === key).map((it) => this.decorate(it))
        })).filter((g) => g.items.length > 0)

        // 关怀模式:给每张卡编一个全局朗读下标(0 留给总览卡),高亮按卡走而不是按分组
        let si = 1
        groups.forEach((g) => {
          g.items.forEach((it) => {
            it._si = si++
          })
        })

        this.setData({
          loading: false,
          dueToday: res.due_today || 0,
          overdue: res.overdue || 0,
          upcoming: res.upcoming || 0,
          totalPending: res.total_pending || 0,
          groups,
          // 按模块朗读:0 总览卡 → 1..N 每张卡一块(与 it._si 对应),最多 20 张
          speakParts: (() => {
            const total = (res.due_today || 0) + (res.overdue || 0)
            const head = total
              ? '今天有' + (res.due_today || 0) + '项需要复习' +
                ((res.overdue || 0) > 0 ? '，另有' + res.overdue + '项可以补上' : '') + '。'
              : '今天没有需要复习的内容，休息一下吧。'
            const out = [{ text: head }]
            for (let gi = 0; gi < groups.length; gi++) {
              const g = groups[gi]
              for (let ii = 0; ii < g.items.length; ii++) {
                if (out.length >= 21) break
                out.push({ text: (g.items[ii].title || '') + '。' })
              }
              if (out.length >= 21) break
            }
            return out
          })(),
          speakText: speak.reviewText({
            dueToday: res.due_today || 0,
            overdue: res.overdue || 0,
            firstTitle: (groups[0] && groups[0].items[0] && groups[0].items[0].title) || ''
          })
        })
      })
      .catch((e) => {
        this.setData({ loading: false, error: (e && e.message) || '加载失败' })
      })
      .then(() => {
        if (done) done()
      })
  },

  // 补上 1/3/7 节奏点：走完的实心、当前的强调、未到的灰
  decorate(it) {
    const dots = [0, 1, 2].map((n) => ({ id: n, cls: n < it.step ? 'done' : n === it.step ? 'now' : 'todo' }))
    const stepText = '第 ' + (it.step + 1) + ' 次复习'
    return Object.assign({}, it, { dots, stepText })
  },

  onGoContent(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/subpkg-learning/content-detail/index?content_id=' + id })
  },

  onFinishCard(e) {
    const id = Number(e.currentTarget.dataset.id)
    api
      .finishReviewCard(id)
      .then((r) => {
        wx.showToast({
          title: r.mastered ? '已掌握，不再提醒' : '下次 ' + r.next_interval_days + ' 天后复习',
          icon: 'none'
        })
        this.load()
      })
      .catch(() => wx.showToast({ title: '操作失败', icon: 'none' }))
  },

  onOpenQuiz(e) {
    const id = Number(e.currentTarget.dataset.id)
    const it = this._items && this._items[id]
    if (!it || !it.quiz) return
    const q = it.quiz
    this.setData({
      quiz: {
        itemId: id,
        question: q,
        options: markOptions(q.options, [], '', q.question_type, false),
        selected: [],
        submitting: false,
        submitted: false,
        isCorrect: false,
        correctAnswer: '',
        analysis: '',
        nextDays: 0,
        mastered: false,
        isVariant: !!it.quiz.is_variant
      }
    })
  },

  onPickOption(e) {
    const q = this.data.quiz
    if (!q || q.submitted) return
    const key = String(e.currentTarget.dataset.key)
    let selected
    if (q.question.question_type === 'multi_choice') {
      selected =
        q.selected.indexOf(key) >= 0
          ? q.selected.filter((k) => k !== key)
          : q.selected.concat([key]).sort()
    } else {
      selected = [key]
    }
    this.setData({
      'quiz.selected': selected,
      'quiz.options': markOptions(q.question.options, selected, '', q.question.question_type, false)
    })
  },

  onSubmitQuiz() {
    const q = this.data.quiz
    if (!q || q.submitted || q.submitting || q.selected.length === 0) return
    const answer = q.question.question_type === 'multi_choice' ? q.selected.join(',') : q.selected[0]
    this.setData({ 'quiz.submitting': true })
    api
      .submitReviewQuiz(q.itemId, { question_id: q.question.id, answer })
      .then((r) => {
        this.setData({
          'quiz.submitted': true,
          'quiz.submitting': false,
          'quiz.options': markOptions(
            q.question.options,
            q.selected,
            r.correct_answer || '',
            q.question.question_type,
            true
          ),
          'quiz.isCorrect': !!r.is_correct,
          'quiz.correctAnswer': r.correct_answer || '',
          'quiz.analysis': r.analysis || '',
          'quiz.nextDays': r.next_interval_days || 0,
          'quiz.mastered': !!r.mastered
        })
      })
      .catch(() => {
        this.setData({ 'quiz.submitting': false })
        wx.showToast({ title: '提交失败', icon: 'none' })
      })
  },

  onCloseQuiz() {
    const submitted = this.data.quiz && this.data.quiz.submitted
    this.setData({ quiz: null })
    if (submitted) this.load()
  },

  noop() {}
})