// 与统计接口按北京时间划分的自然日保持一致。
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
})

export function greeting(now: Date) {
  const hour = (now.getUTCHours() + 8) % 24
  const salutation = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好'
    : hour < 18 ? '下午好' : '晚上好'
  return { salutation, date: dateFormat.format(now) }
}
