// 按 A4 纸张的点坐标排版。每页用微信系统字体绘制一次，PDF 内嵌高清整页，
// 阅读器无需安装中文字体或加载外部 CMap。逐页复用同一画布。
const W = 595, H = 842, SCALE = 3
const blue = '#1B4F8A', ink = '#1D2F44', muted = '#536B82', red = '#CC4137'
const font = '"Microsoft YaHei", "PingFang SC", sans-serif'

function text(ctx, value, x, y, size, color = ink, bold = false, align = 'left') {
  ctx.font = (bold ? 'bold ' : '') + size + 'px ' + font
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.fillText(String(value), x, y)
}

function chart(ctx, dims) {
  const n = dims.length
  if (!n) return
  const cx = 162, cy = 240, radius = 77
  function point(i, r) {
    const angle = i * 2 * Math.PI / n - Math.PI / 2
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
  }
  function polygon(radii, stroke, fill) {
    ctx.beginPath()
    radii.forEach((r, i) => {
      const [x, y] = point(i, r)
      if (i) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    })
    ctx.closePath()
    if (fill) { ctx.fillStyle = fill; ctx.fill() }
    ctx.strokeStyle = stroke
    ctx.stroke()
  }
  if (n >= 3) {
    ctx.lineWidth = 0.7
    for (let level = 1; level <= 4; level++) polygon(dims.map(() => radius * level / 4), '#C6D6E6')
    dims.forEach((d, i) => {
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.lineTo(...point(i, radius))
      ctx.stroke()
      const [x, y] = point(i, radius + 18)
      text(ctx, d.name, x, y, 9.5, ink, false, 'center')
    })
    const values = dims.map(d => d.percent * radius / 100)
    ctx.lineWidth = 1.5
    polygon(values, red, 'rgba(204,65,55,0.18)')
    values.forEach((r, i) => {
      ctx.beginPath()
      ctx.arc(...point(i, r), 2.5, 0, 2 * Math.PI)
      ctx.fillStyle = red
      ctx.fill()
    })
  }
  const left = n >= 3 ? 302 : 42
  dims.forEach((d, i) => {
    const y = n >= 3 ? cy + (i - (n - 1) / 2) * 30 : 157 + 27 * i
    text(ctx, d.name, left, y, 10.5)
    ctx.fillStyle = '#E5EDF5'
    ctx.fillRect(left + 72, y - 3, 440 - left, 6)
    ctx.fillStyle = blue
    ctx.fillRect(left + 72, y - 3, (440 - left) * d.percent / 100, 6)
    text(ctx, d.percent + ' 分', 552, y, 11, blue, true, 'right')
  })
}

// 按真实字宽折行，不在 UTF-16 代理对之间截断。
function layout(ctx, view, firstY) {
  const pages = [[]]
  let y = firstY
  const widths = new Map()
  ctx.font = '11px ' + font
  function add(value, heading = false) {
    if (value == null || value === '') return
    function row(content) {
      if (!content) return
      if (y + (heading ? 46 : 9) > 785) { pages.push([]); y = 90 }
      if (heading) y += 8
      pages[pages.length - 1].push({ content, heading, y })
      y += heading ? 23 : 18
    }
    for (const part of String(value).split(/\r?\n/)) {
      let line = '', width = 0
      for (const ch of part.trim()) {
        if (!widths.has(ch)) widths.set(ch, ctx.measureText(ch).width)
        const w = widths.get(ch)
        const limit = heading ? 410 : 499
        const punctuation = '，。！？；：、）】”%'.includes(ch)
        if (width + w > limit && !(punctuation && width + w <= 512)) {
          row(line)
          line = ''
          width = 0
        }
        line += ch
        width += w
      }
      row(line)
    }
  }
  function section(title, items) {
    if (!items || !items.length) return
    add(title, true)
    items.forEach(item => add(typeof item === 'string' ? item : item && (item.content || item.title || item.category)))
  }
  section('综合评语', view.comments)
  section('优先复习', view.weak)
  section('学习建议', view.suggestions)
  section('评估依据', view.basis)
  const evidence = view.evaluation.evidence || {}
  add(evidence.rule)
  for (const d of view.details || []) {
    add(d.name + '　' + (d.score == null ? '暂无数据' : d.score + ' 分') + '　权重 ' + d.weight + '%', true)
    if (d.status) add(d.status + '　贡献 ' + (d.contribution == null ? '—' : d.contribution))
    add(d.formula)
    for (const metric of d.metrics || []) add(metric)
    add(d.advice)
  }
  section('依据记录', evidence.sources)
  return pages
}

async function buildReportPdf(view, canvas, capture) {
  canvas.width = W * SCALE
  canvas.height = H * SCALE
  const ctx = canvas.getContext('2d')
  ctx.scale(SCALE, SCALE)
  const dims = view.dimensions.filter(d => Number.isFinite(d.percent))
  const pages = layout(ctx, view, dims.length >= 3 ? 358 : 151 + dims.length * 27)
  const images = []
  for (let i = 0; i < pages.length; i++) {
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, W, H)
    text(ctx, '数智党校  ·  AI 评估报告', 40, 43, 18, blue, true)
    if (view.displayDate) text(ctx, '生成于 ' + view.displayDate + '（北京时间）', 555, 45, 9, muted, false, 'right')
    ctx.fillStyle = blue
    ctx.fillRect(40, 64, 515, 1.5)
    if (i === 0) {
      ctx.fillStyle = '#EFF5FB'
      ctx.fillRect(40, 76, 515, 43)
      text(ctx, '综合得分', 51, 97, 11, muted)
      text(ctx, view.missing ? '暂无数据' : view.totalScore + ' 分', 109, 96, 18, blue, true)
      if (!view.missing) text(ctx, view.scoreLevel, 181, 97, 11, blue)
      if (view.period) text(ctx, '评估期  ' + view.period, 542, 97, 10, muted, false, 'right')
      text(ctx, dims.length >= 3 ? view.radarTitle || '能力雷达图' : '维度得分', 41, 136, 12, blue, true)
      if (!dims.length) text(ctx, '暂无数据', 126, 136, 10, muted)
      chart(ctx, dims)
    }
    for (const row of pages[i]) {
      if (row.heading) {
        ctx.fillStyle = blue
        ctx.fillRect(41, row.y - 6, 3, 12)
        text(ctx, row.content, 51, row.y, 12, blue, true)
      } else text(ctx, row.content, 42, row.y, 11)
    }
    ctx.fillStyle = '#D7E3EE'
    ctx.fillRect(40, 799, 515, 1)
    text(ctx, '第 ' + (i + 1) + ' / ' + pages.length + ' 页', 555, 816, 9, muted, false, 'right')
    const jpg = new Uint8Array(await capture(canvas))
    if (jpg[0] !== 255 || jpg[1] !== 216) throw new Error('报告画面生成失败，请重试')
    images.push(jpg)
  }
  return imagePdf(images)
}

// JPEG 二进制流直接写入 XObject。xref 必须按实际字节数计算。
function imagePdf(images) {
  const chunks = [], offsets = []
  let size = 0
  function append(chunk) {
    if (typeof chunk === 'string') {
      const bytes = new Uint8Array(chunk.length)
      for (let i = 0; i < chunk.length; i++) bytes[i] = chunk.charCodeAt(i)
      chunk = bytes
    }
    chunks.push(chunk)
    size += chunk.length
  }
  function object(body, stream) {
    offsets.push(size)
    append(offsets.length + ' 0 obj\n<< ' + body + ' >>\n')
    if (stream) { append('stream\n'); append(stream); append('\nendstream\n') }
    append('endobj\n')
  }
  append('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  object('/Type /Catalog /Pages 2 0 R')
  const kids = images.map((_, i) => (3 + i * 3) + ' 0 R').join(' ')
  object('/Type /Pages /Count ' + images.length + ' /Kids [' + kids + ']')
  images.forEach((jpg, i) => {
    const id = 3 + i * 3
    object('/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ' +
      (id + 2) + ' 0 R >> >> /Contents ' + (id + 1) + ' 0 R')
    const draw = 'q 595 0 0 842 0 0 cm /Im Do Q'
    object('/Length ' + draw.length, draw)
    object('/Type /XObject /Subtype /Image /Width ' + W * SCALE + ' /Height ' + H * SCALE +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length, jpg)
  })
  const start = size, count = offsets.length + 1
  append('xref\n0 ' + count + '\n0000000000 65535 f \n')
  offsets.forEach(pos => append(String(pos).padStart(10, '0') + ' 00000 n \n'))
  append('trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n')
  const pdf = new Uint8Array(size)
  let cursor = 0
  for (const chunk of chunks) { pdf.set(chunk, cursor); cursor += chunk.length }
  return pdf.buffer
}

module.exports = { buildReportPdf }
