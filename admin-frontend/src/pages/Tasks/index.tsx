import { BranchScopeSelect, useBranchScope, type BranchScope } from '../Statistics/BranchScope'
import { useEffect, useState, useCallback } from 'react'
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  Select,
  DatePicker,
  Switch,
  Transfer,
  Popconfirm,
  App,
  Spin,
  Drawer,
  TreeSelect,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import dayjs from 'dayjs'
import { taskAPI } from '../../services/task'
import { orgAPI } from '../../services/organization'
import { contentAPI } from '../../services/content'
import { useAuthStore } from '../../stores/authStore'
import PageHeader from '../../components/PageHeader'
import { useOpenCreate } from '../../hooks/useOpenCreate'
import { useScheduleList, useScheduleOptions } from '../../hooks/useScheduleList'
import { MetricFailure } from '../../components/MetricFeedback'
import SchedulePeriod from '../../components/SchedulePeriod'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'

// ---- Types ----
interface TaskItem {
  id: number
  title: string
  description?: string
  org_id?: number
  org_name?: string
  status: 'draft' | 'active' | 'closed'
  start_date?: string
  end_date?: string
  is_mandatory: boolean
  content_ids?: number[]
  content_items?: { id: number; content_id: number; title: string; content_type: string; sort_order: number }[]
  content_count?: number
  created_at?: string
  updated_at?: string
}

interface UserProgress {
  user_id: number
  user_name: string
  real_name?: string
  org_name?: string
  completed: number
  total: number
  progress?: number
}

interface TreeNode {
  value: number
  title: string
  children?: TreeNode[]
}

/** 状态 → 胶囊色调（原为 antd 预设色名，改映射到设计规范固定的四档色板） */
const statusToneMap: Record<string, PillTone> = {
  draft: 'gold',
  active: 'green',
  closed: 'red',
}
const statusLabelMap: Record<string, string> = {
  draft: '草稿',
  active: '进行中',
  closed: '已关闭',
}

async function loadContentOptions(signal: AbortSignal) {
  const res = await contentAPI.getList({ page_size: 200, status: 'published' }, signal)
  const list: { id: number; title: string }[] = res?.items ?? res ?? []
  return list.map(c => ({ key: String(c.id), title: c.title }))
}

export default function Tasks() {
  const scope = useBranchScope()
  if (!scope.ready) return <BranchScopeSelect scope={scope} />
  // 切换组织时清空列表和详情，旧请求只会回到已卸载的组件。
  return <TasksView key={scope.viewKey} scope={scope} />
}

function TasksView({ scope }: { scope: BranchScope }) {
  const { message } = App.useApp()
  // ---- Auth ----
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin'

  // ---- Data ----
  const [pagination, setPagination] = useState({ page: 1, page_size: 10 })

  // Filter / search
  const [keyword, setKeyword] = useState('')
  const [filterOrg, setFilterOrg] = useState<number | undefined>(undefined)
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined)

  // Modal
  const [modalOpen, setModalOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<TaskItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm()

  // Options
  const [orgTree, setOrgTree] = useState<TreeNode[]>([])
  const contentOptions = useScheduleOptions(loadContentOptions, modalOpen)
  const [targetKeys, setTargetKeys] = useState<string[]>([])

  // Progress drawer
  const [progressTask, setProgressTask] = useState<TaskItem | null>(null)
  const [progressData, setProgressData] = useState<UserProgress[]>([])
  const [progressLoading, setProgressLoading] = useState(false)

  // ---- Fetch helpers ----
  const fetchOrgTree = useCallback(async () => {
    try {
      const tree = await orgAPI.getTree()
      // Convert API format (id/name) to TreeNode format (value/title)
      const convertToTreeNode = (nodes: any[]): TreeNode[] =>
        nodes.map((node: any) => ({
          value: node.id,
          title: node.name,
          children: node.children ? convertToTreeNode(node.children) : undefined,
        }))
      setOrgTree(convertToTreeNode(Array.isArray(tree) ? tree : []))
    } catch (err: any) {
      console.error('加载组织树失败', err)
      message.error('加载组织列表失败: ' + (err?.response?.data?.detail || err?.message || '网络错误'))
    }
  }, [])

  const loadTasks = useCallback((signal: AbortSignal) => taskAPI.getList({
    ...pagination,
    keyword: keyword || undefined,
    org_id: scope.orgId ?? filterOrg,
    status: filterStatus,
  }, signal), [pagination, keyword, filterOrg, filterStatus, scope.orgId])
  const { data, total, loading, error, reload: fetchData } = useScheduleList<TaskItem>(
    loadTasks, '获取任务列表失败', { pagination, setPagination },
  )

  useEffect(() => {
    fetchOrgTree()
  }, [fetchOrgTree])

  // ---- Table columns ----
  const columns: ColumnsType<TaskItem> = [
    {
      title: '任务与组织',
      key: 'title',
      width: '32%',
      render: (_, task) => <>
        <div className="schedule-name">
          <strong>{task.title}</strong>
          <StatusPill tone={statusToneMap[task.status] ?? 'gray'}>
            {statusLabelMap[task.status] || task.status}
          </StatusPill>
        </div>
        <div className="schedule-detail">所属组织 {task.org_name || '—'}</div>
      </>,
    },
    {
      title: '任务日期',
      key: 'period',
      width: '23%',
      render: (_, task) => <SchedulePeriod start={task.start_date} end={task.end_date} />,
    },
    {
      title: '学习要求',
      key: 'requirements',
      width: '21%',
      render: (_, task) => <div className="schedule-facts">
        <span>{task.is_mandatory ? '必修' : '选修'}</span>
        <span>内容数 {task.content_count ?? task.content_items?.length ?? '—'}</span>
      </div>,
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, record) => (
        <div className="schedule-actions">
          <Button
            size="small"
            type="link"
            icon={<EyeOutlined />}
            onClick={() => setProgressTask(record)}
          >
            查看进度
          </Button>
          <Button
            size="small"
            type="link"
            icon={<EditOutlined />}
            onClick={() => openEditModal(record)}
          >
            编辑
          </Button>
          {record.status === 'draft' && (
            <Popconfirm title="确定激活该任务？" onConfirm={() => handleActivate(record.id)}>
              <Button size="small" type="link" icon={<PlayCircleOutlined />}>
                激活
              </Button>
            </Popconfirm>
          )}
          {record.status === 'active' && (
            <Popconfirm title="确定关闭该任务？" onConfirm={() => handleClose(record.id)}>
              <Button size="small" type="link" icon={<PauseCircleOutlined />} danger>
                关闭
              </Button>
            </Popconfirm>
          )}
          {record.status === 'closed' && (
            <Popconfirm title="确定重新激活该任务？" onConfirm={() => handleActivate(record.id)}>
              <Button size="small" type="link" icon={<PlayCircleOutlined />}>
                重新激活
              </Button>
            </Popconfirm>
          )}
          <Popconfirm title="确定删除该任务？" onConfirm={() => handleDelete(record.id)}>
            <Button size="small" type="link" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </div>
      ),
    },
  ]

  // ---- Modal actions ----
  const openCreateModal = () => {
    setEditingItem(null)
    setTargetKeys([])
    setModalOpen(true)
  }

  useOpenCreate(openCreateModal)

  const openEditModal = (item: TaskItem) => {
    setEditingItem(item)
    // Backend returns content_items array, extract content_ids
    const keys = (item.content_items || []).map((ci: any) => String(ci.content_id))
    setTargetKeys(keys)
    form.setFieldsValue({
      title: item.title,
      description: item.description,
      org_id: item.org_id,
      start_date: item.start_date ? dayjs(item.start_date) : undefined,
      end_date: item.end_date ? dayjs(item.end_date) : undefined,
      is_mandatory: item.is_mandatory,
      content_ids: keys,
    })
    setModalOpen(true)
  }

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)

      const payload = {
        ...values,
        start_date: values.start_date
          ? dayjs(values.start_date).format('YYYY-MM-DD')
          : undefined,
        end_date: values.end_date
          ? dayjs(values.end_date).format('YYYY-MM-DD')
          : undefined,
        content_ids: targetKeys.map(Number),
      }

      if (editingItem) {
        await taskAPI.update(editingItem.id, payload)
        message.success('更新成功')
      } else {
        await taskAPI.create(payload)
        message.success('创建成功')
      }

      setModalOpen(false)
      form.resetFields()
      fetchData()
    } catch (e: any) {
      if (e?.errorFields) return
      message.error(e?.response?.data?.message || '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await taskAPI.delete(id)
      message.success('删除成功')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '删除失败')
    }
  }

  const handleActivate = async (id: number) => {
    try {
      await taskAPI.publish(id)
      message.success('任务已激活')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '激活失败')
    }
  }

  const handleClose = async (id: number) => {
    try {
      // Use update to set status to closed
      await taskAPI.update(id, { status: 'closed' })
      message.success('任务已关闭')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '关闭失败')
    }
  }

  // ---- Progress Drawer ----
  useEffect(() => {
    if (!progressTask) return
    const request = new AbortController()
    setProgressData([])
    setProgressLoading(true)
    taskAPI.getProgress(progressTask.id, scope.orgId, request.signal).then(res => {
      if (request.signal.aborted) return
      const list = res?.items ?? res ?? []
      setProgressData(list.map((u: any) => ({
        ...u,
        completed: u.completed_count ?? 0,
        total: u.total_count ?? 0,
        progress: u.total_count > 0 ? Math.round(((u.completed_count ?? 0) / u.total_count) * 100) : 0,
      })))
    }).catch(e => {
      if (!request.signal.aborted) message.error(e?.response?.data?.message || '获取进度失败')
    }).finally(() => {
      if (!request.signal.aborted) setProgressLoading(false)
    })
    return () => request.abort()
  }, [progressTask, scope.orgId, message])

  const progressColumns: ColumnsType<UserProgress> = [
    { title: '姓名', dataIndex: 'user_name', key: 'user_name', width: 100 },
    {
      title: '真实姓名',
      dataIndex: 'real_name',
      key: 'real_name',
      width: 100,
      render: (v) => v || '-',
    },
    {
      title: '所属组织',
      dataIndex: 'org_name',
      key: 'org_name',
      width: 130,
      render: (v) => v || '-',
    },
    {
      title: '完成进度',
      key: 'progress',
      width: 200,
      render: (_: any, record: UserProgress) => (
        <div className="cell-progress">
          <div className="track">
            <i style={{ width: `${record.progress ?? 0}%` }} />
          </div>
          <span>
            {record.completed || 0}/{record.total || 0}
          </span>
        </div>
      ),
    },
  ]

  // ---- Table change ----
  const handleTableChange = ({ current = 1, pageSize = pagination.page_size }: TablePaginationConfig) => {
    setPagination({ page: pageSize === pagination.page_size ? current : 1, page_size: pageSize })
  }

  // ---- Transfer change ----
  const handleTransferChange = (keys: any[]) => {
    const nextTargetKeys = keys.map(String)
    setTargetKeys(nextTargetKeys)
    form.setFieldsValue({ content_ids: nextTargetKeys })
  }

  return (
    <div className="page-enter schedule-page">
      <PageHeader
        title="学习任务"
        subtitle={!error && `共 ${total} 个任务`}
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
            创建任务
          </Button>
        }
      />

      <div className={`filter-bar schedule-filters${scope.isSecretary ? ' has-scope' : ''}`}>
        <Input.Search
          aria-label="搜索任务标题"
          placeholder="搜索任务标题"
          allowClear
          onSearch={(v) => {
            setKeyword(v)
            setPagination((p) => ({ ...p, page: 1 }))
          }}
        />
        <BranchScopeSelect scope={scope} />
        {isAdmin && (
          <Select
            placeholder="选择组织"
            aria-label="选择组织"
            allowClear
            value={filterOrg}
            onChange={(v) => {
              setFilterOrg(v)
              setPagination((p) => ({ ...p, page: 1 }))
            }}
            options={orgTree
              .flatMap((n) => [n, ...(n.children || [])])
              .map((n) => ({
                label: n.title,
                value: n.value,
              }))}
          />
        )}
        <Select
          placeholder="选择状态"
          aria-label="选择状态"
          allowClear
          value={filterStatus}
          onChange={(v) => {
            setFilterStatus(v)
            setPagination((p) => ({ ...p, page: 1 }))
          }}
          options={[
            { label: '草稿', value: 'draft' },
            { label: '进行中', value: 'active' },
            { label: '已关闭', value: 'closed' },
          ]}
        />
        <Button icon={<ReloadOutlined />} onClick={fetchData} loading={loading}>
          刷新
        </Button>
      </div>

      <div className="table-card schedule-list">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          tableLayout="fixed"
          locale={error ? { emptyText: <MetricFailure title={error} retry={fetchData} /> } : undefined}
          pagination={{
            current: pagination.page,
            pageSize: pagination.page_size,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
          }}
          onChange={handleTableChange}
        />
      </div>

      {/* Create / Edit Modal */}
      <Modal
        className="schedule-task-editor"
        title={editingItem ? '编辑任务' : '创建任务'}
        open={modalOpen}
        onOk={handleSubmit}
        onCancel={() => {
          setModalOpen(false)
          form.resetFields()
        }}
        confirmLoading={submitting}
        width={800}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" clearOnDestroy initialValues={{ is_mandatory: false }}>
          <Form.Item
            name="title"
            label="任务标题"
            rules={[{ required: true, message: '请输入任务标题' }]}
          >
            <Input placeholder="请输入任务标题" />
          </Form.Item>

          <Form.Item name="description" label="任务描述">
            <Input.TextArea rows={3} placeholder="请输入任务描述" />
          </Form.Item>

          {(isAdmin || user?.role === 'branch_secretary') && (
          <Form.Item
            name="org_id"
            label="所属组织"
            rules={[{ required: true, message: '请选择所属组织' }]}
          >
            <TreeSelect
              placeholder="请选择组织"
              treeData={orgTree}
            />
          </Form.Item>
          )}

          <div className="task-dates">
            <Form.Item
              name="start_date"
              label="开始日期"
              rules={[{ required: true, message: '请选择开始日期' }]}
            >
              <DatePicker style={{ width: '100%' }} placeholder="选择开始日期" />
            </Form.Item>

            <Form.Item
              name="end_date"
              label="结束日期"
              rules={[{ required: true, message: '请选择结束日期' }]}
            >
              <DatePicker style={{ width: '100%' }} placeholder="选择结束日期" />
            </Form.Item>
          </div>

          <Form.Item name="is_mandatory" label="是否必修" valuePropName="checked">
            <Switch checkedChildren="是" unCheckedChildren="否" />
          </Form.Item>

          <Form.Item name="content_ids" label="学习内容">
            <Transfer
              dataSource={contentOptions.items}
              targetKeys={targetKeys}
              onChange={handleTransferChange}
              operations={['加入', '移除']}
              render={(item) => item.title}
              locale={{
                itemUnit: '项',
                itemsUnit: '项',
                searchPlaceholder: '搜索内容',
                notFoundContent: contentOptions.loading ? '正在加载…' : contentOptions.failed ? '加载失败，请重新打开表单' : '暂无内容',
              }}
              titles={['可选内容', '已选内容']}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* Progress Drawer */}
      <Drawer
        title={`学习进度 - ${progressTask?.title ?? ''}`}
        open={!!progressTask}
        onClose={() => setProgressTask(null)}
        width={640}
      >
        <Spin spinning={progressLoading}>
          <Table
            rowKey="user_id"
            columns={progressColumns}
            dataSource={progressData}
            pagination={false}
            scroll={{ y: 'calc(100vh - 200px)' }}
          />
        </Spin>
      </Drawer>
    </div>
  )
}
