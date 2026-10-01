/**
 * 资源与题库概览 —— 插进「数据总览」Tab，指标卡下方。
 *
 * 全是 count，没有口径争议。对应设计稿里的「资源与题库概览」那张卡组。
 *
 *  内容与题库是**全局资产**（不属于某个支部），所以这几项不随 org 变；
 *    「党员数 / 学习任务数」是组织相关的，会随 org 变 —— 后端已经处理好。
 */
import { useEffect, useState } from 'react'
import { Card, Col, Row, Skeleton, message, theme } from 'antd'
import { statisticsAPI } from '../../services/statistics'

interface ResourceOverview {
  content_total: number
  content_by_type: Record<string, number>
  content_public: number
  question_total: number
  question_by_type: Record<string, number>
  paper_total: number
  task_total: number
  org_total: number
  member_total: number
  top_categories: { name: string; count: number }[]
}

/** 后端返回的枚举 key 是英文，这里换成中文（找不到就原样显示） */
/** 后端返回的是枚举值。
 *   key 必须与后端**一字不差** —— 我第一版写成 single/multiple/judge，
 *     界面上就直接显示 "multi_ choice 51 · single_choice 465"（用户看到的原样）。
 *     真实枚举见 app/models/question.py：single_choice / multi_choice / true_false。 */
const TYPE_LABEL: Record<string, string> = {
  article: '文章',
  video: '视频',
  single_choice: '单选',
  multi_choice: '多选',
  true_false: '判断',
}

function label(key: string) {
  return TYPE_LABEL[key] || key
}

/** 一行「A 12 · B 3」样式的明细 */
function breakdown(map: Record<string, number> | undefined) {
  if (!map) return ''
  return Object.entries(map)
    .map(([k, v]) => `${label(k)} ${v}`)
    .join(' · ')
}

export default function ResourceOverview({ orgId }: { orgId?: number }) {
  const { token } = theme.useToken()
  const [data, setData] = useState<ResourceOverview | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    statisticsAPI
      .getResources(orgId ? { org_id: orgId } : undefined)
      .then((res: any) => {
        if (alive) setData(res)
      })
      .catch((err: any) => {
        //  必须把错误报出来 —— 静默吞掉会显示"暂无数据"，
        // 把真 bug 藏起来（接口 500 时用户以为是"还没数据"）。踩过。
        message.error(err?.response?.data?.message || '统计数据加载失败，请刷新重试')
        if (alive) setData(null)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [orgId])

  if (loading) {
    return (
      <Card title="资源与题库概览" style={{ marginTop: 16 }}>
        <Skeleton active paragraph={{ rows: 3 }} title={false} />
      </Card>
    )
  }
  if (!data) return null

  const cells = [
    {
      title: '学习内容',
      value: data.content_total,
      unit: '篇',
      detail: `${breakdown(data.content_by_type)}\n公共 ${data.content_public} · 任务专属 ${Math.max(
        0,
        data.content_total - data.content_public,
      )}`,
      accent: token.colorPrimary,
    },
    {
      title: '题库题目',
      value: data.question_total,
      unit: '题',
      detail: breakdown(data.question_by_type),
      accent: '#2F86C6',
    },
    {
      title: '试卷 / 学习任务',
      value: data.paper_total,
      unit: '套',
      detail: `学习任务 ${data.task_total} 项`,
      accent: '#2E7D5B',
    },
    {
      title: '组织 / 党员',
      value: data.org_total,
      unit: '个',
      detail: `在册党员 ${data.member_total} 人`,
      accent: '#B8860B',
    },
  ]

  return (
    <Card title="资源与题库概览" style={{ marginTop: 16 }} styles={{ body: { paddingTop: 20 } }}>
      <Row gutter={[16, 16]}>
        {cells.map((c) => (
          <Col xs={24} sm={12} xl={6} key={c.title}>
            <div
              style={{
                border: `1px solid ${token.colorBorderSecondary}`,
                borderLeft: `2px solid ${c.accent}`,
                borderRadius: token.borderRadiusLG,
                padding: '16px 18px',
                height: '100%',
              }}
            >
              <div style={{ fontSize: 12.5, color: token.colorTextSecondary }}>{c.title}</div>
              <div
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: 26,
                  fontWeight: 500,
                  fontVariantNumeric: 'tabular-nums',
                  color: token.colorTextHeading,
                  marginTop: 8,
                  lineHeight: 1,
                }}
              >
                {c.value}
                <small
                  style={{
                    fontFamily: 'inherit',
                    fontSize: 12.5,
                    color: token.colorTextSecondary,
                    marginLeft: 3,
                    fontWeight: 400,
                  }}
                >
                  {c.unit}
                </small>
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: token.colorTextTertiary,
                  marginTop: 8,
                  lineHeight: 1.7,
                  whiteSpace: 'pre-line',
                }}
              >
                {c.detail}
              </div>
            </div>
          </Col>
        ))}
      </Row>

      {data.top_categories.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <div style={{ fontSize: 12.5, color: token.colorTextSecondary, marginBottom: 10 }}>
            内容分类 Top {data.top_categories.length}
          </div>
          <Row gutter={[16, 8]}>
            {data.top_categories.map((c) => (
              <Col xs={12} sm={8} md={6} lg={4} key={c.name}>
                <div style={{ display: 'flex', gap: 8, fontSize: 12.5 }}>
                  <span
                    style={{
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: token.colorText,
                    }}
                  >
                    {c.name}
                  </span>
                  <span style={{ color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                    {c.count} 篇
                  </span>
                </div>
              </Col>
            ))}
          </Row>
        </div>
      )}
    </Card>
  )
}
