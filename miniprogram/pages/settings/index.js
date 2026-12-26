const api = require('../../services/api')
const userStore = require('../../stores/userStore')
const config = require('../../config/index')

function resolveUrl(path) {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  if (/^\/uploads\//i.test(path)) {
    return config.apiBase.replace(/\/api\/v1\/?$/, '') + path
  }
  return path
}

const careModeUtil = require('../../utils/care-mode')

// 未设置头像时按性别给卡通默认头像
function defaultAvatar(gender) {
  return gender === 'female' ? '/images/avatars/girl.png' : '/images/avatars/boy.png'
}

Page({
  behaviors: [require('../../behaviors/care-mode')],
  data: {
    speakParts: [],
    speakIndex: -1,
    // Join org
    orgMode: 'loading',
    orgCode: '',
    joinLoading: false,
    currentOrg: '',
    // Profile
    realName: '',
    avatarUrl: '',
    phone: '',
    email: '',
    gender: '',
    genders: ['男', '女'],
    profileLoading: false,
    // Password
    oldPwd: '',
    newPwd: '',
    newPwd2: '',
    pwdLoading: false,
  },

  onShow() {
    careModeUtil.applyCare(this)
    if (this._owner !== userStore.generation) {
      this._owner = userStore.generation
      this.setData({
        orgCode: '', joinLoading: false, speakParts: [], avatarUrl: '', realName: '',
        phone: '', email: '', gender: '', oldPwd: '', newPwd: '', newPwd2: ''
      })
    }
    return this.loadProfile()
  },

  onUnload() { this._request = null },

  /** 开启关怀模式并回到关怀版首页 */
  onOpenCareMode() {
    careModeUtil.setCareMode(true)
    // 首次开启时给一句说明,避免用户不知道界面为何变化
    if (!wx.getStorageSync(careModeUtil.STORAGE_KEY_HINT)) {
      wx.setStorageSync(careModeUtil.STORAGE_KEY_HINT, true)
      wx.showToast({ title: '已开启关怀模式:大字·语音·一键呼叫', icon: 'none', duration: 2500 })
    }
    careModeUtil.applyCare(this)
    setTimeout(() => {
      wx.switchTab({ url: '/pages/index/index' })
    }, 600)
  },

  async loadProfile() {
    const request = this._request = {}
    this.setData({ orgMode: 'loading', currentOrg: '', speakParts: [] })
    try {
      const profile = await api.getProfile()
      if (this._request !== request || this._owner !== userStore.generation) return
      const canJoin = profile.status === 'active' && ['member', 'admin', 'super_admin'].includes(profile.role)
      this.setData({
        orgMode: canJoin ? 'join' : 'readonly',
        orgCode: canJoin ? this.data.orgCode : '',
        currentOrg: profile.org_name || '未分配',
        avatarUrl: resolveUrl(profile.avatar_url) || defaultAvatar(profile.gender),
        realName: profile.real_name || '',
        phone: profile.phone || '',
        email: profile.email || '',
        gender: profile.gender === 'male' ? '男' : profile.gender === 'female' ? '女' : (this.data.gender || ''),
      })
      // 关怀模式:0 组织信息 → 1 个人信息(与页面的两张卡对应)
      this.setData({
        speakParts: [
          { text: '您当前的组织是' + (profile.org_name || '未分配') + '。' +
            (canJoin ? '' : '如需变更所属组织，请联系管理员。') },
          {
            text: '您的姓名是' + (profile.real_name || '未填写') +
              '，手机号' + (profile.phone || '未填写') +
              '，邮箱' + (profile.email || '未填写') + '。'
          }
        ]
      })
    } catch (e) {
      if (this._request === request && this._owner === userStore.generation) this.setData({ orgMode: 'error' })
    }
  },

  // Join org
  onOrgCodeInput(e) {
    if (this.data.orgMode === 'join' && this._owner === userStore.generation) this.setData({ orgCode: e.detail.value })
  },

  async onJoinOrg() {
    if (this.data.orgMode !== 'join' || this.data.joinLoading || this._owner !== userStore.generation) return
    const owner = this._owner
    const code = this.data.orgCode.trim()
    if (!code) { wx.showToast({ title: '请输入组织编码', icon: 'none' }); return }
    this.setData({ joinLoading: true })
    try {
      await api.joinOrg(code)
      if (owner !== userStore.generation || !this._request) return
      wx.showToast({ title: '加入成功', icon: 'success' })
      this.setData({ orgCode: '' })
      await this.loadProfile()
    } catch (e) {
      if (owner !== userStore.generation || !this._request) return
      if (e.statusCode === 403) await this.loadProfile()
      else wx.showToast({ title: e.message || '加入失败', icon: 'none' })
    } finally {
      if (owner === userStore.generation && this._request) this.setData({ joinLoading: false })
    }
  },

  // Profile
  onRealNameInput(e) { this.setData({ realName: e.detail.value }) },
  onPhoneInput(e) { this.setData({ phone: e.detail.value }) },
  onEmailInput(e) { this.setData({ email: e.detail.value }) },
  onGenderChange(e) { this.setData({ gender: this.data.genders[e.detail.value] }) },

  onChooseAvatar() {
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'],
      success: async (res) => {
        const file = res.tempFiles[0]
        wx.showLoading({ title: '上传中...' })
        try {
          const uploadRes = await api.uploadAvatar(file.tempFilePath)
          const url = resolveUrl(uploadRes.url || uploadRes)
          this.setData({ avatarUrl: url })
          await api.updateProfile({ avatar_url: uploadRes.url || uploadRes })
          wx.hideLoading()
          wx.showToast({ title: '头像已更新', icon: 'success' })
        } catch (e) {
          wx.hideLoading()
          wx.showToast({ title: '上传失败', icon: 'none' })
        }
      }
    })
  },

  async onUpdateProfile() {
    this.setData({ profileLoading: true })
    const genderMap = { '男': 'male', '女': 'female' }
    try {
      await api.updateProfile({
        real_name: this.data.realName,
        phone: this.data.phone || null,
        email: this.data.email || null,
        gender: genderMap[this.data.gender] || this.data.gender || null,
      })
      wx.showToast({ title: '保存成功', icon: 'success' })
    } catch (e) {
      wx.showToast({ title: e.message || '保存失败', icon: 'none' })
    } finally { this.setData({ profileLoading: false }) }
  },

  // Password
  onOldPwdInput(e) { this.setData({ oldPwd: e.detail.value }) },
  onNewPwdInput(e) { this.setData({ newPwd: e.detail.value }) },
  onNewPwd2Input(e) { this.setData({ newPwd2: e.detail.value }) },

  async onChangePwd() {
    const { oldPwd, newPwd, newPwd2 } = this.data
    if (!oldPwd) { wx.showToast({ title: '请输入旧密码', icon: 'none' }); return }
    if (!newPwd || newPwd.length < 6) { wx.showToast({ title: '新密码至少6位', icon: 'none' }); return }
    if (newPwd !== newPwd2) { wx.showToast({ title: '两次密码不一致', icon: 'none' }); return }
    this.setData({ pwdLoading: true })
    try {
      await api.changePassword({ old_password: oldPwd, new_password: newPwd })
      wx.showToast({ title: '密码修改成功', icon: 'success' })
      this.setData({ oldPwd: '', newPwd: '', newPwd2: '' })
    } catch (e) {
      wx.showToast({ title: e.message || '修改失败', icon: 'none' })
    } finally { this.setData({ pwdLoading: false }) }
  },
})
