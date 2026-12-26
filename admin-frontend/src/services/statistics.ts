import request from './request'

type Scope = { org_id?: number }

export interface StatisticsScope {
  root_id: number | null
  orgs: { id: number; name: string; parent_id: number | null }[]
}

export interface KnowledgeStats {
  learners: number
  observed: number
  due: number
  topics: {
    id: string
    name: string
    learners: number
    mastery: number | null
    due: number
    samples: number
    mean_recall: number | null
  }[]
}

export interface OverviewStats {
  total_users: number
  active_users: number
  total_contents: number
  completion_rate: number
  learning_record_count?: number
  completed_record_count?: number
  avg_study_hours: number
  avg_study_seconds?: number
  total_exams: number
  avg_score: number | null
  pass_rate: number | null
}

export interface LearningStats {
  completion_by_org: { org_id: number; org_name: string; rate: number; total: number; completed: number }[]
  daily_active: { date: string; count: number }[]
  duration_by_org: { org_id: number; org_name: string; hours: number; seconds?: number }[]
  top_contents: { title: string; view_count?: number; learner_count?: number }[]
}

export interface ExamStats {
  score_distribution: { range: string; count: number }[]
  pass_rate_by_org: { org_id: number; org_name: string; rate: number; total: number; passed: number }[]
  score_trend: { month: string; score: number; count: number }[]
  test_stats: { test_id: number; title: string; test_type: string; status: string; paper_title: string
    created_at: string | null; expected: number | null; participants: number; graded: number; avg_score: number | null; pass_rate: number | null }[]
  paper_stats: { paper_id: number; name: string; avg_score: number | null; pass_rate: number | null; participants: number; graded: number }[]
}

export interface StudentStats {
  user_id: number
  real_name: string
  username: string
  org_name: string
  duration_seconds: number
  duration_minutes: number
  learned_count: number
  required_count: number
  completed_count: number
  rate: number
  last_learned_at: string | null
  exam_count: number
  passed_count: number | null
  avg_score: number | null
  practice_count: number
}

export interface StudentLearningItem {
  record_id: number | null
  content_id: number
  content_title: string
  content_type: 'article' | 'video'
  task_id: number | null
  task_title: string | null
  due_date: string | null
  required: boolean
  status: 'not_started' | 'in_progress' | 'completed'
  progress_percent: number
  duration_seconds: number
  started_at: string | null
  updated_at: string | null
  completed_at: string | null
}

export interface StudentExamItem {
  result_id: number | null
  test_id: number | null
  title: string
  test_type: 'formal_exam' | 'practice'
  paper_title: string | null
  status: 'upcoming' | 'not_started' | 'missed' | 'in_progress' | 'submitted' | 'graded'
  attempt_number: number | null
  starts_at: string | null
  ends_at: string | null
  start_time: string | null
  submit_time: string | null
  total_score: number | null
  max_score: number | null
  score_percent: number | null
  is_passed: boolean | null
  answer_counts: { total: number; correct: number; wrong: number; unanswered: number } | null
}

export interface StudentDetail {
  student: StudentStats
  learning: StudentLearningItem[]
  exams: StudentExamItem[]
}

export interface ResourceStats {
  content_total: number
  content_by_type: Record<string, number>
  content_public: number
  question_total: number | null
  question_by_type: Record<string, number>
  paper_total: number | null
  task_total: number
  org_total: number
  member_total: number
  top_categories: { name: string; count: number }[]
}

const getOverview = (params?: Scope, signal?: AbortSignal) =>
  request.get<unknown, OverviewStats>('/statistics/overview', { params, signal })
const getLearning = (params?: Scope, signal?: AbortSignal) =>
  request.get<unknown, LearningStats>('/statistics/learning', { params, signal })
const getExams = (params?: Scope, signal?: AbortSignal) =>
  request.get<unknown, ExamStats>('/statistics/exams', { params, signal })

export const statisticsAPI = {
  getScope: (_params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, StatisticsScope>('/statistics/scope', { signal }),
  getKnowledge: (params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, KnowledgeStats>('/statistics/knowledge', { params, signal }),
  getOverview,
  getLearning,
  getExams,

  // Backward-compatible aliases
  getDashboard: getOverview,
  getLearningStats: getLearning,
  getExamStats: getExams,

  exportReport: (params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, Blob>('/statistics/export', { params, signal, responseType: 'blob' }),

  // 书记不传 org_id 汇总本级及下级，指定后仅统计该组织直属学员。服务端校验授权范围。
  /** 资源与题库概览（纯 count） */
  getResources: (params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, ResourceStats>('/statistics/resources', { params, signal }),

  getStudents: (params?: Scope & { page?: number; size?: number; keyword?: string }, signal?: AbortSignal) =>
    request.get<unknown, { items: StudentStats[]; total: number }>('/statistics/students', { params, signal }),

  getStudentDetail: (userId: number, params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, StudentDetail>(`/statistics/students/${userId}`, { params, signal }),

  /** 资源学习情况（**无"下载人数"** —— 我们没有下载动作） */
  getContents: (params?: { org_id?: number; page?: number; size?: number }) =>
    request.get('/statistics/contents', { params }),

  /** AI 使用统计（对话 / 问数 / 评估 / 推荐） */
  getAiStats: (params?: { org_id?: number; days?: number }) =>
    request.get('/statistics/ai', { params }),

  /** 党员综合评价排名（按报告综合分的平均，已排除管理员） */
  getRanking: (params?: {
    org_id?: number
    latest?: boolean
    period_start?: string
    page?: number
    size?: number
  }) => request.get('/statistics/ranking', { params }),

  getReport: (logId: number, params?: Scope) => request.get(`/statistics/ranking/report/${logId}`, { params }),

  exportEvaluation: (logId: number, params?: Scope, signal?: AbortSignal) =>
    request.get<unknown, Blob>(`/ai/evaluation/history/${logId}/pdf`, { params, signal, responseType: 'blob' }),

  /** 读评分权重（「评分权重」弹窗用）。
   *   只有管理员能读 —— 它是全站唯一一份配置，不分组织。 */
  getEvalWeights: () => request.get('/statistics/eval-weights'),

  /** 保存评分权重。
   *   服务端会校验：未知维度 / 非整数 / 越界 / **合计 ≠ 100** 一律 400。
   *     权重只影响**之后新生成**的报告，已有分数不重算。 */
  saveEvalWeights: (weights: Record<string, number>) =>
    request.put('/statistics/eval-weights', weights),
}
