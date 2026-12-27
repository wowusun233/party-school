import { useState, useEffect } from 'react'
import { Result, Skeleton, theme } from 'antd'
import { Link } from 'react-router-dom'
import { ApartmentOutlined, ArrowRightOutlined, LineChartOutlined } from '@ant-design/icons'
import ReactECharts from '../../components/ReactECharts'
import { useBranchScope } from '../Statistics/BranchScope'
import { activitySeries } from '../Statistics/chartData'
import { Welcome, Workspace } from './Workspace'
import './dashboard.css'
import StatCard, { overviewCardStyles } from '../../components/StatCard'
import { MetricFailure, MetricPanel } from '../../components/MetricFeedback'
import { useMetricResource } from '../../hooks/useMetricResource'
import { statisticsAPI } from '../../services/statistics'
import { useAuthStore } from '../../stores/authStore'

const { useToken } = theme

const CHART_STYLE = {
  confine: true,
  backgroundColor: '#FFFFFF',
  borderColor: '#E4E9F0',
  borderWidth: 1,
  textStyle: { color: '#1F2937', fontSize: 12 },
  extraCssText: 'box-shadow:0 8px 24px rgba(15,35,60,.10);border-radius:8px;max-width:min(80vw,340px);white-space:normal;overflow-wrap:anywhere;',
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

  const scope = useBranchScope()
  const link = scope.isSecretary && scope.orgId != null
    ? { scopeOrgId: scope.orgId, scopeUser: user?.id, scopeRoot: user?.org_id } : undefined
  const enabled = scope.ready && (isAdmin || scope.isSecretary)
  const overviewState = useMetricResource(statisticsAPI.getOverview, scope.orgId, enabled)
  const learningState = useMetricResource(statisticsAPI.getLearning, scope.orgId, enabled)
  const overview = overviewState.data
  const learningStats = learningState.data
  const hasCompletion = overview?.completion_rate != null && overview.learning_record_count !== 0
  const chartHeight = useChartHeight(300)
  if (!isAdmin && !scope.isSecretary) return <Result status="403" title="当前账号无权查看仪表盘" />
  const welcome = <Welcome name={user?.real_name || user?.username || '老师'} isAdmin={isAdmin} scope={scope} link={link} />
  if (!enabled) return <div className="page-enter dashboard">{welcome}</div>
  const branches = learningStats?.completion_by_org ?? []
  const activity = activitySeries(learningStats?.daily_active ?? [], 30)
  const hasActivity = activity.some(day => day.count > 0)
  const visibleRows = Math.floor((chartHeight - 36) / 30)
  const scrollBranches = branches.length > visibleRows

  /* 完成率条形图：低于 60% 的支部标赭金，提示需重点跟进 */
  const barOption = {
    grid: { left: 0, right: scrollBranches ? 76 : 56, top: 8, bottom: 0, containLabel: true },
    dataZoom: scrollBranches ? [{
      type: 'slider', yAxisIndex: 0, startValue: 0, endValue: visibleRows - 1,
      right: 0, width: 14, zoomLock: true, showDetail: false, showDataShadow: false,
    }] : [],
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
      axisLabel: { color: '#536b82', fontSize: 12, formatter: '{value}%', hideOverlap: true },
      splitLine: { lineStyle: { color: '#EFF3F7' } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: branches.map((o) => o.org_name),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: '#395570', fontSize: 12, width: chartHeight < 250 ? 72 : 132, overflow: 'truncate' },
    },
    series: [
      {
        type: 'bar',
        barWidth: 15,
        data: branches.map((o) => ({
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
      data: activity.map(d => d.date),
      axisLine: { lineStyle: { color: '#EFF3F7' } },
      axisTick: { show: false },
      axisLabel: { color: '#536b82', fontSize: 12, hideOverlap: true, formatter: (date: string) => date.replace(/^\d{4}-/, '') },
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      minInterval: 1,
      axisLabel: { color: '#536b82', fontSize: 12 },
      splitLine: { lineStyle: { color: '#EFF3F7' } },
    },
    series: [
      {
        type: 'line',
        smooth: 0.36,
        symbol: 'circle',
        symbolSize: 5.5,
        showSymbol: false,
        data: activity.map(d => d.count),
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

  const statCards = [
    {
      key: 'total_users',
      label: '在用学员',
      hint: isAdmin ? '全校在用学员' : scope.orgId == null ? '本级及全部下级' : '所选组织直属学员',
      value: overview?.total_users ?? '—',
    },
    {
      key: 'active_users',
      label: '活跃学员',
      hint: '近 30 天有学习时长',
      value: overview?.active_users ?? '—',
    },
    {
      key: 'completion_rate',
      label: '学习完成率',
      hint: overview?.learning_record_count === 0 ? '暂无学习记录' : '已完成记录占比',
      value: hasCompletion ? overview!.completion_rate.toFixed(1) : '—',
      suffix: hasCompletion ? '%' : undefined,
    },
    {
      key: 'pass_rate',
      label: '考试通过率',
      hint: overview && overview.pass_rate == null ? '暂无有效正式考试成绩' : '按有效正式考试统计',
      value: overview?.pass_rate == null ? '—' : overview.pass_rate.toFixed(1),
      suffix: overview?.pass_rate == null ? undefined : '%',
    },
  ] as const

  return (
    <div className="page-enter dashboard">
      {welcome}

      {overviewState.failed && <MetricFailure title="仪表盘指标加载失败" retry={overviewState.retry} />}
      <div className="stat-grid">
        {overviewState.loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div className="stat-card" key={i}>
                <Skeleton active title={false} paragraph={{ rows: 2 }} />
              </div>
            ))
          : statCards.map(({ key, ...card }) => (
              <StatCard key={key} {...overviewCardStyles[key]} {...card} />
            ))}
      </div>

      <Workspace isAdmin={isAdmin} link={link} />

      {learningState.failed && <div style={{ marginTop: 16 }}>
        <MetricFailure title="学习趋势加载失败，以上仪表盘指标不受影响" retry={learningState.retry} />
      </div>}
      <div className="overview-charts">
        {(isAdmin || (scope.orgId == null && scope.options.length > 2)) && (
          <section className="card-flat">
            <h2><ApartmentOutlined />{isAdmin ? '各支部学习完成率' : '各组织学习完成率'}</h2>
            {branches.length > 0 && <p>按已完成的学习记录占比统计，低于 60% 以金色标示。{scrollBranches && '拖动右侧滑块查看更多支部。'}</p>}
            <MetricPanel loading={learningState.loading} failed={learningState.failed}
              hasRows={branches.length > 0} height={branches.length ? chartHeight : 136}
              empty={<>
                暂无支部学习记录
                <Link to="/tasks">查看学习任务 <ArrowRightOutlined /></Link>
              </>}>
              <ReactECharts option={barOption} replaceMerge={['dataZoom']} style={{ height: chartHeight }} />
            </MetricPanel>
          </section>
        )}
        <section className="card-flat">
          <h2><LineChartOutlined />近 30 天活跃学员趋势</h2>
          {hasActivity && <p>按天统计有学习行为的学员人数，同一学员每天只计一次。</p>}
          <MetricPanel loading={learningState.loading} failed={learningState.failed}
            hasRows={hasActivity} height={hasActivity ? chartHeight : 136}
            empty={<>
              近 30 天暂无学习活动
              <Link to="/statistics" state={{ ...link, tab: 'students' }}>查看学员明细 <ArrowRightOutlined /></Link>
            </>}>
            <ReactECharts option={lineOption} style={{ height: chartHeight }} />
          </MetricPanel>
        </section>
      </div>
    </div>
  )
}
