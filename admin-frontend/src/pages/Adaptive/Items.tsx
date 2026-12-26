import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Empty, Pagination } from 'antd'
import StatusPill from '../../components/StatusPill'
import type { Item, Topic } from '../../services/adaptive'
import { difficultyLabel, irtValue, kinds } from './data'

export function forTopic(id: string, tab = 'graph') {
  return '/adaptive?tab=' + tab + '&topic=' + encodeURIComponent(id)
}

// 试卷预览额外返回选项。知识点和学习情况列表只返回题干。
type ListedItem = Item & { options?: { key: string; text: string }[] }

export function ItemList({ items, topics, link = true }: { items: ListedItem[]; topics: Topic[]; link?: boolean }) {
  const [requested, setPage] = useState(1)
  const page = Math.min(requested, Math.ceil(items.length / 8))
  const names = new Map(topics.map(t => [t.id, t.name]))
  if (!items.length) return <Empty description="没有符合条件的试题" />
  return <section className="ad-list">
    {items.slice((page - 1) * 8, page * 8).map((q, i) => <article className="ad-field" key={q.id}>
      <div className="ad-tools">
        {!link && <b>第 {(page - 1) * 8 + i + 1} 题</b>}
        <StatusPill noDot tone="blue">{kinds[q.question_type]} · 题号 {q.id}</StatusPill>
        {q.held && <StatusPill tone="red">等待审核，暂不组卷</StatusPill>}
        {q.revised && <StatusPill tone="green">已更新</StatusPill>}
        <span className="ad-note">
          {q.calibrated ? '根据作答估计' : '沿用题库设置'} · {difficultyLabel(q.difficulty)}
        </span>
      </div>
      <p>{q.stem || '题目内容为空'}</p>
      {!!q.options?.length && <div className="ad-choice-list">
        {q.options.map(o => <span key={o.key}>{o.key === o.text ? o.text : o.key + '．' + o.text}</span>)}
      </div>}
      {!!q.topic_ids.length && <div className="ad-tools">
        <span className="ad-note">相关知识点</span>
        {q.topic_ids.map(id => link && names.has(id) ?
          <Link key={id} to={forTopic(id)}>{names.get(id)}</Link> :
          <span key={id} className="ad-note">{names.get(id) ?? '知识点已变更'}</span>)}
      </div>}
      <details className="ad-explain">
        <summary>难度依据 · {q.samples ? q.samples + ' 人首次作答' : '还没有首次作答记录'}</summary>
        {q.calibrated ?
          <p>项目反应理论（IRT）估计难度为 {irtValue(q.difficulty)}，区分度为 {irtValue(q.discrimination)}。
            区分度越高，越能看出水平接近这道题难度的学员之间的差异。</p> :
          <p>现有作答还不足以估计难度和区分度。此处沿用题库难度参考值 {irtValue(q.difficulty)}。</p>}
        <p>每名学员在考试或智能练习中首次回答这版题目时计入一次。难度值越大，题目越难。−0.5 及以下为较易，0.5 及以上为较难，中间为适中。</p>
      </details>
    </article>)}
    {items.length > 8 && <Pagination simple current={page} onChange={setPage} total={items.length}
      pageSize={8} showSizeChanger={false} />}
  </section>
}
