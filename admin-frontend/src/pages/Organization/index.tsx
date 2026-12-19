import { useState, useEffect, useCallback } from 'react'
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  Select,
  TreeSelect,
  Popconfirm,
  Space,
  message,
  Switch,
  Spin,
  Empty,
  Tabs,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  ApartmentOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import type { DataNode } from 'antd/es/tree'
import { orgAPI } from '../../services/organization'
import { ORG_TYPE_MAP } from '../../utils/constants'
import PageHeader from '../../components/PageHeader'
import MemberTree from './MemberTree'
import Personnel from '../Personnel'
import { useAuthStore } from '../../stores/authStore'
import StatusPill from '../../components/StatusPill'

interface OrgRecord {
  id: number
  name: string
  org_code: string
  org_type: string
  parent_id: number | null
  parent_name: string
  level: number
  member_count: number
  description: string
  children?: OrgRecord[]
  sort_order?: number
  created_at?: string
}

interface SearchParams {
  name: string
  org_type: string | undefined
  page: number
  page_size: number
}

interface FormValues {
  name: string
  org_code: string
  org_type: string
  parent_id: number | null
  description: string
}

const DEFAULT_FORM_VALUES: FormValues = {
  name: '',
  org_code: '',
  org_type: 'branch',
  parent_id: null,
  description: '',
}

/** Flatten org tree into a flat list for table display */
function flattenTree(tree: OrgRecord[]): OrgRecord[] {
  const result: OrgRecord[] = []
  function walk(nodes: OrgRecord[], parentName: string, level: number) {
    for (const node of nodes) {
      result.push({
        ...node,
        parent_name: parentName,
        level,
        children: undefined,
      })
      if (node.children && node.children.length > 0) {
        walk(node.children, node.name, level + 1)
      }
    }
  }
  walk(tree, '-', 0)
  return result
}

/** Convert tree nodes to TreeSelect-compatible DataNode format */
function buildTreeSelectNodes(tree: OrgRecord[]): DataNode[] {
  return tree.map((node) => ({
    title: node.name,
    value: node.id,
    key: node.id,
    children: node.children ? buildTreeSelectNodes(node.children) : undefined,
  }))
}

type OrganizationProps = {
  initialTab?: 'org' | 'people'
  initialAction?: 'newOrg' | 'newPerson' | 'importPeople'
}

export default function Organization({ initialTab = 'org', initialAction }: OrganizationProps = {}) {
  // ─── State ───────────────────────────────────────
  const authUser = useAuthStore((s) => s.user)
  const canManageOrg = authUser?.role === 'super_admin' || authUser?.role === 'admin'
  const [tab, setTab] = useState(initialTab)
  const [personAction, setPersonAction] = useState(
    canManageOrg && initialAction !== 'newOrg' ? initialAction : undefined,
  )
  const [loading, setLoading] = useState(false)
  const [treeData, setTreeData] = useState<OrgRecord[]>([])
  const [flatList, setFlatList] = useState<OrgRecord[]>([])
  const [viewMode, setViewMode] = useState<'table' | 'tree'>('tree')
  const [modalVisible, setModalVisible] = useState(canManageOrg && initialAction === 'newOrg')
  const [editingRecord, setEditingRecord] = useState<OrgRecord | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [searchParams, setSearchParams] = useState<SearchParams>({
    name: '',
    org_type: undefined,
    page: 1,
    page_size: 10,
  })
  const [total, setTotal] = useState(0)
  const [treeSelectNodes, setTreeSelectNodes] = useState<DataNode[]>([])

  const [form] = Form.useForm<FormValues>()

  // ─── Data Loading ───────────────────────────────
  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const tree: OrgRecord[] = await orgAPI.getTree()
      if (!Array.isArray(tree)) {
        console.error('org tree: unexpected response format', tree)
        return
      }
      setTreeData(tree)
      setTreeSelectNodes(buildTreeSelectNodes(tree))
      const flat = flattenTree(tree)

      // Apply filters
      let filtered = flat
      if (searchParams.name) {
        filtered = filtered.filter((o) =>
          o.name.includes(searchParams.name),
        )
      }
      if (searchParams.org_type) {
        filtered = filtered.filter(
          (o) => o.org_type === searchParams.org_type,
        )
      }

      // Apply pagination client-side since tree returns all data
      setTotal(filtered.length)
      const start = (searchParams.page - 1) * searchParams.page_size
      setFlatList(filtered.slice(start, start + searchParams.page_size))
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || '未知错误'
      message.error('加载组织列表失败: ' + msg)
      // Keep existing data rather than clearing it
    } finally {
      setLoading(false)
    }
  }, [searchParams])

  useEffect(() => {
    loadData()
  }, [loadData])

  // ─── Handlers ────────────────────────────────────
  const handleSearch = () => {
    setSearchParams((prev) => ({ ...prev, page: 1 }))
  }

  const handleReset = () => {
    setSearchParams({ name: '', org_type: undefined, page: 1, page_size: 10 })
  }

  const handleTableChange = (pagination: TablePaginationConfig) => {
    setSearchParams((prev) => ({
      ...prev,
      page: pagination.current || 1,
      page_size: pagination.pageSize || 10,
    }))
  }

  const openCreateModal = () => {
    setEditingRecord(null)
    form.resetFields()
    form.setFieldsValue(DEFAULT_FORM_VALUES)
    setModalVisible(true)
  }

  const openEditModal = (record: OrgRecord) => {
    setEditingRecord(record)
    form.setFieldsValue({
      name: record.name,
      org_code: record.org_code,
      org_type: record.org_type,
      parent_id: record.parent_id,
      description: record.description || '',
    })
    setModalVisible(true)
  }

  const handleModalOk = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)
      if (editingRecord) {
        await orgAPI.update(editingRecord.id, values)
        message.success('组织信息更新成功')
      } else {
        await orgAPI.create(values)
        message.success('组织创建成功')
      }
      setModalVisible(false)
      // Small delay to let modal close animation finish, then refresh
      setTimeout(() => loadData(), 200)
    } catch (err: any) {
      if (err?.errorFields) return // Form validation error
      const msg = err?.response?.data?.detail || err?.message || '未知错误'
      message.error((editingRecord ? '更新' : '创建') + '组织失败: ' + msg)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await orgAPI.delete(id)
      message.success('组织删除成功')
      loadData()
    } catch (err: any) {
      message.error('删除组织失败: ' + (err?.message || '未知错误'))
    }
  }

  // ─── Columns ─────────────────────────────────────
  const columns: ColumnsType<OrgRecord> = [
    {
      title: '组织名称',
      dataIndex: 'name',
      key: 'name',
      width: 200,
      ellipsis: true,
    },
    {
      title: '组织编码',
      dataIndex: 'org_code',
      key: 'org_code',
      width: 140,
      ellipsis: true,
    },
    {
      title: '组织类型',
      dataIndex: 'org_type',
      key: 'org_type',
      width: 110,
      render: (val: string) => (
        <StatusPill tone={val === 'party_committee' ? 'red' : 'blue'} noDot>
          {ORG_TYPE_MAP[val] || val}
        </StatusPill>
      ),
    },
    {
      title: '上级组织',
      dataIndex: 'parent_name',
      key: 'parent_name',
      width: 150,
      ellipsis: true,
      render: (val: string) => (val && val !== '-' ? val : <span style={{ color: 'var(--c-text-faint)' }}>无</span>),
    },
    {
      title: '层级',
      dataIndex: 'level',
      key: 'level',
      width: 70,
      align: 'center',
      render: (val: number) => (val === 0 ? '顶级' : `第${val}级`),
    },
    {
      title: '成员数',
      dataIndex: 'member_count',
      key: 'member_count',
      width: 90,
      align: 'center',
      sorter: (a, b) => (a.member_count || 0) - (b.member_count || 0),
    },
    ...(canManageOrg ? [{
      title: '操作',
      key: 'actions',
      width: 150,
      fixed: 'right' as const,
      render: (_: any, record: OrgRecord) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => openEditModal(record)}
          >
            编辑
          </Button>
          <Popconfirm
            title="确定删除该组织？"
            description="删除后不可恢复，请确认该组织下无子组织和成员。"
            onConfirm={() => handleDelete(record.id)}
            okText="确定"
            cancelText="取消"
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    }] : []),
  ]

  // ─── Render ──────────────────────────────────────
  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Organization / 组织与人员"
        title={tab === 'org' ? '组织架构' : '人员管理'}
        subtitle={!canManageOrg
          ? '仅显示授权组织及其下级的成员，可查看和修改人员基础资料。'
          : tab === 'org'
          ? '维护党委与各支部的层级关系、组织编码与成员归属；右键组织或成员可查看更多操作。'
          : '管理党员与支部书记的账号、组织归属与学习权限。'}
        actions={tab === 'org' ? (
          <>
            <span style={{ fontSize: 12.5, color: 'var(--c-text-muted)' }}>视图</span>
            <Switch
              aria-label="切换表格和组织树"
              checkedChildren={<UnorderedListOutlined />}
              unCheckedChildren={<ApartmentOutlined />}
              checked={viewMode === 'table'}
              onChange={(checked) => setViewMode(checked ? 'table' : 'tree')}
            />
            <Button icon={<ReloadOutlined />} onClick={loadData}>
              刷新
            </Button>
            {canManageOrg && (
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                新增组织
              </Button>
            )}
          </>
        ) : null}
      />

      <Tabs
        activeKey={tab}
        onChange={(k) => {
          // 从助手进入时只执行一次，切回人员页不应重开导入或新增弹窗。
          setPersonAction(undefined)
          setTab(k as 'org' | 'people')
        }}
        items={[
          { key: 'org', label: '组织管理' },
          { key: 'people', label: '人员管理' },
        ]}
        style={{ marginTop: -10 }}
      />

      {tab === 'org' && (<>
      {/* ── Search Bar ──────────────────────────── */}
      {viewMode === 'table' && (
        <div className="filter-bar">
          <Input
            style={{ width: 240 }}
            placeholder="搜索组织名称"
            value={searchParams.name}
            onChange={(e) =>
              setSearchParams((prev) => ({ ...prev, name: e.target.value }))
            }
            onPressEnter={handleSearch}
            allowClear
          />
          <Select
            style={{ width: 150 }}
            placeholder="组织类型"
            value={searchParams.org_type}
            onChange={(val) =>
              setSearchParams((prev) => ({ ...prev, org_type: val }))
            }
            allowClear
            options={Object.entries(ORG_TYPE_MAP).map(([key, label]) => ({
              label,
              value: key,
            }))}
          />
          <Button type="primary" onClick={handleSearch}>
            查询
          </Button>
          <Button onClick={handleReset}>重置</Button>
          <div className="filter-spacer" />
          <span className="filter-count">
            共 <b>{total}</b> 个组织
          </span>
        </div>
      )}

      {/* ── Tree View ───────────────────────────── */}
      {viewMode === 'tree' && (
        <div className="table-card">
          {loading && !treeData.length ? <Spin /> : (
            <MemberTree
              tree={treeData}
              reload={loadData}
              canManage={canManageOrg}
              onEditOrg={(org) => openEditModal(org as any)}
              onCreateChild={(org) => {
                openCreateModal()
                setTimeout(() => form.setFieldsValue({ parent_id: org.id }), 0)
              }}
              onDeleteOrg={(org) => {
                Modal.confirm({
                  title: '确定删除组织「' + org.name + '」？',
                  content: '删除后不可恢复，请确认该组织下无子组织和成员。',
                  okText: '删除',
                  okButtonProps: { danger: true },
                  cancelText: '取消',
                  onOk: () => handleDelete(org.id),
                })
              }}
            />
          )}
        </div>
      )}

      {/* ── Table View ──────────────────────────── */}
      {viewMode === 'table' && (
        <div className="table-card">
          <Table<OrgRecord>
            rowKey="id"
            columns={columns}
            dataSource={flatList}
            loading={loading}
            scroll={{ x: 900 }}
            onChange={handleTableChange}
            locale={{ emptyText: <Empty description="暂无组织数据" /> }}
            pagination={{
              current: searchParams.page,
              pageSize: searchParams.page_size,
              total,
              showSizeChanger: true,
              showQuickJumper: true,
              showTotal: (t) => `共 ${t} 条记录`,
              pageSizeOptions: ['5', '10', '20', '50'],
            }}
          />
        </div>
      )}
      </>)}

      {tab === 'people' && <Personnel embedded initialAction={personAction} />}

      {/* ── Create / Edit Modal ────────────────── */}
      <Modal
        title={editingRecord ? '编辑组织' : '新增组织'}
        open={modalVisible}
        onOk={handleModalOk}
        onCancel={() => setModalVisible(false)}
        confirmLoading={submitting}
        okText="保存"
        cancelText="取消"
        width={560}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          style={{ marginTop: 16 }}
          initialValues={DEFAULT_FORM_VALUES}
        >
          <Form.Item
            name="name"
            label="组织名称"
            rules={[{ required: true, message: '请输入组织名称' }]}
          >
            <Input placeholder="请输入组织名称" maxLength={50} />
          </Form.Item>

          <Form.Item
            name="org_code"
            label="组织编码"
            rules={[{ required: true, message: '请输入组织编码' }]}
          >
            <Input placeholder="请输入组织编码" maxLength={30} />
          </Form.Item>

          <Form.Item
            name="org_type"
            label="组织类型"
            rules={[{ required: true, message: '请选择组织类型' }]}
          >
            <Select placeholder="请选择组织类型">
              {Object.entries(ORG_TYPE_MAP).map(([key, label]) => (
                <Select.Option key={key} value={key}>
                  {label}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          <Form.Item name="parent_id" label="上级组织">
            <TreeSelect
              placeholder="请选择上级组织（留空表示顶级）"
              allowClear
              treeData={treeSelectNodes}
              treeDefaultExpandAll
              styles={{ popup: { root: { maxHeight: 300 } } }}
              showSearch
              filterTreeNode={(input, node) =>
                String((node as any)?.title || '')
                  .toLowerCase()
                  .includes(String(input || '').toLowerCase())
              }
            />
          </Form.Item>

          <Form.Item name="description" label="描述">
            <Input.TextArea
              placeholder="请输入组织描述"
              rows={3}
              maxLength={200}
              showCount
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
