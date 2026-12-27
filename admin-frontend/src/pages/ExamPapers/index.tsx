import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../../stores/authStore'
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
  Steps,
  Checkbox,
  Popconfirm,
  Space,
  App,
  Divider,
  Row,
  Col,
  Tooltip,
  Spin,
  Switch,
  Slider,
} from 'antd'
import {
  PlusOutlined,
  ThunderboltOutlined,
  ExperimentOutlined,
  BarChartOutlined,
  EditOutlined,
  DeleteOutlined,
  EyeOutlined,
  ReloadOutlined,
  SearchOutlined,
  CopyOutlined,
  ArrowRightOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table'
import { paperAPI, paperGroupAPI } from '../../services/paper'
import { questionAPI } from '../../services/question'
import { useScheduleList } from '../../hooks/useScheduleList'
import ManagementFilters, { type ManagementFilterValues } from '../../components/ManagementFilters'
import { MetricFailure } from '../../components/MetricFeedback'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'

const { TextArea } = Input

interface Paper {
  id: number
  title: string
  description: string
  total_score: number
  pass_score: number
  duration_minutes: number
  question_count: number
  status: string
  created_at: string
  questions?: PaperQuestion[]
}

interface PaperQuestion {
  id: number
  question_id: number
  stem: string
  question_type: string
  difficulty: string
  score: number
}

interface QuestionItem {
  held?: boolean
  id: number
  stem: string
  question_type: string
  category_name: string
  difficulty: string
  score: number
}

const QUESTION_PAGE_SIZE = 200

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

const QUESTION_TYPE_LABEL: Record<string, string> = {
  single_choice: '单选',
  multi_choice: '多选',
  true_false: '判断',
}

/** 题型 → 胶囊色调（非状态标签，渲染时不带圆点） */
const QUESTION_TYPE_TONE: Record<string, PillTone> = {
  single_choice: 'blue',
  multi_choice: 'gold',
  true_false: 'green',
}

/** 难度 → 胶囊色调（非状态标签，渲染时不带圆点） */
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

/** 蓝图段落（一个题型一段），与后端 GenerateSectionRequest 对应 */
interface PgSection {
  key: string
  question_type: 'single_choice' | 'multi_choice' | 'true_false'
  count: number
  total_score: number
  category_id?: number
  useDifficulty: boolean
  easy: number
  medium: number
  hard: number
}

const PG_TYPE_OPTIONS = [
  { label: '单选题', value: 'single_choice' },
  { label: '多选题', value: 'multi_choice' },
  { label: '判断题', value: 'true_false' },
]

/** 各段总分之和（保留 2 位，避免浮点误差） */
function sectionScoreSum(sections: PgSection[]): number {
  return Math.round(sections.reduce((s, x) => s + (Number(x.total_score) || 0), 0) * 100) / 100
}

/**
 * 单题分值能否用 0.01 精度均分。
 * 对应后端校验：cents % count != 0 时拒绝（试卷分数无法被题数整除），
 * 例如 20 道题共 30 分 → 每题 1.5 分，后端会 422。
 */
function perQuestionScore(total: number, count: number): { ok: boolean; value: number } {
  if (!count || count <= 0) return { ok: false, value: 0 }
  const cents = Math.round((Number(total) || 0) * 100)
  return { ok: cents % count === 0, value: cents / 100 / count }
}

function newPgSection(question_type: PgSection['question_type'] = 'single_choice'): PgSection {
  return {
    key: Math.random().toString(36).slice(2, 10),
    question_type,
    count: 10,
    total_score: 20,
    category_id: undefined,
    useDifficulty: false,
    easy: 0,
    medium: 0,
    hard: 0,
  }
}

function PassScoreSlider({
  value,
  onChange,
  max,
}: {
  value?: number
  onChange?: (v: number) => void
  max: number
}) {
  const safeMax = Math.max(1, Math.round(max || 0))
  const v = Math.min(Math.max(0, Number(value ?? 0)), safeMax)
  return (
    <Row gutter={12} align="middle">
      <Col flex="1">
        <Slider
          min={0}
          max={safeMax}
          step={1}
          value={v}
          onChange={(x) => onChange?.(Number(x) || 0)}
          marks={safeMax >= 10 ? { 0: '0', [Math.round(safeMax * 0.6)]: '60%', [safeMax]: String(safeMax) } : undefined}
        />
      </Col>
      <Col>
        <InputNumber
          min={0}
          max={safeMax}
          value={v}
          onChange={(x) => onChange?.(Number(x) || 0)}
          style={{ width: 96 }}
        />
      </Col>
    </Row>
  )
}

export default function ExamPapers({ toolOpen }: { toolOpen?: boolean } = {}) {
  const { message } = App.useApp()
  const navigate = useNavigate()
  const role = useAuthStore(s => s.user?.role)
  const canOptimize = role === 'admin' || role === 'super_admin'
  const openOptimizer = () => {
    setMethodPicking(false)
    navigate('/adaptive?tab=paper')
  }
  const [pagination, setPagination] = useState({ page: 1, page_size: 10 })
  const [filters, setFilters] = useState<ManagementFilterValues>({})
  const filtered = Object.values(filters).some(Boolean)

  // Create modal (step-based)
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [createStep, setCreateStep] = useState(0)
  const [createLoading, setCreateLoading] = useState(false)
  const [createForm] = Form.useForm()
  // Store step-0 form values so they survive Form unmount when switching to step 1
  const [createBasicInfo, setCreateBasicInfo] = useState<{
    title: string; description?: string; pass_score: number; duration_minutes: number
    shuffle_questions: boolean; shuffle_options: boolean
  } | null>(null)

  // Auto-generate modal
  const [autoModalOpen, setAutoModalOpen] = useState(false)
  const [autoLoading, setAutoLoading] = useState(false)
  const [autoTotalScore, setAutoTotalScore] = useState(0)
  const [autoForm] = Form.useForm()

  // 创建试卷时先选择组卷方式
  const [methodPicking, setMethodPicking] = useState(false)

  /**
   * 创建平行试卷（蓝图组卷）。
   * 与后端 PaperGroupGenerateRequest 一一对应：一次生成 1-20 套等值试卷。
   */
  const [parallelModalOpen, setParallelModalOpen] = useState(false)
  const [parallelLoading, setParallelLoading] = useState(false)
  const [parallelForm] = Form.useForm()
  const [pgSections, setPgSections] = useState<PgSection[]>([])

  const pgWatchTotal = Number(Form.useWatch('total_score', parallelForm)) || 0
  const pgWatchSetCount = Number(Form.useWatch('set_count', parallelForm)) || 1

  // Available questions for Transfer
  const [availableQuestions, setAvailableQuestions] = useState<QuestionItem[]>([])
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<number[]>([])
  const [questionScores, setQuestionScores] = useState<Record<number, number>>({})
  const [questionsLoading, setQuestionsLoading] = useState(false)

  const questionRequest = useRef(0)
  const [questionPage, setQuestionPage] = useState({ current: 1, total: 0 })
  const selectedStems = useRef(new Map<number, string>())
  // Filter for available questions
  const [qFilters, setQFilters] = useState<{ question_type?: string; keyword?: string }>({})

  // Edit modal (reuses create but simplified)
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [editingRecord, setEditingRecord] = useState<Paper | null>(null)
  const [editLoading, setEditLoading] = useState(false)
  const [editForm] = Form.useForm()

  // Expand detail
  const [expandedRowKeys, setExpandedRowKeys] = useState<number[]>([])
  const [detailQuestions, setDetailQuestions] = useState<Record<number, PaperQuestion[] | undefined>>({})
  const [detailLoading, setDetailLoading] = useState<Record<number, boolean>>({})

  // Categories for auto-generate and question filters
  const [categories, setCategories] = useState<{ id: number; name: string }[]>([])

  // Edit modal question management
  const [editQuestionIds, setEditQuestionIds] = useState<number[]>([])
  const [editQuestionScores, setEditQuestionScores] = useState<Record<number, number>>({})
  const editRequest = useRef(0)
  const initialQuestionIds = useRef<number[] | null>(null)
  const [editQuestionsLoading, setEditQuestionsLoading] = useState(false)

  // ==================== Data Loading ====================

  const loadPapers = useCallback((signal: AbortSignal) =>
    paperAPI.getList({ ...pagination, ...filters }, signal), [pagination, filters])
  const { data, total, loading, error, reload: loadData } = useScheduleList<Paper>(
    loadPapers, '加载试卷列表失败', { enabled: !toolOpen, pagination, setPagination },
  )

  useEffect(() => { loadCategories() }, [])

  // Load available questions when entering step 1 of create modal
  useEffect(() => {
    if (createModalOpen && createStep === 1) {
      loadAvailableQuestions()
    }
  }, [createModalOpen, createStep])

  const loadCategories = async () => {
    try {
      const res = await questionAPI.getCategories()
      setCategories(res || [])
    } catch {
      // ignore
    }
  }

  const loadAvailableQuestions = async (
    overrides?: { question_type?: string; keyword?: string }, page = 1,
  ) => {
    const request = ++questionRequest.current
    setQuestionsLoading(true)
    try {
      const result = await questionAPI.getList({ ...qFilters, ...overrides, page, page_size: QUESTION_PAGE_SIZE })
      if (request !== questionRequest.current) return
      const rows = Array.isArray(result) ? result : result?.items
      if (!Array.isArray(rows)) throw new Error('题库数据格式异常')
      setAvailableQuestions(rows)
      setQuestionPage({ current: page, total: result?.total ?? rows.length })
    } catch (err: any) {
      if (request !== questionRequest.current) return
      setAvailableQuestions([])
      message.error('加载题目失败: ' + (err?.message || '未知错误'))
    } finally {
      if (request === questionRequest.current) setQuestionsLoading(false)
    }
  }

  const questionPagination = {
    ...questionPage, pageSize: QUESTION_PAGE_SIZE, showSizeChanger: false, hideOnSinglePage: true,
    showTotal: (total: number) => `共 ${total} 道题`,
    onChange: (page: number) => loadAvailableQuestions(undefined, page),
  }

  // ==================== Handlers ====================

  const handleFiltersChange = useCallback((next: ManagementFilterValues) => {
    setFilters(next)
    setPagination(prev => ({ ...prev, page: 1 }))
    setExpandedRowKeys([])
  }, [])

  const handleTableChange = ({ current = 1, pageSize = pagination.page_size }: TablePaginationConfig) => {
    setPagination({ page: pageSize === pagination.page_size ? current : 1, page_size: pageSize })
  }

  // ===== Create Modal =====

  const handleOpenCreate = () => {
    selectedStems.current.clear()
    setQFilters({})
    setAvailableQuestions([])
    setCreateStep(0)
    createForm.resetFields()
    setCreateBasicInfo(null)
    setSelectedQuestionIds([])
    setQuestionScores({})
    setCreateModalOpen(true)
  }

  const handleCreateNext = async () => {
    if (createStep === 0) {
      try {
        // 这里需要第一步的全部字段，包括选填的描述和两项乱序设置。
        const values = await createForm.validateFields()
        // Save to state so values survive Form unmount when switching steps
        setCreateBasicInfo({
          title: values.title,
          description: values.description,
          pass_score: Number(values.pass_score),
          duration_minutes: Number(values.duration_minutes),
          // 乱序开关也在 step-0 表单里，同样需要带过来（否则切步后丢失）
          shuffle_questions: !!values.shuffle_questions,
          shuffle_options: !!values.shuffle_options,
        })
        setCreateStep(1)
      } catch {
        // Validation error
      }
    } else {
      // Step 2 → submit
      await handleCreateSubmit()
    }
  }

  const handleCreatePrev = () => {
    setCreateStep(0)
  }

  const handleCreateSubmit = async () => {
    if (!createBasicInfo) {
      message.error('请先填写试卷基本信息')
      setCreateStep(0)
      return
    }
    setCreateLoading(true)
    try {
      const questionsWithScores = selectedQuestionIds.map((qid) => ({
        question_id: qid,
        score: questionScores[qid] || 1,
      }))
      const payload = {
        title: createBasicInfo.title,
        description: createBasicInfo.description || null,
        pass_score: Number(createBasicInfo.pass_score),
        duration_minutes: Number(createBasicInfo.duration_minutes),
        question_ids: questionsWithScores,
        shuffle_questions: createBasicInfo.shuffle_questions,
        shuffle_options: createBasicInfo.shuffle_options,
      }
      await paperAPI.create(payload)
      message.success('试卷创建成功')
      setCreateModalOpen(false)
      createForm.resetFields()
      setSelectedQuestionIds([])
      setQuestionScores({})
      loadData()
    } catch (err: any) {
      message.error('创建失败: ' + (err?.message || '未知错误'))
    } finally {
      setCreateLoading(false)
    }
  }

  const recalcAutoTotal = (changed?: any, all?: any) => {
    const v = all || autoForm.getFieldsValue()
    const total =
      (Number(v.single_choice_count) || 0) * (Number(v.single_choice_score) || 0) +
      (Number(v.multi_choice_count) || 0) * (Number(v.multi_choice_score) || 0) +
      (Number(v.true_false_count) || 0) * (Number(v.true_false_score) || 0)
    setAutoTotalScore(total)
    const cur = v.pass_score
    if (cur !== undefined && cur !== null && cur !== '' && Number(cur) > total) {
      autoForm.setFieldsValue({ pass_score: total })
    } else if ((cur === undefined || cur === null || cur === '') && total > 0) {
      autoForm.setFieldsValue({ pass_score: Math.round(total * 0.6) })
    }
  }

  // ===== Auto Generate Modal =====

  const handleOpenAutoGenerate = () => {
    autoForm.resetFields()
    setAutoTotalScore(0)
    setAutoModalOpen(true)
  }

  const handleAutoGenerate = async () => {
    try {
      const values = await autoForm.validateFields()
      setAutoLoading(true)
      const total =
        (Number(values.single_choice_count) || 0) * (Number(values.single_choice_score) || 0) +
        (Number(values.multi_choice_count) || 0) * (Number(values.multi_choice_score) || 0) +
        (Number(values.true_false_count) || 0) * (Number(values.true_false_score) || 0)
      if (total > 0 && Number(values.pass_score) > total) {
        message.warning(`及格分数不能大于总分（${total} 分）`)
        return
      }
      const payload = {
        title: values.title,
        pass_score: values.pass_score,
        duration_minutes: values.duration_minutes,
        single_choice_count: values.single_choice_count || 0,
        multi_choice_count: values.multi_choice_count || 0,
        true_false_count: values.true_false_count || 0,
        single_choice_score: values.single_choice_score ?? 1,
        multi_choice_score: values.multi_choice_score ?? 1,
        true_false_score: values.true_false_score ?? 1,
        category_id: values.category_id,
        difficulties: values.difficulties || [],
      }
      await paperAPI.autoGenerate(payload)
      message.success('自动组卷成功')
      setAutoModalOpen(false)
      autoForm.resetFields()
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return
      message.error('自动组卷失败: ' + (err?.message || '未知错误'))
    } finally {
      setAutoLoading(false)
    }
  }

  // ===== 创建平行试卷（蓝图组卷）=====

  const handleOpenParallel = () => {
    parallelForm.resetFields()
    setPgSections([newPgSection('single_choice'), newPgSection('multi_choice'), newPgSection('true_false')])
    setParallelModalOpen(true)
  }

  const updatePgSection = (key: string, patch: Partial<PgSection>) => {
    setPgSections((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  }

  const handleParallelSubmit = async () => {
    try {
      const values = await parallelForm.validateFields()
      const totalScore = Number(values.total_score)
      const passScore = Number(values.pass_score)

      // 前端先按后端规则校验，避免提交后才 422
      if (passScore > totalScore) {
        message.error('及格分不能大于卷面满分')
        return
      }
      if (pgSections.length === 0) {
        message.error('至少需要一个题型段落')
        return
      }
      const sum = sectionScoreSum(pgSections)
      if (Math.abs(sum - totalScore) > 1e-6) {
        message.error(`各段总分之和(${sum})必须等于卷面满分(${totalScore})`)
        return
      }
      for (const s of pgSections) {
        if (!s.count || s.count <= 0) {
          message.error('每个题型的抽题数量必须大于 0')
          return
        }
        const per = perQuestionScore(s.total_score, s.count)
        if (!per.ok) {
          message.error(
            `${PG_TYPE_OPTIONS.find((t) => t.value === s.question_type)?.label}：${s.total_score} 分无法被 ${s.count} 道题均分（每道为 ${per.value} 分）`,
          )
          return
        }
        if (s.useDifficulty && s.easy + s.medium + s.hard !== s.count) {
          message.error(
            `${PG_TYPE_OPTIONS.find((t) => t.value === s.question_type)?.label}：难度配额之和(${s.easy + s.medium + s.hard})必须等于抽题数量(${s.count})`,
          )
          return
        }
      }

      setParallelLoading(true)
      const payload = {
        title: values.title,
        description: values.description || null,
        total_score: totalScore,
        pass_score: passScore,
        duration_minutes: Number(values.duration_minutes),
        set_count: Number(values.set_count) || 1,
        // 乱序设置写在组上，后端逐套下发
        shuffle_questions: !!values.shuffle_questions,
        shuffle_options: !!values.shuffle_options,
        sections: pgSections.map((s) => ({
          question_type: s.question_type,
          count: Number(s.count),
          total_score: Number(s.total_score),
          category_ids: s.category_id ? [s.category_id] : [],
          difficulty: s.useDifficulty
            ? { easy: Number(s.easy) || 0, medium: Number(s.medium) || 0, hard: Number(s.hard) || 0 }
            : null,
        })),
      }
      await paperGroupAPI.generate(payload)
      message.success(`已生成 ${payload.set_count} 套平行试卷`)
      setParallelModalOpen(false)
      parallelForm.resetFields()
      setPgSections([])
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return
      message.error('创建平行试卷失败: ' + (err?.message || '未知错误'))
    } finally {
      setParallelLoading(false)
    }
  }

  // ===== Edit =====

  const handleOpenEdit = async (record: Paper) => {
    const request = ++editRequest.current
    setQFilters({})
    setAvailableQuestions([])
    initialQuestionIds.current = null
    setEditQuestionIds([])
    setEditQuestionScores({})
    setEditingRecord(record)
    setEditModalOpen(true)
    editForm.setFieldsValue({
      title: record.title,
      description: record.description,
      pass_score: record.pass_score,
      duration_minutes: record.duration_minutes,
    })

    // Load existing questions and available questions for the edit modal
    setEditQuestionsLoading(true)
    try {
      // Load full paper detail (with questions)
      const detail = await paperAPI.getById(record.id)
      if (request !== editRequest.current) return
      if (!Array.isArray(detail?.questions)) throw new Error()
      const existingQuestions = detail.questions
      const ids = existingQuestions.map((q: PaperQuestion) => q.question_id)
      const scores: Record<number, number> = {}
      existingQuestions.forEach((q: PaperQuestion) => {
        scores[q.question_id] = q.score || 1
      })
      initialQuestionIds.current = ids
      setEditQuestionIds(ids)
      setEditQuestionScores(scores)

      // 新打开的编辑窗口从全部可选题目开始。
      loadAvailableQuestions({ question_type: undefined, keyword: undefined })
    } catch {
      if (request !== editRequest.current) return
      message.error('未能读取试卷原有题目，请重试。')
      setEditModalOpen(false)
      setEditingRecord(null)
    } finally {
      if (request === editRequest.current) setEditQuestionsLoading(false)
    }
  }

  const handleEditSubmit = async () => {
    const original = initialQuestionIds.current
    if (!editingRecord || editQuestionsLoading || editLoading || !original) return
    try {
      const values = await editForm.validateFields()
      setEditLoading(true)
      // 原有题目没加载成功或被其他人改动时，不能把缺少的条目当作删除操作。
      const detail = await paperAPI.getById(editingRecord.id)
      const currentIds = detail?.questions?.map((q: PaperQuestion) => q.question_id)
      if (!currentIds || currentIds.length !== original.length ||
          currentIds.some((id: number) => !original.includes(id))) {
        message.warning('试卷题目已变化，请重新打开后核对。')
        return
      }
      await paperAPI.update(editingRecord.id, values)

      // Remove questions not in editQuestionIds
      const toRemove = currentIds.filter((id: number) => !editQuestionIds.includes(id))
      for (const qid of toRemove) {
        await paperAPI.removeQuestion(editingRecord.id, qid)
      }

      // Add new questions not in currentIds
      const toAdd = editQuestionIds.filter((id) => !currentIds.includes(id))
      for (const qid of toAdd) {
        await paperAPI.addQuestion(editingRecord.id, {
          question_id: qid,
          score: editQuestionScores[qid] || 1,
        })
      }

      message.success('更新成功')
      // Clear expanded row cache so next expand fetches updated questions
      setDetailQuestions((p) => ({ ...p, [editingRecord.id]: undefined }))
      setEditModalOpen(false)
      editForm.resetFields()
      setEditingRecord(null)
      setEditQuestionIds([])
      setEditQuestionScores({})
      loadData()
    } catch (err: any) {
      if (err?.errorFields) return
      message.error('更新失败: ' + (err?.message || '未知错误'))
    } finally {
      setEditLoading(false)
    }
  }

  // ===== Delete =====

  const handleDelete = async (id: number) => {
    try {
      await paperAPI.delete(id)
      message.success('删除成功')
      loadData()
    } catch (err: any) {
      message.error('删除失败: ' + (err?.message || '未知错误'))
    }
  }

  // ===== Status Toggle =====

  const handlePublish = async (id: number) => {
    try {
      await paperAPI.publish(id)
      message.success('发布成功')
      loadData()
    } catch (err: any) {
      message.error('发布失败: ' + (err?.message || '未知错误'))
    }
  }

  // ===== Expand Row =====

  const handleExpandRow = async (expanded: boolean, record: Paper) => {
    if (expanded) {
      // Always re-fetch to get latest questions after edits
      setDetailLoading((p) => ({ ...p, [record.id]: true }))
      try {
        const responseData = await paperAPI.getQuestions(record.id)
        const questions = responseData?.questions || responseData?.items || []
        setDetailQuestions((p) => ({ ...p, [record.id]: questions }))
      } catch {
        message.error('加载题目列表失败')
      } finally {
        setDetailLoading((p) => ({ ...p, [record.id]: false }))
      }
    }
  }

  const handleScoreChange = (qid: number, score: number) => {
    setQuestionScores((p) => ({ ...p, [qid]: score }))
  }

  // ==================== Columns ====================

  const columns: ColumnsType<Paper> = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 60,
    },
    {
      title: '试卷标题',
      dataIndex: 'title',
      key: 'title',
      width: 200,
      ellipsis: true,
    },
    {
      title: '总分',
      dataIndex: 'total_score',
      key: 'total_score',
      width: 80,
    },
    {
      title: '及格分',
      dataIndex: 'pass_score',
      key: 'pass_score',
      width: 80,
    },
    {
      title: '考试时长',
      dataIndex: 'duration_minutes',
      key: 'duration_minutes',
      width: 100,
      render: (v: number) => `${v} 分钟`,
    },
    {
      title: '题目数量',
      dataIndex: 'question_count',
      key: 'question_count',
      width: 80,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 80,
      render: (s: string) =>
        s === 'published' ? (
          <StatusPill tone="green">已发布</StatusPill>
        ) : (
          <StatusPill tone="gray">{s === 'archived' ? '已归档' : '草稿'}</StatusPill>
        ),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      render: (v: string) => v ? dayjs.utc(v).local().format('YYYY-MM-DD HH:mm:ss') : '-',
      width: 160,
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      render: (_: any, record: Paper) => (
        <Space size="small" wrap>
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleOpenEdit(record)}
          >
            编辑
          </Button>
          {record.status !== 'published' && (
            <Popconfirm
              title="确定发布该试卷?"
              onConfirm={() => handlePublish(record.id)}
              okText="确定"
              cancelText="取消"
            >
              <Button type="link" size="small">
                发布
              </Button>
            </Popconfirm>
          )}
          <Popconfirm
            title="确定删除该试卷?"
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

  // ==================== Expanded Row Render ====================

  const expandedRowRender = (record: Paper) => {
    const questions = detailQuestions[record.id] || []
    const isRowLoading = detailLoading[record.id]

    if (isRowLoading) {
      return <div style={{ padding: 16, textAlign: 'center' }}>加载中...</div>
    }

    if (questions.length === 0) {
      return <div style={{ padding: 16, color: 'var(--c-text-faint)' }}>暂无题目</div>
    }

    const detailColumns: ColumnsType<PaperQuestion> = [
      { title: '序号', key: 'idx', width: 60, render: (_: any, __: any, idx: number) => idx + 1 },
      {
        title: '题目',
        dataIndex: 'stem',
        key: 'stem',
        ellipsis: true,
        render: (t: string) => (
          <Tooltip title={t}>
            {t && t.length > 60 ? t.substring(0, 60) + '...' : t}
          </Tooltip>
        ),
      },
      {
        title: '题型',
        dataIndex: 'question_type',
        key: 'question_type',
        width: 80,
        render: (t: string) => (
          <StatusPill tone={QUESTION_TYPE_TONE[t] ?? 'gray'} noDot>
            {QUESTION_TYPE_LABEL[t] || t}
          </StatusPill>
        ),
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
      { title: '分值', dataIndex: 'score', key: 'score', width: 60 },
    ]

    return (
      <Table
        rowKey="id"
        columns={detailColumns}
        dataSource={questions}
        pagination={false}
        size="small"
      />
    )
  }

  // ==================== Render ====================

  return (
    <div className="page-enter">
      <PageHeader
        eyebrow={methodPicking ? 'Papers / 创建试卷' : 'Papers / 试卷管理'}
        title={methodPicking ? '选择组卷方式' : '试卷库'}
        subtitle={
          methodPicking
            ? '根据考试目标选择组卷方式，可先核对试题再安排考试。'
            : !error && `共 ${total} 份`
        }
        actions={
          methodPicking ? (
            <Button onClick={() => setMethodPicking(false)}>返回列表</Button>
          ) : (
            <>
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setMethodPicking(true)}>
                创建试卷
              </Button>
              {canOptimize && <>
                <Button icon={<BarChartOutlined />} onClick={() => navigate('/adaptive?tab=diagnostics')}>学习情况</Button>
                <Button icon={<ExperimentOutlined />} onClick={openOptimizer}>智能组卷</Button>
              </>}
            </>
          )
        }
      />

      {!methodPicking && <ManagementFilters kind="paper" value={filters} onChange={handleFiltersChange} />}
      {methodPicking ? (
        /* ── 组卷方式（整页）── */
        <>
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            {canOptimize && <button type="button" className="method-card" onClick={openOptimizer}>
              <span className="method-card-icon"><ExperimentOutlined /></span>
              <span className="method-card-body">
                <b>智能组卷</b>
                <span>选好知识点、题型和难度，系统自动挑题。预览满意后再保存为试卷草稿。</span>
              </span>
              <ArrowRightOutlined className="method-card-arrow" />
            </button>}
            <button
              type="button"
              className="method-card"
              onClick={() => {
                setMethodPicking(false)
                handleOpenCreate()
              }}
            >
              <span className="method-card-icon"><EditOutlined /></span>
              <span className="method-card-body">
                <b>手动创建试卷</b>
                <span>
                  从题库逐题挑选，自己设定每道题的分值。适合题量固定、需要精确控制考点的正式考试。
                </span>
                <span className="pg-tag-row">
                  <span className="pg-chip">逐题挑选</span>
                  <span className="pg-chip">每题可设分值</span>
                  <span className="pg-chip is-muted">所有考生题目相同</span>
                </span>
              </span>
              <ArrowRightOutlined className="method-card-arrow" />
            </button>

            <button
              type="button"
              className="method-card"
              onClick={() => {
                setMethodPicking(false)
                handleOpenAutoGenerate()
              }}
            >
              <span className="method-card-icon"><ThunderboltOutlined /></span>
              <span className="method-card-body">
                <b>自动随机组卷</b>
                <span>
                  设定各题型的抽取数量与难度，系统从题库随机抽题生成一份试卷。适合日常测验、练习考核。
                </span>
                <span className="pg-tag-row">
                  <span className="pg-chip is-gold">按规则抽题</span>
                  <span className="pg-chip is-gold">可限难度</span>
                  <span className="pg-chip is-muted">所有考生题目相同</span>
                </span>
              </span>
              <ArrowRightOutlined className="method-card-arrow" />
            </button>

            <button
              type="button"
              className="method-card"
              onClick={() => {
                setMethodPicking(false)
                handleOpenParallel()
              }}
            >
              <span className="method-card-icon is-accent"><CopyOutlined /></span>
              <span className="method-card-body">
                <b>
                  创建平行试卷
                  <span className="pg-tag">防作弊</span>
                </b>
                <span>
                  设定一份蓝图后一次生成 1–20 套等值试卷。考生开考时随机领取一套，
                  同一场考试相邻两人的题目不同。
                </span>
                <span className="pg-tag-row">
                  <span className="pg-chip is-red">一次生成 1–20 套</span>
                  <span className="pg-chip is-red">每套独立随机</span>
                  <span className="pg-chip is-muted">可对每套开启乱序</span>
                </span>
              </span>
              <ArrowRightOutlined className="method-card-arrow" />
            </button>
          </Space>
        </>
      ) : (
        <div className="table-card">
          <Table
            rowKey="id"
            columns={columns}
            dataSource={data}
            loading={loading}
            locale={error
              ? { emptyText: <MetricFailure title={error} retry={loadData} /> }
              : filtered && !loading ? { emptyText: '没有匹配的试卷' } : undefined}
            scroll={{ x: 1100 }}
            onChange={handleTableChange}
            expandable={{
              expandedRowRender,
              rowExpandable: () => true,
              onExpand: handleExpandRow,
              expandedRowKeys,
              onExpandedRowsChange: (keys) =>
                setExpandedRowKeys(keys as number[]),
            }}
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
      )}

      {/* ===== Create Modal (Steps) ===== */}
      <Modal
        title="创建试卷"
        open={createModalOpen}
        destroyOnHidden
        onCancel={() => {
          setCreateModalOpen(false)
          setCreateStep(0)
          createForm.resetFields()
          setCreateBasicInfo(null)
        }}
        width={900}
        footer={
          <Space>
            {createStep === 1 && (
              <Button onClick={handleCreatePrev}>上一步</Button>
            )}
            <Button
              onClick={() => {
                setCreateModalOpen(false)
                setCreateStep(0)
                createForm.resetFields()
                setCreateBasicInfo(null)
              }}
            >
              取消
            </Button>
            <Button
              type="primary"
              onClick={handleCreateNext}
              loading={createLoading}
            >
              {createStep === 0 ? '下一步' : '完成创建'}
            </Button>
          </Space>
        }
      >
        <Steps
          current={createStep}
          style={{ marginBottom: 24 }}
          items={[
            { title: '基本信息' },
            { title: '选择题目' },
          ]}
        />

        {createStep === 0 && (
          <Form form={createForm} layout="vertical">
            <Form.Item
              name="title"
              label="试卷标题"
              rules={[{ required: true, message: '请输入试卷标题' }]}
            >
              <Input placeholder="请输入试卷标题" />
            </Form.Item>
            <Form.Item name="description" label="试卷描述">
              <TextArea rows={3} placeholder="请输入试卷描述" />
            </Form.Item>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item
                  name="pass_score"
                  label="及格分数"
                  rules={[{ required: true, message: '请输入及格分数' }]}
                >
                  <InputNumber min={0} style={{ width: '100%' }} placeholder="及格分数" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="duration_minutes"
                  label="考试时长(分钟)"
                  rules={[{ required: true, message: '请输入考试时长' }]}
                >
                  <InputNumber min={1} max={300} style={{ width: '100%' }} placeholder="分钟" />
                </Form.Item>
              </Col>
            </Row>

            {/* 乱序防作弊：挂在试卷上，考试开考时按所领试卷生效 */}
            <Form.Item
              label="乱序防作弊"
              extra="按考生打乱呈现顺序，题目本身不变。设定后所有使用本卷的考试都会生效。"
            >
              <Space size="large">
                <Form.Item name="shuffle_questions" valuePropName="checked" noStyle>
                  <Switch checkedChildren="题目乱序" unCheckedChildren="题目原序" />
                </Form.Item>
                <Form.Item name="shuffle_options" valuePropName="checked" noStyle>
                  <Switch checkedChildren="选项乱序" unCheckedChildren="选项原序" />
                </Form.Item>
              </Space>
            </Form.Item>
          </Form>
        )}

        {createStep === 1 && (
          <div>
            {/* Filter for available questions */}
            <Row gutter={12} style={{ marginBottom: 16 }}>
              <Col>
                <Select
                  placeholder="题型筛选"
                  allowClear
                  style={{ width: 120 }}
                  value={qFilters.question_type}
                  onChange={(v) => {
                    setQFilters((f) => ({ ...f, question_type: v }))
                    loadAvailableQuestions({ question_type: v })
                  }}
                  options={QUESTION_TYPE_OPTIONS}
                />
              </Col>
              <Col>
                <Input.Search
                  placeholder="关键词搜索"
                  defaultValue={qFilters.keyword}
                  allowClear
                  style={{ width: 180 }}
                  onSearch={(v) => {
                    setQFilters((f) => ({ ...f, keyword: v }))
                    loadAvailableQuestions({ keyword: v })
                  }}
                />
              </Col>
              <Col>
                <Button icon={<ReloadOutlined />} onClick={() => loadAvailableQuestions()}>
                  刷新
                </Button>
              </Col>
              <Col>
                <span style={{ color: 'var(--c-text-muted)', fontSize: 13 }}>
                  已选 {selectedQuestionIds.length} 题
                </span>
              </Col>
            </Row>

            {/* Question Table with row selection */}
            <Table
              rowKey="id"
              size="small"
              loading={questionsLoading}
              dataSource={availableQuestions}
              rowSelection={{
                selectedRowKeys: selectedQuestionIds,
                getCheckboxProps: (q: QuestionItem) => ({ disabled: q.held && !selectedQuestionIds.includes(q.id) }),
                onChange: (keys) => {
                  // Preserve selection of questions not visible in current filtered view
                  const visibleIds = new Set(availableQuestions.map(q => q.id))
                  const untouchedIds = selectedQuestionIds.filter(id => !visibleIds.has(id))
                  const ids = Array.from(new Set([...untouchedIds, ...keys.map(Number)]))
                  const stems = new Map(availableQuestions.map(q => [q.id, q.stem]))
                  selectedStems.current = new Map(ids.map(id => [id, stems.get(id) ?? selectedStems.current.get(id) ?? '']))
                  setSelectedQuestionIds(ids)
                  const newScores: Record<number, number> = {}
                  ids.forEach((id) => {
                    newScores[id] = questionScores[id] || 1
                  })
                  setQuestionScores(newScores)
                },
              }}
              columns={[
                {
                  title: '序号',
                  key: 'idx',
                  width: 50,
                  render: (_: any, __: any, idx: number) => (questionPage.current - 1) * QUESTION_PAGE_SIZE + idx + 1,
                },
                {
                  title: '题干',
                  dataIndex: 'stem',
                  key: 'stem',
                  width: 260,
                  render: (t: string, q: QuestionItem) => q.held ? '【修订待审】' + t : (t || '-'),
                },
                {
                  title: '题型',
                  dataIndex: 'question_type',
                  key: 'question_type',
                  width: 70,
                  render: (t: string) => QUESTION_TYPE_LABEL[t] || t || '-',
                },
                {
                  title: '难度',
                  dataIndex: 'difficulty',
                  key: 'difficulty',
                  width: 60,
                  render: (d: string) => DIFFICULTY_LABEL[d] || d || '-',
                },
                {
                  title: '分值',
                  dataIndex: 'score',
                  key: 'score',
                  width: 60,
                },
              ]}
              pagination={questionPagination}
              scroll={{ y: 300 }}
              locale={{ emptyText: '暂无题目，请确认题库中有题目' }}
            />

            {selectedQuestionIds.length > 0 && (
              <>
                <Divider />
                <div style={{ fontWeight: 500, marginBottom: 8 }}>
                  已选题目的分值设置:
                </div>
                <div
                  style={{
                    maxHeight: 200,
                    overflowY: 'auto',
                    border: '1px solid var(--c-divider)',
                    borderRadius: 6,
                    padding: 12,
                  }}
                >
                  {selectedQuestionIds.map((qid) => {
                    const stem = selectedStems.current.get(qid)
                    return (
                      <Row
                        key={qid}
                        align="middle"
                        style={{ marginBottom: 8 }}
                        gutter={8}
                      >
                        <Col flex="auto">
                          <span style={{ fontSize: 13 }}>
                            {stem ? (stem.length > 50 ? stem.substring(0, 50) + '...' : stem) : `题目 ${qid}`}
                          </span>
                        </Col>
                        <Col>
                          <span style={{ marginRight: 8, color: 'var(--c-text-faint)' }}>分值:</span>
                          <InputNumber
                            size="small"
                            min={0}
                            max={100}
                            value={questionScores[qid] || 1}
                            onChange={(v) => handleScoreChange(qid, v || 1)}
                            style={{ width: 70 }}
                          />
                        </Col>
                      </Row>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* ===== Edit Modal ===== */}
      <Modal
        title={`编辑试卷${editingRecord ? ' - ' + editingRecord.title : ''}`}
        open={editModalOpen}
        destroyOnHidden
        onOk={handleEditSubmit}
        okButtonProps={{ disabled: editQuestionsLoading }}
        onCancel={() => {
          if (editLoading) return
          editRequest.current++
          initialQuestionIds.current = null
          setEditModalOpen(false)
          editForm.resetFields()
          setEditingRecord(null)
          setEditQuestionIds([])
          setEditQuestionScores({})
        }}
        confirmLoading={editLoading}
        width={800}
      >
        <Form form={editForm} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item
            name="title"
            label="试卷标题"
            rules={[{ required: true, message: '请输入试卷标题' }]}
          >
            <Input placeholder="请输入试卷标题" />
          </Form.Item>
          <Form.Item name="description" label="试卷描述">
            <TextArea rows={3} placeholder="请输入试卷描述" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="pass_score"
                label="及格分数"
                rules={[{ required: true, message: '请输入及格分数' }]}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="duration_minutes"
                label="考试时长(分钟)"
                rules={[{ required: true, message: '请输入考试时长' }]}
              >
                <InputNumber min={1} max={300} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          {/* Question Management */}
          <div style={{ marginTop: 8 }}>
            <div style={{ marginBottom: 8, fontWeight: 500 }}>管理题目（已选 {editQuestionIds.length} 题）</div>
            <Spin spinning={editQuestionsLoading}>
              <div style={{ marginBottom: 12 }}>
                <Select
                  placeholder="筛选题目类型"
                  value={qFilters.question_type}
                  allowClear
                  style={{ width: 160, marginRight: 8 }}
                  onChange={(v) => {
                    setQFilters((p) => ({ ...p, question_type: v }))
                    loadAvailableQuestions({ question_type: v })
                  }}
                  options={[
                    { label: '单选题', value: 'single_choice' },
                    { label: '多选题', value: 'multi_choice' },
                    { label: '判断题', value: 'true_false' },
                  ]}
                />
                <Input.Search
                  placeholder="搜索题目"
                  allowClear
                  style={{ width: 200 }}
                  onSearch={(v) => {
                    setQFilters((p) => ({ ...p, keyword: v }))
                    loadAvailableQuestions({ keyword: v })
                  }}
                />
              </div>
              <Table
                rowKey="id"
                size="small"
                loading={editQuestionsLoading || questionsLoading}
                dataSource={availableQuestions}
                rowSelection={{
                  selectedRowKeys: editQuestionIds,
                  getCheckboxProps: (q: QuestionItem) => ({ disabled: q.held && !editQuestionIds.includes(q.id) }),
                  onChange: (keys) => {
                    // Preserve selection of questions not visible in current filtered view
                    const visibleIds = new Set(availableQuestions.map(q => q.id))
                    const untouchedIds = editQuestionIds.filter(id => !visibleIds.has(id))
                    const ids = Array.from(new Set([...untouchedIds, ...keys.map(Number)]))
                    setEditQuestionIds(ids)
                    const newScores: Record<number, number> = {}
                    ids.forEach((id) => {
                      newScores[id] = editQuestionScores[id] || 1
                    })
                    setEditQuestionScores(newScores)
                  },
                }}
                columns={[
                  {
                    title: '序号',
                    key: 'idx',
                    width: 50,
                    render: (_: any, __: any, idx: number) => (questionPage.current - 1) * QUESTION_PAGE_SIZE + idx + 1,
                  },
                  {
                    title: '题干',
                    dataIndex: 'stem',
                    key: 'stem',
                    width: 240,
                    render: (t: string, q: QuestionItem) => q.held ? '【修订待审】' + t : (t || '-'),
                  },
                  {
                    title: '题型',
                    dataIndex: 'question_type',
                    key: 'question_type',
                    width: 70,
                    render: (t: string) => QUESTION_TYPE_LABEL[t] || t || '-',
                  },
                  {
                    title: '难度',
                    dataIndex: 'difficulty',
                    key: 'difficulty',
                    width: 60,
                    render: (d: string) => DIFFICULTY_LABEL[d] || d || '-',
                  },
                  {
                    title: '分值',
                    dataIndex: 'score',
                    key: 'score',
                    width: 60,
                  },
                ]}
                pagination={questionPagination}
                scroll={{ y: 300 }}
                locale={{ emptyText: '暂无题目，请确认题库中有题目' }}
              />
            </Spin>
          </div>
        </Form>
      </Modal>

      {/* ===== Auto Generate Modal ===== */}
      <Modal
        title="自动组卷"
        open={autoModalOpen}
        onOk={handleAutoGenerate}
        onCancel={() => {
          setAutoModalOpen(false)
          autoForm.resetFields()
        }}
        confirmLoading={autoLoading}
        width={600}
      >
        <Form form={autoForm} layout="vertical" style={{ marginTop: 16 }} onValuesChange={recalcAutoTotal}>
          <Form.Item
            name="title"
            label="试卷标题"
            rules={[{ required: true, message: '请输入试卷标题' }]}
          >
            <Input placeholder="请输入试卷标题" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                name="pass_score"
                label={`及格分数${autoTotalScore > 0 ? `（总分 ${autoTotalScore} 分）` : ''}`}
                rules={[{ required: true, message: '请拖动滑杆设置及格分数' }]}
              >
                <PassScoreSlider max={autoTotalScore} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                name="duration_minutes"
                label="考试时长(分钟)"
                rules={[{ required: true, message: '请输入考试时长' }]}
              >
                <InputNumber min={1} max={300} style={{ width: '100%' }} placeholder="分钟" />
              </Form.Item>
            </Col>
          </Row>

          <Divider>题目配置{autoTotalScore > 0 ? `（总分 ${autoTotalScore} 分）` : ''}</Divider>

          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="single_choice_count" label="单选题数量" initialValue={0}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="multi_choice_count" label="多选题数量" initialValue={0}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="true_false_count" label="判断题数量" initialValue={0}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="single_choice_score" label="单选题每题分值" initialValue={1}>
                <InputNumber min={0} step={0.5} style={{ width: '100%' }} addonAfter="分" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="multi_choice_score" label="多选题每题分值" initialValue={1}>
                <InputNumber min={0} step={0.5} style={{ width: '100%' }} addonAfter="分" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="true_false_score" label="判断题每题分值" initialValue={1}>
                <InputNumber min={0} step={0.5} style={{ width: '100%' }} addonAfter="分" />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="category_id" label="分类筛选（可选）">
            <Select
              placeholder="全部分类"
              allowClear
              options={categories.map((c) => ({ label: c.name, value: c.id }))}
            />
          </Form.Item>

          <Form.Item name="difficulties" label="难度选择">
            <Checkbox.Group options={DIFFICULTY_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>

      {/* ===== 创建平行试卷（蓝图组卷）===== */}
      <Modal
        title="创建平行试卷"
        open={parallelModalOpen}
        onOk={handleParallelSubmit}
        onCancel={() => setParallelModalOpen(false)}
        confirmLoading={parallelLoading}
        okText="生成试卷"
        cancelText="取消"
        width={880}
        destroyOnHidden
      >
        <Form form={parallelForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="title"
            label="试卷组名称"
            rules={[{ required: true, message: '请输入试卷组名称' }]}
          >
            <Input placeholder="如：党的二十大知识测试 · 平行卷组" maxLength={200} />
          </Form.Item>

          <Row gutter={16}>
            <Col span={6}>
              <Form.Item
                name="total_score"
                label="卷面满分"
                initialValue={100}
                rules={[{ required: true, message: '请输入卷面满分' }]}
              >
                <InputNumber min={1} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                name="pass_score"
                label="及格分数"
                initialValue={60}
                rules={[{ required: true, message: '请输入及格分数' }]}
              >
                <InputNumber min={1} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                name="duration_minutes"
                label="考试时长(分钟)"
                initialValue={60}
                rules={[{ required: true, message: '请输入考试时长' }]}
              >
                <InputNumber min={1} max={300} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                name="set_count"
                label="生成套数"
                initialValue={5}
                rules={[{ required: true, message: '请输入生成套数' }]}
                extra="1–20 套"
              >
                <InputNumber min={1} max={20} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Divider style={{ margin: '4px 0 16px' }}>蓝图：题型段落</Divider>

          <Form.Item
            label="乱序防作弊"
            extra="每套卷在题目已随机的基础上，再按考生打乱呈现顺序。两者叠加即为完整的一人一卷。"
          >
            <Space size="large">
              <Form.Item name="shuffle_questions" valuePropName="checked" noStyle initialValue={true}>
                <Switch checkedChildren="题目乱序" unCheckedChildren="题目原序" />
              </Form.Item>
              <Form.Item name="shuffle_options" valuePropName="checked" noStyle initialValue={true}>
                <Switch checkedChildren="选项乱序" unCheckedChildren="选项原序" />
              </Form.Item>
            </Space>
          </Form.Item>

          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            {pgSections.map((s, idx) => {
              const per = perQuestionScore(s.total_score, s.count)
              const quotaSum = s.easy + s.medium + s.hard
              const quotaBad = s.useDifficulty && quotaSum !== s.count
              const typeLabel = PG_TYPE_OPTIONS.find((t) => t.value === s.question_type)?.label || ''
              return (
                <div
                  key={s.key}
                  style={{
                    border: `1px solid ${quotaBad || !per.ok ? 'var(--c-accent)' : 'var(--c-border)'}`,
                    borderRadius: 10,
                    padding: '14px 16px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                    <span
                      style={{
                        width: 22, height: 22, borderRadius: 6, background: 'var(--c-primary-soft)',
                        color: 'var(--c-primary)', fontSize: 11.5, fontWeight: 600,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                      }}
                    >
                      {idx + 1}
                    </span>
                    <Select
                      value={s.question_type}
                      onChange={(v) => updatePgSection(s.key, { question_type: v })}
                      options={PG_TYPE_OPTIONS}
                      style={{ width: 130 }}
                    />
                    <span style={{ flex: 1 }} />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--c-text-muted)' }}>
                      <Checkbox
                        checked={s.useDifficulty}
                        onChange={(e) => updatePgSection(s.key, { useDifficulty: e.target.checked })}
                      />
                      限定难度
                    </label>
                    <Popconfirm
                      title="删除该题型段落？"
                      onConfirm={() => setPgSections((prev) => prev.filter((x) => x.key !== s.key))}
                      okText="删除"
                      cancelText="取消"
                    >
                      <Button type="link" danger size="small" disabled={pgSections.length <= 1}>
                        删除本段
                      </Button>
                    </Popconfirm>
                  </div>

                  <Row gutter={12}>
                    <Col span={5}>
                      <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)', marginBottom: 6 }}>抽取题数</div>
                      <InputNumber
                        min={1}
                        value={s.count}
                        onChange={(v) => updatePgSection(s.key, { count: Number(v) || 0 })}
                        style={{ width: '100%' }}
                      />
                    </Col>
                    <Col span={5}>
                      <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)', marginBottom: 6 }}>本段总分</div>
                      <InputNumber
                        min={0.01}
                        value={s.total_score}
                        onChange={(v) => updatePgSection(s.key, { total_score: Number(v) || 0 })}
                        style={{ width: '100%' }}
                      />
                    </Col>
                    <Col span={6}>
                      <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)', marginBottom: 6 }}>抽题分类</div>
                      <Select
                        allowClear
                        placeholder="全部分类"
                        value={s.category_id}
                        onChange={(v) => updatePgSection(s.key, { category_id: v })}
                        options={categories.map((c) => ({ label: c.name, value: c.id }))}
                        style={{ width: '100%' }}
                      />
                    </Col>
                    <Col span={8}>
                      <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)', marginBottom: 6 }}>难度配额（易 / 中 / 难）</div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, opacity: s.useDifficulty ? 1 : 0.45 }}>
                        <InputNumber
                          min={0} placeholder="易" disabled={!s.useDifficulty}
                          value={s.easy} onChange={(v) => updatePgSection(s.key, { easy: Number(v) || 0 })}
                          style={{ width: '100%' }}
                        />
                        <InputNumber
                          min={0} placeholder="中" disabled={!s.useDifficulty}
                          value={s.medium} onChange={(v) => updatePgSection(s.key, { medium: Number(v) || 0 })}
                          style={{ width: '100%' }}
                        />
                        <InputNumber
                          min={0} placeholder="难" disabled={!s.useDifficulty}
                          value={s.hard} onChange={(v) => updatePgSection(s.key, { hard: Number(v) || 0 })}
                          style={{ width: '100%' }}
                        />
                      </div>
                    </Col>
                  </Row>

                  <div style={{ marginTop: 10, fontSize: 11.5, lineHeight: 1.7 }}>
                    <span style={{ color: per.ok ? 'var(--c-text-faint)' : 'var(--c-accent)' }}>
                      {per.ok
                        ? `${s.count} 道 × ${per.value.toFixed(2)} 分 = ${s.total_score} 分`
                        : `${s.total_score} 分无法被 ${s.count} 道题均分（每道 ${per.value.toFixed(4)} 分），请调整`}
                    </span>
                    {s.useDifficulty && (
                      <span style={{ marginLeft: 12, color: quotaBad ? 'var(--c-accent)' : 'var(--c-text-faint)' }}>
                        难度合计 {quotaSum} / 需等于 {s.count}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </Space>

          <Button
            type="dashed"
            block
            style={{ marginTop: 10 }}
            onClick={() => setPgSections((prev) => [...prev, newPgSection('single_choice')])}
          >
            ＋ 添加题型段落
          </Button>

          {(() => {
            const sum = sectionScoreSum(pgSections)
            const diff = Math.round((sum - pgWatchTotal) * 100) / 100
            const ok = Math.abs(diff) < 1e-6
            return (
              <div
                style={{
                  marginTop: 14, padding: '12px 16px', borderRadius: 10,
                  background: ok ? '#EBF5F0' : 'var(--c-accent-soft)',
                  color: ok ? 'var(--c-success)' : 'var(--c-accent)',
                  fontSize: 12.5, lineHeight: 1.8,
                  display: 'flex', alignItems: 'center', gap: 8,
                }}
              >
                {!ok && <WarningOutlined />}
                <span>
                  各段合计 <b>{sum}</b> 分
                  {ok
                    ? ` ＝ 卷面满分 ${pgWatchTotal} 分 ✓`
                    : ` ≠ 卷面满分 ${pgWatchTotal} 分（相差 ${diff} 分）`}
                  　·　将生成 <b>{pgWatchSetCount}</b> 套，每套{' '}
                  {pgSections.reduce((a, b) => a + (Number(b.count) || 0), 0)} 道题
                </span>
              </div>
            )
          })()}
        </Form>
      </Modal>
    </div>
  )
}
