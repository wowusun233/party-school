import { useCallback, useState } from 'react'
import { Empty, Input, Pagination, Progress, Select, Skeleton, Tabs, Tag } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { duration, beijingTime as formatTime } from './chartData'
import { MetricFailure } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import {
  statisticsAPI,
  type StudentExamItem,
  type StudentLearningItem,
  type StudentStats,
} from '../../services/statistics'

export function examSummary(student: StudentStats) {
  const { exam_count, passed_count } = student
  if (!exam_count) return '暂无成绩'
  return passed_count == null ? `${exam_count} 场` : `${exam_count} 场 · 通过 ${passed_count} 场`
}

export function RequiredProgress({ student }: { student: StudentStats }) {
  if (!student.required_count) return <span className="student-note">暂无应学内容</span>
  return (
    <>
      <div className="student-numbers">
        <span>{student.completed_count} / {student.required_count}</span>
        <b>{student.rate}%</b>
      </div>
      <Progress percent={student.rate} showInfo={false} size="small" />
    </>
  )
}

const learningStates = {
  not_started: '未学习',
  in_progress: '学习中',
  completed: '已完成',
}
const learningSources = { required: '必修', optional: '选修', self: '自学', history: '历史任务' }

function learningSource(row: StudentLearningItem) {
  if (row.required) return 'required'
  if (row.task_id == null) return 'self'
  return row.task_title ? 'optional' : 'history'
}

const examStates = {
  upcoming: '未开始',
  not_started: '待参加',
  in_progress: '作答中',
  submitted: '已交卷',
  graded: '已评分',
  missed: '已逾期',
}

function LearningRow({ row }: { row: StudentLearningItem }) {
  return (
    <li className="student-record">
      <div>
        <div className="student-record-title">
          <Tag color={row.required ? 'blue' : undefined}>{learningSources[learningSource(row)]}</Tag>
          <strong>{row.content_title}</strong>
        </div>
        <div className="student-note">
          {row.content_type === 'video' ? '视频' : '文章'}
          {row.task_title && ` · ${row.task_title}`}
          {row.due_date && ` · 截止 ${row.due_date}`}
        </div>
        <div className="student-timeline">
          {row.started_at && <span>开始 {formatTime(row.started_at)}</span>}
          {row.updated_at && <span>最近学习 {formatTime(row.updated_at)}</span>}
          {row.completed_at && <span>完成 {formatTime(row.completed_at)}</span>}
        </div>
      </div>
      <div>
        <div className="student-numbers">
          <span>{learningStates[row.status]}</span>
          <b>{row.progress_percent}%</b>
        </div>
        <Progress percent={row.progress_percent} showInfo={false} size="small" />
        <div className="student-note">学习时长 {duration(row.duration_seconds)}</div>
      </div>
    </li>
  )
}

function ExamRow({ row }: { row: StudentExamItem }) {
  const formal = row.test_type === 'formal_exam'
  const counts = row.answer_counts
  const pending = counts ? counts.total - counts.correct - counts.wrong - counts.unanswered : 0
  const elapsed = row.start_time && row.submit_time
    ? Math.round((Date.parse(row.submit_time) - Date.parse(row.start_time)) / 1000) : 0
  const status = row.status === 'missed'
    ? (row.result_id == null ? (formal ? '缺考' : '逾期未练习') : '到期未交卷')
    : examStates[row.status]
  return (
    <li className="student-record">
      <div>
        <div className="student-record-title">
          <strong>{row.title}</strong>
          {row.attempt_number != null && <Tag>第 {row.attempt_number} 次</Tag>}
        </div>
        {row.paper_title && <div className="student-note">试卷 · {row.paper_title}</div>}
        <div className="student-timeline">
          {row.starts_at && <span>开放 {formatTime(row.starts_at)}</span>}
          {row.ends_at && <span>截止 {formatTime(row.ends_at)}</span>}
        </div>
        <div className="student-timeline">
          {row.start_time && <span>开答 {formatTime(row.start_time)}</span>}
          {row.submit_time && <span>交卷 {formatTime(row.submit_time)}</span>}
          {elapsed > 0 && <span>用时 {duration(elapsed)}</span>}
        </div>
        {counts && <div className="student-timeline">
          <span>共 {counts.total} 题</span><span>答对 {counts.correct}</span>
          <span>答错 {counts.wrong}</span><span>未答 {counts.unanswered}</span>
          {pending > 0 && <span>待判 {pending}</span>}
        </div>}
      </div>
      <div>
        <div className="student-record-title">
          <Tag color={row.status === 'missed' ? 'warning' : 'blue'}>{status}</Tag>
          {formal && row.is_passed != null &&
            <Tag color={row.is_passed ? 'success' : 'error'}>{row.is_passed ? '已通过' : '未通过'}</Tag>}
        </div>
        {row.total_score != null && (
          <div className="student-score">
            <b>{row.total_score}</b>{row.max_score != null && ` / ${row.max_score}`} 分
          </div>
        )}
        {row.score_percent != null && row.max_score !== 100 &&
          <div className="student-note">百分制 {row.score_percent.toFixed(1)} 分</div>}
      </div>
    </li>
  )
}

type RecordItem = StudentLearningItem | StudentExamItem
type Section = 'learning' | 'formal_exam' | 'practice'

function HistoryList({ section, rows }: { section: Section; rows: RecordItem[] }) {
  const [filter, setFilter] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const learning = section === 'learning'
  const options = {
    all: '全部记录',
    ...(learning ? { ...learningStates, ...learningSources } : examStates),
    ...(section === 'formal_exam' && { passed: '已通过', failed: '未通过' }),
  }
  const term = keyword.trim().toLowerCase()
  const matches = rows.filter(row => {
    const title = 'content_id' in row
      ? [row.content_title, row.task_title]
      : [row.title, row.paper_title]
    if (!title.join(' ').toLowerCase().includes(term)) return false
    if (filter === 'all' || filter === row.status) return true
    if ('content_id' in row) return filter === learningSource(row)
    return row.is_passed != null && filter === (row.is_passed ? 'passed' : 'failed')
  })
  const size = 8
  const current = Math.max(1, Math.min(page, Math.ceil(matches.length / size)))
  if (!rows.length) {
    const text = { learning: '暂无学习记录或应学任务', formal_exam: '暂无考试安排或答卷', practice: '暂无练习记录' }
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text[section]} />
  }

  return (
    <>
      <div className="student-toolbar">
        <Input
          prefix={<SearchOutlined />}
          placeholder={learning ? '搜索内容或任务名称' : '搜索考试或试卷名称'}
          aria-label={learning ? '搜索内容或任务名称' : '搜索考试或试卷名称'}
          allowClear
          value={keyword}
          onChange={e => { setKeyword(e.target.value); setPage(1) }}
        />
        <Select
          aria-label="筛选记录"
          value={filter}
          options={Object.entries(options).map(([value, label]) => ({ value, label }))}
          onChange={value => { setFilter(value); setPage(1) }}
        />
      </div>
      {!matches.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合筛选条件的记录" /> : (
        <ul className="student-records">
          {matches.slice((current - 1) * size, current * size).map(row =>
            'content_id' in row
              ? <LearningRow key={`${row.record_id}-${row.content_id}-${row.task_id}`} row={row} />
              : <ExamRow key={`${row.result_id}-${row.test_id}`} row={row} />
          )}
        </ul>
      )}
      <Pagination
        current={current}
        pageSize={size}
        total={matches.length}
        showTotal={total => `共 ${total} 条`}
        onChange={setPage}
        showSizeChanger={false}
        hideOnSinglePage
        responsive
      />
    </>
  )
}

export default function StudentHistory({ userId, orgId }: { userId: number; orgId?: number }) {
  const load = useCallback((scope?: { org_id?: number }, signal?: AbortSignal) =>
    statisticsAPI.getStudentDetail(userId, scope, signal), [userId])
  const { data, failed, retry } = useMetricResource(load, orgId)
  if (failed) return <MetricFailure title="学员详情暂不可用，请确认学员仍在当前管理范围内" retry={retry} />
  if (!data) return <Skeleton active paragraph={{ rows: 8 }} />

  const { student, learning, exams } = data
  const sections = [
    { key: 'learning', label: '学习记录', rows: learning },
    { key: 'formal_exam', label: '正式考试', rows: exams.filter(row => row.test_type === 'formal_exam') },
    { key: 'practice', label: '自主练习', rows: exams.filter(row => row.test_type === 'practice') },
  ] as const
  return (
    <div className="student-history">
      <div className="student-note">{student.org_name || '未分配组织'} · 账号 {student.username || '—'}</div>
      <dl className="student-summary">
        <div><dt>累计学习</dt><dd>{duration(student.duration_seconds)}</dd></div>
        <div><dt>完成 / 应学</dt><dd><RequiredProgress student={student} /></dd></div>
        <div><dt>考试均分（百分制）</dt><dd>{student.avg_score == null ? '暂无成绩' : `${student.avg_score.toFixed(1)} 分`}</dd></div>
        <div><dt>有效练习</dt><dd>{student.practice_count} 次</dd></div>
      </dl>
      <div className="student-note">
        正式考试按每场最高分计算均分，下方保留每次作答和未考安排。
      </div>
      <Tabs
        defaultActiveKey={sections.find(item => item.rows.length)?.key}
        items={sections.map(({ key, label, rows }) => ({
          key,
          label: `${label}（${rows.length}）`,
          children: <HistoryList section={key} rows={rows} />,
        }))}
      />
    </div>
  )
}
