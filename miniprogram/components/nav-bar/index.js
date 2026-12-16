/**
 * 自定义导航栏（配合 app.json 的 navigationStyle: "custom" 使用）
 *
 * 用法：放在页面根节点的第一行
 *   <nav-bar title="考试中心" />            普通二级页，带返回
 *   <nav-bar title="数智党校" show-back="{{false}}" />   tab 页，不带返回
 *
 * 组件同时渲染「固定定位的导航栏」和「等高的占位块」，
 * 页面不需要自己算状态栏高度，也不需要另写 padding-top。
 */
const careMode = require('../../utils/care-mode')

Component({
  properties: {
    title: {
      type: String,
      value: ''
    },
    // tab 页没有上一级，传 false 隐藏返回箭头
    showBack: {
      type: Boolean,
      value: true
    },
    // 导航栏默认纸底墨字（不再是满血红），底部一条细线与内容分隔
    background: {
      type: String,
      value: '#3D84E0'
    },
    color: {
      type: String,
      value: '#FFFFFF'
    }
  },

  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    totalHeight: 64,
    titleMaxWidth: 200,
    careMode: false
  },

  lifetimes: {
    attached() {
      this.measure()
      this.refreshCare()
    }
  },

  // 组件样式隔离,页面的 .care 进不来,需在组件内部自行判断
  pageLifetimes: {
    show() {
      this.refreshCare()
    }
  },

  methods: {
    /** 读取关怀模式并切换组件内的 care 样式分支 */
    refreshCare() {
      this.setData({ careMode: careMode.getCareState().careMode })
    },

    /**
     * 计算状态栏 / 导航栏高度。
     * 安卓上 env(safe-area-inset-top) 通常是 0，所以必须用 JS 取真实高度，不能用纯 CSS 方案。
     */
    measure() {
      let info = {}
      try {
        info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      } catch (e) {
        info = {}
      }

      const statusBarHeight = info.statusBarHeight || 20
      const windowWidth = info.windowWidth || 375

      // 默认 44（iOS 标准导航栏高度），再用胶囊按钮反推真实高度
      let navBarHeight = 44
      let titleMaxWidth = Math.round(windowWidth * 0.5)
      try {
        const rect = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
        if (rect && rect.height && rect.top >= statusBarHeight) {
          // 胶囊按钮上下留白对称，据此反推导航栏高度（iOS / 安卓都准）
          navBarHeight = rect.height + (rect.top - statusBarHeight) * 2
          // 标题两侧都按“胶囊右侧留白 + 胶囊宽度”留安全区，避免和胶囊按钮重叠
          const marginRight = windowWidth - rect.right
          titleMaxWidth = Math.max(60, Math.round(windowWidth - 2 * (marginRight + rect.width)))
        }
      } catch (e) {
        // 取不到胶囊信息就用上面的默认值
      }

      this.setData({
        statusBarHeight,
        navBarHeight,
        totalHeight: statusBarHeight + navBarHeight,
        titleMaxWidth
      })
    },

    onBack() {
      const pages = getCurrentPages()
      if (pages.length > 1) {
        wx.navigateBack()
        return
      }
      // 分享 / 扫码直达时页面栈里没有上一页，回首页兜底，否则点了没反应
      wx.switchTab({ url: '/pages/index/index' })
    }
  }
})
