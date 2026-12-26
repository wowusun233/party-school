import { useCallback, useState } from 'react'
import { Button, Card, Drawer, Input, Table } from 'antd'
import { MetricFailure } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import { statisticsAPI, type StudentStats } from '../../services/statistics'
import StudentHistory, { examSummary, RequiredProgress } from './StudentHistory'
import { duration, beijingTime as formatTime } from './chartData'
import './student-learning.css'

type Query = { keyword: string; page: number; size: number }

function studentName(student: StudentStats) {
  return student.real_name || student.username || `学员 ${student.user_id}`
}

function StudentTable({ orgId, query, onPage, onOpen }: {
  orgId?: number
  query: Query
  onPage: (page: number, size: number) => void
  onOpen: (row: StudentStats) => void
}) {
  const { page, size, keyword } = query
  const load = useCallback((scope?: { org_id?: number }, signal?: AbortSignal) =>
    statisticsAPI.getStudents({ ...scope, page, size, keyword: keyword || undefined }, signal),
  [page, size, keyword])
  const { data, loading, failed, retry } = useMetricResource(load, orgId)
  if (failed) return <MetricFailure title="学员列表加载失败" retry={retry} />

  return (
    <Table<StudentStats>
      rowKey="user_id"
      size="middle"
      loading={loading}
      dataSource={data?.items}
      scroll={{ x: 1050 }}
      locale={{ emptyText: loading ? '加载中…' : keyword ? '没有匹配的学员，请检查姓名或账号' : '当前范围暂无学员' }}
      pagination={{
        current: page,
        pageSize: size,
        total: data?.total,
        showSizeChanger: (data?.total ?? 0) > 10,
        pageSizeOptions: [10, 20, 50, 100],
        onChange: onPage,
        showTotal: total => `共 ${total} 人`,
      }}
      columns={[
        {
          title: '学员 / 账号',
          width: 145,
          render: (_, row) => (
            <>
              <Button type="link" className="student-name" onClick={() => onOpen(row)}>
                {studentName(row)}
              </Button>
              {row.username && row.username !== studentName(row) && <div className="student-note">{row.username}</div>}
            </>
          ),
        },
        { title: '所属组织', dataIndex: 'org_name', render: name => name || '—' },
        {
          title: '累计学习',
          width: 140,
          render: (_, row) => (
            <>
              {duration(row.duration_seconds)}
              <div className="student-note">已学 {row.learned_count} 项</div>
            </>
          ),
        },
        {
          title: '应学完成率',
          width: 155,
          render: (_, row) => <RequiredProgress student={row} />,
        },
        {
          title: '正式考试',
          width: 160,
          render: (_, row) => (
            <>
              {examSummary(row)}
              {row.avg_score != null && <div className="student-note">均分 {row.avg_score.toFixed(1)} 分</div>}
            </>
          ),
        },
        { title: '练习次数', width: 90, dataIndex: 'practice_count', align: 'right' },
        { title: '最近学习', width: 154, dataIndex: 'last_learned_at', render: formatTime },
        {
          title: '操作',
          width: 108,
          fixed: 'right',
          render: (_, row) => (
            <Button onClick={() => onOpen(row)} aria-label={`查看${studentName(row)}的详情`}>查看详情</Button>
          ),
        },
      ]}
    />
  )
}

export default function StudentLearning({ orgId, scope }: { orgId?: number; scope: string }) {
  const [query, setQuery] = useState<Query>({ keyword: '', page: 1, size: 20 })
  const [selected, setSelected] = useState<StudentStats | null>(null)
  return (
    <Card className="student-list">
      <div className="student-toolbar">
        <h2>学员学习与考试</h2>
        <Input.Search
          aria-label="按姓名或账号搜索学员"
          placeholder="输入姓名或账号"
          enterButton="搜索"
          allowClear
          maxLength={50}
          onSearch={value => setQuery({ ...query, keyword: value.trim(), page: 1 })}
        />
      </div>
      <p className="student-note">
        应学完成率按必修任务中的内容去重计算。正式考试按百分制取每场最高分，练习单独统计。
      </p>
      <StudentTable
        key={JSON.stringify([orgId, query])}
        orgId={orgId}
        query={query}
        onPage={(page, size) => setQuery({ ...query, page: size === query.size ? page : 1, size })}
        onOpen={setSelected}
      />
      <Drawer
        title={selected && `${studentName(selected)}的学习与考试详情 · ${scope}`}
        open={selected !== null}
        width="min(960px, 100vw)"
        rootClassName="student-drawer"
        onClose={() => setSelected(null)}
      >
        {selected && <StudentHistory key={selected.user_id} userId={selected.user_id} orgId={orgId} />}
      </Drawer>
    </Card>
  )
}
