import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Empty, Input, Pagination, Select } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import type { Overview } from '../../services/adaptive'
import { irtValue, pct, rankTopics, studyAdvice } from './data'
import { forTopic, ItemList } from './Items'

export default function Diagnostics({ data }: { data: Overview }) {
  const [filter, setFilter] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [order, setOrder] = useState('mastery')
  const [topic, setTopic] = useState<string>()
  const heading = useRef<HTMLHeadingElement>(null)
  const ranked = rankTopics(data.topics)
  if (order === 'due') ranked.sort((a, b) => b.due - a.due)
  if (order === 'recall') ranked.sort((a, b) => (a.mean_recall ?? Infinity) - (b.mean_recall ?? Infinity))
  const selected = data.topics.find(t => t.id === topic)
  const items = data.items.filter(q => (!topic || q.topic_ids.includes(topic)) &&
    (q.stem + '#' + q.id).includes(keyword.trim()) &&
    (filter === 'all' || (filter === 'calibrated' && q.calibrated) ||
      (filter === 'pending' && !q.calibrated) || (filter === 'revised' && q.revised)))
  function showQuestions(id: string) {
    setKeyword('')
    setFilter('all')
    setTopic(id)
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'start' })
  }
  return <>
    <dl className="ad-measures" aria-label="学习情况汇总">
      <div><dt>参与作答 / 所选范围内的学员</dt><dd>{data.observed} / {data.learners} 人</dd></div>
      <div><dt>已到复习时间</dt><dd>{data.due} 人次</dd></div>
      <div><dt>能根据作答估计难度的题目</dt><dd>{data.calibrated_items} / {data.items.length} 道</dd></div>
    </dl>
    <div className="ad-field">
      <div className="ad-split">
        <h2>哪些知识点需要多练？</h2>
        <Select aria-label="知识点排序" value={order} style={{ width: 'min(100%, 17em)' }} onChange={v => {
          setOrder(v)
          setPage(1)
        }} options={[
          { label: '掌握程度低的在前', value: 'mastery' }, { label: '需要复习的人多的在前', value: 'due' },
          { label: '容易忘记的在前', value: 'recall' },
        ]} />
      </div>
      <p className="ad-note">掌握程度根据当前版本的作答表现估计，与实际答对率不同。参与人数少时，请结合课堂表现判断。</p>
      <details className="ad-explain">
        <summary>这些数据怎么算？</summary>
        <p>贝叶斯知识追踪（BKT）根据每次答对或答错的情况估计掌握概率，再对参与学员取平均。低于 60% 时建议多练。旧版记录单独统计，两版作答的人可能不同。</p>
        <p>间隔复习算法（FSRS）根据复习表现和距上次复习的天数，估计现在能想起来的概率，并安排下一次复习。一个人有两个知识点到期，就计为两人次。</p>
        <p>项目反应理论（IRT）用首次作答估计题目难度和学员水平。水平值越大表示整体答题能力越高，0 是模型的参考点。只有做过至少 5 道题且有对有错的学员才参与水平统计。</p>
        <p>各项只统计所选范围内有相应记录的学员，未作答不算答错。所有估计仅供教学参考，不计入成绩。</p>
      </details>
    </div>
    {!ranked.length ? <Empty description="还没有知识点。请先为题目关联知识点，再安排练习。">
      <Link to="/adaptive">关联知识点</Link>
    </Empty> :
      <section className="ad-list">
        {ranked.slice((page - 1) * 6, page * 6).map(t =>
          <article key={t.id} className="ad-field">
            <div className="ad-split">
              <h3><Link to={forTopic(t.id)}>{t.name}</Link></h3>
              <div className="ad-tools">
                {t.question_ids.length > 0 && <Button onClick={() => showQuestions(t.id)}>查看相关试题</Button>}
                {t.question_count > 0 ? <Link to={forTopic(t.id, 'paper')}>按这个知识点组卷</Link> :
                  <Link to={forTopic(t.id)}>检查试题关联</Link>}
              </div>
            </div>
            <div className="ad-learning-facts">
              <div>
                <strong>掌握程度　{pct(t.mastery)}</strong>
                {t.mastery != null && <span className="ad-learning-meter" aria-hidden="true">
                  <span style={{ width: t.mastery * 100 + '%' }} />
                </span>}
              </div>
              <span>{t.learners} 人参与，共 {t.samples} 条记录</span>
              <span>{t.due} 人需要复习</span>
              <span>预计能记住的概率　{pct(t.mean_recall)}</span>
            </div>
            <p>{studyAdvice(t)}</p>
            <details className="ad-explain">
              <summary>查看详细数据{t.previous_mastery != null && '和旧版对比'}</summary>
              <dl className="ad-grid-data">
                <div><dt>当前掌握概率（BKT）</dt><dd>{pct(t.mastery)}</dd></div>
                {t.previous_mastery != null && <div><dt>旧版掌握概率</dt><dd>{pct(t.previous_mastery)}</dd></div>}
                <div><dt>参与者平均水平（IRT）</dt><dd>{t.ability == null ? '数据不足' : irtValue(t.ability)}</dd></div>
                <div><dt>平均复习间隔（FSRS）</dt><dd>{t.mean_interval == null ? '暂无数据' : t.mean_interval.toFixed(1) + ' 天'}</dd></div>
              </dl>
            </details>
          </article>)}
      </section>}
    {ranked.length > 6 && <Pagination simple current={page} pageSize={6} showSizeChanger={false} total={ranked.length} onChange={setPage} />}
    <div className="ad-split">
      <h2 className="ad-questions-heading" tabIndex={-1} ref={heading}>查看题目难度 · {items.length} 道</h2>
      {!!selected?.question_count && <Link to={forTopic(selected.id, 'paper')}>按「{selected.name}」组卷</Link>}
    </div>
    <p className="ad-note">这里按所选范围估计题目难度。前往组卷时会带入知识点，组卷难度按全校作答情况估计。</p>
    <div className="ad-fields">
      <Select value={topic} onChange={setTopic} placeholder="全部知识点" showSearch optionFilterProp="label"
        aria-label="按知识点筛选试题" allowClear options={data.topics.map(t => ({ value: t.id, label: t.name }))} />
      <Select value={filter} onChange={setFilter} aria-label="筛选试题" options={[
        { label: '全部试题', value: 'all' }, { label: '根据作答估计难度', value: 'calibrated' },
        { label: '沿用题库难度', value: 'pending' }, { label: '已更新', value: 'revised' },
      ]} />
      <Input allowClear aria-label="搜索题目或题号" placeholder="搜索题目或题号" value={keyword}
        prefix={<SearchOutlined />} onChange={e => setKeyword(e.target.value)} />
    </div>
    <ItemList key={JSON.stringify([filter, topic, keyword])} items={items} topics={data.topics} />
  </>
}
