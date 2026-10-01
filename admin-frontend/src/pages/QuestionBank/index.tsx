import { useState, useEffect, useCallback } from 'react'
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  Upload,
  Popconfirm,
  Space,
  message,
  Row,
  Col,
  Tooltip,
  App,
} from 'antd'
import {
  PlusOutlined,
  UploadOutlined,
  DownloadOutlined,
  EditOutlined,
  DeleteOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { questionAPI } from '../../services/question'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'

const { TextArea } = Input

interface QuestionCategory {
  id: number
  name: string
}

interface Question {
  id: number
  stem: string
  question_type: 'single_choice' | 'multi_choice' | 'true_false'
  category_id: number
  category_name: string
  difficulty: 'easy' | 'medium' | 'hard'
  options: { key: string; text: string }[]
  answer: string | string[]
  analysis: string
  score: number
  status: string
  created_at: string
}

const QUESTION_TYPE_OPTIONS = [
  { label: '单选题', value: 'single_choice' },
  { label: '多选题', value: 'multi_choice' },
  { label: '判断题', value: 'true_false' },
]

const DIFFICULTY_OPTIONS = [
  { label: '简单', value: 'easy' },
  { label: '中等', value: 'medium' },
  { label: '困难', value: 'hard' },
]

/** 题型 → 胶囊色调。原实现用 antd 预设色名（orange 不在设计规范内），
 *  这里映射到固定档位；题型属于分类而非状态，渲染时不带圆点。 */
const QUESTION_TYPE_TONE: Record<string, PillTone> = {
  single_choice: 'blue',
  multi_choice: 'gold',
  true_false: 'green',
}

const QUESTION_TYPE_LABEL: Record<string, string> = {
  single_choice: '单选',
  multi_choice: '多选',
  true_false: '判断',
}

/** 难度 → 胶囊色调（同为分类语义，渲染时不带圆点） */
const DIFFICULTY_TONE: Record<string, PillTone> = {
  easy: 'green',
  medium: 'gold',
  hard: 'red',
}

const DIFFICULTY_LABEL: Record<string, string> = {
  easy: '简单',
  medium: '中等',
  hard: '困难',
}

const OPTION_LABELS = ['A', 'B', 'C', 'D']

export default function QuestionBank() {
  const { modal } = App.useApp()

  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<Question[]>([])
  const [total, setTotal] = useState(0)
  const [pagination, setPagination] = useState({ page: 1, page_size: 10 })
  const [filters, setFilters] = useState<{
    question_type?: string
    category_id?: number
    difficulty?: string
    keyword?: string
  }>({})
  const [categories, setCategories] = useState<QuestionCategory[]>([])

  // Modal state
  const [modalOpen, setModalOpen] = useState(false)
  const [editingRecord, setEditingRecord] = useState<Question | null>(null)
  const [modalLoading, setModalLoading] = useState(false)
  const [form] = Form.useForm()

  // Batch selection
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([])

  // Batch import modal
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importLoading, setImportLoading] = useState(false)

  // ==================== Data Loading ====================

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const params: any = { ...pagination, ...filters }
      // Remove undefined values
      Object.keys(params).forEach((k) => {
        if (params[k] === undefined || params[k] === '') delete params[k]
      })
      const responseData = await questionAPI.getList(params)
      if (responseData) {
        setData(responseData?.items || responseData || [])
        setTotal(responseData.total || 0)
      }
    } catch (err: any) {
      message.error('加载题库失败: ' + (err?.message || '未知错误'))
    } finally {
      setLoading(false)
    }
  }, [pagination, filters])

  const loadCategories = async () => {
    try {
      const responseData = await questionAPI.getCategories()
      if (responseData) {
        setCategories(responseData?.items || responseData || [])
      }
    } catch (err: any) {
      console.error('加载题目分类失败', err)
      message.error('加载题目分类失败: ' + (err?.response?.data?.detail || err?.message || '网络错误'))
    }
  }

  useEffect(() => {
    loadData()
    loadCategories()
  }, [loadData])

  // ==================== Handlers ====================

  const handleSearch = () => {
    setPagination((p) => ({ ...p, page: 1 }))
    loadData()
  }

  const handleReset = () => {
    setFilters({})
    setPagination({ page: 1, page_size: 10 })
  }

  const handleTableChange = (pag: any) => {
    setPagination({ page: pag.current || 1, page_size: pag.pageSize || 10 })
  }

  const handleAdd = () => {
    setEditingRecord(null)
    form.resetFields()
    form.setFieldsValue({
      score: 1,
      question_type: undefined,
      difficulty: 'easy',
      options: [
        { key: 'A', text: '' },
        { key: 'B', text: '' },
        { key: 'C', text: '' },
        { key: 'D', text: '' },
      ],
    })
    setModalOpen(true)
  }

  const handleEdit = async (record: Question) => {
    setEditingRecord(record)
    try {
      const detail = await questionAPI.getById(record.id)
      // For multi_choice: split "A,B" → ['A','B'] for Select mode="multiple"
      let answerValue = detail.answer
      if (detail.question_type === 'multi_choice' && typeof detail.answer === 'string') {
        answerValue = detail.answer.split(',').filter(Boolean)
      } else if (detail.question_type === 'true_false' && detail.answer) {
        answerValue = Array.isArray(detail.answer) ? detail.answer[0] : detail.answer
      }

      // Ensure true_false has standard options
      const formOptions = detail.question_type === 'true_false'
        ? [{ key: '正确', text: '正确' }, { key: '错误', text: '错误' }]
        : (detail.options?.length ? detail.options : [
            { key: 'A', text: '' },
            { key: 'B', text: '' },
            { key: 'C', text: '' },
            { key: 'D', text: '' },
          ])

      form.setFieldsValue({
        ...detail,
        options: formOptions,
        answer: answerValue,
      })
      setModalOpen(true)
    } catch {
      // Fallback: use table data
      form.setFieldsValue({
        ...record,
        answer: record.question_type === 'true_false' && record.answer
          ? (Array.isArray(record.answer) ? record.answer[0] : record.answer)
          : record.answer,
      })
      setModalOpen(true)
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await questionAPI.delete(id)
      message.success('删除成功')
      setSelectedRowKeys([])
      loadData()
    } catch (err: any) {
      message.error('删除失败: ' + (err?.message || '未知错误'))
    }
  }

  const handleBatchDelete = () => {
    modal.confirm({
      title: '批量删除',
      content: `确定删除选中的 ${selectedRowKeys.length} 道题目吗？此操作不可恢复。`,
      okText: '确定删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await questionAPI.batchDelete(selectedRowKeys as number[])
          message.success(`成功删除 ${selectedRowKeys.length} 道题目`)
          setSelectedRowKeys([])
          loadData()
        } catch (err: any) {
          message.error('批量删除失败: ' + (err?.message || '未知错误'))
        }
      },
    })
  }

  const handleModalOk = async () => {
    try {
      const values = await form.validateFields()
      setModalLoading(true)

      // Build payload
      const payload: any = { ...values }
      // Ensure score is a number
      payload.score = Number(payload.score) || 1

      // True_false: auto-set standard options (form doesn't show options field)
      if (payload.question_type === 'true_false') {
        payload.options = [
          { key: '正确', text: '正确' },
          { key: '错误', text: '错误' },
        ]
        if (Array.isArray(payload.answer)) {
          payload.answer = payload.answer[0]
        }
      }

      // Multi_choice: Ant Design Select mode="multiple" returns array ['A','B'] → backend expects "A,B"
      if (payload.question_type === 'multi_choice' && Array.isArray(payload.answer)) {
        payload.answer = payload.answer.join(',')
      }

      if (editingRecord) {
        await questionAPI.update(editingRecord.id, payload)
        message.success('更新成功')
      } else {
        await questionAPI.create(payload)
        message.success('创建成功')
      }
      setModalOpen(false)
      form.resetFields()
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return // Ant Form validation error
      message.error('保存失败: ' + (err?.message || '未知错误'))
    } finally {
      setModalLoading(false)
    }
  }

  const handleModalCancel = () => {
    setModalOpen(false)
    form.resetFields()
    setEditingRecord(null)
  }

  // ==================== Batch Import ====================

  const handleImport = async () => {
    if (!importFile) {
      message.warning('请选择要上传的文件')
      return
    }
    setImportLoading(true)
    try {
      const formData = new FormData()
      formData.append('file', importFile)
      const result = await questionAPI.batchImport(formData)
      const { success, total, errors } = result || {}
      if (errors && errors.length > 0) {
        message.warning(
          `导入完成：共 ${total} 条，成功 ${success} 条，失败 ${errors.length} 条`
        )
        // Show first few errors
        const errorDetails = errors.slice(0, 5).map(
          (e: any) => `第${e.row}行: ${e.error}`
        ).join('\n')
        if (errorDetails) {
          modal.warning({
            title: '部分导入失败',
            content: (
              <div style={{ whiteSpace: 'pre-line', fontSize: 13 }}>
                {errorDetails}
                {errors.length > 5 && `\n... 还有 ${errors.length - 5} 条错误`}
              </div>
            ),
          })
        }
      } else {
        message.success(`导入成功：共 ${total} 条`)
      }
      setImportModalOpen(false)
      setImportFile(null)
      loadData()
    } catch (err: any) {
      const detail = err?.response?.data?.detail || err?.message || '未知错误'
      message.error('导入失败: ' + detail)
    } finally {
      setImportLoading(false)
    }
  }

  const handleDownloadTemplate = async () => {
    try {
      const response = await questionAPI.downloadTemplate()
      // Create blob URL and trigger download
      const url = window.URL.createObjectURL(new Blob([response as any]))
      const link = document.createElement('a')
      link.href = url
      link.download = 'question_import_template.xlsx'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch (err: any) {
      message.error('下载模板失败: ' + (err?.message || '未知错误'))
    }
  }

  // ==================== Question type watch ====================

  const questionType = Form.useWatch('question_type', form)

  // ==================== Columns ====================

  const columns: ColumnsType<Question> = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 60,
    },
    {
      title: '题目内容',
      dataIndex: 'stem',
      key: 'stem',
      ellipsis: true,
      width: 280,
      render: (text: string) => (
        <Tooltip title={text}>
          <span>
            {text && text.length > 80 ? text.substring(0, 80) + '...' : text}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '题型',
      dataIndex: 'question_type',
      key: 'question_type',
      width: 90,
      render: (type: string) => (
        <StatusPill tone={QUESTION_TYPE_TONE[type] ?? 'gray'} noDot>
          {QUESTION_TYPE_LABEL[type] || type}
        </StatusPill>
      ),
    },
    {
      title: '分类',
      dataIndex: 'category_name',
      key: 'category_name',
      width: 100,
    },
    {
      title: '难度',
      dataIndex: 'difficulty',
      key: 'difficulty',
      width: 80,
      render: (d: string) => (
        <StatusPill tone={DIFFICULTY_TONE[d] ?? 'gray'} noDot>
          {DIFFICULTY_LABEL[d] || d}
        </StatusPill>
      ),
    },
    {
      title: '分值',
      dataIndex: 'score',
      key: 'score',
      width: 70,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 80,
      render: (s: string) =>
        s === 'active' ? (
          <StatusPill tone="green">启用</StatusPill>
        ) : (
          <StatusPill tone="red">禁用</StatusPill>
        ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_: any, record: Question) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
          >
            编辑
          </Button>
          <Popconfirm
            title="确定删除该题目?"
            description="删除后不可恢复"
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
    },
  ]

  // ==================== Filter bar ====================

  const filterBar = (
    <div className="filter-bar">
      <Select
        placeholder="题目类型"
        allowClear
        style={{ width: 120 }}
        value={filters.question_type}
        onChange={(v) => setFilters((f) => ({ ...f, question_type: v }))}
        options={QUESTION_TYPE_OPTIONS}
      />
      <Select
        placeholder="题目分类"
        allowClear
        style={{ width: 150 }}
        value={filters.category_id}
        onChange={(v) => setFilters((f) => ({ ...f, category_id: v }))}
        options={categories.map((c) => ({ label: c.name, value: c.id }))}
      />
      <Select
        placeholder="难度"
        allowClear
        style={{ width: 100 }}
        value={filters.difficulty}
        onChange={(v) => setFilters((f) => ({ ...f, difficulty: v }))}
        options={DIFFICULTY_OPTIONS}
      />
      <Input
        placeholder="关键字搜索"
        allowClear
        style={{ width: 200 }}
        value={filters.keyword}
        onChange={(e) => setFilters((f) => ({ ...f, keyword: e.target.value }))}
        onPressEnter={handleSearch}
        prefix={<SearchOutlined />}
      />
      <Button type="primary" onClick={handleSearch}>
        查询
      </Button>
      <Button onClick={handleReset}>重置</Button>
    </div>
  )

  // ==================== Render ====================

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow="Question Bank / 题库管理"
        title="题库"
        subtitle={`管理全部题目与分类，共 ${total} 道题。`}
        actions={
          <>
            {selectedRowKeys.length > 0 && (
              <Button danger icon={<DeleteOutlined />} onClick={handleBatchDelete}>
                删除选中({selectedRowKeys.length})
              </Button>
            )}
            <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>
              添加题目
            </Button>
            <Button icon={<UploadOutlined />} onClick={() => setImportModalOpen(true)}>
              批量导入
            </Button>
          </>
        }
      />

      {filterBar}

      <div className="table-card">
        <Table
          rowKey="id"
          columns={columns}
          dataSource={data}
          loading={loading}
          scroll={{ x: 1000 }}
          rowSelection={{
            selectedRowKeys,
            onChange: (keys) => setSelectedRowKeys(keys),
          }}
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

      {/* ===== Add / Edit Modal ===== */}
      <Modal
        title={editingRecord ? '编辑题目' : '添加题目'}
        open={modalOpen}
        onOk={handleModalOk}
        onCancel={handleModalCancel}
        confirmLoading={modalLoading}
        width={800}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item
                name="question_type"
                label="题型"
                rules={[{ required: true, message: '请选择题型' }]}
              >
                <Select
                  placeholder="请选择题型"
                  options={QUESTION_TYPE_OPTIONS}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="category_id"
                label="分类"
                rules={[{ required: true, message: '请选择分类' }]}
              >
                <Select
                  placeholder="请选择分类"
                  options={categories.map((c) => ({ label: c.name, value: c.id }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="difficulty"
                label="难度"
                rules={[{ required: true, message: '请选择难度' }]}
              >
                <Select placeholder="请选择难度" options={DIFFICULTY_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="stem"
            label="题目内容"
            rules={[{ required: true, message: '请输入题目内容' }]}
          >
            <TextArea rows={3} placeholder="请输入题目内容" />
          </Form.Item>

          {/* Dynamic options area */}
          {questionType === 'single_choice' || questionType === 'multi_choice' ? (
            <Form.List name="options">
              {(fields, { add, remove }) => (
                <>
                  {fields.map(({ key, name, ...rest }, index) => (
                    <Row key={key} gutter={12} align="middle" style={{ marginBottom: 8 }}>
                      <Col flex="40px">
                        <StatusPill tone="gray" noDot style={{ marginTop: 4 }}>
                          {OPTION_LABELS[index]}
                        </StatusPill>
                      </Col>
                      <Col flex="auto">
                        <Form.Item
                          {...rest}
                          name={[name, 'text']}
                          noStyle
                          rules={[{ required: true, message: '请输入选项内容' }]}
                        >
                          <Input placeholder={`选项 ${OPTION_LABELS[index]} 内容`} />
                        </Form.Item>
                      </Col>
                      {fields.length > 2 && (
                        <Col>
                          <Button
                            type="link"
                            danger
                            size="small"
                            onClick={() => remove(name)}
                          >
                            删除
                          </Button>
                        </Col>
                      )}
                    </Row>
                  ))}
                  {fields.length < 8 && (
                    <Button
                      type="dashed"
                      onClick={() => add({ key: OPTION_LABELS[fields.length], text: '' })}
                      block
                      style={{ marginBottom: 12 }}
                    >
                      添加选项
                    </Button>
                  )}
                </>
              )}
            </Form.List>
          ) : null}

          {/* Answer field */}
          {questionType === 'single_choice' ? (
            <Form.Item
              name="answer"
              label="正确答案"
              rules={[{ required: true, message: '请选择正确答案' }]}
            >
              <Select placeholder="请选择正确答案">
                {OPTION_LABELS.map((l) => (
                  <Select.Option key={l} value={l}>
                    {l}
                  </Select.Option>
                ))}
              </Select>
            </Form.Item>
          ) : questionType === 'multi_choice' ? (
            <Form.Item
              name="answer"
              label="正确答案（多选）"
              rules={[{ required: true, message: '请选择正确答案' }]}
            >
              <Select mode="multiple" placeholder="请选择正确答案（可多选）">
                {OPTION_LABELS.map((l) => (
                  <Select.Option key={l} value={l}>
                    {l}
                  </Select.Option>
                ))}
              </Select>
            </Form.Item>
          ) : questionType === 'true_false' ? (
            <Form.Item
              name="answer"
              label="正确答案"
              rules={[{ required: true, message: '请选择正确答案' }]}
            >
              <Select placeholder="请选择正确答案">
                <Select.Option value="正确">正确</Select.Option>
                <Select.Option value="错误">错误</Select.Option>
              </Select>
            </Form.Item>
          ) : null}

          <Form.Item name="analysis" label="题目解析">
            <TextArea rows={3} placeholder="请输入题目解析" />
          </Form.Item>

          <Form.Item name="score" label="分值">
            <InputNumber min={0} max={100} style={{ width: '100%' }} placeholder="默认1分" />
          </Form.Item>
        </Form>
      </Modal>

      {/* ===== Batch Import Modal ===== */}
      <Modal
        title="批量导入题目"
        open={importModalOpen}
        onOk={handleImport}
        onCancel={() => {
          setImportModalOpen(false)
          setImportFile(null)
        }}
        confirmLoading={importLoading}
        okText="开始导入"
        cancelText="取消"
      >
        <div style={{ padding: '16px 0' }}>
          <Upload
            accept=".xlsx,.xls"
            maxCount={1}
            beforeUpload={(file) => {
              setImportFile(file)
              return false // Prevent auto upload
            }}
            onRemove={() => setImportFile(null)}
            fileList={importFile ? [importFile as any] : []}
          >
            <Button icon={<UploadOutlined />}>选择Excel文件</Button>
          </Upload>
          <div style={{ marginTop: 16 }}>
            <Button
              type="link"
              icon={<DownloadOutlined />}
              onClick={handleDownloadTemplate}
            >
              下载导入模板
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
