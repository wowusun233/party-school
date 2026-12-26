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
  Space,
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
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { taskAPI } from '../../services/task'
import { orgAPI } from '../../services/organization'
import { contentAPI } from '../../services/content'
import { useAuthStore } from '../../stores/authStore'
import PageHeader from '../../components/PageHeader'
import { useOpenCreate } from '../../hooks/useOpenCreate'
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
  const [data, setData] = useState<TaskItem[]>([])
  const [loading, setLoading] = useState(false)
  const [total, setTotal] = useState(0)
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10 })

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
  const [contentOptions, setContentOptions] = useState<{ key: string; title: string }[]>([])
  const [targetKeys, setTargetKeys] = useState<string[]>([])

  // Progress drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [progressData, setProgressData] = useState<UserProgress[]>([])
  const [progressLoading, setProgressLoading] = useState(false)
  const [selectedTaskTitle, setSelectedTaskTitle] = useState('')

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

  const fetchContentOptions = useCallback(async () => {
    try {
      // 后端 PaginationParams 上限 le=200，超过会 422（原为 9999）
      const res = await contentAPI.getList({ pageSize: 200, status: 'published' })
      const list = res?.items || res || []
      setContentOptions(
        list.map((c: any) => ({
          key: String(c.id),
          title: c.title,
        })),
      )
    } catch (err: any) {
      console.error('加载内容列表失败', err)
    }
  }, [])

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {
      const params: any = {
        page: pagination.page,
        page_size: pagination.pageSize,
      }
      if (keyword) params.keyword = keyword
      if (scope.orgId ?? filterOrg) params.org_id = scope.orgId ?? filterOrg
      if (filterStatus) params.status = filterStatus

      const res = await taskAPI.getList(params)
      const list = res?.items || res || []
      const t = res?.total ?? list.length
      setData(list)
      setTotal(t)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '获取任务列表失败')
    } finally {
      setLoading(false)
    }
  }, [pagination, keyword, filterOrg, filterStatus, scope.orgId])

  useEffect(() => {
    fetchOrgTree()
    fetchContentOptions()
  }, [fetchOrgTree, fetchContentOptions])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // ---- Table columns ----
  const columns: ColumnsType<TaskItem> = [
    {
      title: '任务标题',
      dataIndex: 'title',
      key: 'title',
      width: 200,
      ellipsis: true,
    },
    {
      title: '所属组织',
      dataIndex: 'org_name',
      key: 'org_name',
      width: 140,
      render: (v: string) => v || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (s: string) => (
        <StatusPill tone={statusToneMap[s] ?? 'gray'}>
          {statusLabelMap[s] || s}
        </StatusPill>
      ),
    },
    {
      title: '开始日期',
      dataIndex: 'start_date',
      key: 'start_date',
      width: 120,
      render: (v: string) => (v ? dayjs(v).format('YYYY-MM-DD') : '-'),
    },
    {
      title: '结束日期',
      dataIndex: 'end_date',
      key: 'end_date',
      width: 120,
      render: (v: string) => (v ? dayjs(v).format('YYYY-MM-DD') : '-'),
    },
    {
      title: '必修',
      dataIndex: 'is_mandatory',
      key: 'is_mandatory',
      width: 70,
      align: 'center',
      render: (v: boolean) => (v ? '是' : '否'),
    },
    {
      title: '内容数',
      dataIndex: 'content_count',
      key: 'content_count',
      width: 70,
      align: 'right',
    },
    {
      title: '操作',
      key: 'actions',
      width: 280,
      fixed: 'right',
      render: (_: any, record: TaskItem) => (
        <Space size="small">
          <Button
            size="small"
            type="link"
            icon={<EyeOutlined />}
            onClick={() => openProgressDrawer(record)}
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
        </Space>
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
  const openProgressDrawer = async (task: TaskItem) => {
    setSelectedTaskTitle(task.title)
    setDrawerOpen(true)
    setProgressLoading(true)
    try {
      const res = await taskAPI.getProgress(task.id, scope.orgId)
      const list = res?.items || res || []
      setProgressData(
        list.map((u: any) => ({
          ...u,
          completed: u.completed_count ?? 0,
          total: u.total_count ?? 0,
          progress:
            (u.total_count ?? 0) > 0 ? Math.round(((u.completed_count ?? 0) / u.total_count) * 100) : 0,
        })),
      )
    } catch (e: any) {
      message.error(e?.response?.data?.message || '获取进度失败')
      setProgressData([])
    } finally {
      setProgressLoading(false)
    }
  }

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
  const handleTableChange = (pag: any) => {
    setPagination({ page: pag.current || 1, pageSize: pag.pageSize || 10 })
  }

  // ---- Transfer change ----
  const handleTransferChange = (keys: any[]) => {
    const nextTargetKeys = keys.map(String)
    setTargetKeys(nextTargetKeys)
    form.setFieldsValue({ content_ids: nextTargetKeys })
  }

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Tasks / 任务管理"
        title="学习任务"
        subtitle={`发布学习任务、指定必修内容并跟踪党员完成情况，共 ${total} 个任务。`}
        actions={
          <Button icon={<ReloadOutlined />} onClick={fetchData}>
            刷新
          </Button>
        }
      />

      {/* Search bar */}
      <div className="filter-bar">
        <Input.Search
          placeholder="搜索任务标题"
          allowClear
          style={{ width: 220 }}
          onSearch={(v) => {
            setKeyword(v)
            setPagination((p) => ({ ...p, page: 1 }))
          }}
        />
        <BranchScopeSelect scope={scope} />
        {isAdmin && (
          <Select
            placeholder="选择组织"
            allowClear
            style={{ width: 160 }}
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
          allowClear
          style={{ width: 130 }}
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
        <div className="filter-spacer" />
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
          创建任务
        </Button>
      </div>

      {/* Table */}
      <div className="table-card">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          scroll={{ x: 1180 }}
          pagination={{
            current: pagination.page,
            pageSize: pagination.pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
          }}
          onChange={handleTableChange}
        />
      </div>

      {/* Create / Edit Modal */}
      <Modal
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

          <Space size="large">
            <Form.Item
              name="start_date"
              label="开始日期"
              rules={[{ required: true, message: '请选择开始日期' }]}
            >
              <DatePicker style={{ width: 180 }} placeholder="选择开始日期" />
            </Form.Item>

            <Form.Item
              name="end_date"
              label="结束日期"
              rules={[{ required: true, message: '请选择结束日期' }]}
            >
              <DatePicker style={{ width: 180 }} placeholder="选择结束日期" />
            </Form.Item>
          </Space>

          <Form.Item name="is_mandatory" label="是否必修" valuePropName="checked">
            <Switch checkedChildren="是" unCheckedChildren="否" />
          </Form.Item>

          <Form.Item name="content_ids" label="学习内容">
            <Transfer
              dataSource={contentOptions}
              targetKeys={targetKeys}
              onChange={handleTransferChange}
              render={(item) => item.title}
              listStyle={{
                width: 320,
                height: 320,
              }}
              locale={{
                itemUnit: '项',
                itemsUnit: '项',
                searchPlaceholder: '搜索内容',
                notFoundContent: '无数据',
              }}
              titles={['可选内容', '已选内容']}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* Progress Drawer */}
      <Drawer
        title={`学习进度 - ${selectedTaskTitle}`}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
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
