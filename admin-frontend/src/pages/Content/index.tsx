import { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import timezone from 'dayjs/plugin/timezone'
dayjs.extend(utc)
dayjs.extend(timezone)
import {
  Table,
  Button,
  Drawer,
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
  Tag,
  Checkbox,
  App,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  SendOutlined,
  StopOutlined,
  UploadOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  DiffOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { contentAPI, uploadAPI } from '../../services/content'
import { collectAPI } from '../../services/collect'
import request from '../../services/request'
import { CONTENT_TYPE_MAP } from '../../utils/constants'
import PageHeader from '../../components/PageHeader'
import StatusPill from '../../components/StatusPill'
import type { PillTone } from '../../components/StatusPill'
import ContentPreview, { mediaSource, statusLabelMap } from './ContentPreview'
import './content-preview.css'

function mediaBase() {
  return new URL(import.meta.env.VITE_API_BASE_URL || '/api/v1', window.location.origin)
}

// ---- Types ----
export interface ContentItem {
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
/** 内容类型 → 胶囊色调（非状态标签，渲染时不带圆点） */
const contentTypeToneMap: Record<string, PillTone> = {
  article: 'blue',
  video: 'green',
}

type ContentProps = { collectTopic?: string; initialCreate?: 'article' | 'video' }

const DEFAULT_SOURCES = [
  { key: '12371', name: '共产党员网' },
  { key: 'qstheory', name: '求是网' },
  { key: 'people_dangjian', name: '人民网 · 党建' },
]

export default function Content({ collectTopic, initialCreate }: ContentProps = {}) {
  const { message, modal: appModal } = App.useApp()
  const navigate = useNavigate()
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

  // 列表已返回完整正文和媒体信息。单条详情接口会增加浏览量，管理预览直接读取当前行。
  const [previewItem, setPreviewItem] = useState<ContentItem | null>(null)
  const closePreview = () => setPreviewItem(null)

  // Modal
  const [modalOpen, setModalOpen] = useState(!!initialCreate)
  const [editingItem, setEditingItem] = useState<ContentItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [detectLoading, setDetectLoading] = useState(false)
  const [form] = Form.useForm()
  const cover = Form.useWatch('cover_image_url', form)
  const [formContentType, setFormContentType] = useState<'article' | 'video'>(initialCreate ?? 'article')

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
        <button
          type="button"
          className="content-preview-title"
          aria-haspopup="dialog"
          title={text}
          onClick={() => setPreviewItem(record)}
        >
          {text || '查看详情'}
        </button>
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
      width: 318,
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
          {record.status === 'published' && record.content_type === 'article' && record.body_text && (
            <Button size="small" type="link" icon={<DiffOutlined />} onClick={() => navigate('/revisions/new?content=' + record.id)}>
              对比条文
            </Button>
          )}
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

  // ---- AI 智能采集 ----
  const [aiOpen, setAiOpen] = useState(collectTopic !== undefined)
  const [aiKeyword, setAiKeyword] = useState(collectTopic || '')
  const [aiSources, setAiSources] = useState(() => DEFAULT_SOURCES.map(item => item.key))
  const [aiSourceList, setAiSourceList] = useState<{ key: string; name: string }[]>([])
  const loadingSources = useRef(false)
  const searchVersion = useRef(0)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiItems, setAiItems] = useState<any[]>([])
  const [aiSearched, setAiSearched] = useState(false)
  const [emptyMessage, setEmptyMessage] = useState('')
  // 多选:存下标数组(同一次检索内列表顺序稳定)
  const [aiPicked, setAiPicked] = useState<number[]>([])
  const [aiFilling, setAiFilling] = useState(false)
  // 批量导入草稿:进度用「已完成/总数」显示在底部
  const [aiImporting, setAiImporting] = useState(false)
  const [aiImportDone, setAiImportDone] = useState(0)
  const [aiImportPhase, setAiImportPhase] = useState<'fetch' | 'save'>('fetch')
  const [aiPreviewing, setAiPreviewing] = useState<number>(-1)   // 正在抓正文的那条
  // 预览用受控弹窗:React 19 下 antd 的静态 Modal.info 不生效,必须走组件
  const [aiPreviewOpen, setAiPreviewOpen] = useState(false)
  const [aiPreviewData, setAiPreviewData] = useState<any>(null)
  // 视频发布:已上传文件名 + AI 识别状态
  const [uploadedVideoName, setUploadedVideoName] = useState('')
  const [videoHint, setVideoHint] = useState('')
  const [videoAiLoading, setVideoAiLoading] = useState(false)
  // 同理:message / modal 也要从 App 上下文取(静态方法不消费 ConfigProvider)

  const aiLocked = aiImporting || aiFilling

  const clearSearch = () => {
    searchVersion.current++
    setAiLoading(false)
    setAiPreviewing(-1)
    setAiItems([])
    setAiSearched(false)
    setAiPicked([])
  }

  const closeAiModal = () => {
    if (aiLocked) return
    clearSearch()
    setAiOpen(false)
  }

  useEffect(() => {
    if (!aiOpen || aiSourceList.length || loadingSources.current) return
    loadingSources.current = true
    collectAPI.getSources().then((res: any) => {
      const items = res?.items ?? res
      if (Array.isArray(items)) setAiSourceList(items)
    }).catch(() => {
      // 来源接口暂时不可用时仍显示三个默认来源。
    }).finally(() => { loadingSources.current = false })
  }, [aiOpen, aiSourceList.length])

  useEffect(() => () => { searchVersion.current++ }, [])

  const handleAiSearch = async () => {
    if (aiLoading || aiLocked) return
    const kw = aiKeyword.trim()
    if (!kw) return message.warning('请先输入主题关键词')
    if (Array.from(kw).length > 40) return message.warning('主题关键词请控制在 40 字以内')
    if (!aiSources.length) return message.warning('请至少选择一个采集来源')
    clearSearch()
    const version = searchVersion.current
    setAiLoading(true)
    try {
      const res: any = await collectAPI.search({ keyword: kw, sources: aiSources })
      if (version !== searchVersion.current) return
      const items = res?.items || []
      setAiItems(items)
      setEmptyMessage(res?.message || '未检索到相关内容，换个关键词或来源试试')
      setAiSearched(true)
    } catch (err: any) {
      if (version === searchVersion.current) message.error('检索失败：' + (err?.message || '请重试'))
    } finally {
      if (version === searchVersion.current) setAiLoading(false)
    }
  }

  /** 切换某条选中状态(点卡片或勾选框都走这里) */
  const toggleAiPick = (idx: number) => {
    if (aiLocked) return
    setAiPicked((prev) =>
      prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx]
    )
  }

  const allAiPicked = aiItems.length > 0 && aiPicked.length === aiItems.length
  const toggleAiPickAll = () =>
    setAiPicked(allAiPicked ? [] : aiItems.map((_, i) => i))

  /** 预览正文:抓取原站正文并展示(带抓取中反馈);顺带把字数记到卡片上 */
  const handleAiPreview = async (item: any, idx: number) => {
    const version = searchVersion.current
    setAiPreviewing(idx)
    try {
      const res: any = item.preview ?? await collectAPI.preview({ url: item.url, source_key: item.source_key })
      if (version !== searchVersion.current) return
      setAiPreviewData({ title: item.title, ...res })
      setAiPreviewOpen(true)
      // 抓到字数后回写到列表项,卡片底部就能显示"正文 N 字"
      if (typeof res?.chars === 'number') {
        setAiItems((prev) =>
          prev.map((it, i) =>
            i === idx && it.url === item.url ? { ...it, chars: res.chars, too_short: !!res.too_short, preview: res } : it
          )
        )
      }
    } catch (err: any) {
      if (version === searchVersion.current) message.error(err?.message || '正文抓取失败')
    } finally {
      if (version === searchVersion.current) setAiPreviewing(-1)
    }
  }

  /**
   * 填入发布表单:抓正文 → 打开新建弹窗 → 回填字段。
   * ⚠️ 只填充,**不自动发布** —— 党建内容必须人工审核后再点发布。
   */
  const handleAiFill = async () => {
    const item = aiItems[aiPicked[0]]
    if (!item) {
      message.warning('请先选择一条内容')
      return
    }
    setAiFilling(true)
    try {
      const res: any = item.preview ?? await collectAPI.preview({ url: item.url, source_key: item.source_key })

      // 正文过少(视频/图集页)先让用户确认,避免把没有内容的页面发成学习材料
      if (res?.too_short) {
        const ok = await new Promise<boolean>((resolve) => {
          appModal.confirm({
            title: '这条内容正文很少',
            content: res.warning || '该页面可能以视频或图片为主，是否仍要填入？',
            okText: '仍要填入',
            cancelText: '换一条',
            onOk: () => resolve(true),
            onCancel: () => resolve(false),
          })
        })
        if (!ok) return
      }

      const catId = item.category
        ? categories.find((c) => c.name === item.category)?.id
        : undefined

      setEditingItem(null)
      setFormContentType('article')
      form.resetFields()
      form.setFieldsValue({
        title: item.title,
        content_type: 'article',
        body_text: res?.body || '',
        cover_image_url: res?.cover_image_url || '',
        summary: item.summary || '',
        source: res?.source || item.source_name || '',
        category_id: catId,
        is_public: true,
        status: 'draft',
      })
      setAiOpen(false)
      setModalOpen(true)
      message.success('已填入表单，请审核后发布')
    } catch (err: any) {
      message.error('填入失败: ' + (err?.message || '未知错误'))
    } finally {
      setAiFilling(false)
    }
  }

  /**
   * 批量导入:把勾选的采集结果逐条抓正文,建成**草稿**。
   *
   * ⚠️ 只建草稿,**绝不自动发布** —— 党建内容必须人工逐篇审核后再点发布。
   * ⚠️ 串行抓取(不并发):一是对来源站礼貌,二是能给出"第几条/共几条"的进度;
   *    正文过少的条目跳过不建,免得把视频/图集页发成学习文章。
   */
  const handleAiBatchImport = async () => {
    const picked = [...aiPicked].sort((a, b) => a - b)
    if (!picked.length) {
      message.warning('请先勾选要导入的内容')
      return
    }

    type Got = { item: any; cover: string; body: string; source: string; short: boolean }
    const ready: Got[] = []
    const shortList: Got[] = []
    const failed: { title: string; why: string }[] = []

    // ── 第一步:先把正文都抓回来 ────────────────────────────────
    // 先抓完再决定导哪些,而不是边抓边建 —— 否则"正文偏少"的条目会被
    // 悄悄丢掉,管理员只看到"成功 0 篇",不知道发生了什么。
    setAiImporting(true)
    setAiImportPhase('fetch')
    setAiImportDone(0)
    try {
      for (const idx of picked) {
        const item = aiItems[idx]
        if (!item) continue
        try {
          const res: any = item.preview ?? await collectAPI.preview({ url: item.url, source_key: item.source_key })
          if (!res?.body) {
            failed.push({ title: item.title, why: res?.warning || '抓不到正文' })
          } else {
            const got: Got = {
              item,
              body: res.body,
              cover: res.cover_image_url || "",
              source: res.source || item.source_name || '',
              short: !!res.too_short,
            }
            ;(got.short ? shortList : ready).push(got)
          }
        } catch (e: any) {
          failed.push({ title: item.title, why: e?.message || '未知错误' })
        }
        setAiImportDone((n) => n + 1)
      }
    } finally {
      setAiImporting(false)
    }

    // ── 第二步:正文偏少的问一句要不要一并导入 ──────────────────
    // "跟着习近平用典学法"这类图解/短篇,正文常在 200~300 字,一刀切丢掉
    // 会让整批都导不进来 —— 由管理员拍板,而不是代码替他决定。
    let toImport = ready
    let declinedShort = shortList
    if (shortList.length) {
      const accept = await new Promise<boolean>((resolve) => {
        appModal.confirm({
          title: `其中 ${shortList.length} 条正文偏少`,
          content: (
            <div style={{ fontSize: 13, lineHeight: 1.8 }}>
              这 {shortList.length} 条抓到的正文不足 300 字(图解、短评一类的短篇):
              <div style={{ margin: '6px 0', color: '#4E5969' }}>
                {shortList.map((s) => `「${s.item.title}」`).join('')}
              </div>
              要一并导入吗?导进去也是草稿,你可以稍后编辑补充正文。
            </div>
          ),
          okText: '一并导入',
          cancelText: ready.length ? '只导入正文充足的' : '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        })
      })
      if (accept) {
        toImport = [...ready, ...shortList]
        declinedShort = []
      }
    }

    // ── 第三步:建草稿 ────────────────────────────────────────
    const ok: string[] = []
    if (toImport.length) {
      setAiImporting(true)
      setAiImportPhase('save')
      setAiImportDone(0)
      try {
        for (const g of toImport) {
          try {
            await contentAPI.create({
              title: g.item.title,
              content_type: 'article',
              body_text: g.body,
              cover_image_url: g.cover || undefined,
              summary: g.item.summary || '',
              source: g.source,
              category_id: categories.find((c) => c.name === g.item.category)?.id,
              is_public: true,
            })
            ok.push(g.item.title)
          } catch (e: any) {
            failed.push({ title: g.item.title, why: e?.message || '未知错误' })
          }
          setAiImportDone((n) => n + 1)
        }
      } finally {
        setAiImporting(false)
      }
    }

    if (ok.length) fetchData()
    setAiPicked([])          // 导过的取消勾选,方便接着选下一批

    const shortImported = toImport.filter((g) => g.short).map((g) => g.item.title)
    const lines = [
      ok.length ? `成功导入 ${ok.length} 篇草稿：${ok.map((t) => `「${t}」`).join('')}` : '',
      shortImported.length
        ? `其中 ${shortImported.length} 篇正文偏少，建议进列表补充后再发布`
        : '',
      declinedShort.length
        ? `未导入 ${declinedShort.length} 条（正文偏少）：${declinedShort.map((s) => `「${s.item.title}」`).join('')}`
        : '',
      failed.length
        ? `失败 ${failed.length} 条：${failed.map((f) => `「${f.title}」（${f.why}）`).join('')}`
        : '',
    ].filter(Boolean)

    appModal.info({
      title: `批量导入完成：成功 ${ok.length} 篇 · 未导入 ${declinedShort.length} 条 · 失败 ${failed.length} 条`,
      width: 560,
      content: (
        <div style={{ fontSize: 12.5, lineHeight: 1.9, maxHeight: 320, overflow: 'auto' }}>
          {lines.length ? (
            lines.map((l, i) => (
              <div key={i} style={{ marginBottom: 6 }}>
                {l}
              </div>
            ))
          ) : (
            <div>没有可导入的内容。</div>
          )}
          <div style={{ marginTop: 10, color: '#8A94A6' }}>
            草稿已进内容列表，逐篇核对无误后再点「发布」。
          </div>
        </div>
      ),
      okText: '知道了',
    })
  }

  // ---- Actions ----
  const openCreateModal = () => {

    setEditingItem(null)
    setFormContentType('article')
    setUploadedVideoName('')
    setVideoHint('')
    form.resetFields()
    form.setFieldsValue({ content_type: 'article', is_public: true, status: 'draft' })
    setModalOpen(true)
  }

  /**
   * AI 补全视频发布信息:标题 / 摘要 / 分类 / 标签。
   *
   * 依据是「文件名 + 上方那一句话主题」;后端装了 Whisper 时还会先识别视频
   * 语音,真正"听懂"内容再成文(首次较慢,超时会先按文件名出一版)。
   *
   * ⚠️ 只预填,**不自动发布** —— 党建内容需人工审核;且只覆盖 AI 真给了值的
   * 字段,绝不会动已经自动带出的时长/封面。
   */
  const runVideoAiFill = async (urlArg?: string, originalName?: string) => {
    const videoUrl = urlArg ?? form.getFieldValue('video_url')
    if (!videoUrl) {
      message.warning('请先填写视频地址或上传视频文件')
      return
    }
    setVideoAiLoading(true)
    try {
      const res: any = await uploadAPI.videoMeta({
        filename: originalName || uploadedVideoName || String(videoUrl).split('/').pop() || '',
        hint: videoHint,
        url: videoUrl,
        use_asr: true,
      })

      const patch: any = {}
      if (res?.title) patch.title = res.title
      if (res?.summary) patch.summary = res.summary
      if (res?.category_id != null) patch.category_id = res.category_id
      if (Array.isArray(res?.tag_ids) && res.tag_ids.length) patch.tag_ids = res.tag_ids
      if (Object.keys(patch).length) form.setFieldsValue(patch)
      // 顺带新建了标签,刷新选项,否则多选框里看不到新标签的名字
      if (res?.tags_created?.length) fetchTags()

      if (!res?.ai_applied) {
        message.warning('AI 未能生成发布信息,请手动填写')
        return
      }
      const filled: string[] = []
      if (res.title) filled.push('标题')
      if (res.summary) filled.push('摘要')
      if (res.category_id != null) filled.push('分类')
      if (res.tag_ids?.length) filled.push('标签')
      let how = ''
      if (res.asr_used) how = '(已识别视频语音)'
      else if (!res.asr_available) how = '(未安装语音识别,按文件名生成)'
      else if (res.url && res.transcript_len === 0) how = '(语音识别未完成,稍后可再点一次 AI 补全)'
      message.success(
        `已补全${filled.join('、')}${how},请核对后发布` +
          (res.tags_created?.length ? `;新建标签:${res.tags_created.join('、')}` : '')
      )
    } catch (e: any) {
      message.error('AI 补全失败: ' + (e?.message || '未知错误') + ',请手动填写')
    } finally {
      setVideoAiLoading(false)
    }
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
          <>
            <Button icon={<DiffOutlined />} onClick={() => navigate('/revisions')}>题目更新审核</Button>
            <Button icon={<ReloadOutlined />} onClick={fetchData}>刷新</Button>
          </>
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
        <Button icon={<ThunderboltOutlined />} onClick={() => { clearSearch(); setAiOpen(true) }}>
          AI 智能采集
        </Button>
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

      <Drawer
        title={previewItem ? CONTENT_TYPE_MAP[previewItem.content_type] + '详情' : '内容详情'}
        open={!!previewItem}
        onClose={closePreview}
        width="min(820px, 100vw)"
        destroyOnHidden
        closable={false}
        extra={<Button onClick={closePreview}>返回列表</Button>}
        styles={{ body: { overscrollBehavior: 'contain', padding: 'clamp(16px, 3vw, 32px)' } }}
      >
        {previewItem && <ContentPreview key={previewItem.id} item={previewItem} apiBase={mediaBase()} />}
      </Drawer>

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
        <Form form={form} layout="vertical" initialValues={{ content_type: formContentType, is_public: true }}>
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
              <Form.Item
                label="视频主题提示"
                extra="一句话说明视频讲什么(可留空)。AI 补全会参考它;装了语音识别时还会自动识别视频内容。"
              >
                <Input
                  value={videoHint}
                  onChange={(e) => setVideoHint(e.target.value)}
                  maxLength={200}
                  placeholder="例如:党的二十大报告精神解读"
                  allowClear
                />
              </Form.Item>
              <Form.Item label="上传视频文件">
                <Space wrap>
                  <Upload
                    accept=".mp4,.mov,.avi,.mkv,.webm,.flv"
                    maxCount={1}
                    showUploadList={{ showPreviewIcon: true, showRemoveIcon: true }}
                    customRequest={async (options: any) => {
                      const { file, onSuccess, onError, onProgress } = options
                      try {
                        const res = await uploadAPI.uploadVideo(file)
                        const updates: any = { video_url: res.url }
                        // 上传即自动带出时长与封面,省掉两步手工操作
                        if (res.duration) updates.video_duration = Math.round(res.duration)
                        if (res.cover_url) updates.cover_image_url = res.cover_url
                        setUploadedVideoName(res.original_name || file.name)
                        form.setFieldsValue(updates)
                        const bits: string[] = []
                        if (res.duration) bits.push(`时长 ${Math.round(res.duration)} 秒`)
                        if (res.cover_url) bits.push('已自动截取封面')
                        message.success(
                          bits.length
                            ? `视频上传成功（${bits.join('、')}）,正在生成标题摘要…`
                            : `视频上传成功: ${res.original_name || file.name},正在生成标题摘要…`
                        )
                        onSuccess?.(res, file)
                        // 上传完顺手把标题/摘要/分类/标签也补上;失败不影响上传结果
                        void runVideoAiFill(res.url, res.original_name || file.name)
                      } catch (err: any) {
                        const errMsg = err?.response?.data?.detail || err?.message || '上传失败'
                        message.error(errMsg)
                        onError?.(err)
                      }
                    }}
                  >
                    <Button icon={<UploadOutlined />}>上传视频</Button>
                  </Upload>
                  <Button
                    icon={<ThunderboltOutlined />}
                    loading={videoAiLoading}
                    onClick={() => runVideoAiFill()}
                  >
                    AI 补全
                  </Button>
                </Space>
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
            <Input allowClear placeholder="图片URL或上传本地图片" />
          </Form.Item>
          {cover?.startsWith('/uploads/images/article-') && (
            <Form.Item label="采集封面">
              <img src={mediaSource(cover, mediaBase())} alt="采集封面" style={{ maxWidth: '100%', maxHeight: 164, borderRadius: 8 }} />
              <Button type="link" onClick={() => form.setFieldValue('cover_image_url', '')}>移除封面</Button>
            </Form.Item>
          )}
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

      {/* ── 正文预览(受控弹窗)────────────────────── */}
      <Modal
        title={aiPreviewData?.title || '正文预览'}
        open={aiPreviewOpen}
        onCancel={() => setAiPreviewOpen(false)}
        width={820}
        footer={<Button onClick={() => setAiPreviewOpen(false)}>关闭</Button>}
      >
        {aiPreviewData?.cover_image_url
          ? <img src={mediaSource(aiPreviewData.cover_image_url, mediaBase())} alt="原文封面" style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 8 }} />
          : <p>未找到可用封面，导入后可手动上传。</p>}
        {aiPreviewData?.warning && (
          <div
            style={{
              margin: '4px 0 12px',
              padding: '8px 12px',
              background: '#FFF7E8',
              border: '1px solid #FFE0A3',
              borderRadius: 6,
              fontSize: 12.5,
              color: '#8A5410',
            }}
          >
            ⚠ {aiPreviewData.warning}
          </div>
        )}
        <div
          style={{
            maxHeight: 460,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            fontSize: 13,
            lineHeight: 1.8,
            color: '#1F2329',
          }}
        >
          {aiPreviewData?.body || '(该页面没有可提取的文字正文)'}
        </div>
      </Modal>

      {/* ── AI 智能采集 ───────────────────────────── */}
      <Modal
        title={
          <span>
            <ThunderboltOutlined style={{ color: '#1B4F8A', marginRight: 8 }} />
            AI 智能采集
          </span>
        }
        open={aiOpen}
        onCancel={closeAiModal}
        closable={!aiLocked}
        maskClosable={!aiLocked}
        keyboard={!aiLocked}
        width={920}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span style={{ marginRight: 'auto', fontSize: 12.5, color: '#8A94A6' }}>
              {aiImporting ? (
                <>
                  {aiImportPhase === 'fetch' ? '正在抓取正文' : '正在建草稿'}{' '}
                  <b style={{ color: '#1B4F8A' }}>{Math.min(aiImportDone + 1, aiPicked.length)}</b>
                  {' / '}
                  <b style={{ color: '#1F2329' }}>{aiPicked.length}</b> 条，请勿关闭…
                </>
              ) : (
                <>
                  已选 <b style={{ color: '#1F2329' }}>{aiPicked.length}</b> 条 · 导入后为
                  <b style={{ color: '#F53F3F' }}>草稿</b>，需人工审核再发布
                </>
              )}
            </span>
            <Space wrap>
              <Button onClick={closeAiModal} disabled={aiLocked}>
                取消
              </Button>
              {/* 单条时可走原来的表单流程(能先改标题、看正文再存) */}
              <Button
                disabled={aiPicked.length !== 1 || aiLocked || aiPreviewing >= 0}
                loading={aiFilling}
                onClick={handleAiFill}
              >
                填入发布表单
              </Button>
              <Button
                type="primary"
                disabled={aiPicked.length === 0 || aiLocked || aiPreviewing >= 0}
                loading={aiImporting}
                onClick={handleAiBatchImport}
              >
                批量导入 {aiPicked.length || ''} 篇草稿
              </Button>
            </Space>
          </div>
        }
      >
        <div style={{ marginTop: 8 }}>
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 13, marginBottom: 6 }}>
              <span style={{ color: '#F53F3F', marginRight: 4 }}>*</span>主题关键词
            </div>
            <Input
              placeholder="例如：党的二十大精神、党史学习、党章"
              aria-label="采集主题关键词"
              count={{ max: 40, show: true, strategy: value => Array.from(value).length }}
              value={aiKeyword}
              disabled={aiLocked || aiLoading}
              onChange={(e) => { clearSearch(); setAiKeyword(e.target.value) }}
              onPressEnter={e => { if (!e.nativeEvent.isComposing) void handleAiSearch() }}
              allowClear
            />
          </div>

          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 13, marginBottom: 6 }}>
              采集来源
              <span style={{ marginLeft: 8, fontSize: 12, color: '#8A94A6' }}>
                仅采集权威党建媒体，内容更可靠
              </span>
            </div>
            <Select
              mode="multiple"
              style={{ width: '100%' }}
              aria-label="采集来源"
              placeholder="请至少选择一个采集来源"
              disabled={aiLocked || aiLoading}
              value={aiSources}
              onChange={(v) => { clearSearch(); setAiSources(v) }}
              options={(aiSourceList.length ? aiSourceList : DEFAULT_SOURCES).map(s => ({ label: s.name, value: s.key }))}
            />
          </div>

          <Button type="primary" loading={aiLoading} disabled={aiLocked} onClick={handleAiSearch} style={{ marginBottom: 8 }}>
            智能检索
          </Button>
          <span style={{ marginLeft: 12, fontSize: 12, color: '#8A94A6' }}>
            AI 筛选文章、生成摘要并建议分类，导入时自动提取可用封面
          </span>

          {aiSearched && (
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #F0F2F5' }}>
              <div style={{ fontSize: 13, color: '#4E5969', marginBottom: 12 }}>
                {aiItems.length > 0 ? (
                  <>
                    <Tag color="blue" style={{ marginRight: 8 }}>AI 已排序</Tag>
                    检索到 <b style={{ color: '#1F2329' }}>{aiItems.length}</b> 条，已按相关性排序并生成摘要
                    <Button type="link" disabled={aiLocked} onClick={toggleAiPickAll}>
                      {allAiPicked ? '取消全选' : '全选'}
                    </Button>
                  </>
                ) : (
                  emptyMessage
                )}
              </div>

              <div style={{ maxHeight: 420, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
                {aiItems.map((item, idx) => (
                  <div
                    key={idx}
                    onClick={() => toggleAiPick(idx)}
                    style={{
                      border: `1px solid ${aiPicked.includes(idx) ? '#1B4F8A' : '#E5E6EB'}`,
                      background: aiPicked.includes(idx) ? '#F7FAFF' : '#fff',
                      borderRadius: 8,
                      padding: '14px 16px',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <Checkbox aria-label={'选择' + item.title} checked={aiPicked.includes(idx)} disabled={aiLocked}
                        onClick={(e) => e.stopPropagation()} onChange={() => toggleAiPick(idx)} />
                      <span style={{ fontSize: 14, fontWeight: 600, flex: 1 }}>{item.title}</span>
                      {item.preview?.cover_image_url && <Tag color="green">已提取封面</Tag>}
                      {item.relevance > 0 && (
                        <Tag color={item.relevance >= 80 ? 'green' : 'default'}>
                          相关度 {item.relevance}%
                        </Tag>
                      )}
                    </div>
                    <div style={{ marginTop: 6, fontSize: 12, color: '#8A94A6' }}>
                      {item.source_name}
                      {item.publish_date ? ` · ${item.publish_date}` : ''}
                      {item.category ? ` · 建议分类：${item.category}` : ''}
                    </div>
                    {item.summary && (
                      <div
                        style={{
                          marginTop: 8,
                          fontSize: 12.5,
                          color: '#4E5969',
                          lineHeight: 1.7,
                          background: '#FAFBFC',
                          borderLeft: '3px solid #C9DCF3',
                          padding: '8px 12px',
                          borderRadius: '0 4px 4px 0',
                        }}
                      >
                        <b style={{ color: '#1B4F8A' }}>AI 摘要：</b>
                        {item.summary}
                      </div>
                    )}
                    <div style={{ marginTop: 10, display: 'flex', gap: 16, alignItems: 'center' }}>
                      <Button type="link" disabled={aiLocked || aiPreviewing >= 0}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (aiPreviewing < 0) handleAiPreview(item, idx)
                        }}
                      >
                        {aiPreviewing === idx ? '抓取中…' : '预览正文'}
                      </Button>
                      <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                        查看原文 ↗
                      </a>
                      {/* 正文字数:点了「预览正文」抓到后才显示(搜索时不逐个抓,避免变慢) */}
                      {typeof item.chars === 'number' && (
                        <span
                          style={{
                            marginLeft: 'auto',
                            fontSize: 12,
                            color: item.too_short ? '#D46B08' : '#8A94A6',
                          }}
                        >
                          {item.too_short ? '⚠ ' : ''}正文 {item.chars} 字
                          {item.too_short ? '（偏少）' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  )
}
