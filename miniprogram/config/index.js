// ─────────────────────────────────────────────────────────────
// 接口地址：改这一行就能切换环境（全项目只有这里写死域名）
//
// ① 电脑上模拟器调试：用 localhost
//    const API_BASE = 'http://localhost:8001/api/v1'
//
// ② 手机上真机预览/体验版：必须 https，且域名已 ICP 备案、
//    已在「微信公众平台 → 开发管理 → 开发设置 → 服务器域名」里配置：
//        request 合法域名、uploadFile 合法域名、downloadFile 合法域名
//    const API_BASE = 'https://xxx.example.com/api/v1'
//
// ③ 临时用局域网 IP（仅开发者工具 + 手机「打开调试」时可用，
//    体验版给别人扫不能这么干，别人手机上没开调试会请求失败）：
//    const API_BASE = 'http://192.168.1.6:8001/api/v1'
// ─────────────────────────────────────────────────────────────
const API_BASE = 'https://shuzhi-dx.cn/api/v1'
//  ━━ 说明 ━━
//  当前值：连线上服务器（走 80 端口 Nginx 反代，8001 没对外开放）。
//          开发者工具里测试用，工具需勾「不校验合法域名」
//          （project.config.json 里 urlCheck 已经是 false）。
//  备案通过后：改成 'https://shuzhi-dx.cn/api/v1'，并在微信后台配好三类域名。
//  本地调试：改成 'http://localhost:8001/api/v1'（后端跑在自己电脑上时）。
// ─────────────────────────────────────────────────────────────

const config = {
  apiBase: API_BASE,
}

module.exports = config
