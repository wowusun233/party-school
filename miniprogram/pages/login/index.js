const credentials = require('../../services/session-credentials')
const api = require('../../services/api')
const userStore = require('../../stores/userStore')
const careModeUtil = require('../../utils/care-mode')

Page({
  behaviors: [require('../../behaviors/care-mode')],
  onShow() {
    careModeUtil.applyCare(this)
  },

  data: {
    mode: 'login', // 'login' | 'register'
    // 本页没有自定义导航栏，需要自己预留状态栏高度（安卓上 env(safe-area-inset-top) 取不到）
    statusBarHeight: 20,

    // Login fields
    username: '',
    password: '',
    loginLoading: false,
    wechatLoading: false,
    phoneLoading: false,
    wechatEnabled: false,

    // 首次微信登录：本地还没绑定账号，需要用工号/密码认领（后端返回 need_bind）
    bindMode: false,
    bindToken: '',
    bindUsername: '',
    bindPassword: '',
    bindLoading: false,

    // Register fields
    regUsername: '',
    regRealName: '',
    regPassword: '',
    regPassword2: '',
    regPhone: '',
    regEmail: '',
    regGender: '',
    genders: ['男', '女'],
    regLoading: false,

    // Org picker
    orgList: [],
    orgNames: [],
    selectedOrgId: null,
    selectedOrgName: ''
  },

  onLoad() {
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ statusBarHeight: info.statusBarHeight || 20 })
    } catch (e) {
      // 取不到就用默认值
    }
    this.loadOrgs()
    this.checkWechat()
  },

  // 微信登录是否可用由后端配置决定：没就绪就隐藏按钮，避免点了只报 40013
  checkWechat() {
    api
      .getWechatStatus()
      .then((r) => this.setData({ wechatEnabled: !!(r && r.available) }))
      .catch(() => this.setData({ wechatEnabled: false }))
  },

  // 左上角关闭：能返回就返回，不能返回（分享直达）就回首页
  onClose() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/index/index' }) })
  },

  async loadOrgs() {
    try {
      const res = await api.getPublicOrgs()
      const list = res || []
      const flatOrgs = []
      const names = []
      const flatten = (items, prefix) => {
        items.forEach(item => {
          const label = (prefix ? prefix + ' > ' : '') + item.name
          flatOrgs.push({ id: item.id, name: label })
          names.push(label)
          if (item.children && item.children.length) {
            flatten(item.children, label)
          }
        })
      }
      flatten(list, '')
      this.setData({ orgList: flatOrgs, orgNames: names })
    } catch (e) {
      // Silent — org selection is optional
    }
  },

  onSwitchMode(e) {
    this.setData({ mode: e.currentTarget.dataset.mode })
  },

  // ---- Login ----
  onUsernameInput(e) { this.setData({ username: e.detail.value }) },
  onPasswordInput(e) { this.setData({ password: e.detail.value }) },

  // ---- Register ----
  onRegUsernameInput(e) { this.setData({ regUsername: e.detail.value }) },
  onRegRealNameInput(e) { this.setData({ regRealName: e.detail.value }) },
  onRegPasswordInput(e) { this.setData({ regPassword: e.detail.value }) },
  onRegPassword2Input(e) { this.setData({ regPassword2: e.detail.value }) },
  onRegPhoneInput(e) { this.setData({ regPhone: e.detail.value }) },
  onRegEmailInput(e) { this.setData({ regEmail: e.detail.value }) },
  onGenderChange(e) {
    this.setData({ regGender: this.data.genders[parseInt(e.detail.value)] })
  },
  onOrgChange(e) {
    const idx = parseInt(e.detail.value)
    if (idx >= 0 && this.data.orgList[idx]) {
      this.setData({
        selectedOrgId: this.data.orgList[idx].id,
        selectedOrgName: this.data.orgList[idx].name
      })
    }
  },

  async onLogin() {
    const { username, password } = this.data
    if (!username.trim()) { wx.showToast({ title: '请输入用户名', icon: 'none' }); return }
    if (!password.trim()) { wx.showToast({ title: '请输入密码', icon: 'none' }); return }

    this.setData({ loginLoading: true })
    try {
      const res = await api.login({ username: username.trim(), password })
      this._saveLogin(res)
    } catch (e) {
      const status = e && e.statusCode
      const title = status === 401 ? '用户名或密码错误'
        : status ? (e.message || '登录失败，请稍后重试')
        : '登录请求失败，请检查网络'
      wx.showToast({ title, icon: 'none', duration: 2600 })
    } finally {
      this.setData({ loginLoading: false })
    }
  },

  async onRegister() {
    const { regUsername, regRealName, regPassword, regPassword2, regPhone, regEmail, regGender } = this.data
    if (!regUsername.trim()) { wx.showToast({ title: '请输入用户名', icon: 'none' }); return }
    if (!regRealName.trim()) { wx.showToast({ title: '请输入真实姓名', icon: 'none' }); return }
    if (!regPassword) { wx.showToast({ title: '请输入密码', icon: 'none' }); return }
    if (regPassword.length < 6) { wx.showToast({ title: '密码至少6位', icon: 'none' }); return }
    if (regPassword !== regPassword2) { wx.showToast({ title: '两次密码不一致', icon: 'none' }); return }

    this.setData({ regLoading: true })
    try {
      const res = await api.register({
        username: regUsername.trim(),
        password: regPassword,
        real_name: regRealName.trim(),
        phone: regPhone.trim() || null,
        email: regEmail.trim() || null,
        gender: regGender || null,
      })
      this._saveLogin(res)
    } catch (e) {
      wx.showToast({ title: e.message || '注册失败', icon: 'none' })
    } finally {
      this.setData({ regLoading: false })
    }
  },

  // 微信一键登录：只依赖 wx.login + 后端 code2session（免费、无额度、不挑主体）
  onWechatLogin() {
    this._doWechatLogin(null)
  },

  // 手机号快捷登录（可选路径）
  onPhoneLogin(e) {
    const detail = e.detail || {}
    if (!detail.code) {
      // 1400001 = 额度不足/未开通；其余多为用户主动取消
      const tip = detail.errno === 1400001
        ? '手机号验证额度已用完，请用上方微信一键登录'
        : '已取消手机号授权'
      wx.showToast({ title: tip, icon: 'none' })
      return
    }
    this._doWechatLogin(detail.code)
  },

  _doWechatLogin(phoneCode) {
    this.setData({ wechatLoading: true, phoneLoading: !!phoneCode })
    wx.login({
      success: async (loginRes) => {
        if (!loginRes.code) {
          this.setData({ wechatLoading: false })
          wx.showToast({ title: '微信登录失败', icon: 'none' })
          return
        }
        try {
          const payload = { login_code: loginRes.code }
          if (phoneCode) payload.phone_code = phoneCode
          const res = await api.wechatLogin(payload)
          // 后端没找到绑定的账号：不建号，改为让用户认领已有账号，
          // 否则会凭空多出一个没有支部、没有角色的空账号，管理端统计不到。
          if (res && res.need_bind) {
            this.setData({
              bindMode: true,
              bindToken: res.bind_token || '',
              bindUsername: '',
              bindPassword: ''
            })
            wx.showToast({ title: '请先绑定党员账号', icon: 'none', duration: 2000 })
            return
          }
          this._saveLogin(res)
        } catch (e) {
          wx.showToast({
            title: (e && e.message) || '微信登录失败，请用账号密码登录',
            icon: 'none',
            duration: 3000
          })
        } finally {
          this.setData({ wechatLoading: false, phoneLoading: false })
        }
      },
      fail: () => {
        this.setData({ wechatLoading: false })
        wx.showToast({ title: '微信登录失败', icon: 'none' })
      }
    })
  },

  _saveLogin(res) {
    const pending = getApp().globalData.pendingQuestion
    userStore.clearUser()
    if (pending && res.user && pending.owner === res.user.id) {
      Object.assign(getApp().globalData.aiFloat, { open: true, restoredDraft: pending.text })
    }
    credentials.save(res.access_token, res.refresh_token)
    getApp().globalData.isLoggedIn = true
    if (res.user) userStore.setUser(res.user)
    this.setData({ bindMode: false, bindToken: '', bindPassword: '' })
    wx.showToast({ title: '登录成功', icon: 'success' })
    setTimeout(() => {
      wx.reLaunch({ url: '/pages/index/index' })
    }, 450)
  },

  // ---- 首次微信登录：绑定已有账号 ----
  onBindUsernameInput(e) { this.setData({ bindUsername: e.detail.value }) },
  onBindPasswordInput(e) { this.setData({ bindPassword: e.detail.value }) },

  async onSubmitBind() {
    const { bindToken, bindUsername, bindPassword } = this.data
    if (!bindUsername.trim()) { wx.showToast({ title: '请输入工号或用户名', icon: 'none' }); return }
    if (!bindPassword) { wx.showToast({ title: '请输入密码', icon: 'none' }); return }

    this.setData({ bindLoading: true })
    try {
      const res = await api.bindWechat({
        bind_token: bindToken,
        username: bindUsername.trim(),
        password: bindPassword
      })
      this._saveLogin(res)
    } catch (e) {
      wx.showToast({
        title: (e && e.message) || '绑定失败，请检查工号和密码',
        icon: 'none',
        duration: 3000
      })
    } finally {
      this.setData({ bindLoading: false })
    }
  },

  // 放弃绑定：清掉凭证回到普通登录（凭证 10 分钟过期，下次微信登录会重新签发）
  onCancelBind() {
    this.setData({ bindMode: false, bindToken: '', bindUsername: '', bindPassword: '' })
  }
})
