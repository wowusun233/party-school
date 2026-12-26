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
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
dayjs.extend(utc)
dayjs.extend(timezone)
import ReactECharts from 'echarts-for-react'
import { testAPI } from '../../services/test'
import { useOpenCreate } from '../../hooks/useOpenCreate'
import { paperAPI, paperGroupAPI } from '../../services/paper'
import { orgAPI } from '../../services/organization'
import { userAPI } from '../../services/user'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'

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
  max_score: number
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

export default function Tests() {
  const scope = useBranchScope()
  if (!scope.ready) return <BranchScopeSelect scope={scope} />
  // 切换组织时清空列表和详情，旧请求只会回到已卸载的组件。
  return <TestsView key={scope.viewKey} scope={scope} />
}

function TestsView({ scope }: { scope: BranchScope }) {
  const { message } = App.useApp()
  const { token } = useToken()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<TestItem[]>([])
  const [total, setTotal] = useState(0)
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
  const [resultsPaper, setResultsPaper] = useState<PaperOption | null>(null)

  // Reference data
  const [papers, setPapers] = useState<PaperOption[]>([])
  // 平行卷组(开考时按人随机分发,防作弊)
  const [paperGroups, setPaperGroups] = useState<any[]>([])
  const [paperMode, setPaperMode] = useState<'single' | 'parallel'>('single')
  const [orgTree, setOrgTree] = useState<OrgOption[]>([])
  const orgPicker = <TreeSelect
    treeData={orgTree} treeCheckable treeCheckStrictly showCheckedStrategy={TreeSelect.SHOW_ALL}
    showSearch treeNodeFilterProp="title" placeholder="选择组织（可多选）" style={{ width: '100%' }}
  />
  const [users, setUsers] = useState<UserOption[]>([])
  const [assigneeType, setAssigneeType] = useState<string>('org')

  // ==================== Data Loading ====================

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const responseData = await testAPI.getList({ ...pagination, org_id: scope.orgId })
      if (responseData) {
        setData(responseData?.items || responseData || [])
        setTotal(responseData.total || 0)
      }
    } catch (err: any) {
      message.error('加载考试列表失败: ' + (err?.message || '未知错误'))
    } finally {
      setLoading(false)
    }
  }, [pagination, scope.orgId, message])

  const loadPapers = async () => {
    try {
      const responseData = await paperAPI.getList({ page: 1, page_size: 100 })
      if (responseData) {
        const list = responseData?.items || responseData || []
        // 只列出「已发布」的试卷：草稿尚未定稿，选进考试会让考生拿到未完成的卷子。        // （原实现只排除 archived，草稿可选，是个坑）
        setPapers(list.filter((p: any) => p.status === 'published'))
      }
    } catch {
      // Silently fail
    }
  }

  const loadPaperGroups = async () => {
    try {
      const responseData = await paperGroupAPI.getList({ page: 1, page_size: 100 })
      if (responseData) {
        const list = (responseData as any)?.items || responseData || []
        // 只列出组内确实有卷的组(空组选了也发不出卷)
        setPaperGroups(list.filter((g: any) => (g.paper_count || 0) > 0))
      }
    } catch {
      // Silently fail
    }
  }

  const loadOrgTree = async () => {
    try {
      const tree = await orgAPI.getTree()
      if (tree) {
        setOrgTree(orgOptions(tree))
      }
    } catch {
      // Silently fail
    }
  }

  const loadUsers = async () => {
    try {
      // 后端 PaginationParams 上限 le=200，超过会 422（原为 500）
      const responseData = await userAPI.getList({ page: 1, page_size: 200 })
      if (responseData) {
        setUsers(responseData?.items || responseData || [])
      }
    } catch {
      // Silently fail
    }
  }

  useEffect(() => {
    loadData()
    loadPapers()
    loadPaperGroups()
    loadOrgTree()
    loadUsers()
  }, [loadData])

  // ==================== Handlers ====================

  const handleTableChange = (pag: any) => {
    setPagination({ page: pag.current || 1, page_size: pag.pageSize || 10 })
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

  const [editAssigneeType, setEditAssigneeType] = useState<string>('org')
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
    setResultsPaper(null)
  }

  const handleViewResults = async (record: TestItem) => {
    const id = ++resultRequest.current
    setResults([])
    setResultsTestId(record.id)
    setResultsModalOpen(true)
    setResultsLoading(true)
    setResultsPaper(papers.find(p => p.id === record.paper_id) ?? null)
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
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 60,
    },
    {
      title: '考试标题',
      dataIndex: 'title',
      key: 'title',
      width: 180,
      ellipsis: true,
    },
    {
      title: '试卷',
      dataIndex: 'paper_title',
      key: 'paper_title',
      width: 200,
      ellipsis: true,
      render: (_: any, r: TestItem) => {
        // 平行卷考试:显示组名 + 套数徽标
        if (r.paper_group_id) {
          return (
            <span>
              {r.paper_group_title || '平行卷'}
              <Tag color="gold" style={{ marginLeft: 6 }}>
                平行 {r.paper_group_count || 0} 套
              </Tag>
            </span>
          )
        }
        return r.paper_title || '—'
      },
    },
    {
      title: '考试类型',
      dataIndex: 'test_type',
      key: 'test_type',
      width: 100,
      render: (t: string) => (
        <StatusPill tone={t === 'practice' ? 'blue' : 'gold'} noDot>
          {TEST_TYPE_LABEL[t] || t}
        </StatusPill>
      ),
    },
    {
      title: '开始时间',
      dataIndex: 'start_time',
      key: 'start_time',
      width: 160,
      // 考试时间按北京时间存(见 result_service.LOCAL_TZ),直接按本地读,
      // 不要走 dayjs.utc()：那会把 14:00 显示成 22:00,与编辑弹窗里看到的对不上
      render: (v: string | null) => v ? dayjs(v).format('YYYY-MM-DD HH:mm:ss') : '-',
    },
    {
      title: '结束时间',
      dataIndex: 'end_time',
      key: 'end_time',
      width: 160,
      render: (v: string | null) => v ? dayjs(v).format('YYYY-MM-DD HH:mm:ss') : '-',
    },
    {
      title: '最大次数',
      dataIndex: 'max_attempts',
      key: 'max_attempts',
      width: 80,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 80,
      render: (s: string) => {
        if (s === 'published') return <StatusPill tone="green">进行中</StatusPill>
        if (s === 'ended') return <StatusPill tone="gray">已结束</StatusPill>
        return <StatusPill tone="gold">草稿</StatusPill>
      },
    },
    {
      title: '分配人数',
      dataIndex: 'assignment_count',
      key: 'assignment_count',
      width: 80,
    },
    {
      title: '操作',
      key: 'actions',
      width: 280,
      render: (_: any, record: TestItem) => (
        <Space size="small" wrap>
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
          <Button
            type="link"
            size="small"
            icon={<BarChartOutlined />}
            onClick={() => handleViewResults(record)}
          >
            查看结果
          </Button>
        </Space>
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

    // Build score ranges
    // Use max_score if available, otherwise assume 100
    const maxScore = resultsPaper?.total_score || uniqueResults[0]?.max_score || 100
    const step = maxScore / 5
    const buckets: Record<string, number> = {}
    for (let i = 0; i < 5; i++) {
      const low = Math.round(i * step)
      const high = Math.round((i + 1) * step)
      const key = `${low}-${high}`
      buckets[key] = 0
    }

    // Use unique per-user best scores for the chart
    uniqueResults.forEach((r) => {
      const normalizedScore = maxScore > 0 ? (r.score / maxScore) * 100 : r.score
      if (normalizedScore <= 20) buckets[Object.keys(buckets)[0]]++
      else if (normalizedScore <= 40) buckets[Object.keys(buckets)[1]]++
      else if (normalizedScore <= 60) buckets[Object.keys(buckets)[2]]++
      else if (normalizedScore <= 80) buckets[Object.keys(buckets)[3]]++
      else buckets[Object.keys(buckets)[4]]++
    })

    const categories = Object.keys(buckets)
    const values = Object.values(buckets)

    return {
      title: { text: '成绩分布', left: 'center' },
      tooltip: { trigger: 'axis' },
      grid: { left: 40, right: 20, top: 40, bottom: 30 },
      xAxis: {
        type: 'category',
        data: categories,
        name: '分数段',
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
    <div className="page-enter">
      <PageHeader
        eyebrow="Tests / 考试管理"
        title="考试"
        subtitle={`安排考试时间、分配参考人员并查看结果，共 ${total} 场。`}
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={handleOpenCreate}>
            创建考试
          </Button>
        }
      />

      {scope.isSecretary && <div className="filter-bar"><BranchScopeSelect scope={scope} /></div>}
      <div className="table-card">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          scroll={{ x: 1300 }}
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
                placeholder={paperGroups.length > 0 ? '请选择平行卷组' : '暂无平行卷组'}
                showSearch
                optionFilterProp="label"
                notFoundContent={
                  <div style={{ padding: '12px 4px', fontSize: 12.5, color: 'var(--c-text-faint)' }}>
                    没有可用的平行卷组。请先到「试卷管理」创建平行试卷（一次生成多套）。
                  </div>
                }
                options={paperGroups.map((g) => ({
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
                placeholder={papers.length > 0 ? '请选择一份已发布的试卷' : '暂无已发布的试卷'}
                showSearch
                optionFilterProp="label"
                notFoundContent={
                  <div style={{ padding: '12px 4px', fontSize: 12.5, color: 'var(--c-text-faint)' }}>
                    没有已发布的试卷。请先到「试卷管理」创建并发布试卷。
                  </div>
                }
                options={papers.map((p) => ({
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
                options={users.map((u) => ({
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
            <Input disabled value={editingRecord?.paper_title || '—'} />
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

          <Form.Item name="assignee_type" label="追加分配" extra="原名单会保留。取消勾选不会撤回已发出的考试。">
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
                options={users.map((u) => ({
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
