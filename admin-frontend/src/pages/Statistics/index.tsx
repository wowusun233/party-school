import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Button, Result, Select, Skeleton, Tabs } from 'antd'
import { ApartmentOutlined, BarChartOutlined, ExportOutlined, FileDoneOutlined, LockOutlined } from '@ant-design/icons'
import { useAuthStore, type User } from '../../stores/authStore'
import { orgAPI } from '../../services/organization'
import { statisticsAPI, type OverviewStats } from '../../services/statistics'
import { useMetricResource } from '../../hooks/useMetricResource'
import PageHeader from '../../components/PageHeader'
import StatCard, { overviewCardStyles, type StatCardProps } from '../../components/StatCard'
import { MetricFailure } from '../../components/MetricFeedback'
import ResourceOverview from './ResourceOverview'
import StudentLearning from './StudentLearning'
import { duration } from './chartData'
import AiStats from './AiStats'
import EvaluationRanking from './EvaluationRanking'
import { LearningPanel, ExamPanel } from './StatisticsCharts'
import { BranchScopeSelect, useBranchScope } from './BranchScope'
import { KnowledgeSummary } from './KnowledgeSummary'
import { useReportDownload } from './useReportDownload'
import './statistics.css'

type Org = { id: number; name: string }
type OrgPage = { items: Org[]; total_pages: number }

function useOrganizations(enabled: boolean) {
  const [orgs, setOrgs] = useState<Org[]>([])
  const [failed, setFailed] = useState(false)
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    async function load() {
      setFailed(false)
      const rows: Org[] = []
      for (let page = 1; alive; page++) {
        const res: OrgPage | Org[] = await orgAPI.getList({ page, page_size: 200 })
        rows.push(...(Array.isArray(res) ? res : res.items))
        if (Array.isArray(res) || !res.items.length || !(page < res.total_pages)) break
      }
      if (alive) setOrgs(rows)
    }
    void load().catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [enabled, revision])
  return { orgs, failed, retry: () => reload(n => n + 1) }
}

function metricCards(data: OverviewStats | null, exam: boolean): StatCardProps[] {
  const total = data?.learning_record_count
  const completed = data?.completed_record_count
  const members: StatCardProps = {
    ...overviewCardStyles.total_users,
    label: '在用学员', hint: '党员及支部书记', value: data?.total_users ?? '—', suffix: '人',
  }
  const passRate: StatCardProps = {
    ...overviewCardStyles.pass_rate,
    label: '正式考试通过率',
    hint: data && data.pass_rate == null ? '暂无已判定成绩' : '按人、按场去重',
    value: data?.pass_rate?.toFixed(1) ?? '—', suffix: data?.pass_rate == null ? undefined : '%',
  }
  return exam ? [
    members,
    { icon: <FileDoneOutlined />, accent: 'sky', label: '正式考试计分人次',
      value: data?.total_exams ?? '—', hint: '同一人每场计一次' },
    { icon: <BarChartOutlined />, accent: 'gold', label: '正式考试均分', value: data?.avg_score?.toFixed(1) ?? '—',
      suffix: data?.avg_score == null ? undefined : '分', hint: '每场最高分折算百分制' },
    passRate,
  ] : [
    members,
    { ...overviewCardStyles.active_users, label: '近 30 天活跃', value: data?.active_users ?? '—', suffix: '人',
      hint: data?.total_users ? '占在用学员 ' + (100 * data.active_users / data.total_users).toFixed(1) + '%' : '有有效学习时长的学员' },
    { ...overviewCardStyles.completion_rate, label: '学习记录完成率', value: data && total ? data.completion_rate.toFixed(1) : '—',
      suffix: total ? '%' : undefined,
      hint: total && completed != null ? '已完成 ' + completed + ' / ' + total + ' 条' : total === 0 ? '暂无学习记录' : '已完成记录占比' },
    passRate,
  ]
}

function Report({ data, global }: { data: OverviewStats; global: boolean }) {
  const sections = [
    { name: '学习情况', rows: [
      ['已发布学习内容', data.total_contents + ' 项'],
      ['累计学习记录', (data.learning_record_count ?? '—') + ' 条'],
      ['已完成记录', (data.completed_record_count ?? '—') + ' 条'],
      ['人均累计学习时长', data.learning_record_count ? duration(data.avg_study_seconds ?? data.avg_study_hours * 3600) : '—'],
    ] },
    { name: '正式考试', rows: [
      ['计分人次', data.total_exams + ' 人次'],
      ['平均成绩（百分制）', data.avg_score == null ? '—' : data.avg_score.toFixed(1) + ' 分'],
      ['通过率', data.pass_rate == null ? '—' : data.pass_rate.toFixed(1) + '%'],
    ] },
  ]
  return <>
    <div className="statistics-grid">
      {sections.map(section => <section key={section.name} className="card-flat statistics-panel">
        <h2>{section.name}</h2>
        <dl className="statistics-report">
          {section.rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      </section>)}
    </div>
    <p className="statistics-note">人均时长按全部在用学员计算。正式考试按每人每场最高分计入均分，通过率只统计已有通过判定的成绩。</p>
    {global && <ResourceOverview />}
  </>
}

function Workbench({ user }: { user: User }) {
  const isAdmin = user.role === 'super_admin' || user.role === 'admin'
  const [selected, selectOrg] = useState<number>()
  const { state } = useLocation()
  const [tab, setTab] = useState(state?.tab === 'students' ? 'students' : 'learning')
  const [knowledgeOpen, setKnowledgeOpen] = useState(state?.tab === 'diagnostics')
  const branch = useBranchScope()
  const { orgs, failed, retry } = useOrganizations(isAdmin)
  const orgId = isAdmin ? selected : branch.orgId
  const global = isAdmin && orgId == null
  const overview = useMetricResource(statisticsAPI.getOverview, orgId, branch.ready)
  const scope = global ? '全校' : isAdmin
    ? orgs.find(org => org.id === orgId)?.name ?? '所选组织'
    : branch.label
  const preview = document.documentElement.dataset.preview === 'true'
  const { exporting, download } = useReportDownload(orgId, branch.ready)

  function exportReport() {
    const day = new Date(Date.now() + 28800000).toISOString().slice(0, 10)
    void download('统计报表_' + scope + '_' + day + '.xlsx', statisticsAPI.exportReport)
  }

  function inspectOrg(id: number) {
    if (!id || exporting || orgId != null) return
    if (isAdmin) selectOrg(id)
    else if (!branch.select(id)) return
    setTab('students')
  }

  if (!branch.ready) return <div className="statistics-page">
    <PageHeader title="学习与考试统计" actions={<BranchScopeSelect scope={branch} />} />
  </div>

  return <div className="page-enter statistics-page">
    <PageHeader
      eyebrow="Statistics / 数据统计"
      title="学习与考试统计"
      subtitle={<span className="statistics-scope">
        {isAdmin ? <ApartmentOutlined /> : <LockOutlined />}
        {user.role === 'super_admin' ? '超级管理员' : isAdmin ? '管理员' : '支部书记'} · {scope}
        <span>{global ? '可按组织筛选' : orgId == null ? '查看和导出汇总数据' : '仅统计该组织直属学员'}</span>
      </span>}
      actions={<>
        <BranchScopeSelect scope={branch} disabled={exporting} />
        {isAdmin && <Select
          aria-label="选择统计组织" className="statistics-select"
          placeholder="全校 · 全部组织" allowClear showSearch optionFilterProp="label"
          value={selected} onChange={selectOrg} disabled={exporting}
          options={orgs.map(o => ({ value: o.id, label: o.name }))}
        />}
        {preview
          ? <span className="statistics-note">正式后台可导出报表</span>
          : <Button type="primary" icon={<ExportOutlined />} onClick={exportReport} loading={exporting}>
              {isAdmin ? '导出报表' : '导出当前范围报表'}
            </Button>}
      </>}
    />
    {failed && <MetricFailure title="组织列表加载失败" retry={retry} />}
    {overview.failed && <MetricFailure title="统计概览加载失败" retry={overview.retry} />}
    <div className="stat-grid">
      {metricCards(overview.data, tab === 'exam').map(card =>
        overview.loading ? <div className="stat-card" key={card.label}><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>
          : <StatCard key={card.label} {...card} />)}
    </div>
    <Tabs key={orgId ?? 'all'} className="statistics-tabs" activeKey={tab} onChange={setTab} destroyOnHidden items={[
      { key: 'learning', label: '学习概览', children: <>
        <KnowledgeSummary orgId={orgId} isAdmin={isAdmin} open={knowledgeOpen} onChange={setKnowledgeOpen} />
        <LearningPanel orgId={orgId} overview={overview.data} global={global} inspect={inspectOrg} />
      </> },
      { key: 'students', label: '学员明细', children: <StudentLearning orgId={orgId} scope={scope} /> },
      { key: 'exam', label: '考试统计', children: <ExamPanel orgId={orgId} inspect={inspectOrg} /> },
      { key: 'ranking', label: '评价排名', children: <EvaluationRanking orgId={orgId} scope={scope} /> },
      { key: 'ai', label: 'AI 统计', children: <AiStats orgId={orgId} /> },
      { key: 'report', label: '综合报表', children: overview.data
        ? <Report data={overview.data} global={global} /> : overview.loading ? <Skeleton active /> : null },
    ]} />
  </div>
}

export default function Statistics() {
  const user = useAuthStore(s => s.user)
  if (!user || !['admin', 'super_admin', 'branch_secretary'].includes(user.role)) {
    return <Result status="403" title="当前账号无权查看数据统计" />
  }
  if (user.role === 'branch_secretary' && !user.org_id) {
    return <Result status="403" title="尚未绑定组织" subTitle="请联系管理员绑定所属组织后查看统计。" />
  }
  return <Workbench key={[user.id, user.role, user.org_id].join('-')} user={user} />
}
