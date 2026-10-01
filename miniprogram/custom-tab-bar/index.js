/**
 * 自定义 tabBar（配合 app.json 里 tabBar.custom: true 使用）
 * 目的：让底部 tab 文字也用宋体（原生 tabBar 由微信客户端绘制，样式改不了）。
 *
 * 每个 tab 页的 onShow 里需要同步选中态：
 *   if (typeof this.getTabBar === 'function' && this.getTabBar()) {
 *     this.getTabBar().setData({ selected: 0 })
 *   }
 */
const careMode = require('../utils/care-mode')
const aiFloat = require('../utils/ai-float')

const TAB_LIST = [
  {
    pagePath: '/pages/index/index',
    text: '首页',
    iconPath: '/images/tab/home.png',
    selectedIconPath: '/images/tab/home-active.png'
  },
  {
    pagePath: '/pages/learning/learning',
    text: '学习',
    iconPath: '/images/tab/learning.png',
    selectedIconPath: '/images/tab/learning-active.png'
  },
  //  中间这格是**动作不是页面**:它不在 app.json 的 tabBar.list 里,
  //    点了只改 globalData 并通知订阅者,不 switchTab(否则会莫名其妙跳首页)。
  { ai: true, text: 'AI助手' },
  {
    pagePath: '/pages/exams/exams',
    text: '考试',
    iconPath: '/images/tab/exam.png',
    selectedIconPath: '/images/tab/exam-active.png'
  },
  {
    pagePath: '/pages/profile/profile',
    text: '我的',
    iconPath: '/images/tab/profile.png',
    selectedIconPath: '/images/tab/profile-active.png'
  }
]

// tabBar 在 page 之外渲染,getCurrentPages() 拿不到页面,
// 所以下面 pagePath → TAB_LIST 下标的换算要跳过中间那格。
const PAGE_PATHS = TAB_LIST.filter((t) => !t.ai).map((t) => t.pagePath)

Component({
  data: {
    selected: 0,
    list: TAB_LIST,
    careMode: false,
    aiOpen: false   // AI 面板展开时整条 tabBar 让位(移动的面板也是盖住 tabBar 的)
  },

  lifetimes: {
    attached() {
      this.refreshCare()
      //  tabBar 在 page 之外渲染,拿不到页面实例,只能靠订阅拿 AI 面板的开关状态
      this._unsub = aiFloat.subscribe((st) => {
        this.setData({ aiOpen: !!(st && st.open) })
      })
      const cur = getApp().globalData.aiFloat
      if (cur) this.setData({ aiOpen: !!cur.open })
    },
    detached() {
      if (this._unsub) { this._unsub(); this._unsub = null }
    }
  },

  // 宿主页面每次 show 都自愈一次,不依赖各页面是否记得调 syncTabBar
  pageLifetimes: {
    show() {
      this.refreshCare()
    }
  },

  methods: {
    /** 只维护"关怀模式下整条 tabBar 不渲染"(见 index.wxml 的 wx:if);
        选中项由各页面 onShow 经 care-mode.syncTabBar 推送 */
    refreshCare() {
      this.setData({ careMode: careMode.getCareState().careMode })
    },

    onTabTap(e) {
      const index = Number(e.currentTarget.dataset.index)
      const item = this.data.list[index]
      if (!item) return

      // 中间那格是**动作不是页面**:改 globalData 并通知订阅者,
      // 当前页的 <ai-float> 收到通知后自己同步 → 面板打开。
      //  不要 switchTab:那会莫名其妙跳到首页(用户可能正在别的 tab)。
      if (item.ai) {
        const app = getApp()
        const cur = app.globalData.aiFloat || aiFloat.defaultState()
        app.globalData.aiFloat = aiFloat.reopen(cur)
        aiFloat.notify(app.globalData.aiFloat)
        return
      }

      if (index === this.data.selected) return
      wx.switchTab({ url: item.pagePath })
    }
  }
})
