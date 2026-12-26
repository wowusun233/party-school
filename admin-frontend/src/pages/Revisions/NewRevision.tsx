import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Alert, App, Button, DatePicker, Form, Input, Select, Upload } from 'antd'
import { ArrowLeftOutlined, DiffOutlined, UploadOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import { beijingTime } from '../Statistics/chartData'
import PageHeader from '../../components/PageHeader'
import { contentAPI } from '../../services/content'
import { revisions, type RevisionInput } from '../../services/revisions'

const today = () => dayjs(beijingTime(new Date().toISOString()).slice(0, 10))

const example = {
  title: '请假管理办法（演示）',
  source: '虚构示例，仅供演示',
  old_text: '第一条 普通请假应至少提前3天提交。经批准免除时限的除外。',
  new_text: '第二条 普通请假应至少提前5天提交。经批准免除时限的除外。',
}

interface Article { id: number; title: string; status: string; body_text: string; is_public: boolean; source?: string }

type FormValues = Omit<RevisionInput, 'effective_date'> & { effective_date: Dayjs }

export default function NewRevision() {
  const [query] = useSearchParams()
  const contentId = Number(query.get('content'))
  const navigate = useNavigate()
  const { message, modal } = App.useApp()
  const [form] = Form.useForm<FormValues>()
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!!contentId)
  const [error, setError] = useState('')
  const [keyword, setKeyword] = useState('')
  const [articles, setArticles] = useState<Article[]>([])
  const [linked, setLinked] = useState<Article>()
  const title = Form.useWatch('title', form)

  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      contentAPI.getList({ status: 'published', content_type: 'article', keyword, page_size: 50 })
        .then(data => {
          if (live) setArticles(data.items.filter((article: Article) => article.body_text?.trim()))
        })
        .catch(() => { if (live) message.error('未能加载原文列表，请稍后重试。') })
    }, 280)
    return () => { live = false; clearTimeout(timer) }
  }, [keyword, message])

  function link(article: Article | undefined) {
    setLinked(article)
    if (article) {
      form.setFieldsValue({ title: article.title, old_text: article.body_text, source: article.source ?? '' })
    }
  }
  useEffect(() => {
    if (!contentId) return
    let live = true
    setLoading(true)
    contentAPI.getById(contentId).then(article => {
      if (!live) return
      if (article.status !== 'published' || !article.body_text?.trim()) throw new Error('请选择已发布且有正文的原文。')
      link(article)
    }).catch(err => { if (live) setError(err.message) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [contentId])

  async function submit(values: FormValues) {
    if (values.old_text.trim() === values.new_text.trim()) {
      setError('两份文本相同，请核对新旧版本。')
      return
    }
    setError('')
    setBusy(true)
    try {
      const data = await revisions.preview({
        ...values, title: values.title.trim(), source: values.source?.trim() || '',
        content_id: linked?.id, effective_date: values.effective_date.format('YYYY-MM-DD'),
      })
      navigate('/revisions/' + data.id, { replace: true })
    } catch (err: any) {
      setError(err.message || '生成失败，请检查文本后重试。')
    } finally {
      setBusy(false)
    }
  }
  function chooseArticle(article: Article | undefined) {
    if (article && form.getFieldValue('old_text')?.trim()) {
      modal.confirm({
        title: '切换关联原文？',
        content: '当前的名称、来源和旧版条文将替换为所选文章的内容，新版条文会保留。',
        okText: '替换原文', onOk: () => link(article),
      })
    } else if (!article && linked) {
      modal.confirm({
        title: '取消原文关联？',
        content: '两版文本将保留。补学发布范围将不再受原文阅读权限限制。',
        okText: '取消关联', cancelText: '保留关联', onOk: () => link(undefined),
      })
    } else link(article)
  }

  function sample() {
    const fill = () => {
      setError('')
      setLinked(undefined)
      form.setFieldsValue({ ...example, effective_date: today() })
    }
    if (linked || form.isFieldsTouched()) {
      modal.confirm({ title: '用示例替换当前表单？', content: '当前输入和原文关联将被清除。', okText: '填入示例', onOk: fill })
    } else fill()
  }

  function versionField(key: 'old_text' | 'new_text', label: string) {
    const readonly = key === 'old_text' && !!linked
    return <section>
      <div className="rev-spread">
        <label htmlFor={'rev_' + key}>{label}</label>
        {readonly ? <span className="rev-muted">已关联原文 · 只读</span> :
          <Upload showUploadList={false} accept=".txt,.md" beforeUpload={async file => {
            try {
              if (!/\.(txt|md)$/i.test(file.name) || file.size > 2 * 1024 * 1024) throw new Error()
              const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
              form.setFieldValue(key, text)
            } catch {
              message.error('请选择 2 MB 以内的 UTF-8 文本文件（.txt 或 .md）。')
            }
            return false
          }}>
            <Button icon={<UploadOutlined />} aria-label={label + '导入文本'}>导入文本</Button>
          </Upload>}
      </div>
      <Form.Item name={key} rules={[{ required: true, whitespace: true, message: '请填写' + label }, { max: 100000, message: '单版限 10 万字，请分章核对。' }]}>
        <Input.TextArea readOnly={readonly} showCount rows={12} placeholder={'粘贴' + label + '，请保留原文条号和分段'} />
      </Form.Item>
    </section>
  }

  const options = linked && !articles.some(item => item.id === linked.id) ? [linked, ...articles] : articles
  return <>
    <PageHeader eyebrow="题库管理 / 题目更新审核" title="对比新旧条文"
      subtitle="生成预览后，可查看条文变化和可能受影响的题目。预览会保存到审核记录，题库保持不变。"
      actions={<Button onClick={() => navigate('/revisions')} icon={<ArrowLeftOutlined />}>返回审核记录</Button>} />
    <Form className="rev-panel" name="rev" form={form} layout="vertical" onFinish={submit}
      disabled={loading || busy} initialValues={{ effective_date: today() }}>
      <div className="rev-spread">
        <h2>版本信息</h2>
        <Button onClick={sample}>填入示例</Button>
      </div>
      {title === example.title && <Alert type="info" showIcon message="示例只填入两版条文。可先在题库添加判断题「未获豁免时，普通请假提前3天提交符合时限要求。」原答案选「正确」。" />}
      <div className="rev-inputs">
        <Form.Item label="关联已发布的学习原文（可选）" help={linked
          ? '旧版条文取自这篇原文。补学沿用原文阅读权限和学习记录，确认后原文保持不变。' : '选择后自动填入旧版条文，只有能查看这篇原文的学员才可收到补学。'}>
          <Select value={linked?.id} allowClear showSearch filterOption={false} placeholder="输入标题查找文章"
            onSearch={setKeyword} onChange={id => chooseArticle(options.find(article => article.id === id))}
            options={options.map(a => ({ value: a.id, label: a.title + (a.is_public ? ' · 公开' : ' · 限任务') }))}
            notFoundContent="没有匹配的已发布文章" />
        </Form.Item>
        <Form.Item label="条例名称" name="title" rules={[{ required: true, whitespace: true, message: '请输入条例名称' }]}>
          <Input maxLength={200} placeholder="如《学员管理办法》" />
        </Form.Item>
        <Form.Item label="修订依据或来源" name="source"><Input maxLength={1024} placeholder="发布机关、文号或原文链接" /></Form.Item>
        <Form.Item label="生效日期（北京时间）" name="effective_date" rules={[{ required: true, message: '请选择生效日期' }]}>
          <DatePicker style={{ width: '100%' }} />
        </Form.Item>
      </div>
      <div className="rev-inputs rev-versions">
        {versionField('old_text', '旧版条文')}
        {versionField('new_text', '新版条文')}
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <div className="rev-spread">
        <span className="rev-muted">可导入 UTF-8 格式的 .txt 或 .md 文件。</span>
        <Button htmlType="submit" type="primary" icon={<DiffOutlined />} loading={busy}>生成对比预览</Button>
      </div>
    </Form>
  </>
}
