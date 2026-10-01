import request from './request'

// 内容智能采集(白名单权威党建媒体 + AI 加工)
export const collectAPI = {
  /** 可采集的来源列表 */
  getSources: () => request.get('/collect/sources'),

  /** 按主题检索 → 抓列表 → AI 排序/摘要/分类建议 */
  search: (data: { keyword: string; sources?: string[]; limit?: number }) =>
    request.post('/collect/search', data),

  /** 抓取单篇正文(预览 / 填入表单时调) */
  preview: (data: { url: string; source_key: string }) =>
    request.post('/collect/preview', data),
}
