import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Spin } from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import PageHeader from '../../components/PageHeader'
import { adaptiveTab } from '../../layouts/teachingNavigation'
import { adaptive, type Overview } from '../../services/adaptive'
import TopicGraph from './TopicGraph'
import Diagnostics from './Diagnostics'
import Optimizer from './Optimizer'
import './adaptive.css'

const pages = {
  graph: {
    eyebrow: 'Question Bank / 题库管理', title: '知识点关联',
    subtitle: '把讲同一内容的题目和学习资料放在一起，方便学员按知识点复习。',
  },
  diagnostics: {
    eyebrow: 'Papers / 试卷管理', title: '学习情况',
    subtitle: '查看全校学员哪些知识点需要多练。选中知识点后，可以直接为它出一份练习卷。',
  },
  paper: {
    eyebrow: 'Papers / 试卷管理', title: '智能组卷',
    subtitle: '选择考查范围和题量，先预览题目，再保存试卷草稿。保存后不会自动安排考试。',
  },
}

// 数据统计和试卷管理使用同一份学习情况。统计页切换组织时重新加载，不能沿用旧范围的结果。
export default function Adaptive({ embedded = false, orgId }: { embedded?: boolean; orgId?: number }) {
  const [data, setData] = useState<Overview>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const reload = () => setRevision(v => v + 1)
  const [params] = useSearchParams()
  const tab = embedded ? 'diagnostics' : adaptiveTab(params.get('tab'))
  const topicId = params.get('topic')
  const questionId = Number(params.get('question'))
  useEffect(() => {
    const req = new AbortController()
    setError('')
    setData(undefined)
    adaptive.overview(req.signal, orgId)
      .then(result => {
        if (req.signal.aborted) return
        if (!Array.isArray(result?.topics) || !Array.isArray(result?.items)) {
          throw new Error('无法读取学习数据，请检查后台服务版本和连接。')
        }
        setData(result)
      })
      .catch(err => { if (!req.signal.aborted) setError(err.message || '读取失败，请稍后刷新。') })
    return () => req.abort()
  }, [revision, orgId])

  const refresh = <Button onClick={reload} icon={<ReloadOutlined />} disabled={!data && !error}>刷新</Button>
  return <div className={embedded ? 'adapt' : 'page-enter adapt'}>
    {!embedded && <PageHeader {...pages[tab]} actions={tab !== 'paper' && refresh} />}
    <section className="ad-panel ad-stack">
      {embedded && <div className="ad-split">
        <span className="ad-note">按知识点查看所选范围内的学习情况。点击组卷可将该知识点带入试卷管理。</span>
        {refresh}
      </div>}
      {error ? <Alert type="error" showIcon message={error} action={<Button onClick={reload}>重新加载</Button>} /> :
        !data ? <Spin /> : tab === 'diagnostics' ? <Diagnostics data={data} /> :
        tab === 'paper' ? <Optimizer key={topicId} data={data} topicId={topicId} /> :
        <TopicGraph data={data} topicId={topicId} questionId={questionId} reload={reload} />}
    </section>
  </div>
}
