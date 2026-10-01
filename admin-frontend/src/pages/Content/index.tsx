import { useEffect, useState, useCallback } from 'react'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
dayjs.extend(utc)
dayjs.extend(timezone)
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  Radio,
  Switch,
  Upload,
  Popconfirm,
  Space,
  Tabs,
  message,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  EyeOutlined,
  SendOutlined,
  StopOutlined,
  UploadOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { contentAPI, uploadAPI } from '../../services/content'
import request from '../../services/request'
import { CONTENT_TYPE_MAP } from '../../utils/constants'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'

// ---- Types ----
interface ContentItem {
  id: number
  title: string
  content_type: 'article' | 'video'
  category_id?: number
  category_name?: string
  status: 'draft' | 'published' | 'archived'
  is_public: boolean
  view_count: number
  body_text?: string
  video_url?: string
  video_duration?: number
  cover_image_url?: string
  summary?: string
  source?: string
  tag_ids?: number[]
  created_at: string
  updated_at?: string
}

interface CategoryOption {
  id: number
  name: string
}

interface TagOption {
  id: number
  name: string
}

/** 状态 → 胶囊色调。原实现是 antd 预设色名（draft=default / published=green /
 *  archived=red），此处映射到设计规范固定五档，保持全站同一状态同一色。 */
const statusToneMap: Record<string, PillTone> = {
  draft: 'gray',
  published: 'green',
  archived: 'red',
}
const statusLabelMap: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
}
/** 内容类型 → 胶囊色调（非状态标签，渲染时不带圆点） */
const contentTypeToneMap: Record<string, PillTone> = {
  article: 'blue',
  video: 'green',
}

export default function Content() {
  // ---- Data ----
  const [data, setData] = useState<ContentItem[]>([])
  const [loading, setLoading] = useState(false)
  const [total, setTotal] = useState(0)
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10 })

  // Filter / search
  const [keyword, setKeyword] = useState('')
  const [filterCategory, setFilterCategory] = useState<number | undefined>(undefined)
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined)
  const [activeTab, setActiveTab] = useState<string>('all')

  // Modal
  const [modalOpen, setModalOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<ContentItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [detectLoading, setDetectLoading] = useState(false)
  const [form] = Form.useForm()
  const [formContentType, setFormContentType] = useState<'article' | 'video'>('article')

  // Options
  const [categories, setCategories] = useState<CategoryOption[]>([])
  const [tags, setTags] = useState<TagOption[]>([])

  // ---- Fetch helpers ----
  const fetchCategories = useCallback(async () => {
    try {
      const res = await request.get('/categories')
      setCategories(res || [])
    } catch (err: any) {
      console.error('加载分类失败', err)
      message.error('加载分类失败: ' + (err?.response?.data?.detail || err?.message || '未知错误'))
    }
  }, [])

  const fetchTags = useCallback(async () => {
    try {
      const res = await request.get('/tags')
      setTags(res || [])
    } catch (err: any) {
      console.error('加载标签失败', err)
    }
  }, [])

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {
      const params: any = {
        page: pagination.page,
        pageSize: pagination.pageSize,
      }
      if (keyword) params.keyword = keyword
      if (filterCategory !== undefined) params.category_id = filterCategory
      if (filterStatus) params.status = filterStatus
      if (activeTab !== 'all') params.content_type = activeTab

      const res = await contentAPI.getList(params)
      const list = res?.items || res || []
      const t = res?.total ?? list.length
      setData(list)
      setTotal(t)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '获取内容列表失败')
    } finally {
      setLoading(false)
    }
  }, [pagination, keyword, filterCategory, filterStatus, activeTab])

  useEffect(() => {
    fetchCategories()
    fetchTags()
  }, [fetchCategories, fetchTags])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // ---- Table columns ----
  const columns: ColumnsType<ContentItem> = [
    {
      title: '标题',
      dataIndex: 'title',
      key: 'title',
      width: 220,
      ellipsis: true,
      render: (text: string, record: ContentItem) => (
        <a onClick={() => message.info(`查看内容详情: ${record.id}`)}>{text}</a>
      ),
    },
    {
      title: '类型',
      dataIndex: 'content_type',
      key: 'content_type',
      width: 80,
      render: (t: string) => (
        <StatusPill tone={contentTypeToneMap[t] || 'gray'} noDot>
          {CONTENT_TYPE_MAP[t] || t}
        </StatusPill>
      ),
    },
    {
      title: '分类',
      dataIndex: 'category_name',
      key: 'category_name',
      width: 100,
      render: (v: string) => v || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (s: string) => (
        <StatusPill tone={statusToneMap[s] || 'gray'}>
          {statusLabelMap[s] || s}
        </StatusPill>
      ),
    },
    {
      title: '公开',
      dataIndex: 'is_public',
      key: 'is_public',
      width: 70,
      align: 'center',
      render: (v: boolean) =>
        v ? (
          <CheckCircleOutlined style={{ color: 'var(--c-success)' }} />
        ) : (
          <CloseCircleOutlined style={{ color: 'var(--c-text-faint)' }} />
        ),
    },
    {
      title: '浏览量',
      dataIndex: 'view_count',
      key: 'view_count',
      width: 80,
      align: 'right',
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      render: (v: string) => v ? dayjs.utc(v).local().format('YYYY-MM-DD HH:mm:ss') : '-',
      width: 170,
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      fixed: 'right',
      render: (_: any, record: ContentItem) => (
        <Space size="small">
          <Button
            size="small"
            type="link"
            icon={<EditOutlined />}
            onClick={() => openEditModal(record)}
          >
            编辑
          </Button>
          {record.status === 'draft' && (
            <Popconfirm
              title="确定发布该内容？"
              onConfirm={() => handlePublish(record.id)}
            >
              <Button size="small" type="link" icon={<SendOutlined />}>
                发布
              </Button>
            </Popconfirm>
          )}
          {record.status === 'published' && (
            <Popconfirm
              title="确定归档该内容？"
              onConfirm={() => handleArchive(record.id)}
            >
              <Button size="small" type="link" icon={<StopOutlined />}>
                归档
              </Button>
            </Popconfirm>
          )}
          {record.status === 'archived' && (
            <Popconfirm
              title="确定重新发布该内容？"
              onConfirm={() => handleRepublish(record.id)}
            >
              <Button size="small" type="link" icon={<SendOutlined />}>
                重新发布
              </Button>
            </Popconfirm>
          )}
          <Popconfirm
            title="确定删除该内容？"
            onConfirm={() => handleDelete(record.id)}
          >
            <Button size="small" type="link" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  // ---- Actions ----
  const openCreateModal = () => {
    setEditingItem(null)
    setFormContentType('article')
    form.resetFields()
    form.setFieldsValue({ content_type: 'article', is_public: true, status: 'draft' })
    setModalOpen(true)
  }

  const openEditModal = (item: ContentItem) => {
    setEditingItem(item)
    setFormContentType(item.content_type || 'article')
    form.setFieldsValue({
      title: item.title,
      content_type: item.content_type,
      category_id: item.category_id,
      body_text: item.body_text,
      video_url: item.video_url,
      video_duration: item.video_duration,
      cover_image_url: item.cover_image_url,
      summary: item.summary,
      source: item.source,
      is_public: item.is_public,
      tag_ids: item.tag_ids,
    })
    setModalOpen(true)
  }

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields()
      setSubmitting(true)

      const payload = {
        ...values,
        content_type: values.content_type || formContentType,
      }

      if (editingItem) {
        await contentAPI.update(editingItem.id, payload)
        message.success('更新成功')
      } else {
        await contentAPI.create(payload)
        message.success('创建成功')
      }

      setModalOpen(false)
      form.resetFields()
      fetchData()
    } catch (e: any) {
      if (e?.errorFields) return // Validation error
      message.error(e?.response?.data?.message || '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await contentAPI.delete(id)
      message.success('删除成功')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '删除失败')
    }
  }

  const handlePublish = async (id: number) => {
    try {
      await contentAPI.publish(id)
      message.success('发布成功')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '发布失败')
    }
  }

  const handleArchive = async (id: number) => {
    try {
      await contentAPI.unpublish(id)
      message.success('归档成功')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '归档失败')
    }
  }

  const handleRepublish = async (id: number) => {
    try {
      await contentAPI.updateStatus(id, 'published')
      message.success('已重新发布')
      fetchData()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '重新发布失败')
    }
  }

  // ---- Table change ----
  const handleTableChange = (pag: any) => {
    setPagination({ page: pag.current || 1, pageSize: pag.pageSize || 10 })
  }

  // ---- Tabs ----
  const tabItems = [
    { key: 'all', label: '全部内容' },
    { key: 'article', label: '文章' },
    { key: 'video', label: '视频' },
  ]

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Content / 内容管理"
        title="内容库"
        subtitle={`维护文章与视频内容、分类归属与发布状态，共 ${total} 条。`}
        actions={
          <Button icon={<ReloadOutlined />} onClick={fetchData}>
            刷新
          </Button>
        }
      />

      {/* ── Filter Bar ─────────────────────────── */}
      <div className="filter-bar">
        <Input.Search
          placeholder="搜索标题"
          allowClear
          style={{ width: 220 }}
          onSearch={(v) => {
            setKeyword(v)
            setPagination((p) => ({ ...p, page: 1 }))
          }}
        />
        <Select
          placeholder="选择分类"
          allowClear
          style={{ width: 160 }}
          value={filterCategory}
          onChange={(v) => {
            setFilterCategory(v)
            setPagination((p) => ({ ...p, page: 1 }))
          }}
          options={categories.map((c) => ({ label: c.name, value: c.id }))}
        />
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
            { label: '已发布', value: 'published' },
            { label: '已归档', value: 'archived' },
          ]}
        />
        <div className="filter-spacer" />
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
          发布内容
        </Button>
      </div>

      {/* ── Tabs ───────────────────────────────── */}
      <Tabs
        activeKey={activeTab}
        onChange={(k) => {
          setActiveTab(k)
          setPagination((p) => ({ ...p, page: 1 }))
        }}
        items={tabItems}
      />

      {/* ── Table ──────────────────────────────── */}
      <div className="table-card">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          scroll={{ x: 1100 }}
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
        title={editingItem ? '编辑内容' : '发布内容'}
        open={modalOpen}
        onOk={handleSubmit}
        onCancel={() => {
          setModalOpen(false)
          form.resetFields()
        }}
        confirmLoading={submitting}
        width={720}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ content_type: 'article', is_public: true }}>
          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, message: '请输入标题' }]}
          >
            <Input placeholder="请输入标题" />
          </Form.Item>

          <Form.Item
            name="content_type"
            label="内容类型"
            rules={[{ required: true, message: '请选择内容类型' }]}
          >
            <Radio.Group
              onChange={(e) => setFormContentType(e.target.value)}
              disabled={!!editingItem}
            >
              <Radio value="article">文章</Radio>
              <Radio value="video">视频</Radio>
            </Radio.Group>
          </Form.Item>

          <Form.Item
            name="category_id"
            label="所属分类"
            rules={[{ required: true, message: '请选择分类' }]}
          >
            <Select
              placeholder="请选择分类"
              options={categories.map((c) => ({ label: c.name, value: c.id }))}
            />
          </Form.Item>

          {formContentType === 'article' && (
            <Form.Item
              name="body_text"
              label="正文内容"
              rules={[{ required: true, message: '请输入正文内容' }]}
              extra=""
            >
              <Input.TextArea rows={8} placeholder="请输入正文内容" />
            </Form.Item>
          )}

          {formContentType === 'video' && (
            <>
              <Form.Item
                name="video_url"
                label="视频地址"
                rules={[{ required: true, message: '请输入视频地址或上传视频文件' }]}
                extra="支持直接输入URL或上传视频文件（最大500MB）"
              >
                <Input placeholder="请输入视频URL（http/https）" />
              </Form.Item>
              <Form.Item label="上传视频文件">
                <Upload
                  accept=".mp4,.mov,.avi,.mkv,.webm,.flv"
                  maxCount={1}
                  showUploadList={{ showPreviewIcon: true, showRemoveIcon: true }}
                  customRequest={async (options: any) => {
                    const { file, onSuccess, onError, onProgress } = options
                    try {
                      const res = await uploadAPI.uploadVideo(file)
                      const updates: any = { video_url: res.url }
                      if (res.duration) {
                        updates.video_duration = res.duration
                        message.success(`视频上传成功，自动检测时长 ${res.duration} 秒`)
                      } else {
                        message.success(`视频上传成功: ${res.original_name || file.name}`)
                      }
                      form.setFieldsValue(updates)
                      onSuccess?.(res, file)
                    } catch (err: any) {
                      const errMsg = err?.response?.data?.detail || err?.message || '上传失败'
                      message.error(errMsg)
                      onError?.(err)
                    }
                  }}
                >
                  <Button icon={<UploadOutlined />}>上传视频</Button>
                </Upload>
              </Form.Item>
              <Form.Item label="视频时长（秒）">
                <div style={{ display: 'flex', gap: 8 }}>
                  <Form.Item name="video_duration" noStyle rules={[{ required: true, message: '请填写或检测视频时长' }]}>
                    <InputNumber min={0} placeholder="秒" style={{ flex: 1 }} />
                  </Form.Item>
                  <Button
                    htmlType="button"
                    loading={detectLoading}
                    onClick={async () => {
                      const videoUrl = form.getFieldValue('video_url')
                      if (!videoUrl) {
                        message.warning('请先填写视频URL')
                        return
                      }
                      setDetectLoading(true)
                      try {
                        const res = await request.get('/upload/detect-duration', { params: { url: videoUrl } })
                        form.setFieldsValue({ video_duration: res.duration })
                        message.success(`检测到视频时长 ${res.duration} 秒`)
                      } catch (e: any) {
                        message.error(e?.response?.data?.detail || e?.message || '检测失败')
                      } finally {
                        setDetectLoading(false)
                      }
                    }}
                  >
                    自动检测
                  </Button>
                </div>
              </Form.Item>
            </>
          )}

          <Form.Item name="cover_image_url" label="封面图片">
            <Input placeholder="图片URL或上传本地图片" />
          </Form.Item>
          <Form.Item label="上传封面图片">
            <Upload
              listType="picture-card"
              accept=".jpg,.jpeg,.png,.gif,.webp,.bmp"
              maxCount={1}
              showUploadList={{ showPreviewIcon: true, showRemoveIcon: true }}
              customRequest={async (options: any) => {
                const { file, onSuccess, onError } = options
                try {
                  const res = await uploadAPI.uploadImage(file)
                  form.setFieldsValue({ cover_image_url: res.url })
                  message.success(`封面上传成功: ${res.original_name || file.name}`)
                  onSuccess?.(res, file)
                } catch (err: any) {
                  const errMsg = err?.response?.data?.detail || err?.message || '上传失败'
                  message.error(errMsg)
                  onError?.(err)
                }
              }}
            >
              <div>
                <PlusOutlined />
                <div style={{ marginTop: 8 }}>上传封面</div>
              </div>
            </Upload>
          </Form.Item>

          <Form.Item name="summary" label="摘要">
            <Input.TextArea rows={3} placeholder="请输入内容摘要" />
          </Form.Item>

          <Form.Item name="source" label="来源">
            <Input placeholder="请输入来源" />
          </Form.Item>

          <Form.Item name="is_public" label="是否公开" valuePropName="checked">
            <Switch checkedChildren="是" unCheckedChildren="否" />
          </Form.Item>

          <Form.Item name="tag_ids" label="标签">
            <Select
              mode="multiple"
              placeholder="选择标签"
              options={tags.map((t) => ({ label: t.name, value: t.id }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
