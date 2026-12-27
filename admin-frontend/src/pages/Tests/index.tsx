import { BranchScopeSelect, useBranchScope, type BranchScope } from '../Statistics/BranchScope'
import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  DatePicker,
  Radio,
  Popconfirm,
  Space,
  App,
  Card,
  Statistic,
  Row,
  Col,
  TreeSelect,
  Tag,
  theme,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  PlayCircleOutlined,
  StopOutlined,
  BarChartOutlined,
  ExportOutlined,
} from '@ant-design/icons'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
dayjs.extend(utc)
dayjs.extend(timezone)
import ReactECharts from '../../components/ReactECharts'
import { testAPI } from '../../services/test'
import { useOpenCreate } from '../../hooks/useOpenCreate'
import { useScheduleList, useScheduleOptions } from '../../hooks/useScheduleList'
import { MetricFailure } from '../../components/MetricFeedback'
import SchedulePeriod from '../../components/SchedulePeriod'
import ManagementFilters, { type ManagementFilterValues } from '../../components/ManagementFilters'
import { paperAPI, paperGroupAPI } from '../../services/paper'
import { orgAPI } from '../../services/organization'
import { userAPI } from '../../services/user'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import { examMaximum, paperOptions, parallelLabel, scoreDistribution } from './examData'

const { RangePicker } = DatePicker
const { TextArea } = Input

interface TestItem {
  id: number
  title: string
  paper_id: number | null
  paper_title: string | null
  paper_group_id: number | null
  paper_group_title: string | null
  paper_group_count: number
  paper_ids: number[]
  parallel_count: number
  test_type: 'practice' | 'formal_exam'
  start_time: string
  end_time: string
  max_attempts: number
  shuffle_questions: boolean
  shuffle_options: boolean
  status: string
  assignment_count: number
  assignments?: Assignment[]
  read_only?: boolean
  created_at: string
}

interface PaperOption {
  id: number
  title: string
  total_score: number
  status: string
}

function ExamPaperName({ exam }: { exam: TestItem }) {
  const label = parallelLabel(exam)
  return label
    ? <>{exam.paper_group_title} <Tag color="gold">{label}</Tag></>
    : <>{exam.paper_title || '—'}</>
}

interface OrgNode {
  id: number
  name: string
  children?: OrgNode[]
}

interface OrgOption {
  title: string
  value: number
  children?: OrgOption[]
}

function orgOptions(nodes: OrgNode[]): OrgOption[] {
  return nodes.map(node => ({
    title: node.name, value: node.id,
    children: node.children?.length ? orgOptions(node.children) : undefined,
  }))
}

// 独立勾选时 TreeSelect 使用带标签的值，表单和接口仍只保存数字 ID。
const orgField = {
  getValueProps: (ids: number[] = []) => ({ value: ids.map(value => ({ value })) }),
  getValueFromEvent: (items: { value: number }[]) => items.map(item => item.value),
  extra: '每个组织只分配给直属人员。要同时发给下级，请分别勾选。',
}

type Assignment = { assignee_type: 'org' | 'user'; assignee_id: number }

function assignedIds(assignments: Assignment[], type: string) {
  return assignments.filter(a => a.assignee_type === type).map(a => a.assignee_id)
}

interface UserOption {
  id: number
  real_name: string
  username: string
  org_name: string
}

interface TestResult {
  id: number
  user_id: number
  user_name: string
  org_name: string
  attempt_number: number
  score: number
  max_score: number | null
  is_passed: boolean
  submit_time: string
}

const TEST_TYPE_OPTIONS = [
  { label: '正式考试', value: 'formal_exam' },
]

const TEST_TYPE_LABEL: Record<string, string> = {
  practice: '练习',
  formal: '正式考试',
  formal_exam: '正式考试',
}

const { useToken } = theme

async function loadPapers(signal: AbortSignal) {
  const rows = await paperOptions<PaperOption>(paperAPI.getList, signal, 'published')
  return rows.filter(p => p.status === 'published')
}

async function loadPaperGroups(signal: AbortSignal) {
  const rows = await paperOptions<{ id: number; title: string; paper_count: number }>(paperGroupAPI.getList, signal)
  return rows.filter(group => group.paper_count > 0)
}

async function loadOrgTree(signal: AbortSignal) {
  return orgOptions(await orgAPI.getTree(signal))
}

async function loadUsers(signal: AbortSignal): Promise<UserOption[]> {
  const page = await userAPI.getList({ page: 1, page_size: 200 }, signal)
  return page.items ?? page
}

export default function Tests() {
  const scope = useBranchScope()
  const [filters, setFilters] = useState<ManagementFilterValues>({})
  if (!scope.ready) return <BranchScopeSelect scope={scope} />
  // 切换组织时清空列表和详情，旧请求只会回到已卸载的组件。
  return <TestsView key={scope.viewKey} scope={scope} filters={filters} setFilters={setFilters} />
}

function TestsView({ scope, filters, setFilters }: {
  scope: BranchScope
  filters: ManagementFilterValues
  setFilters: (next: ManagementFilterValues) => void
}) {
  const { message } = App.useApp()
  const { token } = useToken()
  const [pagination, setPagination] = useState({ page: 1, page_size: 10 })

  // Create modal
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [createLoading, setCreateLoading] = useState(false)
  const [createForm] = Form.useForm()

  // Edit modal
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [editingRecord, setEditingRecord] = useState<TestItem | null>(null)
  const [editLoading, setEditLoading] = useState(false)
  const [editForm] = Form.useForm()
  const editRequest = useRef(0)
  useEffect(() => () => { editRequest.current++ }, [])

  // Results modal
  const [resultsModalOpen, setResultsModalOpen] = useState(false)
  const [resultsTestId, setResultsTestId] = useState<number | null>(null)
  const [results, setResults] = useState<TestResult[]>([])
  const [resultsLoading, setResultsLoading] = useState(false)
  const resultRequest = useRef(0)
  useEffect(() => () => { resultRequest.current++ }, [])
  const [exporting, setExporting] = useState(false)
  const [scoreMaximum, setScoreMaximum] = useState(100)

  // 表单选项与页码无关，首次使用时读取。账号或组织范围变化会重新挂载 TestsView。
  const [paperMode, setPaperMode] = useState<'single' | 'parallel'>('single')
  const [assigneeType, setAssigneeType] = useState<string>('org')
  const [editAssigneeType, setEditAssigneeType] = useState<string>('org')
  const targetType = createModalOpen ? assigneeType : editModalOpen ? editAssigneeType : null
  const papers = useScheduleOptions(loadPapers, createModalOpen && paperMode === 'single')
  const paperGroups = useScheduleOptions(loadPaperGroups, createModalOpen && paperMode === 'parallel')
  const orgTree = useScheduleOptions(loadOrgTree, targetType === 'org')
  const users = useScheduleOptions(loadUsers, targetType === 'user')
  const orgPicker = <TreeSelect
    treeData={orgTree.items} loading={orgTree.loading} treeCheckable treeCheckStrictly showCheckedStrategy={TreeSelect.SHOW_ALL}
    showSearch treeNodeFilterProp="title" placeholder="选择组织（可多选）" style={{ width: '100%' }}
    notFoundContent={orgTree.failed ? '组织加载失败，请重新打开表单' : undefined}
  />

  const loadExams = useCallback((signal: AbortSignal) =>
    testAPI.getList({ ...pagination, ...filters, org_id: scope.orgId }, signal), [pagination, filters, scope.orgId])
  const { data, total, loading, error, reload: loadData } = useScheduleList<TestItem>(
    loadExams, '加载考试列表失败', { pagination, setPagination },
  )
  const filtered = Object.values(filters).some(Boolean) || scope.orgId != null

  // ==================== Handlers ====================

  const handleFiltersChange = useCallback((next: ManagementFilterValues) => {
    setFilters(next)
    setPagination(prev => ({ ...prev, page: 1 }))
  }, [setFilters])

  const handleTableChange = ({ current = 1, pageSize = pagination.page_size }: TablePaginationConfig) => {
    setPagination({ page: pageSize === pagination.page_size ? current : 1, page_size: pageSize })
  }

  // ===== Create =====

  const handleOpenCreate = () => {
    setAssigneeType('org')
    setPaperMode('single')
    setCreateModalOpen(true)
  }

  useOpenCreate(handleOpenCreate)

  const handleCreateSubmit = async () => {
    try {
      const values = await createForm.validateFields()
      setCreateLoading(true)

      const payload: any = {
        title: values.title,
        // 试卷来源二选一:单卷 paper_id,或平行卷组 paper_group_id(开考随机分发)
        ...(values.paper_mode === 'parallel'
          ? { paper_group_id: values.paper_group_id }
          : { paper_id: values.paper_id }),
        test_type: values.test_type,
        start_time: values.time_range
          ? values.time_range[0].format('YYYY-MM-DD HH:mm:ss')
          : undefined,
        end_time: values.time_range
          ? values.time_range[1].format('YYYY-MM-DD HH:mm:ss')
          : undefined,
        max_attempts: values.max_attempts || 1,
        assignee_type: values.assignee_type,
        assignee_ids: values.assignee_ids || [],
      }

      await testAPI.create(payload)
      message.success('考试创建成功')
      setCreateModalOpen(false)
      createForm.resetFields()
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return
      message.error('创建失败: ' + (err?.message || '未知错误'))
    } finally {
      setCreateLoading(false)
    }
  }

  // ===== Edit =====

  const [existingAssignments, setExistingAssignments] = useState<Assignment[]>([])

  const handleOpenEdit = async (record: TestItem) => {
    const requestId = ++editRequest.current
    setEditingRecord(record)
    editForm.setFieldsValue({
      title: record.title,
      test_type: record.test_type,
      time_range: [
        record.start_time ? dayjs(record.start_time) : null,
        record.end_time ? dayjs(record.end_time) : null,
      ],
      max_attempts: record.max_attempts,
      // 乱序不再由考试控制（已移到试卷上），此处不再回填
    })

    // 同一场考试可以分配给组织和个人，两类编号不可混用。
    try {
      const detail = await testAPI.getById(record.id)
      if (requestId !== editRequest.current) return
      const assignments: Assignment[] = detail?.assignments || []
      const type = assignments[0]?.assignee_type || 'org'
      setExistingAssignments(assignments)
      setEditAssigneeType(type)
      editForm.setFieldsValue({ assignee_type: type, assignee_ids: assignedIds(assignments, type) })
    } catch {
      if (requestId === editRequest.current) message.error('无法读取原分配名单，请刷新后重试。')
      return
    }
    setEditModalOpen(true)
  }

  const handleEditSubmit = async () => {
    if (!editingRecord) return
    try {
      const values = await editForm.validateFields()
      setEditLoading(true)

      const payload: any = {
        title: values.title,
        start_time: values.time_range
          ? values.time_range[0].format('YYYY-MM-DD HH:mm:ss')
          : undefined,
        end_time: values.time_range
          ? values.time_range[1].format('YYYY-MM-DD HH:mm:ss')
          : undefined,
        max_attempts: values.max_attempts,
      }

      await testAPI.update(editingRecord.id, payload)

      const existing = new Set(assignedIds(existingAssignments, editAssigneeType))
      const added = (values.assignee_ids ?? []).filter((id: number) => !existing.has(id))
      if (added.length > 0) {
        await testAPI.addAssignments(editingRecord.id, {
          assignee_type: editAssigneeType,
          assignee_ids: added,
        })
      }

      message.success('更新成功')
      setEditModalOpen(false)
      editForm.resetFields()
      setEditingRecord(null)
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return
      message.error('更新失败: ' + (err?.message || '未知错误'))
    } finally {
      setEditLoading(false)
    }
  }

  // ===== Delete =====

  const handleDelete = async (id: number, draftOnly = false) => {
    try {
      await testAPI.delete(id, draftOnly)
      message.success('删除成功')
      loadData()
    } catch (err: any) {
      message.error('删除失败: ' + (err?.message || '未知错误'))
    }
  }

  // ===== Status =====

  const handleStart = async (id: number) => {
    try {
      await testAPI.updateStatus(id, 'published')
      message.success('已发布')
      loadData()
    } catch (err: any) {
      message.error('操作失败: ' + (err?.message || '未知错误'))
    }
  }

  const handleEnd = async (id: number) => {
    try {
      await testAPI.end(id)
      message.success('已结束')
      loadData()
    } catch (err: any) {
      message.error('操作失败: ' + (err?.message || '未知错误'))
    }
  }

  // ===== View Results =====

  function closeResults() {
    resultRequest.current++
    setExporting(false)
    setResultsModalOpen(false)
    setResults([])
    setResultsTestId(null)
  }

  const handleViewResults = async (record: TestItem) => {
    const id = ++resultRequest.current
    setResults([])
    setResultsTestId(record.id)
    setResultsModalOpen(true)
    setResultsLoading(true)
    try {
      const rows: TestResult[] = []
      // 成绩图表和最佳成绩去重需要全部页，服务端已先按所选组织过滤。
      for (let page = 1;; page++) {
        const batch = await testAPI.getResults(record.id, { page, page_size: 100, org_id: scope.orgId })
        if (id !== resultRequest.current) return
        const current = Array.isArray(batch) ? batch : batch.items
        rows.push(...current)
        if (!current.length || !batch.total || rows.length >= batch.total) break
      }
      const maximum = await examMaximum(rows, record.paper_id, paperAPI.getById)
      if (id !== resultRequest.current) return
      setScoreMaximum(maximum)
      setResults(rows)
    } catch (err: any) {
      if (id === resultRequest.current) message.error(err?.message || '加载考试结果失败')
    } finally {
      if (id === resultRequest.current) setResultsLoading(false)
    }
  }

  const handleExport = async () => {
    if (!resultsTestId || exporting) return
    const id = resultRequest.current
    setExporting(true)
    try {
      const blob = await testAPI.exportResults(resultsTestId, scope.orgId)
      if (id !== resultRequest.current) return
      if (!(blob instanceof Blob) || !blob.size || blob.type.includes('text/html')) throw new Error()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `考试成绩_${resultsTestId}_${(scope.label || '全校').split('/').join('-')}.xlsx`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch {
      if (id === resultRequest.current) message.error('导出失败，请核对可查看的组织或稍后重试。')
    } finally {
      if (id === resultRequest.current) setExporting(false)
    }
  }

  // ==================== Columns ====================

  const columns: ColumnsType<TestItem> = [
    {
      title: '考试与试卷',
      key: 'title',
      width: '30%',
      render: (_, exam) => <>
        <div className="schedule-name">
          <strong>{exam.title}</strong>
          {exam.status === 'published' ? <StatusPill tone="green">已发布</StatusPill>
            : exam.status === 'ended' ? <StatusPill tone="gray">已结束</StatusPill>
            : <StatusPill tone="gold">草稿</StatusPill>}
        </div>
        <div className="schedule-detail">试卷 <ExamPaperName exam={exam} /></div>
      </>,
    },
    {
      title: '考试时间',
      key: 'period',
      width: '24%',
      render: (_, exam) => <SchedulePeriod start={exam.start_time} end={exam.end_time} withTime />,
    },
    {
      title: '考试安排',
      key: 'arrangement',
      width: '22%',
      render: (_, exam) => <div className="schedule-facts">
        <StatusPill tone={exam.test_type === 'practice' ? 'blue' : 'gold'} noDot>
          {TEST_TYPE_LABEL[exam.test_type] || exam.test_type}
        </StatusPill>
        <span>ID {exam.id}</span>
        <span>最大次数 {exam.max_attempts}</span>
        <span>分配人数 {exam.assignment_count ?? '—'}</span>
      </div>,
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, record) => (
        <div className="schedule-actions">
          <Button
            type="link"
            size="small"
            icon={<BarChartOutlined />}
            onClick={() => handleViewResults(record)}
          >
            查看结果
          </Button>
          {record.read_only && <Tag title="这场考试还涉及当前范围外的分配或历史答卷。可返回汇总查看，或联系管理员处理。">只读</Tag>}
          {!record.read_only && record.test_type === 'practice' && !!record.paper_id && !!record.assignments?.length && (
            <>
              {record.status === 'published' && (
                <Popconfirm title="确定结束该专项练习？" onConfirm={() => handleEnd(record.id)}
                  okText="结束" cancelText="取消">
                  <Button type="link" size="small" icon={<StopOutlined />} danger>结束练习</Button>
                </Popconfirm>
              )}
              {record.status === 'draft' && (
                <Popconfirm title="确定删除该练习草稿？" description="删除后不可恢复"
                  onConfirm={() => handleDelete(record.id, true)} okText="删除" cancelText="取消">
                  <Button type="link" size="small" danger icon={<DeleteOutlined />}>删除草稿</Button>
                </Popconfirm>
              )}
            </>
          )}
          {!record.read_only && record.test_type !== 'practice' && (
            <>
              <Button
                type="link"
                size="small"
                icon={<EditOutlined />}
                onClick={() => handleOpenEdit(record)}
              >
                编辑
              </Button>
              {record.status === 'draft' && (
                <Popconfirm
                  title="确定发布该考试?"
                  onConfirm={() => handleStart(record.id)}
                  okText="确定"
                  cancelText="取消"
                >
                  <Button type="link" size="small" icon={<PlayCircleOutlined />}>发布</Button>
                </Popconfirm>
              )}
              {record.status === 'published' && (
                <Popconfirm
                  title="确定结束该考试?"
                  onConfirm={() => handleEnd(record.id)}
                  okText="确定"
                  cancelText="取消"
                >
                  <Button type="link" size="small" icon={<StopOutlined />} danger>结束</Button>
                </Popconfirm>
              )}
              {record.status === 'ended' && (
                <Popconfirm
                  title="确定重新发布该考试?"
                  onConfirm={() => handleStart(record.id)}
                  okText="确定"
                  cancelText="取消"
                >
                  <Button type="link" size="small" icon={<PlayCircleOutlined />}>重新发布</Button>
                </Popconfirm>
              )}
              <Popconfirm
                title="确定删除该考试?"
                description="删除后不可恢复"
                onConfirm={() => handleDelete(record.id)}
                okText="确定"
                cancelText="取消"
              >
                <Button type="link" size="small" danger icon={<DeleteOutlined />}>删除</Button>
              </Popconfirm>
            </>
          )}
        </div>
      ),
    },
  ]

  // ==================== Results columns ====================

  const resultsColumns: ColumnsType<TestResult> = [
    {
      title: '学员姓名',
      dataIndex: 'user_name',
      key: 'user_name',
    },
    {
      title: '所属组织',
      dataIndex: 'org_name',
      key: 'org_name',
    },
    {
      title: '次数',
      dataIndex: 'attempt_number',
      key: 'attempt_number',
      width: 60,
      render: (v: number) => `第${v}次`,
    },
    {
      title: '得分',
      dataIndex: 'score',
      key: 'score',
      sorter: (a, b) => a.score - b.score,
    },
    {
      title: '总分',
      dataIndex: 'max_score',
      key: 'max_score',
    },
    {
      title: '是否通过',
      dataIndex: 'is_passed',
      key: 'is_passed',
      render: (v: boolean | null) => v == null ? '待判定' :
        v ? <StatusPill tone="green">通过</StatusPill> : <StatusPill tone="red">未通过</StatusPill>,
    },
    {
      title: '提交时间',
      dataIndex: 'submit_time',
      key: 'submit_time',
      render: (v: string) => v ? dayjs.utc(v).local().format('YYYY-MM-DD HH:mm:ss') : '-',
    },
  ]

  // ==================== Score Distribution Chart ====================

  const buildScoreChartOption = () => {
    if (!uniqueResults || uniqueResults.length === 0) return null

    const { categories, values, axisName } = scoreDistribution(uniqueResults, scoreMaximum)

    return {
      title: { text: '成绩分布', left: 'center' },
      tooltip: { trigger: 'axis' },
      grid: { left: 40, right: 76, top: 40, bottom: 30 },
      xAxis: {
        type: 'category',
        data: categories,
        name: axisName,
      },
      yAxis: {
        type: 'value',
        name: '人数',
        minInterval: 1,
      },
      series: [
        {
          type: 'bar',
          data: values,
          itemStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: token.colorPrimary },
                { offset: 1, color: token.colorPrimaryActive },
              ],
            },
            borderRadius: [4, 4, 0, 0],
          },
          label: { show: true, position: 'top' },
        },
      ],
    }
  }

  // ==================== Results summary ====================

  // Deduplicate by user: keep best score per user (for statistics)
  const bestPerUser = new Map<number, TestResult>()
  results.forEach((r) => {
    if (r.score == null || !r.submit_time) return
    const existing = bestPerUser.get(r.user_id)
    if (!existing || r.score > existing.score) {
      bestPerUser.set(r.user_id, r)
    }
  })
  const uniqueResults = Array.from(bestPerUser.values())
  const participantCount = uniqueResults.length
  const passedCount = uniqueResults.filter((r) => r.is_passed).length
  const failedCount = participantCount - passedCount
  const avgScore =
    participantCount > 0
      ? Math.round(
          uniqueResults.reduce((sum, r) => sum + r.score, 0) / participantCount
        )
      : 0

  // ==================== Render ====================

  return (
    <div className="page-enter schedule-page">
      <PageHeader
        title="考试管理"
        subtitle={!error && `共 ${total} 场`}
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={handleOpenCreate}>
            创建考试
          </Button>
        }
      />

      <ManagementFilters kind="exam" value={filters} onChange={handleFiltersChange}
        resetScope={scope.orgId == null ? undefined : () => scope.select()}>
        <BranchScopeSelect scope={scope} />
      </ManagementFilters>
      <div className="table-card schedule-list">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          tableLayout="fixed"
          locale={error
            ? { emptyText: <MetricFailure title={error} retry={loadData} /> }
            : filtered && !loading ? { emptyText: '没有匹配的考试' } : undefined}
          onChange={handleTableChange}
          pagination={{
            current: pagination.page,
            pageSize: pagination.page_size,
            total: total,
            showSizeChanger: true,
            showQuickJumper: true,
            pageSizeOptions: ['10', '20', '50'],
            showTotal: (t) => `共 ${t} 条`,
          }}
        />
      </div>

      {/* ===== Create Modal ===== */}
      <Modal
        title="创建考试"
        open={createModalOpen}
        onOk={handleCreateSubmit}
        onCancel={() => {
          setCreateModalOpen(false)
          createForm.resetFields()
        }}
        confirmLoading={createLoading}
        width={700}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" clearOnDestroy style={{ marginTop: 16 }}
          initialValues={{ test_type: 'formal_exam', max_attempts: 1, assignee_type: 'org' }}>
          <Form.Item
            name="title"
            label="考试标题"
            rules={[{ required: true, message: '请输入考试标题' }]}
          >
            <Input placeholder="请输入考试标题" />
          </Form.Item>

          <Form.Item name="paper_mode" label="试卷模式" initialValue="single">
            <Radio.Group
              onChange={(e) => setPaperMode(e.target.value)}
              options={[
                { label: '单份试卷', value: 'single' },
                { label: '平行卷（随机分发）', value: 'parallel' },
              ]}
            />
          </Form.Item>

          {paperMode === 'parallel' ? (
            <Form.Item
              name="paper_group_id"
              label="选择平行卷组"
              rules={[{ required: true, message: '请选择平行卷组' }]}
              extra="组内多份等值试卷，开考时按人随机分发，相邻考生拿到的题目不同，可有效防作弊。需新建？请前往「试卷管理 → 创建平行试卷」。"
            >
              <Select
                loading={paperGroups.loading}
                placeholder="请选择平行卷组"
                showSearch
                optionFilterProp="label"
                notFoundContent={paperGroups.loading ? '正在加载…' : paperGroups.failed ? '加载失败，请切换试卷模式重试' :
                  <div style={{ padding: '12px 4px', fontSize: 12.5, color: 'var(--c-text-faint)' }}>
                    没有可用的平行卷组。请先到「试卷管理」创建平行试卷（一次生成多套）。
                  </div>
                }
                options={paperGroups.items.map((g) => ({
                  label: `${g.title}（${g.paper_count} 套）`,
                  value: g.id,
                }))}
              />
            </Form.Item>
          ) : (
            <Form.Item
              name="paper_id"
              label="选择试卷"
              rules={[{ required: true, message: '请选择试卷' }]}
              extra="所有考生考同一份试卷。需要新建试卷？请前往「试卷管理」。"
            >
              <Select
                loading={papers.loading}
                placeholder="请选择一份已发布的试卷"
                showSearch
                optionFilterProp="label"
                notFoundContent={papers.loading ? '正在加载…' : papers.failed ? '加载失败，请切换试卷模式重试' :
                  <div style={{ padding: '12px 4px', fontSize: 12.5, color: 'var(--c-text-faint)' }}>
                    没有已发布的试卷。请先到「试卷管理」创建并发布试卷。
                  </div>
                }
                options={papers.items.map((p) => ({
                  label: `${p.title}（总分 ${p.total_score}）`,
                  value: p.id,
                }))}
              />
            </Form.Item>
          )}

          <Form.Item
            name="test_type"
            label="考试类型"
            rules={[{ required: true, message: '请选择考试类型' }]}
          >
            <Radio.Group options={TEST_TYPE_OPTIONS} />
          </Form.Item>

          <Form.Item
            name="time_range"
            label="考试时间"
            rules={[{ required: true, message: '请选择考试时间' }]}
          >
            <RangePicker
              showTime={{ format: 'HH:mm' }}
              format="YYYY-MM-DD HH:mm"
              style={{ width: '100%' }}
              placeholder={['开始时间', '结束时间']}
            />
          </Form.Item>

          <Form.Item
            name="max_attempts"
            label="最大考试次数"
            rules={[{ required: true, message: '请输入最大次数' }]}
          >
            <InputNumber min={1} max={10} style={{ width: '100%' }} />
          </Form.Item>

          <Form.Item
            name="assignee_type"
            label="分配方式"
            rules={[{ required: true, message: '请选择分配方式' }]}
          >
            <Radio.Group
              options={[
                { label: '按组织分配', value: 'org' },
                { label: '按人员分配', value: 'user' },
              ]}
              onChange={(e) => {
                setAssigneeType(e.target.value)
                createForm.setFieldValue('assignee_ids', [])
              }}
            />
          </Form.Item>

          {assigneeType === 'org' ? (
            <Form.Item
              name="assignee_ids"
              label="选择组织"
              rules={[{ required: true, message: '请选择组织' }]}
              {...orgField}
            >
              {orgPicker}
            </Form.Item>
          ) : (
            <Form.Item
              name="assignee_ids"
              label="选择人员"
              rules={[{ required: true, message: '请选择人员' }]}
            >
              <Select
                mode="multiple"
                placeholder="请选择人员"
                optionFilterProp="label"
                loading={users.loading}
                notFoundContent={users.failed ? '人员加载失败，请切换分配方式重试' : undefined}
                options={users.items.map((u) => ({
                  label: `${u.real_name} (${u.org_name || ''})`,
                  value: u.id,
                }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>

      {/* ===== Edit Modal ===== */}
      <Modal
        title="编辑考试"
        open={editModalOpen}
        onOk={handleEditSubmit}
        onCancel={() => {
          setEditModalOpen(false)
          editForm.resetFields()
          setEditingRecord(null)
        }}
        confirmLoading={editLoading}
        width={700}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item
            name="title"
            label="考试标题"
            rules={[{ required: true, message: '请输入考试标题' }]}
          >
            <Input placeholder="请输入考试标题" />
          </Form.Item>

          <Form.Item
            label="试卷"
            extra="试卷在考试创建后不可更换；如需换卷请新建考试。"
          >
            {editingRecord && <ExamPaperName exam={editingRecord} />}
          </Form.Item>

          <Form.Item
            name="test_type"
            label="考试类型"
            rules={[{ required: true, message: '请选择考试类型' }]}
          >
            <Radio.Group options={TEST_TYPE_OPTIONS} />
          </Form.Item>

          <Form.Item
            name="time_range"
            label="考试时间"
            rules={[{ required: true, message: '请选择考试时间' }]}
          >
            <RangePicker
              showTime={{ format: 'HH:mm' }}
              format="YYYY-MM-DD HH:mm"
              style={{ width: '100%' }}
              placeholder={['开始时间', '结束时间']}
            />
          </Form.Item>

          <Form.Item
            name="max_attempts"
            label="最大考试次数"
            rules={[{ required: true, message: '请输入最大次数' }]}
          >
            <InputNumber min={1} max={999} style={{ width: '100%' }} />
          </Form.Item>

          <Form.Item name="assignee_type" label="追加分配" extra="仅追加新分配，取消勾选不影响原名单。">
            <Radio.Group
              options={[
                { label: '按组织分配', value: 'org' },
                { label: '按人员分配', value: 'user' },
              ]}
              onChange={(e) => {
                setEditAssigneeType(e.target.value)
                editForm.setFieldValue('assignee_ids', assignedIds(existingAssignments, e.target.value))
              }}
            />
          </Form.Item>

          {editAssigneeType === 'org' ? (
            <Form.Item name="assignee_ids" label="选择组织" {...orgField}>
              {orgPicker}
            </Form.Item>
          ) : (
            <Form.Item name="assignee_ids" label="选择人员">
              <Select
                mode="multiple"
                placeholder="选择人员"
                optionFilterProp="label"
                loading={users.loading}
                notFoundContent={users.failed ? '人员加载失败，请切换分配方式重试' : undefined}
                options={users.items.map((u) => ({
                  label: `${u.real_name} (${u.org_name || ''})`,
                  value: u.id,
                }))}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>

      {/* ===== Results Modal ===== */}
      <Modal
        title={scope.label ? '考试结果 · ' + scope.label : '考试结果'}
        open={resultsModalOpen}
        onCancel={closeResults}
        width={900}
        footer={
          <Space>
            <Button icon={<ExportOutlined />} loading={exporting} onClick={handleExport} disabled={resultsLoading || !results.length}>
              导出结果
            </Button>
            <Button onClick={closeResults}>关闭</Button>
          </Space>
        }
      >
        {results.length > 0 && (
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col span={6}>
              <Card size="small">
                <Statistic title="参考人数" value={participantCount} />
              </Card>
            </Col>
            <Col span={6}>
              <Card size="small">
                <Statistic
                  title="通过人数"
                  value={passedCount}
                  valueStyle={{ color: token.colorSuccess }}
                />
              </Card>
            </Col>
            <Col span={6}>
              <Card size="small">
                <Statistic
                  title="未通过人数"
                  value={failedCount}
                  valueStyle={{ color: token.colorError }}
                />
              </Card>
            </Col>
            <Col span={6}>
              <Card size="small">
                <Statistic title="平均分" value={avgScore} />
              </Card>
            </Col>
          </Row>
        )}

        {/* Score Distribution Chart */}
        {uniqueResults.length > 0 && (
          <Card
            size="small"
            style={{ marginBottom: 16, boxShadow: token.boxShadowTertiary }}
          >
            <ReactECharts
              option={buildScoreChartOption()}
              style={{ height: 300 }}
            />
          </Card>
        )}

        {/* Results Table */}
        <Table
          rowKey="id"
          columns={resultsColumns}
          dataSource={results}
          loading={resultsLoading}
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}
          scroll={{ x: 800 }}
          locale={{ emptyText: '暂无考试结果' }}
        />
      </Modal>
    </div>
  )
}
