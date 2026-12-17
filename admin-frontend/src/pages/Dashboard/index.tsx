import { useState, useEffect } from 'react'
import { Skeleton, theme } from 'antd'
import ReactECharts from 'echarts-for-react'
import PageHeader from '../../components/PageHeader'
import StatCard from '../../components/StatCard'
import { MetricFailure, MetricPanel } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import { statisticsAPI } from '../../services/statistics'
import { useAuthStore } from '../../stores/authStore'

const { useToken } = theme

const CHART_STYLE = {
  backgroundColor: '#FFFFFF',
  borderColor: '#E4E9F0',
  borderWidth: 1,
  textStyle: { color: '#1F2937', fontSize: 12 },
  extraCssText: 'box-shadow:0 8px 24px rgba(15,35,60,.10);border-radius:8px;',
}

/** 统计卡栅格内，指标卡高度随列数变化，图表高度按视口自适应 */
function useChartHeight(baseHeight = 300): number {
  const [height, setHeight] = useState(baseHeight)

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 576) setHeight(baseHeight * 0.7)
      else if (window.innerWidth < 992) setHeight(baseHeight * 0.85)
      else setHeight(baseHeight)
    }
    handleResize()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [baseHeight])

  return height
}

export default function Dashboard() {
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin'
  const { token } = useToken()

  const overviewState = useMetricResource(statisticsAPI.getOverview)
  const learningState = useMetricResource(statisticsAPI.getLearning)
  const overview = overviewState.data
  const learningStats = learningState.data
  const hasCompletion = overview?.completion_rate != null && overview.learning_record_count !== 0
  const chartHeight = useChartHeight(300)

  /* 完成率条形图：低于 60% 的支部标赭金，提示需重点跟进 */
  const barOption = {
    grid: { left: 0, right: 46, top: 8, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      ...CHART_STYLE,
      valueFormatter: (v: number) => `${v}%`,
    },
    xAxis: {
      type: 'value',
      max: 100,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: '#8A93A0', fontSize: 11, formatter: '{value}%' },
      splitLine: { lineStyle: { color: '#EFF3F7' } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: learningStats?.completion_by_org?.map((o) => o.org_name) || [],
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: '#6B7280', fontSize: 12 },
    },
    series: [
      {
        type: 'bar',
        barWidth: 15,
        data: (learningStats?.completion_by_org || []).map((o) => ({
          value: o.rate,
          itemStyle: { color: o.rate < 60 ? token.colorWarning : token.colorPrimary },
        })),
        itemStyle: { borderRadius: [0, 3, 3, 0] },
        label: {
          show: true,
          position: 'right',
          distance: 9,
          color: '#16233A',
          fontSize: 12.5,
          fontWeight: 600,
          fontFamily: '"Noto Serif SC","Songti SC",serif',
          formatter: '{c}%',
        },
      },
    ],
  }

  const lineOption = {
    grid: { left: 0, right: 14, top: 14, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      ...CHART_STYLE,
      valueFormatter: (v: number) => `${v} 人`,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: learningStats?.daily_active?.map((d) => d.date) || [],
      axisLine: { lineStyle: { color: '#EFF3F7' } },
      axisTick: { show: false },
      axisLabel: { color: '#8A93A0', fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: '#8A93A0', fontSize: 11 },
      splitLine: { lineStyle: { color: '#EFF3F7' } },
    },
    series: [
      {
        type: 'line',
        smooth: 0.36,
        symbol: 'circle',
        symbolSize: 5.5,
        showSymbol: learningStats?.daily_active?.length === 1,
        data: learningStats?.daily_active?.map((d) => d.count) || [],
        lineStyle: { color: token.colorPrimary, width: 2.2 },
        itemStyle: { color: token.colorPrimary, borderColor: '#fff', borderWidth: 2 },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(27,79,138,.20)' },
              { offset: 1, color: 'rgba(27,79,138,.01)' },
            ],
          },
        },
      },
    ],
  }

  /* 指标卡定义：accent 决定左侧彩条颜色，语义与设计规范一致 */
  const statCards = [
    {
      key: 'total_users',
      label: '总成员数',
      hint: '数据库党员总量',
      value: overview?.total_users ?? '—',
      accent: 'blue' as const,
    },
    {
      key: 'active_users',
      label: '本月活跃学员',
      hint: '近 30 天有学习记录',
      value: overview?.active_users ?? '—',
      accent: 'sky' as const,
    },
    {
      key: 'completion_rate',
      label: '学习完成率',
      hint: overview?.learning_record_count === 0 ? '暂无学习记录' : '已完成记录占比',
      value: hasCompletion ? overview!.completion_rate.toFixed(1) : '—',
      suffix: hasCompletion ? '%' : undefined,
      accent: 'green' as const,
    },
    {
      key: 'pass_rate',
      label: '考试通过率',
      hint: overview && overview.pass_rate == null ? '暂无有效正式考试成绩' : '按有效正式考试统计',
      value: overview?.pass_rate == null ? '—' : overview.pass_rate.toFixed(1),
      suffix: overview?.pass_rate == null ? undefined : '%',
      accent: 'red' as const,
    },
  ]

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Dashboard / 数据总览"
        title="今日学习概况"
        subtitle="汇总全校党员学习进度、活跃情况与考试结果，数据每 30 秒自动刷新。"
      />

      {overviewState.failed && <MetricFailure title="仪表盘指标加载失败" retry={overviewState.retry} />}
      {/* 指标卡：标签在左、大号衬线数字在右，左侧 2px 彩条标识语义 */}
      <div className="stat-grid">
        {overviewState.loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div className="stat-card" key={i}>
                <Skeleton active title={false} paragraph={{ rows: 2 }} />
              </div>
            ))
          : statCards.map((card) => (
              <StatCard
                key={card.key}
                label={card.label}
                hint={card.hint}
                value={card.value}
                suffix={card.suffix}
                accent={card.accent}
              />
            ))}
      </div>

      {learningState.failed && <div style={{ marginTop: 16 }}>
        <MetricFailure title="学习趋势加载失败，以上仪表盘指标不受影响" retry={learningState.retry} />
      </div>}
      {/* 图表：管理员看完成率分布，支部书记只看活跃趋势 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isAdmin ? '1fr 1fr' : '1fr',
          gap: 16,
          marginTop: 16,
        }}
      >
        {isAdmin && (
          <section className="card-flat" style={{ padding: 24 }}>
            <div style={{ marginBottom: 20 }}>
              <h2
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  color: 'var(--c-text-heading)',
                  letterSpacing: '0.01em',
                }}
              >
                各支部学习完成率
              </h2>
              <p style={{ fontSize: 12, color: 'var(--c-text-faint)', marginTop: 5 }}>
                按支部统计学习记录中已完成的比例；不等于必修任务完成率
              </p>
            </div>
            <MetricPanel loading={learningState.loading} failed={learningState.failed}
              hasRows={!!learningStats?.completion_by_org?.length} empty="暂无支部学习记录" height={chartHeight}>
              <ReactECharts option={barOption} style={{ height: chartHeight }} />
            </MetricPanel>
          </section>
        )}
        <section className="card-flat" style={{ padding: 24 }}>
          <div style={{ marginBottom: 20 }}>
            <h2
              style={{
                fontSize: 15,
                fontWeight: 600,
                color: 'var(--c-text-heading)',
                letterSpacing: '0.01em',
              }}
            >
              近 30 天活跃学员趋势
            </h2>
            <p style={{ fontSize: 12, color: 'var(--c-text-faint)', marginTop: 5 }}>
              每日产生学习行为的去重人数
            </p>
          </div>
          <MetricPanel loading={learningState.loading} failed={learningState.failed}
            hasRows={!!learningStats?.daily_active?.length} empty="近 30 天暂无有效学习记录" height={chartHeight}>
            <ReactECharts option={lineOption} style={{ height: chartHeight }} />
          </MetricPanel>
        </section>
      </div>
    </div>
  )
}
