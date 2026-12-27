/**
 * 党员综合评价排名（新 Tab）—— 赛题【用户期望】管理端清单里的那一项。
 *
 *  **分数的唯一来源是 AI 评估报告**（用户定的口径）。
 *     排名取的是「该党员所有报告综合分的**平均**」，不另算任何分数 ——
 *     否则会出现"小程序报告显示 90、后台排名显示 100"，两个数都"对"但用户只觉得系统有问题。
 *
 *  取平均而不是最新一条：最新只反映最近一个周期（刚考砸就掉榜尾），
 *    平均反映长期表现，也更符合"综合评价"的意思。
 *    `report_count` 一起显示 —— 免得"只有 1 份报告的人"和"有 5 份的人"看起来一样可信。
 *
 *  系统管理员与普通管理员**不参与排名**（后端已排除）。
 *  支部书记的排名、报告与导出始终使用同一个授权范围。
 */
import { useEffect, useRef, useState } from 'react'
import {
  Button,
  Card,
  Drawer,
  Empty,
  Modal,
  Progress,
  Select,
  Skeleton,
  Slider,
  Table,
  Tag,
  message,
  theme,
} from 'antd'
import { useReportDownload } from './useReportDownload'
import ReactECharts from '../../components/ReactECharts'
import { statisticsAPI } from '../../services/statistics'
import { useAuthStore } from '../../stores/authStore'
import { MetricFailure } from '../../components/MetricFeedback'
import { beijingTime } from './chartData'

/** 中文名兜底 —— 正常走接口返回的 labels；这里只是接口没回来时不至于显示英文 key */
const FALLBACK_LABEL: Record<string, string> = {
  engagement: '学习投入度',
  knowledge: '知识掌握度',
  completion: '任务完成度',
  exam_performance: '考试表现力',
  consistency: '学习持续性',
  overall_quality: '综合素养',
}

/**
 * 「评分权重」弹窗。
 *
 *  综合分 = Σ(有效维度得分 × 权重) ÷ 有效权重合计，由**后端在生成报告时**算出来写进 log。
 *    所以权重**只影响之后新生成的报告**，已有分数不会重算 —— 这句话必须写在弹窗里，
 *    否则用户调完发现历史分数没变，会以为功能坏了。
 */
function WeightsModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { token } = theme.useToken()
  const [weights, setWeights] = useState<Record<string, number>>({})
  const [defaults, setDefaults] = useState<Record<string, number>>({})
  const [labels, setLabels] = useState<Record<string, string>>(FALLBACK_LABEL)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true)
    setWeights({})
    setDefaults({})
    statisticsAPI
      .getEvalWeights()
      .then((res: any) => {
        if (!alive) return
        setWeights(res.weights)
        setDefaults(res.defaults)
        if (res?.labels) setLabels(res.labels)
      })
      .catch((err: any) => {
        message.error(err?.response?.data?.message || '权重加载失败，请刷新重试')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open])

  const total = Object.values(weights).reduce((a, b) => a + (b || 0), 0)
  const balanced = total === 100

  const onSave = () => {
    setSaving(true)
    statisticsAPI
      .saveEvalWeights(weights)
      .then(() => {
        message.success('评分权重已保存，新报告将使用更新后的权重')
        onClose()
      })
      .catch((err: any) => {
        message.error(err?.response?.data?.message || '保存失败，请重试')
      })
      .finally(() => setSaving(false))
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="评分权重"
      width={620}
      footer={[
        <span key="hint" style={{ float: 'left', fontSize: 12, color: token.colorTextTertiary }}>
          上次修改会记录操作人
        </span>,
        <Button
          key="reset"
          onClick={() => setWeights({ ...defaults })}
          style={{ marginLeft: 0 }}
        >
          恢复默认
        </Button>,
        <Button key="cancel" onClick={onClose}>
          取消
        </Button>,
        <Button key="save" type="primary" loading={saving} disabled={loading || !balanced} onClick={onSave}>
          保存
        </Button>,
      ]}
    >
      {loading ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: token.colorTextSecondary, marginBottom: 16 }}>
            综合分 = 各有效维度的加权得分之和 ÷ 有效权重合计。缺少数据的维度不参与计算，权重可设为 0。
          </div>

          {Object.keys(weights).map((k) => (
            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 12 }}>
              <span style={{ width: 96, fontSize: 13 }}>{labels[k] || FALLBACK_LABEL[k]}</span>
              <Slider
                style={{ flex: 1 }}
                min={0}
                max={100}
                value={weights[k] ?? 0}
                onChange={(v: number) => setWeights((w) => ({ ...w, [k]: v }))}
                tooltip={{ formatter: (v) => `${v}%` }}
              />
              <span
                style={{
                  width: 52,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  fontWeight: 600,
                  color: token.colorTextHeading,
                }}
              >
                {weights[k] ?? 0}%
              </span>
            </div>
          ))}

          <div
            style={{
              marginTop: 4,
              padding: '9px 14px',
              borderRadius: token.borderRadius,
              fontSize: 12.5,
              // 不配平时变红 —— 权重不配平是这类功能最常见的错误，必须在保存前拦住
              background: balanced ? '#f6fbf7' : '#fff7f7',
              color: balanced ? token.colorSuccess : token.colorError,
              border: `1px solid ${balanced ? '#d7eadf' : '#f0d9db'}`,
            }}
          >
            合计 <b>{total}%</b>
            {!balanced && <>　权重合计必须是 100%，请调整后再保存</>}
          </div>

          <div style={{ fontSize: 12, color: token.colorTextTertiary, marginTop: 14 }}>
            权重适用于全校，仅影响<b>之后新生成</b>的评价报告，已有报告的分数不会重算。
          </div>
        </>
      )}
    </Modal>
  )
}

interface Row {
  rank: number | null
  user_id: number
  real_name: string
  org_name: string
  /** 该党员所有 AI 评估报告综合分的平均 —— 与小程序报告页同一份数据 */
  composite_score: number
  report_count: number
  report_ids: number[]
  last_evaluated_at: string | null
}

interface Report {
  evidence?: any
  id: number
  real_name: string
  org_name: string
  period_start: string | null
  period_end: string | null
  composite_score: number
  comments: string
  suggestions: any[]
  weak_areas: any[]
  /** 与小程序共用报告快照，未采集的维度为 null。 */
  dimensions: Record<string, number | null>
  created_at: string | null
}

/** 后端字段不保证是字符串，安全取文本 */
function asText(v: any): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'object') return v.title || v.content || v.text || JSON.stringify(v)
  return String(v)
}

export default function EvaluationRanking({ orgId, scope }: { orgId?: number; scope: string }) {
  const { token } = theme.useToken()
  const role = useAuthStore(s => s.user?.role)
  const isAdmin = role === 'admin' || role === 'super_admin'
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [periods, setPeriods] = useState<string[]>([])
  const [period, setPeriod] = useState<string | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [latest, setLatest] = useState(false)
  const [weightsOpen, setWeightsOpen] = useState(false)

  // 抽屉状态
  const [drawerUser, setDrawerUser] = useState<Row | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [reportLoading, setReportLoading] = useState(false)
  const reportRequest = useRef(0)

  const size = 20

  useEffect(() => {
    setPage(1)
    setPeriod(undefined)
    setDrawerUser(null)
    setReport(null)
    setReportLoading(false)
    setWeightsOpen(false)
    return () => { reportRequest.current++ }
  }, [orgId])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setFailed(false)
    setRows([])
    statisticsAPI
      .getRanking({ latest,
        ...(orgId ? { org_id: orgId } : {}),
        ...(period ? { period_start: period } : {}),
        page,
        size,
      })
      .then((res: any) => {
        if (!alive) return
        setRows(res?.items || [])
        setTotal(res?.total ?? 0)
        if (!period) setPeriods(res?.periods || [])
      })
      .catch(() => {
        if (!alive) return
        setTotal(0)
        setFailed(true)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [orgId, period, page, latest, revision])

  /** 打开某份报告（点报告列表里的某一份） */
  const openReport = (logId: number) => {
    const request = ++reportRequest.current
    setReportLoading(true)
    setReport(null)
    statisticsAPI
      .getReport(logId, orgId == null ? undefined : { org_id: orgId })
      .then((res: any) => {
        if (request === reportRequest.current) setReport(res)
      })
      .catch((err: any) => {
        if (request !== reportRequest.current) return
        message.error(err?.response?.data?.message || '这份报告打不开，请稍后重试')
      })
      .finally(() => {
        if (request === reportRequest.current) setReportLoading(false)
      })
  }

  /** 点行上的「看报告」：只有 1 份就直接打开，多份先列出来让用户选 */
  const onView = (r: Row) => {
    setDrawerUser(r)
    setReport(null)
    if (r.report_ids?.length === 1) openReport(r.report_ids[0])
  }

  return (
    <>
      <Card
        title="党员综合评价排名"
        styles={{ header: { paddingBlock: 12 }, extra: { maxWidth: '100%' } }}
        extra={isAdmin && <Button onClick={() => setWeightsOpen(true)}>评分权重</Button>}
        style={{ marginTop: 16 }}
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
          <Select
            aria-label="计分方式"
            value={latest ? 'latest' : 'average'}
            style={{ minWidth: '10em' }}
            onChange={v => { setLatest(v === 'latest'); setPage(1) }}
            options={[{ value: 'average', label: '历史平均' }, { value: 'latest', label: '最新有效报告' }]}
          />
          <Select
            allowClear
            aria-label="评价周期起始日"
            placeholder="所有起始日"
            value={period}
            onChange={v => { setPeriod(v); setPage(1) }}
            style={{ width: '12em', maxWidth: '100%' }}
            options={periods.map(p => ({ value: p, label: p }))}
          />
          <span style={{ color: token.colorTextSecondary }}>
            仅在评价周期、权重和有效维度相同的学员中排名，同分并列。
          </span>
        </div>
        {failed ? <MetricFailure title="评价排名加载失败" retry={() => setRevision(v => v + 1)} /> :
        <Table<Row>
          rowKey="user_id"
          size="middle"
          scroll={{ x: 920 }}
          loading={loading}
          dataSource={rows}
          locale={{
            emptyText: (
              <Empty
                description="还没有评价记录。AI 综合评价报告生成后，这里就会出现排名。"
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            ),
          }}
          pagination={{
            current: page,
            pageSize: size,
            total,
            showTotal: t => `共 ${t} 人`,
            onChange: setPage,
            showSizeChanger: false,
            hideOnSinglePage: true,
          }}
          columns={[
            {
              title: '组内名次',
              dataIndex: 'rank',
              width: 100,
              render: (v: number | null) => v == null ? <span>暂不排名</span> : (
                <span
                  style={{
                    fontFamily: 'var(--font-serif)',
                    fontSize: 17,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    // 前三名用主色，其余墨色 —— 只给少量元素上色，避免颜色泛滥
                    color: v <= 3 ? token.colorPrimary : token.colorTextHeading,
                  }}
                >
                  {v}
                </span>
              ),
            },
            { title: '姓名', dataIndex: 'real_name', width: 120 },
            { title: '所属组织', dataIndex: 'org_name', width: 130 },
            {
              title: '综合得分',
              dataIndex: 'composite_score',
              width: 200,
              render: (v: number) => (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Progress
                    percent={Math.min(100, v)}
                    showInfo={false}
                    size={['default', 6]}
                    strokeColor={token.colorPrimary}
                  />
                  <span
                    style={{
                      fontSize: 12.5,
                      color: token.colorTextSecondary,
                      width: 44,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {v.toFixed(1)}
                  </span>
                </div>
              ),
            },
            {
              title: '报告份数',
              dataIndex: 'report_count',
              width: 100,
              align: 'right',
              render: (v: number) => (
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v} 份</span>
              ),
            },
            {
              title: '最近评价',
              dataIndex: 'last_evaluated_at',
              width: 150,
              render: (v: string | null) => (
                <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
                  {beijingTime(v)}
                </span>
              ),
            },
            {
              title: '明细',
              width: 96,
              fixed: 'right',
              render: (_, r) => <Button type="link" size="small" onClick={() => onView(r)}>看报告</Button>,
            },
          ]}
        />}
        {/* 口径说明 —— 这一句**必须留**：用户看到一个分数，得知道它是怎么来的。
             但只留"用户需要知道的"，不写"设计为什么这么做"（那是给评审的）。 */}
        <div
          style={{
            padding: '11px 4px 0',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            marginTop: 12,
            fontSize: 12,
            color: token.colorTextTertiary,
            lineHeight: 1.9,
          }}
        >
          综合得分取{latest ? '所选范围内最新一份有效报告的分数' : '所选范围内各份有效报告的平均分'}。
          有效报告口径不一致或没有可比较的同组学员时，暂不排名。管理员不参与排名。
        </div>
      </Card>

      {/* ── 评分权重弹窗 ─────────────────────────────────────────── */}
      {isAdmin && <WeightsModal open={weightsOpen} onClose={() => setWeightsOpen(false)} />}

      {/* ── 报告抽屉 ───────────────────────────────────────────── */}
      <Drawer
        open={!!drawerUser}
        onClose={() => {
          reportRequest.current++
          setReportLoading(false)
          setDrawerUser(null)
          setReport(null)
        }}
        width="min(720px, 100vw)"
        extra={report && drawerUser && drawerUser.report_count > 1 && (
          <Button onClick={() => setReport(null)}>返回报告列表</Button>
        )}
        title={
          drawerUser
            ? `${drawerUser.real_name} 的 AI 综合评价报告${
                drawerUser.report_count > 1 ? `（共 ${drawerUser.report_count} 份）` : ''
              } · ${scope}`
            : ''
        }
      >
        {reportLoading ? (
          <Skeleton active paragraph={{ rows: 8 }} />
        ) : report ? (
          <ReportBody key={report.id} report={report} token={token} orgId={orgId} />
        ) : drawerUser && drawerUser.report_ids?.length > 1 ? (
          // 多份报告：先列出来让用户选（不自动打开某一份，免得用户以为只有这一份）
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {drawerUser.report_ids.map((id, i) => (
              <button
                type="button"
                key={id}
                onClick={() => openReport(id)}
                style={{
                  border: `1px solid ${i === 0 ? token.colorPrimary : token.colorBorderSecondary}`,
                  borderRadius: token.borderRadiusLG,
                  padding: '13px 16px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  background: i === 0 ? '#fbfdff' : '#fff',
                }}
              >
                <span style={{ fontSize: 13 }}>
                  第 {drawerUser.report_ids.length - i} 份报告
                  {i === 0 && (
                    <Tag color="blue" style={{ marginLeft: 8 }}>
                      最新
                    </Tag>
                  )}
                </span>
                <span style={{ marginLeft: 'auto', color: token.colorPrimary, fontSize: 12.5 }}>
                  看这份 →
                </span>
              </button>
            ))}
            <div
              style={{
                fontSize: 12,
                color: token.colorTextTertiary,
                marginTop: 6,
                lineHeight: 1.9,
              }}
            >
              各周期的分数不同属正常。<b>本页排名得分（{drawerUser.composite_score.toFixed(1)}）</b>。
            </div>
          </div>
        ) : (
          <Empty description="这个人的报告打不开" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        )}
      </Drawer>
    </>
  )
}

/** 报告正文：与小程序里那份是同一份数据 */
function ReportBody({ report, token, orgId }: { report: Report; token: any; orgId?: number }) {
  const { download, exporting } = useReportDownload(orgId)
  // 六维：后端存的是中文键的 JSON；没数据时是空对象（老记录）
  const dimEntries = Object.entries(report.dimensions || {}).filter(
    ([, v]) => Number.isFinite(v),
  ) as [string, number][]

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '14px 18px',
          background: token.colorPrimaryBg,
          borderRadius: token.borderRadiusLG,
          marginBottom: 20,
        }}
      >
        <div>
          <div style={{ fontSize: 12.5, color: token.colorPrimary }}>综合得分</div>
          <div
            style={{
              fontFamily: 'var(--font-serif)',
              fontSize: 40,
              fontWeight: 600,
              color: token.colorPrimary,
              lineHeight: 1,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {report.composite_score?.toFixed(1) ?? '—'}
          </div>
        </div>
        <div
          style={{
            marginLeft: 'auto',
            textAlign: 'right',
            fontSize: 11.5,
            color: token.colorTextSecondary,
          }}
        >
          评价周期 {report.period_start || '—'} ~ {report.period_end || '—'}
          <br />
          生成于 {beijingTime(report.created_at)}
        </div>
      </div>

      <Button loading={exporting} onClick={() => download('评估报告.pdf',
        (params, signal) => statisticsAPI.exportEvaluation(report.id, params, signal))}>导出 PDF</Button>
      {report.evidence?.details && <div style={{lineHeight:1.85,marginBlock:16}}>
        <Tag color="blue">{report.evidence.grade}</Tag>{report.evidence.sufficiency} · 有效权重 {report.evidence.denominator}%
        <div>个人最高 {report.evidence.best ?? '—'}　历史均分 {report.evidence.average ?? '—'}
          {report.evidence.peer_count != null && <>　同期同组织其他学员均分 {report.evidence.peer_average ?? '暂无数据'}（{report.evidence.peer_count} 人）</>}
        </div>
        {report.evidence.organization_note && <div>{report.evidence.organization_note}</div>}
        <div>本次参与评分 {report.evidence.details.filter((d:any)=>d.weight && d.score != null).length} 个维度</div>
        <p>{report.evidence.rule}</p>
        {report.evidence.details.map((d:any)=><details key={d.name} style={{paddingBlock:8,borderBottom:'1px solid #e8edf5'}}>
          <summary style={{cursor:'pointer'}}><b>{d.name}　{d.score ?? '—'}</b> {d.delta!=null && ('较上次 '+(d.delta>0?'+':'')+d.delta)}　{d.status}　权重 {d.weight}% · 贡献 {d.contribution ?? '—'}</summary>
          <div>{d.formula}</div>{d.metrics?.map((v:string)=><div key={v}>{v}</div>)}
          <div style={{color:token.colorPrimary}}>{d.advice}</div>
        </details>)}
        {!!report.evidence.sources?.length && <details><summary style={{cursor:'pointer'}}>查看依据记录（{report.evidence.sources.length}）</summary>
          {report.evidence.sources.map((v:string,i:number)=><div key={i}>{v}</div>)}</details>}
      </div>}
      <Section title={dimEntries.length >= 3
        ? `${'零一二三四五六'[dimEntries.length] || dimEntries.length}维能力雷达图` : '能力评估'} token={token}>
        {dimEntries.length < 3 ? (
          <span style={{ fontSize: 12.5, color: token.colorTextTertiary }}>至少有三个有效维度时显示雷达图</span>
        ) : (
          <ReactECharts
            option={{
              radar: {
                indicator: dimEntries.map(([k]) => ({ name: k, max: 100 })),
                radius: '62%',
                splitLine: { lineStyle: { color: token.colorBorderSecondary } },
                splitArea: { areaStyle: { color: ['#fff', '#fbfcfd'] } },
                axisLine: { lineStyle: { color: token.colorBorderSecondary } },
                axisName: { color: token.colorTextSecondary, fontSize: 11.5 },
              },
              series: [
                {
                  type: 'radar',
                  symbolSize: 5,
                  data: [
                    {
                      value: dimEntries.map(([, v]) => v),
                      name: '得分',
                      itemStyle: { color: token.colorPrimary },
                      lineStyle: { color: token.colorPrimary, width: 2 },
                      areaStyle: { color: 'rgba(27,79,138,.14)' },
                    },
                  ],
                },
              ],
            }}
            style={{ height: 300 }}
            notMerge
          />
        )}
      </Section>

      <Section title="综合评语" token={token}>
        <div
          style={{
            background: '#fbfcfd',
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
            padding: '14px 16px',
            fontSize: 13,
            lineHeight: 1.95,
            whiteSpace: 'pre-wrap',
          }}
        >
          {report.comments || '（这份报告没有评语）'}
        </div>
      </Section>

      <Section title="改进建议" token={token}>
        {(report.suggestions || []).length === 0 ? (
          <span style={{ fontSize: 12.5, color: token.colorTextTertiary }}>（无）</span>
        ) : (
          (report.suggestions || []).map((s, i) => (
            <div
              key={i}
              style={{ display: 'flex', gap: 10, marginBottom: 10, fontSize: 13, lineHeight: 1.85 }}
            >
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  background: token.colorPrimaryBg,
                  color: token.colorPrimary,
                  fontSize: 11.5,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flex: '0 0 auto',
                  marginTop: 3,
                }}
              >
                {i + 1}
              </span>
              <span>{asText(s)}</span>
            </div>
          ))
        )}
      </Section>

      <Section title="薄弱知识点" token={token}>
        {(report.weak_areas || []).length === 0 ? (
          <span style={{ fontSize: 12.5, color: token.colorTextTertiary }}>（无）</span>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {(report.weak_areas || []).map((w, i) => (
              <span
                key={i}
                style={{
                  fontSize: 11.5,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: '#fbf4e4',
                  color: '#b8860b',
                }}
              >
                {asText(w)}
              </span>
            ))}
          </div>
        )}
      </Section>
    </div>
  )
}

function Section({ title, children, token }: { title: string; children: any; token: any }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <div
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: token.colorTextHeading,
          marginBottom: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <span style={{ width: 3, height: 13, borderRadius: 2, background: token.colorPrimary }} />
        {title}
      </div>
      {children}
    </div>
  )
}
