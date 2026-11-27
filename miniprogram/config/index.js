/**
 * 后端地址 —— **全项目只在这里配一次**(app.js 的 globalData.apiBase 也从这里取)。
 *
 * 三种环境怎么选:
 *   · 模拟器调试        http://localhost:8001/api/v1
 *   · 真机调试(局域网)   http://<电脑局域网IP>:8001/api/v1   ← 手机上的 localhost 是手机自己!
 *   · 公网演示(隧道)     https://xxx.trycloudflare.com/api/v1
 *
 * ⚠️ 当前用 **localhost**:只对**模拟器**有效(模拟器请求由电脑发出,localhost 就是后端所在机器)。
 *    换真机调试时必须改成本机局域网 IP 或公网隧道地址,手机上的 localhost 是手机自己。
 *
 * ⚠️ 电脑 IP 会随路由器 DHCP 变化 —— 换网络/重启路由器后连不上,**先回来核对这一行**。
 *    查当前 IP(在项目根目录执行):
 *        ipconfig | findstr /i "IPv4"
 *    再看电脑防火墙是否放行 8001:用**手机浏览器**打开 http://<IP>:8001/docs,
 *    能出接口文档页 = 网络通;打不开 = 多半是防火墙/路由器隔离,不是小程序的问题。
 *
 * ⚠️ 曾经写死过 192.168.1.6 / 192.168.1.7,换网络后都失效了——表现就是一直
 *    超时/弹「网络错误」,而且看不出原因。所以这里只留一份"当前有效"的地址。
 */
const API_BASE = 'http://localhost:8001/api/v1'

const config = {
  apiBase: API_BASE,
}

module.exports = config
