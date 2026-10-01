import { useEffect, useState, useCallback, useRef } from 'react'
import {
  Card,
  Row,
  Col,
  Select,
  Statistic,
  Skeleton,
  Tabs,
  Table,
  Tag,
  Button,
  message,
  Space,
  theme,
} from 'antd'
import {
  UserOutlined,
  BookOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExportOutlined,
  FormOutlined,
  BarChartOutlined,
} from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { statisticsAPI } from '../../services/statistics'
import { orgAPI } from '../../services/organization'
import { useAuthStore } from '../../stores/authStore'
// 新增五项（2026-09）
import ResourceOverview from './ResourceOverview'
import StudentLearning from './StudentLearning'
import ContentLearning from './ContentLearning'
import AiStats from './AiStats'
import EvaluationRanking from './EvaluationRanking'
import PageHeader from '../../components/PageHeader'
import StatCard from '../../components/StatCard'

// ---- Types ----
interface DashboardOverview {
  total_users?: number
  total_contents?: number
  completion_rate?: number
  avg_study_hours?: number
  active_users?: number
  total_exams?: number
  avg_score?: number
  pass_rate?: number
}

interface OrgOption {
  value: number
  label: string
}

interface LearningStats {
  completion_by_org?: { org_name: string; rate: number }[]
  daily_active?: { date: string; count: number }[]
  duration_by_org?: { org_name: string; hours: number }[]
  top_contents?: { title: string; view_count: number }[]
}

interface ExamStats {
  score_distribution?: { range: string; count: number }[]
  pass_rate_by_org?: { org_name: string; rate: number }[]
  avg_score_trend?: { month: string; score: number }[]
  /** ★ 按「考试」分组（Test）—— 页面的主角。
   *   expected / pass_rate 可能是 null：前者=没指派对象，后者=练习不适用通过率。 */
  test_stats?: {
    test_id: number
    title: string
    test_type: string
    status: string
    paper_title: string
    created_at: string | null
    expected: number | null
    participants: number
    avg_score: number | null
    pass_rate: number | null
  }[]
  /** 按「试卷」分组（ExamPaper）—— 次级视角，一份试卷可能被多场考试复用 */
  paper_stats?: { name: string; avg_score: number; pass_rate: number; participants: number }[]
}

const { useToken } = theme

export default function Statistics() {
  // ---- Auth ----
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin'
  const { token } = useToken()

  // ---- State ----
  const [loading, setLoading] = useState(false)
  const [overview, setOverview] = useState<DashboardOverview>({})
  const [orgs, setOrgs] = useState<OrgOption[]>([])
  const [selectedOrgId, setSelectedOrgId] = useState<number | undefined>(undefined)

  // Tab data
  const [learningStats, setLearningStats] = useState<LearningStats>({})
  const [examStats, setExamStats] = useState<ExamStats>({})
  const [learningLoading, setLearningLoading] = useState(false)
  const [examLoading, setExamLoading] = useState(false)
  const [activeTab, setActiveTab] = useState('learning')

  // ---- Fetch data ----
  const fetchOrgs = useCallback(async () => {
    try {
      // 后端 PaginationParams 上限 le=200，超过会 422（原为 9999）
      const res = await orgAPI.getList({ pageSize: 200 })
      const list = res?.items || res || []
      setOrgs(list.map((o: any) => ({ value: o.id, label: o.name })))
    } catch {
      // ignore
    }
  }, [])

  const fetchOverview = useCallback(async () => {
    try {
      const params: any = {}
      if (selectedOrgId) params.org_id = selectedOrgId
      const res = await statisticsAPI.getDashboard(params)
      setOverview(res)
    } catch {
      // ignore
    }
  }, [selectedOrgId])

  const fetchLearningStats = useCallback(async () => {
    setLearningLoading(true)
    try {
      const params: any = {}
      if (selectedOrgId) params.org_id = selectedOrgId
      const res = await statisticsAPI.getLearningStats(params)
      setLearningStats(res)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '获取学习统计失败')
    } finally {
      setLearningLoading(false)
    }
  }, [selectedOrgId])

  const fetchExamStats = useCallback(async () => {
    setExamLoading(true)
    try {
      const params: any = {}
      if (selectedOrgId) params.org_id = selectedOrgId
      const res = await statisticsAPI.getExamStats(params)
      setExamStats(res)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '获取考试统计失败')
    } finally {
      setExamLoading(false)
    }
  }, [selectedOrgId])

  useEffect(() => {
    fetchOrgs()
  }, [fetchOrgs])

  // Auto-refresh every 30s
  const [refreshKey, setRefreshKey] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setRefreshKey(k => k + 1), 30000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    setLoading(true)
    fetchOverview().finally(() => setLoading(false))
  }, [fetchOverview, refreshKey])

  useEffect(() => {
    if (activeTab === 'learning') {
      fetchLearningStats()
    } else if (activeTab === 'exam') {
      fetchExamStats()
    }
  }, [activeTab, fetchLearningStats, fetchExamStats, refreshKey])

  // Org change triggers refetch via the effect above, since
  // fetchLearningStats / fetchExamStats are useCallback with [selectedOrgId] deps.

  // ---- Export ----
  const handleExport = async () => {
    try {
      const token = useAuthStore.getState().accessToken || ''
      const params = new URLSearchParams()
      if (selectedOrgId) params.append('org_id', String(selectedOrgId))
      const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1'
      const url = `${apiBase}/statistics/export?${params.toString()}`

      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ detail: '导出失败' }))
        message.error(err.detail || '导出失败')
        return
      }

      const blob = await response.blob()
      const downloadUrl = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.setAttribute('download', `统计报表_${new Date().toISOString().slice(0, 10)}.xlsx`)
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(downloadUrl)
      message.success('导出成功')
    } catch (e: any) {
      message.error('导出失败')
    }
  }

  // ---- Chart options builders ----
  const buildCompletionBarOption = () => {
    const list = learningStats.completion_by_org || []
    return {
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: list.map((d) => d.org_name),
        axisLabel: { rotate: 30 },
      },
      yAxis: {
        type: 'value',
        max: 100,
        axisLabel: { formatter: '{value}%' },
      },
      series: [
        {
          name: '完成率',
          type: 'bar',
          data: list.map((d) => d.rate),
          itemStyle: { color: token.colorPrimary },
          label: { show: true, position: 'top', formatter: '{c}%' },
        },
      ],
      grid: { left: 60, right: 20, top: 40, bottom: 70 },
    }
  }

  const buildDailyActiveOption = () => {
    const list = learningStats.daily_active || []
    return {
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: list.map((d) => d.date),
        axisLabel: { rotate: 45 },
      },
      yAxis: { type: 'value', name: '活跃人数' },
      series: [
        {
          name: '活跃学员',
          type: 'line',
          data: list.map((d) => d.count),
          smooth: true,
          areaStyle: { opacity: 0.15, color: token.colorSuccess },
          itemStyle: { color: token.colorSuccess },
          lineStyle: { color: token.colorSuccess },
        },
      ],
      grid: { left: 60, right: 20, top: 40, bottom: 70 },
    }
  }

  const buildStudyDurationOption = () => {
    const list = learningStats.duration_by_org || []
    return {
      tooltip: { trigger: 'item', formatter: '{b}: {c} 小时 ({d}%)' },
      series: [
        {
          name: '学习时长',
          type: 'pie',
          radius: ['40%', '70%'],
          data: list.map((d) => ({ name: d.org_name, value: d.hours })),
          label: { formatter: '{b}: {d}%' },
          emphasis: {
            itemStyle: { shadowBlur: 10, shadowOffsetX: 0, shadowColor: 'rgba(0, 0, 0, 0.5)' },
          },
        },
      ],
    }
  }

  const buildContentRankingOption = () => {
    const list = learningStats.top_contents || []
    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: { type: 'value', name: '浏览量' },
      yAxis: {
        type: 'category',
        data: list.map((d) => d.title).reverse(),
        axisLabel: {
          width: 180,
          overflow: 'truncate',
        },
      },
      series: [
        {
          name: '浏览量',
          type: 'bar',
          data: list.map((d) => d.view_count).reverse(),
          itemStyle: { color: token.colorWarning },
          label: { show: true, position: 'right' },
        },
      ],
      grid: { left: 10, right: 60, top: 20, bottom: 20 },
    }
  }

  const buildScoreDistOption = () => {
    const list = examStats.score_distribution || []
    const colors = [token.colorError, token.colorWarning, token.colorPrimary, token.colorSuccess, token.purple]
    return {
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: list.map((d) => d.range),
      },
      yAxis: { type: 'value', name: '人数' },
      series: [
        {
          name: '人数',
          type: 'bar',
          data: list.map((d) => d.count),
          itemStyle: {
            color: (params: any) => colors[params.dataIndex % colors.length],
          },
          label: { show: true, position: 'top' },
        },
      ],
      grid: { left: 50, right: 20, top: 30, bottom: 50 },
    }
  }

  const buildPassRateBarOption = () => {
    const list = examStats.pass_rate_by_org || []
    return {
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: list.map((d) => d.org_name),
        axisLabel: { rotate: 30 },
      },
      yAxis: {
        type: 'value',
        max: 100,
        axisLabel: { formatter: '{value}%' },
      },
      series: [
        {
          name: '通过率',
          type: 'bar',
          data: list.map((d) => d.rate),
          itemStyle: { color: token.colorSuccess },
          label: { show: true, position: 'top', formatter: '{c}%' },
        },
      ],
      grid: { left: 60, right: 20, top: 40, bottom: 70 },
    }
  }

  const buildScoreTrendOption = () => {
    const list = examStats.avg_score_trend || []
    return {
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: list.map((d) => d.month),
      },
      yAxis: {
        type: 'value',
        name: '平均分',
        min: 0,
        max: 100,
      },
      series: [
        {
          name: '平均分',
          type: 'line',
          data: list.map((d) => d.score),
          smooth: true,
          markLine: {
            data: [{ type: 'average', name: '平均值' }],
            silent: true,
            lineStyle: { color: token.colorWarning },
          },
          itemStyle: { color: token.purple },
          lineStyle: { color: token.purple },
          areaStyle: { opacity: 0.1, color: token.purple },
        },
      ],
      grid: { left: 60, right: 20, top: 40, bottom: 50 },
    }
  }

  // ---- Paper stats table columns ----
  /**
   * 「考试列表」的列 —— 按**考试**（不是试卷）统计。
   *
   *  后端 `test_stats` 的口径：
   *    · expected / pass_rate 可能是 **null** ——
   *      expected=null 表示这场考试没有指派对象；pass_rate=null 表示**练习不适用通过率**。
   *      两种情况都显示「—」，不要渲染成 0（0 和"不适用"是两回事）。
   */
  const testColumns = [
    {
      title: '考试名称',
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
      render: (v: string) => v || '（未命名）',
    },
    {
      title: '类型',
      dataIndex: 'test_type',
      key: 'test_type',
      width: 100,
      render: (v: string) =>
        v === 'practice' ? <Tag color="orange">自主练习</Tag> : <Tag color="blue">正式考试</Tag>,
    },
    {
      title: '使用试卷',
      dataIndex: 'paper_title',
      key: 'paper_title',
      width: 180,
      ellipsis: true,
      render: (v: string) => v || '—',
    },
    {
      title: '发布时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 150,
      render: (v: string | null) =>
        v ? <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.slice(0, 16).replace('T', ' ')}</span> : '—',
    },
    {
      title: '应考',
      dataIndex: 'expected',
      key: 'expected',
      width: 80,
      align: 'right' as const,
      render: (v: number | null) =>
        v == null ? <span style={{ color: '#9aa3ae' }}>—</span> : <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    {
      title: '实考',
      dataIndex: 'participants',
      key: 'participants',
      width: 80,
      align: 'right' as const,
      render: (v: number) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>,
    },
    {
      title: '平均分',
      dataIndex: 'avg_score',
      key: 'avg_score',
      width: 90,
      align: 'right' as const,
      render: (v: number | null) =>
        v == null ? <span style={{ color: '#9aa3ae' }}>—</span> : <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toFixed(1)}</span>,
    },
    {
      title: '通过率',
      dataIndex: 'pass_rate',
      key: 'pass_rate',
      width: 100,
      align: 'right' as const,
      // null → 「不适用」；练习只记分数，没有通过的概念
      render: (v: number | null) =>
        v == null ? (
          <span style={{ color: '#9aa3ae' }}>不适用</span>
        ) : (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v.toFixed(1)}%</span>
        ),
    },
  ]

  const paperColumns = [
    { title: '试卷名称', dataIndex: 'name', key: 'name', ellipsis: true },
    {
      title: '平均分',
      dataIndex: 'avg_score',
      key: 'avg_score',
      width: 100,
      align: 'right' as const,
      render: (v: number) => v?.toFixed(1) ?? '-',
    },
    {
      title: '通过率',
      dataIndex: 'pass_rate',
      key: 'pass_rate',
      width: 100,
      align: 'right' as const,
      render: (v: number) => (v != null ? `${v.toFixed(1)}%` : '-'),
    },
    {
      title: '参与人数',
      dataIndex: 'participants',
      key: 'participants',
      width: 100,
      align: 'right' as const,
    },
  ]

  // ---- Tab items ----
  const tabItems = [
    {
      key: 'learning',
      label: '学习统计',
      children: (
        <Row gutter={[16, 16]}>
          {isAdmin && (
          <Col xs={24} lg={12}>
            <Card title="完成率对比">
              {learningLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildCompletionBarOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
          )}
          <Col xs={24} lg={12}>
            <Card title="活跃学员趋势（近30天）">
              {learningLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildDailyActiveOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
          {isAdmin && (
          <Col xs={24} lg={12}>
            <Card title="学习时长分布">
              {learningLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildStudyDurationOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
          )}
          <Col xs={24} lg={12}>
            <Card title="内容热度排名（Top 10）">
              {learningLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildContentRankingOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
        </Row>
      ),
    },
    // ── 学员明细（新增）：学员学习情况 + 资源学习情况 ────────────────────────
    // 不新开 Tab 而是接在「学习统计」后面：它们和上面的"完成率/学习时长"同源，
    // 分到两个 Tab 会让用户在两处找同一件事。
    {
      key: 'students',
      label: '学员明细',
      children: (
        <>
          <StudentLearning orgId={selectedOrgId} />
          <ContentLearning orgId={selectedOrgId} />
        </>
      ),
    },
    // ── AI 统计（新增）：与学习/考试不同域，单独一 Tab ─────────────────────
    {
      key: 'ai',
      label: 'AI 统计',
      children: <AiStats orgId={selectedOrgId} />,
    },
    // ── 评价排名（新增）：赛题【用户期望】管理端清单里的那一项 ───────────────
    {
      key: 'ranking',
      label: '评价排名',
      children: <EvaluationRanking orgId={selectedOrgId} />,
    },
    {
      key: 'exam',
      label: '考试统计',
      children: (
        <Row gutter={[16, 16]}>
          {/* ★ 考试列表 —— 页面叫「考试统计」，主角就该是**考试**。
              原来这一页只有「试卷统计」（按 ExamPaper 分组），而试卷≠考试：
              同一份试卷会被多场考试复用，按试卷分组会把几场考试的成绩混在一起。
              后端新增 test_stats（按 Test 分组）后，这里放第一屏。 */}
          <Col xs={24}>
            <Card title="考试列表">
              {examLoading ? (
                <Skeleton active paragraph={{ rows: 6 }} />
              ) : (
                <Table
                  rowKey="test_id"
                  size="small"
                  pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
                  dataSource={examStats.test_stats || []}
                  columns={testColumns}
                />
              )}
            </Card>
          </Col>

          {/* 成绩分布铺满一行 —— 它是柱状图，宽一点更好读；
              同时也把下面两个 12 栅格的兄弟配平（各支部通过率 + 试卷统计）。 */}
          <Col xs={24} lg={24}>
            <Card title="成绩分布">
              {examLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildScoreDistOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
          {isAdmin && (
          <Col xs={24} lg={12}>
            <Card title="各支部通过率">
              {examLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <ReactECharts
                  option={buildPassRateBarOption()}
                  style={{ height: 350 }}
                  notMerge
                />
              )}
            </Card>
          </Col>
          )}
          {/* 试卷统计：**半宽**，与「各支部通过率」并排。
               曾经为了修"只有半块"把它改成 lg={24} 铺满 —— 那是改反了：
                表格只有 3 个数字列，拉满整行后三列被扯到两头、中间一大片空白，更难看。
                正确的做法是**让它和兄弟并排**（这里配「各支部通过率」），
                支部书记看不到兄弟时它自然会占半行 —— 那是可接受的，
                因为报表型的表格本来就不该铺满宽屏。 */}
          <Col xs={24} lg={12}>
            <Card title="试卷统计">
              {examLoading ? (
                <Skeleton active paragraph={{ rows: 8 }} />
              ) : (
                <Table
                  rowKey="name"
                  columns={paperColumns}
                  dataSource={examStats.paper_stats || []}
                  pagination={false}
                  size="small"
                  scroll={{ y: 280 }}
                />
              )}
            </Card>
          </Col>
        </Row>
      ),
    },
    {
      key: 'report',
      label: '综合报表',
      children: (
        <div>
          <Row gutter={[16, 16]}>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-blue">
                <Statistic
                  title="学员总数"
                  value={overview.total_users ?? 0}
                  prefix={<UserOutlined style={{ color: token.colorPrimary }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-green">
                <Statistic
                  title="学习内容数"
                  value={overview.total_contents ?? 0}
                  prefix={<BookOutlined style={{ color: token.colorSuccess }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-gold">
                <Statistic
                  title="完成率"
                  value={overview.completion_rate ?? 0}
                  suffix="%"
                  precision={1}
                  prefix={<CheckCircleOutlined style={{ color: token.colorWarning }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-cyan">
                <Statistic
                  title="平均学习时长"
                  value={overview.avg_study_hours ?? 0}
                  suffix="小时"
                  precision={1}
                  prefix={<ClockCircleOutlined style={{ color: token.cyan }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-purple">
                <Statistic
                  title="活跃用户"
                  value={overview.active_users ?? 0}
                  prefix={<UserOutlined style={{ color: token.colorPrimary }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-orange">
                <Statistic
                  title="考试次数"
                  value={overview.total_exams ?? 0}
                  prefix={<FormOutlined style={{ color: token.orange }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-cyan">
                <Statistic
                  title="平均成绩"
                  value={overview.avg_score ?? 0}
                  suffix="分"
                  precision={1}
                  prefix={<BarChartOutlined style={{ color: token.cyan }} />}
                />
              </Card>
            </Col>
            <Col xs={24} sm={12} md={6}>
              <Card className="stat-card-green">
                <Statistic
                  title="通过率"
                  value={overview.pass_rate ?? 0}
                  suffix="%"
                  precision={1}
                  prefix={<CheckCircleOutlined style={{ color: token.colorSuccess }} />}
                />
              </Card>
            </Col>
          </Row>
        </div>
      ),
    },
  ]

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Statistics / 数据统计"
        title="数据总览"
        subtitle="按组织查看学习进度、活跃趋势与考试结果，支持导出报表。"
        actions={
          <Button icon={<ExportOutlined />} onClick={handleExport}>
            导出报表
          </Button>
        }
      />

      {/* Org filter — only visible to super_admin / admin */}
      {isAdmin && (
        <div className="filter-bar">
          <Select
            placeholder="全部组织"
            allowClear
            style={{ width: 220 }}
            value={selectedOrgId}
            onChange={(v) => setSelectedOrgId(v)}
            options={orgs}
          />
          <div className="filter-spacer" />
          <span className="filter-count">
            当前口径：<b>{selectedOrgId ? '单个组织' : '全校'}</b>
          </span>
        </div>
      )}

      {/* Top stat cards */}
      <div className="stat-grid">
        {loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div className="stat-card" key={i}>
                <Skeleton active paragraph={{ rows: 2 }} title={false} />
              </div>
            ))
          : [
              {
                key: 'users',
                label: '学员总数',
                hint: '在册党员人数',
                value: overview.total_users ?? 0,
                accent: 'blue' as const,
              },
              {
                key: 'contents',
                label: '学习内容',
                hint: '已发布内容数',
                value: overview.total_contents ?? 0,
                accent: 'sky' as const,
              },
              {
                key: 'rate',
                label: '完成率',
                hint: '学习任务完成比例',
                value: (overview.completion_rate ?? 0).toFixed(1),
                suffix: '%',
                accent: 'green' as const,
              },
              {
                key: 'hours',
                label: '平均学习时长',
                hint: '人均累计时长',
                value: (overview.avg_study_hours ?? 0).toFixed(1),
                suffix: '小时',
                accent: 'gold' as const,
              },
            ].map((c) => (
              <StatCard
                key={c.key}
                label={c.label}
                hint={c.hint}
                value={c.value}
                suffix={c.suffix}
                accent={c.accent}
              />
            ))}
      </div>

      {/* 资源与题库概览 —— 新增（全是 count，属于"总览"性质，放在指标卡下面） */}
      <ResourceOverview orgId={selectedOrgId} />

      {/* Tabs */}
      <Tabs
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k)}
        items={tabItems}
        destroyOnHidden
        style={{ marginTop: 20 }}
      />
    </div>
  )
}
