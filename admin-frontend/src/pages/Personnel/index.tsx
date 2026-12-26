import { BranchScopeSelect, useBranchScope, type BranchScope } from '../Statistics/BranchScope'
import { useState, useEffect, useCallback } from 'react'
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  Select,
  Upload,
  DatePicker,
  Radio,
  Popconfirm,
  Space,
  App,
  Row,
  Col,
  Empty,
  Dropdown,
  theme,
} from 'antd'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import type { UploadFile, UploadProps } from 'antd/es/upload'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  UploadOutlined,
  LockOutlined,
  ImportOutlined,
  InboxOutlined,
  DownloadOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
dayjs.extend(utc)
dayjs.extend(timezone)
import { userAPI } from '../../services/user'
import { orgAPI } from '../../services/organization'
import { useAuthStore } from '../../stores/authStore'
import { ROLE_MAP } from '../../utils/constants'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'

/** 角色 → 胶囊色调。原实现读 utils/constants 的 ROLE_COLORS（antd 预设色名），
 *  此处映射到与设计规范一致的固定四档，避免 super_admin 用满覆盖率的点睛红。 */
const ROLE_TONE: Record<string, PillTone> = {
  super_admin: 'blue',
  admin: 'blue',
  branch_secretary: 'gold',
  member: 'gray',
}

/** 状态 → 胶囊色调（与 STATUS_MAP 的语义一一对应） */
const STATUS_TONE: Record<string, PillTone> = {
  active: 'green',
  inactive: 'red',
  locked: 'gold',
}

// ─── Types ──────────────────────────────────────────
interface UserRecord {
  id: number
  username: string
  real_name: string
  gender: string
  phone: string
  email: string
  org_id: number | null
  org_name: string
  role: string
  status: string
  party_join_date: string | null
  last_login_at: string | null
  remark: string
  created_at: string
}

interface OrgOption {
  id: number
  name: string
}

interface SearchParams {
  keyword: string
  org_id: number | undefined
  role: string | undefined
  status: string | undefined
  page: number
  page_size: number
}

interface FormValues {
  username: string
  password: string
  real_name: string
  gender: string
  phone: string
  email: string
  org_id: number | null
  role: string
  party_join_date: any
  remark: string
  status: string
}

const DEFAULT_FORM_VALUES: FormValues = {
  username: '',
  password: '',
  real_name: '',
  gender: 'male',
  phone: '',
  email: '',
  org_id: null,
  role: 'member',
  party_join_date: null,
  remark: '',
  status: 'active',
}

// Map backend gender enum to Chinese display text and vice versa
const GENDER_TO_CHINESE: Record<string, string> = {
  male: '男',
  female: '女',
  other: '其他',
}
const CHINESE_TO_GENDER: Record<string, string> = {
  '男': 'male',
  '女': 'female',
  '其他': 'other',
}

const STATUS_MAP: Record<string, { label: string; color: string }> = {
  active: { label: '正常', color: 'green' },
  inactive: { label: '停用', color: 'red' },
  locked: { label: '锁定', color: 'orange' },
}

// ─── Page Component ─────────────────────────────────
const { useToken } = theme

type PersonnelProps = { embedded?: boolean; initialAction?: 'newPerson' | 'importPeople' }

export default function Personnel(props: PersonnelProps = {}) {
  const scope = useBranchScope()
  if (!scope.ready) return <BranchScopeSelect scope={scope} />
  // 切换组织时清空列表和详情，旧请求只会回到已卸载的组件。
  return <PersonnelView key={scope.viewKey} scope={scope} {...props} />
}

function PersonnelView({ scope, embedded = false, initialAction }: PersonnelProps & { scope: BranchScope }) {
  const { message } = App.useApp()
  // ─── Auth ─────────────────────────────────────────
  const { token } = useToken()
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin'

  // ─── State ────────────────────────────────────────
  const [loading, setLoading] = useState(false)
  const [dataSource, setDataSource] = useState<UserRecord[]>([])
  const [total, setTotal] = useState(0)
  const [orgOptions, setOrgOptions] = useState<OrgOption[]>([])
  const [searchParams, setSearchParams] = useState<SearchParams>({
    keyword: '',
    org_id: undefined,
    role: undefined,
    status: undefined,
    page: 1,
    page_size: 10,
  })
  const [modalVisible, setModalVisible] = useState(isAdmin && initialAction === 'newPerson')
  const [editingRecord, setEditingRecord] = useState<UserRecord | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [importModalVisible, setImportModalVisible] = useState(isAdmin && initialAction === 'importPeople')
  const [uploading, setUploading] = useState(false)
  const [fileList, setFileList] = useState<UploadFile[]>([])

  const [form] = Form.useForm<FormValues>()

  // ─── Data Loading ─────────────────────────────────
  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const params: Record<string, any> = {
        page: searchParams.page,
        page_size: searchParams.page_size,
      }
      if (searchParams.keyword) params.keyword = searchParams.keyword
      if (scope.orgId ?? searchParams.org_id) params.org_id = scope.orgId ?? searchParams.org_id
      if (searchParams.role) params.role = searchParams.role
      if (searchParams.status) params.status = searchParams.status

      const data = await userAPI.getList(params)
      // Handle paginated response shape
      if (data && Array.isArray(data.items)) {
        setDataSource(data.items)
        setTotal(data.total || 0)
      } else if (Array.isArray(data)) {
        setDataSource(data)
        setTotal(data.length)
      } else {
        setDataSource([])
        setTotal(0)
      }
    } catch (err: any) {
      message.error('加载人员列表失败: ' + (err?.message || '未知错误'))
      setDataSource([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [searchParams, scope.orgId])

  const loadOrgOptions = useCallback(async () => {
    try {
      const tree = await orgAPI.getTree() ?? []
      const flat: OrgOption[] = []
      function walk(nodes: any[]) {
        for (const node of nodes) {
          flat.push({ id: node.id, name: node.name })
          if (node.children) walk(node.children)
        }
      }
      walk(tree)
      setOrgOptions(flat)
    } catch (err: any) {
      console.error('加载组织列表失败', err)
      message.error('加载组织列表失败: ' + (err?.response?.data?.detail || err?.message || '未知错误'))
    }
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  useEffect(() => {
    loadOrgOptions()
  }, [loadOrgOptions])

  // ─── Search Handlers ──────────────────────────────
  const handleSearch = () => {
    setSearchParams((prev) => ({ ...prev, page: 1 }))
  }

  const handleReset = () => {
    if (scope.isSecretary) scope.select()
    setSearchParams({
      keyword: '',
      org_id: undefined,
      role: undefined,
      status: undefined,
      page: 1,
      page_size: 10,
    })
  }

  const handleTableChange = (pagination: TablePaginationConfig) => {
    setSearchParams((prev) => ({
      ...prev,
      page: pagination.current || 1,
      page_size: pagination.pageSize || 10,
    }))
  }

  // ─── Modal Handlers ───────────────────────────────
  const openCreateModal = () => {
    setEditingRecord(null)
    form.resetFields()
    // 后端 UserCreate.org_id 是必填（schemas/user.py:29），留空会直接 422。
    // 默认填当前管理员自己的组织，绝大多数情况下就是要建在本组织。
    form.setFieldsValue({ ...DEFAULT_FORM_VALUES, org_id: user?.org_id ?? null })
    setModalVisible(true)
  }

  const openEditModal = (record: UserRecord) => {
    setEditingRecord(record)
    form.setFieldsValue({
      username: record.username,
      password: '',
      real_name: record.real_name,
      gender: record.gender || 'male',
      phone: record.phone || '',
      email: record.email || '',
      org_id: record.org_id,
      role: record.role,
      party_join_date: record.party_join_date
        ? dayjs(record.party_join_date)
        : null,
      remark: record.remark || '',
      status: record.status || 'active',
    })
    setModalVisible(true)
  }

  const handleModalOk = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)

      // Map gender — accept both Chinese and English, normalise to enum value
      const genderVal = CHINESE_TO_GENDER[values.gender] || values.gender || 'other'

      const payload: Record<string, any> = {
        username: values.username,
        real_name: values.real_name,
        gender: genderVal,
        phone: values.phone?.trim() || null,
        email: values.email?.trim() || null,
        party_join_date: values.party_join_date
          ? values.party_join_date.format('YYYY-MM-DD')
          : null,
        remark: values.remark?.trim() || null,
      }
      // 只有管理员/超管能改账号相关（角色、状态、组织）
      if (isAdmin) {
        payload.org_id = values.org_id ?? null
        payload.role = values.role
        payload.status = values.status || 'active'
      }

      if (editingRecord) {
        // For edit, only include password if provided（书记无权改密码）
        if (isAdmin && values.password) {
          payload.password = values.password
        }
        await userAPI.update(editingRecord.id, payload)
        message.success('人员信息更新成功')
      } else {
        payload.password = values.password
        await userAPI.create(payload)
        message.success('人员创建成功')
      }

      setModalVisible(false)
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return // Form validation
      const action = editingRecord ? '更新' : '创建'
      // request.ts 的拦截器已把后端 detail 提取到 err.message（未提取时回落到原始 detail）
      const detail =
        err?.message || err?.response?.data?.detail || '未知错误'
      message.error(`${action}人员失败：${detail}`)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await userAPI.delete(id)
      message.success('人员删除成功')
      loadData()
    } catch (err: any) {
      message.error('删除人员失败: ' + (err?.message || '未知错误'))
    }
  }

  const handleResetPassword = async (record: UserRecord) => {
    try {
      await userAPI.resetPassword(record.id)
      message.success(`已重置 ${record.real_name} 的密码`)
    } catch (err: any) {
      message.error('重置密码失败: ' + (err?.message || '未知错误'))
    }
  }

  const handleChangeRole = async (id: number, newRole: string) => {
    try {
      await userAPI.changeRole(id, newRole)
      message.success('角色修改成功')
      loadData()
    } catch (err: any) {
      message.error('修改角色失败: ' + (err?.message || '未知错误'))
    }
  }

  // ─── Batch Import ─────────────────────────────────
  // Download import template
  const downloadTemplate = () => {
    // Chinese headers supported by backend CSV reader
    const headers = ['用户名', '姓名', '所属组织', '角色', '手机号', '邮箱', '性别', '入党时间', '备注']
    const exampleRow = ['zhangsan', '张三', '一支部', 'member', '13800138000', 'zhangsan@example.com', '男', '2024-07-01', '备注示例']
    // Generate CSV with BOM for Excel Chinese support
    const BOM = '﻿'
    const csvLines = [headers.join(','), exampleRow.join(',')]
    const csvContent = BOM + csvLines.join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' })
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = '人员导入模板.csv'
    link.click()
    window.URL.revokeObjectURL(url)
    message.success('模板已下载，请用 Excel 打开编辑后上传')
  }

  const handleImport = async () => {
    if (fileList.length === 0) {
      message.warning('请先选择要上传的文件')
      return
    }
    setUploading(true)
    try {
      const rawFile = (fileList[0] as any).originFileObj || fileList[0]
      const formData = new FormData()
      formData.append('file', rawFile)
      await userAPI.batchImport(formData)
      message.success('批量导入成功')
      setFileList([])
      setImportModalVisible(false)
      loadData()
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.response?.data?.message || err?.message || '未知错误'
      message.error('批量导入失败: ' + detail)
    } finally {
      setUploading(false)
    }
  }

  const uploadProps: UploadProps = {
    accept: '.xlsx,.xls,.csv',
    maxCount: 1,
    fileList,
    beforeUpload: (file) => {
      // Validate file type
      const isValidType = [
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel',
        'text/csv',
      ].includes(file.type)
      const isValidExt = /\.(xlsx|xls|csv)$/i.test(file.name)

      if (!isValidType && !isValidExt) {
        message.error('仅支持 .xlsx、.xls、.csv 格式文件')
        return Upload.LIST_IGNORE
      }

      if (file.size > 10 * 1024 * 1024) {
        message.error('文件大小不能超过 10MB')
        return Upload.LIST_IGNORE
      }

      setFileList([file])
      return false // Prevent automatic upload
    },
    onRemove: () => {
      setFileList([])
    },
  }

  // ─── Columns ──────────────────────────────────────
  const columns: ColumnsType<UserRecord> = [
    {
      title: '姓名',
      dataIndex: 'real_name',
      key: 'real_name',
      width: 100,
      fixed: 'left',
      ellipsis: true,
    },
    {
      title: '用户名',
      dataIndex: 'username',
      key: 'username',
      width: 120,
      ellipsis: true,
    },
    {
      title: '所属组织',
      dataIndex: 'org_name',
      key: 'org_name',
      width: 140,
      ellipsis: true,
    },
    {
      title: '角色',
      dataIndex: 'role',
      key: 'role',
      width: 110,
      render: (val: string) => (
        <StatusPill tone={ROLE_TONE[val] ?? 'gray'} noDot>
          {ROLE_MAP[val] || val}
        </StatusPill>
      ),
    },
    {
      title: '手机号',
      dataIndex: 'phone',
      key: 'phone',
      width: 130,
      ellipsis: true,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 80,
      render: (val: string) => {
        const info = STATUS_MAP[val] || { label: val, color: 'default' }
        return <StatusPill tone={STATUS_TONE[val] ?? 'gray'}>{info.label}</StatusPill>
      },
    },
    {
      title: '最后登录',
      dataIndex: 'last_login_at',
      key: 'last_login_at',
      width: 170,
      ellipsis: true,
      render: (val: string | null) =>
        val
          ? dayjs.utc(val).local().format('YYYY-MM-DD HH:mm:ss')
          : <span style={{ color: 'var(--c-text-faint)' }}>从未登录</span>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 280,
      fixed: 'right',
      render: (_: any, record: UserRecord) => {
        const roleMenuItems = Object.entries(ROLE_MAP).map(([key, label]) => ({
          key,
          label,
          disabled: key === record.role,
          onClick: () => handleChangeRole(record.id, key),
        }))

        return (
          <Space size="small" wrap>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={() => openEditModal(record)}
            >
              编辑
            </Button>
            {isAdmin && (
              <>
                <Popconfirm
                  title="确定重置密码？"
                  description={`将重置 ${record.real_name} 的登录密码`}
                  onConfirm={() => handleResetPassword(record)}
                  okText="确定"
                  cancelText="取消"
                >
                  <Button type="link" size="small" icon={<LockOutlined />}>
                    重置密码
                  </Button>
                </Popconfirm>
                <Dropdown
                  menu={{ items: roleMenuItems }}
                  trigger={['click']}
                >
                  <Button type="link" size="small">
                    角色
                  </Button>
                </Dropdown>
                <Popconfirm
                  title="确定删除该人员？"
                  description="删除后不可恢复"
                  onConfirm={() => handleDelete(record.id)}
                  okText="确定"
                  cancelText="取消"
                >
                  <Button type="link" size="small" danger icon={<DeleteOutlined />}>
                    删除
                  </Button>
                </Popconfirm>
              </>
            )}
          </Space>
        )
      },
    },
  ]

  // ─── Render ───────────────────────────────────────
  return (
    <div className="page-enter">
      {!embedded && (
        <PageHeader
          eyebrow="Personnel / 人员管理"
          title="全部党员"
          subtitle={`管理党员账号、组织归属与学习权限，共 ${total} 名成员。`}
          actions={
            <Button icon={<ReloadOutlined />} onClick={loadData}>
              刷新
            </Button>
          }
        />
      )}

      {/* ── Search / Filter Bar ─────────────────── */}
      <div className="filter-bar">
        <BranchScopeSelect scope={scope} />
        <Input
          style={{ width: 236 }}
          placeholder="搜索姓名/用户名"
          value={searchParams.keyword}
          onChange={(e) =>
            setSearchParams((prev) => ({ ...prev, keyword: e.target.value }))
          }
          onPressEnter={handleSearch}
          allowClear
        />
        {isAdmin && (
          <Select
            style={{ width: 190 }}
            placeholder="所属组织"
            value={searchParams.org_id}
            onChange={(val) =>
              setSearchParams((prev) => ({ ...prev, org_id: val }))
            }
            allowClear
            showSearch
            filterOption={(input, option) =>
              (option?.label ?? '')
                .toLowerCase()
                .includes(input.toLowerCase())
            }
            options={orgOptions.map((org) => ({
              label: org.name,
              value: org.id,
            }))}
          />
        )}
        <Select
          style={{ width: 140 }}
          placeholder="角色"
          value={searchParams.role}
          onChange={(val) =>
            setSearchParams((prev) => ({ ...prev, role: val }))
          }
          allowClear
          options={Object.entries(ROLE_MAP).map(([key, label]) => ({
            label,
            value: key,
          }))}
        />
        <Select
          style={{ width: 140 }}
          placeholder="状态"
          value={searchParams.status}
          onChange={(val) =>
            setSearchParams((prev) => ({ ...prev, status: val }))
          }
          allowClear
          options={Object.entries(STATUS_MAP).map(([key, { label }]) => ({
            label,
            value: key,
          }))}
        />
        <Button type="primary" onClick={handleSearch}>
          查询
        </Button>
        <Button onClick={handleReset}>重置</Button>
        <div className="filter-spacer" />
        {isAdmin && (
          <>
            <Button
              icon={<ImportOutlined />}
              onClick={() => setImportModalVisible(true)}
            >
              批量导入
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={openCreateModal}
            >
              新增人员
            </Button>
          </>
        )}
      </div>

      {/* ── Table ──────────────────────────────── */}
      <div className="table-card">
        <Table<UserRecord>
          rowKey="id"
          columns={columns}
          dataSource={dataSource}
          loading={loading}
          scroll={{ x: 1130 }}
          onChange={handleTableChange}
          locale={{ emptyText: <Empty description="暂无人员数据" /> }}
          pagination={{
            current: searchParams.page,
            pageSize: searchParams.page_size,
            total,
            showSizeChanger: true,
            showQuickJumper: true,
            showTotal: (t) => `共 ${t} 条记录`,
            pageSizeOptions: ['10', '20', '50', '100'],
          }}
        />
      </div>

      {/* ── Create / Edit Modal ────────────────── */}
      <Modal
        title={editingRecord ? '编辑人员' : '新增人员'}
        open={modalVisible}
        onOk={handleModalOk}
        onCancel={() => setModalVisible(false)}
        confirmLoading={submitting}
        okText="保存"
        cancelText="取消"
        width={640}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          style={{ marginTop: 16 }}
          initialValues={{ ...DEFAULT_FORM_VALUES, org_id: user?.org_id ?? null }}
        >
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="username"
                label="用户名"
                rules={[{ required: true, message: '请输入用户名' }]}
              >
                <Input
                  placeholder="请输入用户名"
                  maxLength={30}
                  disabled={!!editingRecord}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="real_name"
                label="姓名"
                rules={[{ required: true, message: '请输入姓名' }]}
              >
                <Input placeholder="请输入真实姓名" maxLength={20} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            {isAdmin && (
              <Col span={12}>
                <Form.Item
                  name="password"
                  label={editingRecord ? '密码（留空不修改）' : '密码'}
                  rules={
                    editingRecord
                      ? []
                      : [{ required: true, message: '请输入密码' }]
                  }
                >
                  <Input.Password
                    placeholder={
                      editingRecord ? '留空则不修改密码' : '请输入密码'
                    }
                    maxLength={32}
                  />
                </Form.Item>
              </Col>
            )}
            <Col span={12}>
              <Form.Item
                name="phone"
                label="手机号"
                rules={[
                  { pattern: /^1[3-9]\d{9}$/, message: '请输入有效的手机号' },
                ]}
              >
                <Input placeholder="请输入手机号" maxLength={11} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="gender" label="性别">
                <Radio.Group>
                  <Radio value="male">男</Radio>
                  <Radio value="female">女</Radio>
                </Radio.Group>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="email"
                label="邮箱"
                rules={[{ type: 'email', message: '请输入有效的邮箱地址' }]}
              >
                <Input placeholder="请输入邮箱" maxLength={60} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="org_id"
                label="所属组织"
                rules={[{ required: true, message: '请选择所属组织' }]}
              >
                <Select
                  placeholder="请选择所属组织"
                  disabled={!isAdmin}
                  showSearch
                  filterOption={(input, option) =>
                    (option?.label ?? '')
                      .toLowerCase()
                      .includes(input.toLowerCase())
                  }
                  options={orgOptions.map((org) => ({
                    label: org.name,
                    value: org.id,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="role"
                label="角色"
                rules={[{ required: true, message: '请选择角色' }]}
              >
                <Select placeholder="请选择角色" disabled={!isAdmin}>
                  {Object.entries(ROLE_MAP).map(([key, label]) => (
                    <Select.Option key={key} value={key}>
                      {label}
                    </Select.Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
            {editingRecord && (
              <Col span={12}>
                <Form.Item name="status" label="状态">
                  <Select disabled={!isAdmin}>
                    <Select.Option value="active">正常</Select.Option>
                    <Select.Option value="inactive">停用</Select.Option>
                  </Select>
                </Form.Item>
              </Col>
            )}
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="party_join_date" label="入党时间">
                <DatePicker
                  style={{ width: '100%' }}
                  placeholder="请选择入党时间"
                />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="remark" label="备注">
            <Input.TextArea
              placeholder="请输入备注信息"
              rows={3}
              maxLength={200}
              showCount
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* ── Batch Import Modal ─────────────────── */}
      <Modal
        title="批量导入人员"
        open={importModalVisible}
        onOk={handleImport}
        onCancel={() => {
          setImportModalVisible(false)
          setFileList([])
        }}
        confirmLoading={uploading}
        okText="开始导入"
        cancelText="取消"
        width={520}
        destroyOnHidden
      >
        <div style={{ padding: '24px 0' }}>
          <Upload.Dragger {...uploadProps}>
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">点击或拖拽文件到此区域上传</p>
            <p className="ant-upload-hint">
              支持 .xlsx、.xls、.csv 格式，单次导入不超过 10MB
            </p>
          </Upload.Dragger>
          <div style={{ marginTop: 16, display: 'flex', gap: 12, alignItems: 'center' }}>
            <Button icon={<DownloadOutlined />} onClick={downloadTemplate}>
              下载导入模板
            </Button>
            <span style={{ color: token.colorTextTertiary, fontSize: 12 }}>先下载模板，按格式填写后上传</span>
          </div>
          <div style={{ marginTop: 12, color: token.colorTextSecondary, fontSize: 13 }}>
            <p>导入说明：</p>
            <ul style={{ paddingLeft: 18 }}>
              <li>第一行应为表头，包含：用户名、姓名、性别、手机号、邮箱、角色、所属组织、入党时间、备注</li>
              <li>用户名和姓名为必填项</li>
              <li>导入后默认密码为身份证后6位或123456</li>
              <li>如遇重复用户名将自动跳过</li>
            </ul>
          </div>
        </div>
      </Modal>
    </div>
  )
}
