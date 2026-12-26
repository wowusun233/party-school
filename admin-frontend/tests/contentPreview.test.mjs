import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

// Node 24 可以直接运行 .ts，预览组件的 JSX 需要先由项目里的 TypeScript 转换。
const loader = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context)
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      fileName: url,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    })
    return { format: 'module', shortCircuit: true, source: outputText }
  },
})
const { default: ContentPreview } = await import('../src/pages/Content/ContentPreview.tsx').finally(() => loader.deregister())
const apiBase = new URL('https://media.example.org/api/v1')
const article = {
  id: 31, title: '课程资料', status: 'published', is_public: true, content_type: 'article',
  category_name: '理论学习', source: '校报', summary: '课程摘要', view_count: 30,
  cover_image_url: '/uploads/images/banner.jpg', created_at: '2026-12-24T10:00:00',
  body_text: '开篇\n<script>alert(1)</script>\n结尾', video_url: null, video_duration: 0,
}
const video = { ...article, id: 32, content_type: 'video', body_text: null, video_url: '/uploads/videos/lesson.mp4', video_duration: 93 }
const render = item => renderToStaticMarkup(createElement(ContentPreview, { item, apiBase }))

test('文章展示完整正文、封面和出处，保留换行且不执行正文中的 HTML', () => {
  const html = render(article)
  assert.match(html, /课程资料/)
  assert.match(html, /理论学习/)
  assert.match(html, /课程摘要/)
  assert.match(html, /校报/)
  assert.match(html, /开篇\n&lt;script&gt;alert\(1\)&lt;\/script&gt;\n结尾/)
  assert.match(html, /<img [^>]*src="https:\/\/media.example.org\/uploads\/images\/banner.jpg"/)
  assert.doesNotMatch(html, /<(script|form|input|textarea|video)\b/)
})

test('视频使用上传服务的封面和文件，提供播放控件且不自动播放', () => {
  const html = render(video)
  assert.match(html, /<video [^>]*controls/)
  assert.match(html, /src="https:\/\/media.example.org\/uploads\/videos\/lesson.mp4"/)
  assert.match(html, /poster="https:\/\/media.example.org\/uploads\/images\/banner.jpg"/)
  assert.doesNotMatch(html, /autoplay|<iframe/i)
})

test('保留外部视频地址的查询参数，原地址在新标签页安全打开', () => {
  const html = render({ ...video, video_url: 'https://cdn.example.org/lesson?v=30&quality=high' })
  assert.match(html, /<a [^>]*href="https:\/\/cdn.example.org\/lesson\?v=30&amp;quality=high"/)
  assert.match(html, /target="_blank"/)
  assert.match(html, /rel="[^"]*noreferrer/)
})

test('无效视频和封面地址不产生可点击链接或资源请求', () => {
  for (const url of [null, '', '   ', 'javascript:alert(1)', 'data:text/html,hello', 'https://', 'https://user:pass@site.example/', '/uploads/../api/v1/contents/31']) {
    const html = render({ ...video, video_url: url, cover_image_url: url })
    assert.doesNotMatch(html, /<(img|video|a|iframe)\b/)
    assert.match(html, /视频地址/)
  }
})

test('无正文仍可看到摘要和明确提示', () => {
  const html = render({ ...article, body_text: ' \n ', cover_image_url: null })
  assert.match(html, /课程摘要/)
  assert.match(html, /暂无正文/)
  assert.doesNotMatch(html, /<img\b/)
})
