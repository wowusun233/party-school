/**
 * 关怀模式页面 Behavior。
 *
 * 页面挂载方式(js):
 *   Page({ behaviors: [require('../../behaviors/care-mode')], ... })
 * 根元素绑定(wxml):
 *   <view class="container {{careRootClass}}">
 *
 *  本 Behavior 只提供 data 默认值,它的 onShow **在 Page 上不生效**。
 *      实测:pages/settings 在关怀模式下依然渲染出「开启关怀模式」卡片
 *      (该卡片条件是 wx:if="{{!careMode}}"),说明 behavior 里的 onShow 没有被调用,
 *      careMode 一直停在初始值 false。
 *      同理,自定义方法写在 Behavior 顶层也会被框架丢弃
 *      (历史上出过 "this.refreshCare is not a function")。
 *
 *  正确做法:每个页面在**自己的 onShow 里显式调用**
 *
 *   const careModeUtil = require('../../utils/care-mode')
 *   onShow() {
 *     careModeUtil.applyCare(this)
 *     ...
 *   }
 *
 *   本项目全部 20 个页面都已按此写法处理(applyCare 是普通函数,由调用方传页面实例,
 *   与框架的合并规则彻底解耦)。新加页面时**不要**指望这个 Behavior。
 *
 * 保留它的唯一理由:给 wxml 里的 careMode / careRootClass 等绑定一个初始值,
 * 避免 applyCare 执行前出现 undefined。功能上完全可以删掉。
 */

const careMode = require('../utils/care-mode')

module.exports = Behavior({
  data: {
    careMode: false,
    careFontScale: 3,
    careSpeechRate: 3,
    careAutoRead: true,
    careRootClass: '',
  },

  onShow() {
    // 保留:在没有 onShow 的组件/页面上仍可能被调用;幂等,不会与页面的显式调用冲突。
    careMode.applyCare(this)
  },
})
