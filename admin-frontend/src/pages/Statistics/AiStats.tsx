/**
 * AI 统计（新 Tab）。
 *
 * 四张日志表：
 *   ai_chat_logs（对话，按 source 分 assistant / care / tutor）
 *   ai_nl_query_logs / ai_evaluation_logs / ai_recommendation_logs
 *
 * 两个**口径不同**的指标，不要混（用户确认过）：
 *   · 「AI 调用总次数」全校包含管理员，按组织只统计在用学员
 *   · 「使用过 AI 的党员」「按角色」= **排除管理员** —— 它们是**覆盖率**指标，
 *     混进运维测试会让"党员 AI 使用率"虚高
 *
 *  趋势图是**每个入口一条线、各自固定颜色**（用户要求）。
 *    颜色按 `key` 查表，**不能靠数组顺序** —— 否则以后增减一个入口，颜色全串。
 *
 * 「关怀版 AI 助手」和「AI 助教答疑」是 2026-09 才加上日志的 ——
 *    在此之前这两条链路没有任何记录，所以它们在图上会**从某个时间点才开始有数**。
 *    这不是 bug，是"日志从那时才开始记"。上线初期数少是正常的。
 */
import { useEffect, useState } from 'react'
import { Card, Col, Empty, Row, Select, Skeleton, Statistic, Table, theme } from 'antd'
import ReactECharts from 'echarts-for-react'
import { statisticsAPI } from '../../services/statistics'
import { useAuthStore } from '../../stores/authStore'
import { MetricFailure } from '../../components/MetricFeedback'

interface SourceRow {
  key: string
  label: string
  count: number
}

interface RoleRow {
  role: string
  label: string
  calls: number
  users: number
  /** 学习者是党员 + 支部书记；管理员 false（前端置灰、不混进使用率） */
  is_learner: boolean
}

interface AiStatsData {
  days: number
  total: number
  ai_users: number
  success_rate: number
  conversation_count: number
  avg_elapsed_ms: number
  by_source: SourceRow[]
  by_role: RoleRow[]
  trend_days: string[]
  trend_by_source: Record<string, number[]>
  trend: { date: string; count: number }[]
}

/**
 * 入口 → 固定颜色/名称。
 *  颜色写死在这里、按 key 取，**不依赖后端返回顺序** ——
 *    否则以后加一个入口，所有线的颜色都会跟着变，看历史截图就对不上了。
 * 色板取自设计 token 附近的一组政务色，避免高饱和。
 */
const SRC_META: Record<string, { label: string; color: string }> = {
  recommendation: { label: 'AI 个性化推荐', color: '#2F86C6' },
  nl_query: { label: 'AI 问数', color: '#1B4F8A' },
  evaluation: { label: 'AI 综合评价报告', color: '#2E7D5B' },
  assistant: { label: '标准版 AI 助手', color: '#B01F24' },
  care: { label: '关怀版 AI 助手', color: '#C2703A' },
  tutor: { label: 'AI 助教答疑', color: '#5B4B8A' },
}

export default function AiStats({ orgId }: { orgId?: number }) {
  const { token } = theme.useToken()
  const role = useAuthStore(s => s.user?.role)
  const global = orgId == null && (role === 'admin' || role === 'super_admin')
  const [data, setData] = useState<AiStatsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [days, setDays] = useState(30)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    statisticsAPI
      .getAiStats({ ...(orgId ? { org_id: orgId } : {}), days })
      .then((res: any) => {
        if (alive) setData(res)
      })
      .catch(() => {
        if (alive) setData(null)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [orgId, days, revision])

  if (loading) {
    return (
      <Card style={{ marginTop: 16 }}>
        <Skeleton active paragraph={{ rows: 6 }} />
      </Card>
    )
  }
  if (!data) {
    return (
      <Card style={{ marginTop: 16 }}>
        <MetricFailure title="AI 统计加载失败" retry={() => setRevision(v => v + 1)} />
      </Card>
    )
  }

  const trendDays = data.trend_days || []
  const trendBySource = data.trend_by_source || {}

  // 每个入口一条线；key 排序保证图例顺序稳定（不随后端返回顺序变）
  const seriesKeys = Object.keys(SRC_META).filter((k) => k in trendBySource)
  const option = {
    grid: { left: 12, right: 22, top: 36, bottom: 48, containLabel: true },
    tooltip: { trigger: 'axis', confine: true },
    aria: { enabled: true },
    legend: {
      type: 'scroll',
      bottom: 0,
      icon: 'roundRect',
      itemWidth: 13,
      itemHeight: 3,
      textStyle: { color: token.colorTextSecondary, fontSize: 11.5 },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: trendDays,
      axisLine: { lineStyle: { color: token.colorBorderSecondary } },
      axisLabel: {
        color: token.colorTextSecondary,
        hideOverlap: true,
        formatter: (day: string) => day.slice(5),
      },
    },
    yAxis: {
      type: 'value',
      name: '次',
      minInterval: 1,
      splitLine: { lineStyle: { color: token.colorBorderSecondary } },
      axisLabel: { color: token.colorTextSecondary },
    },
    series: seriesKeys.map((k) => ({
      name: SRC_META[k].label,
      type: 'line',
      showSymbol: days <= 7,
      symbolSize: 6,
      data: trendBySource[k] || [],
      itemStyle: { color: SRC_META[k].color },
      lineStyle: { color: SRC_META[k].color, width: 2 },
      //  全 0 的线照画（用户定的），但用虚线，免得和真有数据的线混淆
      ...((trendBySource[k] || []).every((v) => v === 0)
        ? { lineStyle: { color: SRC_META[k].color, width: 1.6, type: 'dashed' } }
        : {}),
    })),
  }

  // 覆盖人数仅统计在用学员。
  const learners = (data.by_role || []).filter((r) => r.is_learner)
  const learnerCalls = learners.reduce((a, b) => a + b.calls, 0)
  const learnerUsers = learners.reduce((a, b) => a + b.users, 0)

  return (
    <>
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic
              title={`AI 调用总次数（近 ${data.days} 天）`}
              value={data.total}
              suffix="次"
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="使用 AI 的学员" value={data.ai_users} suffix="人" />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="对话与问数成功率"
              value={data.conversation_count ? data.success_rate : '—'}
              suffix={data.conversation_count ? '%' : undefined} />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <Card>
            <Statistic title="对话与问数平均响应时间"
              value={data.avg_elapsed_ms || '—'}
              suffix={data.avg_elapsed_ms ? '毫秒' : undefined} />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} xl={15}>
          <Card
            title="每日调用趋势"
            extra={
              <Select
                aria-label="统计天数"
                value={days}
                onChange={setDays}
                style={{ width: 104 }}
                options={[
                  { value: 7, label: '近 7 天' },
                  { value: 30, label: '近 30 天' },
                  { value: 90, label: '近 90 天' },
                ]}
              />
            }
          >
            {trendDays.length === 0 ? (
              <Empty description="这段时间没有 AI 调用" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <ReactECharts option={option} style={{ height: 320 }} notMerge />
            )}
          </Card>
        </Col>

        <Col xs={24} xl={9}>
          <Card title="按学员角色统计" styles={{ body: { paddingTop: 8 } }}>
            <Table<RoleRow>
              rowKey="role"
              size="small"
              scroll={{ x: 300 }}
              pagination={false}
              // 只有学习者；管理员已在上面的 filter 里排除，不显示
              dataSource={learners}
              columns={[
                {
                  title: '角色',
                  dataIndex: 'label',
                },
                {
                  title: '调用次数',
                  dataIndex: 'calls',
                  width: 90,
                  align: 'right',
                  render: (v: number) => (
                    <span
                      style={{
                        fontVariantNumeric: 'tabular-nums',
                        color: token.colorTextHeading,
                      }}
                    >
                      {v}
                    </span>
                  ),
                },
                {
                  title: '人数',
                  dataIndex: 'users',
                  width: 70,
                  align: 'right',
                  render: (v: number) => (
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
                  ),
                },
              ]}
              summary={() => (
                <Table.Summary.Row style={{ background: '#fbfcfd' }}>
                  <Table.Summary.Cell index={0}>
                    <b>学员合计</b>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={1} align="right">
                    <b>{learnerCalls}</b>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={2} align="right">
                    <b>{learnerUsers}</b>
                  </Table.Summary.Cell>
                </Table.Summary.Row>
              )}
            />
            <div style={{ marginTop: 14, color: token.colorTextSecondary, lineHeight: 1.75 }}>
              {global
                ? '全校调用总次数包含管理员的使用记录。上表仅统计在用党员和支部书记。'
                : '本页仅统计当前组织在用党员和支部书记的使用记录。'}
              每日调用量按北京时间汇总，平均响应时间仅统计有耗时记录的请求。
            </div>
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24}>
          <Card title="各入口使用量" extra={<span style={{ fontSize: 12, color: token.colorTextTertiary }}>近 {data.days} 天</span>}>
            <Row gutter={[16, 12]}>
              {(data.by_source || []).map((s) => {
                const meta = SRC_META[s.key]
                return (
                  <Col xs={12} sm={8} md={6} lg={4} key={s.key}>
                    <div
                      style={{
                        border: `1px solid ${token.colorBorderSecondary}`,
                        borderLeft: `2px solid ${meta?.color || token.colorPrimary}`,
                        borderRadius: token.borderRadiusLG,
                        padding: '12px 14px',
                      }}
                    >
                      <div style={{ fontSize: 12, color: token.colorTextSecondary }}>
                        {meta?.label || s.label}
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--font-serif)',
                          fontSize: 22,
                          fontWeight: 500,
                          color: token.colorTextHeading,
                          fontVariantNumeric: 'tabular-nums',
                          marginTop: 6,
                          lineHeight: 1,
                        }}
                      >
                        {s.count}
                        <small
                          style={{
                            fontFamily: 'inherit',
                            fontSize: 11.5,
                            color: token.colorTextTertiary,
                            marginLeft: 3,
                            fontWeight: 400,
                          }}
                        >
                          次
                        </small>
                      </div>
                    </div>
                  </Col>
                )
              })}
            </Row>
          </Card>
        </Col>
      </Row>
    </>
  )
}
