import { useEffect, useState } from 'react'
import { Alert, Input, Modal, Select } from 'antd'
import { adaptive, type Overview, type Topic, type TopicInput } from '../../services/adaptive'
import { contentAPI } from '../../services/content'
import { excludedParents } from './data'

type Article = Topic['articles'][number]

export const questionLimit = 500

const saveErrors: Record<string, string> = {
  '先修关系会形成循环，请重新选择': '学习顺序有冲突，请重新选择建议先学的知识点。',
  '先修知识点不存在': '建议先学的知识点已不存在，请刷新后重新选择。',
  '图谱已变化，请刷新后核对名称与绑定关系': '关联内容有变化，请刷新后核对知识点名称和已选内容。',
  '知识点名称重复': '已有同名知识点，请换个名称或编辑已有知识点。',
  '题目已归档或不存在，请核对最新题版': '有题目已归档或不存在，请刷新后重新选择。',
}

function ArticleSelector({ ids, initial, update, disabled }: {
  ids: number[]; initial: Article[]; update: (value: number[]) => void; disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [catalog, setCatalog] = useState(() => new Map(initial.map(a => [a.id, a.title])))
  const [hits, setHits] = useState<Article[]>([])
  const [more, setMore] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setPending(true)
    setError('')
    const timer = setTimeout(() => {
      contentAPI.getList({ page, page_size: 40, status: 'published', content_type: 'article', keyword: query.trim() })
        .then(({ items, total }: { items: Article[]; total: number }) => {
          if (!live) return
          setHits(last => page === 1 ? items : [...last, ...items])
          setCatalog(last => {
            const next = new Map(last)
            for (const article of items) next.set(article.id, article.title)
            return next
          })
          setMore(page * 40 < total)
        })
        .catch(err => { if (live) setError(err.message || '读取文章失败。') })
        .finally(() => { if (live) setPending(false) })
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [page, query])
  return <>
    <Select id="ad-articles" mode="multiple" maxCount={100} maxTagCount={4} maxTagTextLength={24}
      showSearch filterOption={false} notFoundContent={pending ? '正在查找文章…' : '没有找到已发布的文章'}
      placeholder="输入标题查找已发布的文章，可多选" loading={pending} disabled={disabled} allowClear
      value={ids.map(id => ({ value: id, label: catalog.get(id) || '文章 ' + id }))}
      labelInValue onChange={rows => update(rows.map(row => row.value))}
      onSearch={v => { setQuery(v); setPage(1); setHits([]) }}
      autoClearSearchValue={false}
      onPopupScroll={e => {
        const el = e.currentTarget
        if (!pending && more && el.scrollTop + el.clientHeight >= el.scrollHeight - 24) setPage(page + 1)
      }}
      options={hits.map(a => ({ value: a.id, label: a.title }))} />
    {error && <Alert showIcon type="warning" message={error} />}
  </>
}

export default function TopicEditor({ data, previous, initialQuestion, close, saved }: {
  data: Overview; previous?: Topic; initialQuestion?: number; close: () => void; saved: (topic: Topic) => void
}) {
  const [draft, setDraft] = useState<TopicInput>({
    name: previous?.name ?? '',
    prerequisites: previous?.prerequisites ?? [],
    question_ids: Array.from(new Set([...(initialQuestion ? [initialQuestion] : []), ...(previous?.question_ids ?? [])])),
    content_ids: previous?.content_ids ?? [],
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const excluded = excludedParents(data.topics, previous?.id)
  const choices = data.topics.filter(t => t.kind === 'manual' && !excluded.has(t.id))
  async function submit() {
    if (saving || !draft.name.trim()) return
    setSaving(true)
    setError('')
    try {
      saved(await adaptive.saveTopic({ ...draft, name: draft.name.trim() }, previous))
    } catch (err: any) {
      setError(saveErrors[err.message] || err.message || '保存失败，请刷新后重试。')
    } finally { setSaving(false) }
  }
  const title = previous ? (initialQuestion ? '加入已有知识点' : '编辑关联') : '新建知识点'
  return <Modal open title={title} width={740} maskClosable={false}
    onCancel={() => !saving && close()} onOk={submit} confirmLoading={saving}
    okText="保存关联" cancelText="取消" okButtonProps={{ disabled: !draft.name.trim() }}
    styles={{ body: { maxHeight: '66vh', overflowY: 'auto' } }}>
    <div className="ad-stack ad-editor">
      <p className="ad-note">把同一内容的题目和文章放在一起，发起题目更新时可查看可能受影响的题目。保存关联不会改动题目或答案。</p>
      <div className="ad-field">
        <label htmlFor="ad-name">知识点名称（必填）</label>
        <Input id="ad-name" required disabled={saving} maxLength={80} value={draft.name}
          placeholder="例如，预备党员的预备期" onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </div>
      <div className="ad-field">
        <label htmlFor="ad-questions">关联题目 · 已选 {draft.question_ids.length} 道</label>
        <Select id="ad-questions" mode="multiple" maxCount={questionLimit} maxTagCount={4} maxTagTextLength={24}
          showSearch placeholder="输入题号或题干查找题目，可多选" optionFilterProp="label" disabled={saving}
          notFoundContent="没有找到符合条件的题目" allowClear
          value={draft.question_ids} onChange={question_ids => setDraft({ ...draft, question_ids })}
          options={data.items.map(q => ({
            value: q.id, label: '题号 ' + q.id + (q.held ? ' · 待审核' : '') + ' · ' + q.stem,
          }))} />
        {initialQuestion && draft.question_ids.includes(initialQuestion) &&
          <span className="ad-note">已选中题号 {initialQuestion}，点击「保存关联」后生效。</span>}
        {draft.question_ids.length >= questionLimit && <span className="ad-note">每个知识点最多关联 {questionLimit} 道题。</span>}
      </div>
      <div className="ad-field">
        <label htmlFor="ad-articles">关联文章 · 已选 {draft.content_ids.length} 篇</label>
        <ArticleSelector ids={draft.content_ids} initial={previous?.articles ?? []} disabled={saving}
          update={content_ids => setDraft({ ...draft, content_ids })} />
      </div>
      <div className="ad-field">
        <label htmlFor="ad-pre">建议先学的知识点（选填）</label>
        <Select id="ad-pre" mode="multiple" showSearch allowClear maxCount={100} maxTagCount={3}
          placeholder={choices.length ? '选择学员在此之前需要掌握的内容，可多选' : '暂时没有可选的知识点，可稍后设置'}
          value={draft.prerequisites} disabled={saving || !choices.length} optionFilterProp="label"
          onChange={prerequisites => setDraft({ ...draft, prerequisites })}
          options={choices.map(t => ({ label: t.name, value: t.id }))} />
        <span className="ad-note">只能选择自建知识点。已安排在当前知识点之后的内容不会列在这里。</span>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
    </div>
  </Modal>
}
