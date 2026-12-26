const api = require('../../services/api')
const store = require('../../stores/userStore')
const credentials = require('../../services/session-credentials')

Component({
  properties: { care: Boolean },
  data: { visible: false, hint: '' },

  lifetimes: {
    attached() { this.refresh() },
    detached() { this._request = null }
  },
  pageLifetimes: { show() { this.refresh() } },

  methods: {
    async refresh() {
      const request = this._request = {}
      const owner = store.generation
      const visible = !!credentials.getAccess()
      this.setData({ visible, hint: '' })
      if (!visible) return
      try {
        const cards = await api.getRevisionCards()
        if (request !== this._request || owner !== store.generation) return
        // 独立于今日复习角标，不向入口组件传递题干和答案。
        const due = cards.filter(c => c.status === 'due').length
        const pending = cards.filter(c => c.status === 'pending').length
        const started = cards.some(c => [c.session, c.retest].some(s => s && !s.completed))
        const hint = [started && '继续作答', due && due + ' 项可复测', pending && pending + ' 项待补学']
          .filter(Boolean).join(' · ')
        this.setData({ hint })
      } catch (_) {
        // 提醒读取失败时仍保留手动入口。
      }
    }
  }
})
