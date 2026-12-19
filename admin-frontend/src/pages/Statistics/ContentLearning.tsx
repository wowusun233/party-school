import { useEffect, useState } from 'react'
import { Card, Progress, Table, Tag, theme } from 'antd'
import { beijingTime } from './chartData'
import { MetricFailure } from '../../components/MetricFeedback'
import { statisticsAPI } from '../../services/statistics'

interface Row {
  content_id: number
  title: string
  content_type: string
  published_at: string | null
  is_required: boolean
  learners: number
  visits: number
  rate: number
}

const TYPE_LABEL: Record<string, string> = { article: '文章', video: '视频' }

export default function ContentLearning({ orgId }: { orgId?: number }) {
  const { token } = theme.useToken()
  const [rows, setRows] = useState<Row[]>([])
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [total, setTotal] = useState(0)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const size = 10

  useEffect(() => {
    let alive = true
    setLoading(true)
    setFailed(false)
    setRows([])
    statisticsAPI
      .getContents({ ...(orgId ? { org_id: orgId } : {}), page, size })
      .then((res: {items: Row[]; total: number}) => {
        if (!alive) return
        setRows(res.items)
        setTotal(res.total)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [orgId, page, retry])

  return (
    <Card
      title="资源学习情况"
      extra={
        <span style={{ fontSize: 12, color: token.colorTextTertiary, fontWeight: 400 }}>
          按学习记录数排序
        </span>
      }
      style={{ marginTop: 16 }}
    >
      {failed ? <MetricFailure title="资源学习情况加载失败" retry={() => setRetry(n => n + 1)} /> : <Table<Row>
        scroll={{ x: 920 }}
        rowKey="content_id"
        size="middle"
        loading={loading}
        dataSource={rows}
        pagination={{
          current: page,
          total,
          pageSize: size,
          onChange: setPage,
          showSizeChanger: false,
          hideOnSinglePage: true,
        }}
        columns={[
          {
            title: '学习资源',
            dataIndex: 'title',
            ellipsis: true,
            render: (v: string) => <span title={v}>{v}</span>,
          },
          {
            title: '类型',
            dataIndex: 'content_type',
            width: 80,
            render: (v: string) => TYPE_LABEL[v] || v,
          },
          {
            title: '是否必学',
            dataIndex: 'is_required',
            width: 100,
            render: (v: boolean) =>
              v ? <Tag color="blue">必学</Tag> : <Tag>非必学</Tag>,
          },
          {
            title: '发布时间',
            dataIndex: 'published_at',
            width: 150,
            render: beijingTime,
          },
          {
            title: '学习人数',
            dataIndex: 'learners',
            width: 96,
            align: 'right',
            render: (v: number) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
            ),
          },
          {
            title: '记录数',
            dataIndex: 'visits',
            width: 96,
            align: 'right',
            render: (v: number) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
            ),
          },
          {
            title: '记录完成率',
            dataIndex: 'rate',
            width: 170,
            render: (v: number) => (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Progress
                  percent={Math.min(100, v)}
                  showInfo={false}
                  size={['default', 6]}
                  strokeColor={token.colorPrimary}
                />
                <span
                  style={{
                    fontSize: 12,
                    color: token.colorTextSecondary,
                    width: 40,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {v}%
                </span>
              </div>
            ),
          },
        ]}
      />}
    </Card>
  )
}
