import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Alert, App, Button, Empty, Select } from 'antd'
import { BookOutlined, DiffOutlined, EditOutlined, FileTextOutlined, PlusOutlined } from '@ant-design/icons'
import StatusPill from '../../components/StatusPill'
import type { Overview, Topic } from '../../services/adaptive'
import TopicEditor, { questionLimit } from './TopicEditor'
import { forTopic, ItemList } from './Items'
import { primaryTopic } from './data'

const source = { manual: '自建知识点', category: '按题库分类自动归入', rule: '按生效条款自动归入' }

function Relatives({ label, topics }: { label: string; topics: Topic[] }) {
  return <div className="ad-relations">
    <b>{label}</b>
    {topics.length ? topics.map(t => <Link key={t.id} to={forTopic(t.id)}>{t.name}</Link>) :
      <span className="ad-note">未设置</span>}
  </div>
}

function TopicMap({ topic: t, data }: { topic: Topic; data: Overview }) {
  const ids = new Set(t.question_ids)
  const questions = data.items.filter(q => ids.has(q.id))
  const [view, setView] = useState(t.rules.length ? 'rules' : questions.length ? 'questions' : 'articles')
  const options = [
    { key: 'questions', label: '关联题目', icon: <FileTextOutlined />, count: questions.length, example: questions[0]?.stem },
    { key: 'articles', label: '关联文章', icon: <BookOutlined />, count: t.articles.length, example: t.articles[0]?.title },
    { key: 'rules', label: '更新记录', icon: <DiffOutlined />, count: t.rules.length, example: t.rules[0]?.title },
  ]
  const before = data.topics.filter(other => t.prerequisites.includes(other.id))
  const after = data.topics.filter(other => other.prerequisites.includes(t.id))
  const title = <>
    <small>{source[t.kind]}</small>
    <h2>{t.name}</h2>
  </>
  return <>
    <div className="ad-map">
      {before.length || after.length ? <div className="ad-flow">
        <Relatives label="建议先学" topics={before} />
        <div className="ad-focus">{title}</div>
        <Relatives label="接着可以学" topics={after} />
      </div> : <div style={{ textAlign: 'center' }}>{title}</div>}
      <div className="ad-branches" role="group" aria-label="查看关联题目、文章和更新记录">
        {options.map(o => <button key={o.key} type="button" aria-pressed={view === o.key} onClick={() => setView(o.key)}>
          <strong>{o.icon} {o.label} · {o.count}</strong>
          <span>{o.example || '暂无'}</span>
        </button>)}
      </div>
    </div>
    <div className="ad-split">
      <h2>{options.find(o => o.key === view)?.label}</h2>
      {questions.some(q => !q.held) && <Link to={forTopic(t.id, 'paper')}>按这个知识点组卷</Link>}
    </div>
    {view === 'articles' && (t.articles.length ? <section className="ad-list">
      {t.articles.map(a => <div key={a.id} className="ad-split">
        <b>{a.title}</b>
        <Link to={'/revisions/new?content=' + a.id}>根据这篇文章发起题目更新</Link>
      </div>)}
    </section> : <Empty description={t.kind === 'manual'
      ? '还没有关联文章。点击「编辑关联」，按标题选择已发布的文章。'
      : '要关联文章，请新建知识点，再选择相关题目和文章。'} />)}
    {view === 'questions' && (questions.length ? <ItemList items={questions} topics={data.topics} /> :
      <Empty description="还没有关联题目。点击「编辑关联」，按题号或题干选择题目。" />)}
    {view === 'rules' && (t.rules.length ? <section className="ad-list">
      {t.rules.map(r => <article key={r.review_id} className="ad-field">
        <div className="ad-split">
          <h3>{r.title}</h3>
          <StatusPill tone="green">{r.effective_date} 生效</StatusPill>
        </div>
        <div className="ad-tools">
          <span>{r.old_label || '原文无对应条款'} → {r.new_label || '新版删除'}</span>
          <Link to={'/revisions/' + r.policy_id + '?question=' + r.question_id}>对比更新前后的题目和答案</Link>
        </div>
        {r.assigned ? <dl className="ad-grid-data">
          <div><dt>已安排补学</dt><dd>{r.assigned} 人</dd></div>
          <div><dt>已完成初测</dt><dd>{r.completed} 人</dd></div>
          <div><dt>初测全对 / 已完成</dt><dd>{r.completed ? r.passed + ' / ' + r.completed + ' 人' : '暂无数据'}</dd></div>
          <div><dt>七日复测答对 / 已复测</dt><dd>{r.retested ? r.retained + ' / ' + r.retested + ' 人' : '暂无数据'}</dd></div>
        </dl> : <span className="ad-note">还没有安排补学</span>}
      </article>)}
    </section> : <Empty description="这里会显示已通过审核并生效的题目更新。" />)}
  </>
}

export default function TopicGraph({ data, topicId, questionId, reload }: {
  data: Overview; topicId: string | null; questionId: number; reload: () => void
}) {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [editor, setEditor] = useState<{ previous?: Topic; initialQuestion?: number }>()
  const current = primaryTopic(data.topics, topicId, questionId)
  const focused = data.items.find(q => q.id === questionId)
  const links = questionId ? data.topics.filter(t => t.question_ids.includes(questionId) ||
    t.rules.some(r => r.question_id === questionId || r.active_question_id === questionId)) : []
  const available = focused ? data.topics.filter(t => t.kind === 'manual' &&
    t.question_ids.length < questionLimit && !t.question_ids.includes(focused.id)) : []
  function save(t: Topic) {
    setEditor(undefined)
    message.success('已保存「' + t.name + '」的关联')
    navigate(forTopic(t.id), { replace: true })
    reload()
  }
  return <>
    {!!questionId && <div className="ad-field">
      <div className="ad-split">
        <strong>题号 {questionId}</strong>
        <Link to="/adaptive">查看全部知识点</Link>
      </div>
      {focused && <p>{focused.stem}</p>}
      <div className="ad-tools">
        {links.length ? <>
          <span className="ad-note">相关知识点</span>
          {links.map(t => <Link key={t.id} to={forTopic(t.id)}>{t.name}</Link>)}
        </> : <span>{focused ? '这道题还没有关联知识点。' : '题目已更新或不可用，请返回题目列表查看。'}</span>}
        {!!available.length && <Select showSearch optionFilterProp="label" aria-label="加入已有知识点"
          placeholder="加入已有知识点" style={{ width: '15em' }} value={null}
          options={available.map(t => ({ value: t.id, label: t.name }))}
          onChange={id => {
            const previous = available.find(t => t.id === id)
            if (previous) setEditor({ previous, initialQuestion: questionId })
          }} />}
      </div>
    </div>}
    <div className="ad-split">
      <Select showSearch optionFilterProp="label" aria-label="选择知识点" placeholder="按名称搜索知识点"
        style={{ flex: '1 1 16em', maxWidth: 'min(100%, 38em)' }} value={current?.id}
        onChange={id => navigate(forTopic(id))}
        options={data.topics.map(t => ({ value: t.id, label: t.name + ' · ' + source[t.kind] }))} />
      <div className="ad-tools">
        {current?.kind === 'manual' && <Button icon={<EditOutlined />}
          onClick={() => setEditor({ previous: current })}>编辑关联</Button>}
        <Button type="primary" onClick={() => setEditor({ initialQuestion: focused?.id })}
          icon={<PlusOutlined />}>新建知识点</Button>
      </div>
    </div>
    {current ? <>
      <p className="ad-note">{current.kind === 'manual'
        ? '点击「编辑关联」可增减题目和文章，也可以安排学习顺序。'
        : '系统自动归类的知识点不能直接编辑。要把题目和文章放在一起，请新建知识点。'}</p>
      <TopicMap key={current.id} topic={current} data={data} />
    </> : topicId ? <Alert showIcon type="warning" message="原知识点已不可用，请重新选择。" /> :
      !questionId && <Empty description="先新建一个知识点，再选择讲解同一内容的题目和文章。" />}
    {editor && <TopicEditor data={data} {...editor} close={() => setEditor(undefined)} saved={save} />}
  </>
}
