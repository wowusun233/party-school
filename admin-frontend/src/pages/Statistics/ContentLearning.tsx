/**
 * 资源学习情况 —— 插进「学习统计」Tab。
 *
 *  **没有「下载人数」这一列** —— 我们全站没有"下载"这个动作（内容是在线看的），
 *    不做假字段。用户已确认去掉。
 *
 *  「是否必学」的判据 = 该内容是否挂在**任意**学习任务里（后端算的）。
 */
import { useEffect, useState } from 'react'
import { Card, Progress, Table, Tag, message, theme } from 'antd'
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
  const size = 20

  useEffect(() => {
    setPage(1)
  }, [orgId])

  useEffect(() => {
    let alive = true
    setLoading(true)
    statisticsAPI
      .getContents({ ...(orgId ? { org_id: orgId } : {}), page, size })
      .then((res: any) => {
        if (alive) setRows(res?.items || [])
      })
      .catch((err: any) => {
        //  必须把错误报出来 —— 静默吞掉会显示"暂无数据"，
        // 把真 bug 藏起来（接口 500 时用户以为是"还没数据"）。踩过。
        message.error(err?.response?.data?.message || '统计数据加载失败，请刷新重试')
        if (alive) setRows([])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [orgId, page])

  return (
    <Card
      title="资源学习情况"
      extra={
        <span style={{ fontSize: 12, color: token.colorTextTertiary, fontWeight: 400 }}>
          按学习人次排序
        </span>
      }
      style={{ marginTop: 16 }}
    >
      <Table<Row>
        rowKey="content_id"
        size="middle"
        loading={loading}
        dataSource={rows}
        pagination={{
          current: page,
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
              v ? <Tag color="blue">必学</Tag> : <Tag>公共</Tag>,
          },
          {
            title: '发布时间',
            dataIndex: 'published_at',
            width: 150,
            render: (v: string | null) =>
              v ? (
                <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
                  {v.slice(0, 16).replace('T', ' ')}
                </span>
              ) : (
                <span style={{ color: token.colorTextQuaternary }}>—</span>
              ),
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
            title: '学习人次',
            dataIndex: 'visits',
            width: 96,
            align: 'right',
            render: (v: number) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
            ),
          },
          {
            title: '完成率',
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
      />
    </Card>
  )
}
