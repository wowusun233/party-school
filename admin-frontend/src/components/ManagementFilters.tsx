import { useEffect, useState, type ReactNode } from 'react'
import { Button, DatePicker, Input, Select } from 'antd'
import { ClearOutlined, SearchOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import './managementFilters.css'

export type ManagementFilterValues = {
  keyword?: string
  status?: string
  start_date?: string
  end_date?: string
}

type Props = {
  kind: 'paper' | 'exam'
  value: ManagementFilterValues
  onChange: (next: ManagementFilterValues) => void
  resetScope?: () => void
  children?: ReactNode
}

const statuses = {
  paper: [
    { value: 'draft', label: '草稿' },
    { value: 'published', label: '已发布' },
    { value: 'archived', label: '已归档' },
  ],
  exam: [
    { value: 'draft', label: '草稿' },
    { value: 'published', label: '已发布' },
    { value: 'ended', label: '已结束' },
  ],
}

export default function ManagementFilters({ kind, value, onChange, resetScope, children }: Props) {
  const exam = kind === 'exam'
  const prompt = exam ? '搜索考试名称或试卷名称' : '搜索试卷名称'
  const [draft, setDraft] = useState(value.keyword ?? '')
  const [composing, setComposing] = useState(false)
  const keyword = draft.trim() || undefined
  const start = value.start_date ? dayjs(value.start_date) : undefined
  const end = value.end_date ? dayjs(value.end_date) : undefined

  function submitKeyword(text: string) {
    const next = text.trim() || undefined
    if (next !== value.keyword) onChange({ ...value, keyword: next })
  }

  // 中文输入法选词期间不请求。回车、点击搜索和选择其他条件时直接提交。
  useEffect(() => {
    if (composing || keyword === value.keyword) return
    const timer = window.setTimeout(() => onChange({ ...value, keyword }), 350)
    return () => window.clearTimeout(timer)
  }, [keyword, composing, value, onChange])

  return (
    <div className="filter-bar management-filters" role="search" aria-label={exam ? '筛选考试' : '筛选试卷'}>
      <Input.Search
        className="management-keyword"
        aria-label={prompt}
        placeholder={prompt}
        enterButton={<Button aria-label="搜索" icon={<SearchOutlined />} />}
        value={draft}
        allowClear
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onChange={e => setDraft(e.target.value)}
        onSearch={submitKeyword}
        onBlur={e => { if (!composing) submitKeyword(e.target.value) }}
      />
      <Select
        className="management-status"
        aria-label={exam ? '考试状态' : '发布状态'}
        options={[{ value: '', label: '全部状态' }, ...statuses[kind]]}
        value={value.status ?? ''}
        onChange={status => onChange({ ...value, keyword, status: status || undefined })}
      />
      {exam && (
        <div className="management-dates" role="group" aria-label="考试日期" title="显示在所选日期内举行的考试，含跨天考试">
          <DatePicker
            aria-label="筛选起始日期" placeholder="起始日期"
            value={start ?? null} maxDate={end}
            onChange={date => onChange({ ...value, keyword, start_date: date?.format('YYYY-MM-DD') })}
          />
          <span>至</span>
          <DatePicker
            aria-label="筛选截止日期" placeholder="截止日期"
            value={end ?? null} minDate={start}
            onChange={date => onChange({ ...value, keyword, end_date: date?.format('YYYY-MM-DD') })}
          />
        </div>
      )}
      {children}
      <Button icon={<ClearOutlined />} disabled={!draft && !resetScope && !Object.values(value).some(Boolean)}
        onClick={() => {
          setDraft('')
          onChange({})
          resetScope?.()
        }}>
        清空筛选
      </Button>
    </div>
  )
}
