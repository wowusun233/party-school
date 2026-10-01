/**
 * 学员学习情况明细 —— 插进「学习统计」Tab。
 *
 *  **完成率的分母 = 该党员所在支部的学习任务里的内容数**（用户确认过的口径）。
 *    所以表里专门留了「已学 / 应交」一列 —— 不把分母露出来，用户看不懂 92% 是怎么算的。
 *
 *  支部书记只能看到本支部的人（后端 auto-scoped）。
 */
import { useEffect, useState } from 'react'
import { Card, Progress, Table, Tag, message, theme } from 'antd'
import { statisticsAPI } from '../../services/statistics'

interface Row {
  user_id: number
  real_name: string
  org_name: string
  duration_minutes: number
  learned_count: number
  required_count: number
  completed_count: number
  rate: number
  last_learned_at: string | null
}

/** 完成率 → 状态标签（阈值是产品口径，不是后端算的） */
function statusOf(rate: number, learned: number) {
  if (learned === 0) return { text: '未开始', color: 'default' as const }
  if (rate >= 80) return { text: '活跃', color: 'green' as const }
  if (rate >= 50) return { text: '一般', color: 'gold' as const }
  return { text: '需督促', color: 'red' as const }
}

export default function StudentLearning({ orgId }: { orgId?: number }) {
  const { token } = theme.useToken()
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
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
      .getStudents({ ...(orgId ? { org_id: orgId } : {}), page, size })
      .then((res: any) => {
        if (!alive) return
        setRows(res?.items || [])
        setTotal(res?.total || 0)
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
      title="学员学习情况"
      extra={
        // 保留：用户需要知道「应交」这个数是从哪来的（表里有「已学 / 应交」列，
        // 但不说明来源的话，管理员看不出 12 是怎么算的）。
        // 写法改成"给用户看的一句话"，不用公式体。
        <span style={{ fontSize: 12, color: token.colorTextTertiary, fontWeight: 400 }}>
          应交 = 本支部学习任务里的内容
        </span>
      }
      style={{ marginTop: 16 }}
    >
      <Table<Row>
        rowKey="user_id"
        size="middle"
        loading={loading}
        dataSource={rows}
        pagination={{
          current: page,
          pageSize: size,
          total,
          onChange: setPage,
          showSizeChanger: false,
          showTotal: (t) => `共 ${t} 人`,
        }}
        columns={[
          {
            title: '姓名',
            dataIndex: 'real_name',
            width: 120,
          },
          {
            title: '所属组织',
            dataIndex: 'org_name',
            width: 140,
          },
          {
            title: '学习时长',
            dataIndex: 'duration_minutes',
            width: 120,
            align: 'right',
            render: (v: number) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v} 分钟</span>
            ),
          },
          {
            title: '已学 / 应交',
            width: 120,
            align: 'right',
            render: (_, r) => (
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                {r.completed_count} / {r.required_count}
              </span>
            ),
          },
          {
            title: '任务完成率',
            dataIndex: 'rate',
            width: 190,
            render: (v: number, r) => (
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
                  {r.required_count > 0 ? `${v}%` : '—'}
                </span>
              </div>
            ),
          },
          {
            title: '最近学习',
            dataIndex: 'last_learned_at',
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
            title: '状态',
            width: 100,
            render: (_, r) => {
              const s = statusOf(r.rate, r.learned_count)
              return <Tag color={s.color}>{s.text}</Tag>
            },
          },
        ]}
      />
    </Card>
  )
}
