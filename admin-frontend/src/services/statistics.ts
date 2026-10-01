import request from './request'

export const statisticsAPI = {
  getOverview: (params?: { org_id?: number }) =>
    request.get('/statistics/overview', { params }),

  getLearning: (params?: { org_id?: number }) =>
    request.get('/statistics/learning', { params }),

  getExams: (params?: { org_id?: number }) =>
    request.get('/statistics/exams', { params }),

  // Backward-compatible aliases
  getDashboard: (params?: { org_id?: number }) =>
    request.get('/statistics/overview', { params }),

  getLearningStats: (params?: { org_id?: number }) =>
    request.get('/statistics/learning', { params }),

  getExamStats: (params?: { org_id?: number }) =>
    request.get('/statistics/exams', { params }),

  // Deprecated — no equivalent in current backend spec; kept for existing page compatibility
  exportReport: (params?: any) =>
    request.get('/statistics/export', { params, responseType: 'blob' }),

  /* ── 新增五项（2026-09）────────────────────────────────────────────────
      这五个接口后端都做了 branch_secretary 自动限定：支部书记登录时
        `scope_org` 优先于这里传的 `org_id`，**前端就算传了别的 org_id 也无效**。
        所以前端不需要（也不应该）自己判断角色去改参数 —— 权限在后端兜住。 */

  /** 资源与题库概览（纯 count） */
  getResources: (params?: { org_id?: number }) =>
    request.get('/statistics/resources', { params }),

  /** 学员学习情况明细。完成率分母 = 所在支部学习任务里的内容数 */
  getStudents: (params?: { org_id?: number; page?: number; size?: number }) =>
    request.get('/statistics/students', { params }),

  /** 资源学习情况（**无"下载人数"** —— 我们没有下载动作） */
  getContents: (params?: { org_id?: number; page?: number; size?: number }) =>
    request.get('/statistics/contents', { params }),

  /** AI 使用统计（对话 / 问数 / 评估 / 推荐） */
  getAiStats: (params?: { org_id?: number; days?: number }) =>
    request.get('/statistics/ai', { params }),

  /** 党员综合评价排名（按报告综合分的平均，已排除管理员） */
  getRanking: (params?: {
    org_id?: number
    period_start?: string
    page?: number
    size?: number
  }) => request.get('/statistics/ranking', { params }),

  /**
   * 按报告 id 取某一份 AI 评价报告的完整内容（排名页「看报告 →」用）。
   *
   *  这个接口**没有 org_id 参数** —— 归属由后端的 scope_org 决定：
   *    管理员可看任意人；支部书记只能看本支部的人，否则后端返回 404（不是 403，
   *    避免泄露"这份报告存在"这个信息）。
   */
  getReport: (logId: number) => request.get(`/statistics/ranking/report/${logId}`),

  /** 读评分权重（「评分权重」弹窗用）。
   *   只有管理员能读 —— 它是全站唯一一份配置，不分组织。 */
  getEvalWeights: () => request.get('/statistics/eval-weights'),

  /** 保存评分权重。
   *   服务端会校验：未知维度 / 非整数 / 越界 / **合计 ≠ 100** 一律 400。
   *     权重只影响**之后新生成**的报告，已有分数不重算。 */
  saveEvalWeights: (weights: Record<string, number>) =>
    request.put('/statistics/eval-weights', weights),
}
