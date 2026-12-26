import request from './request'

export type QuestionKind = 'single_choice' | 'multi_choice' | 'true_false'

export interface Rule {
  review_id: number
  policy_id: number
  title: string
  old_label: string
  new_label: string
  effective_date: string
  question_id: number
  active_question_id: number
  assigned: number
  completed: number
  passed: number
  retested: number
  retained: number
}

export interface TopicInput {
  name: string
  question_ids: number[]
  content_ids: number[]
  prerequisites: string[]
}

export interface Topic extends TopicInput {
  id: string
  kind: 'manual' | 'category' | 'rule'
  version: number
  question_count: number
  articles: { id: number; title: string }[]
  rules: Rule[]
  mastery: number | null
  previous_mastery: number | null
  samples: number
  due: number
  revision: number
  learners: number
  mean_interval: number | null
  mean_recall: number | null
  ability: number | null
}

export interface Item {
  id: number
  stem: string
  question_type: QuestionKind
  topic_ids: string[]
  difficulty: number
  discrimination: number
  samples: number
  calibrated: boolean
  revised: boolean
  held: boolean
}

export interface Overview {
  topics: Topic[]
  items: Item[]
  learners: number
  observed: number
  due: number
  calibrated_items: number
}

export interface PaperTarget {
  counts: Record<QuestionKind, number>
  topic_ids: string[]
  target_difficulty: number
  min_revised: number
  seed: number
}

export interface Preview {
  id: number
  plan: {
    fitness: number
    initial_fitness: number
    generations: number
    coverage: number
    mean_difficulty: number
    expected_accuracy: number
    revised_count: number
    repeated_count: number
    topic_ids: string[]
  }
  items: Item[]
}

export interface PaperDetails {
  title: string
  duration_minutes: number
  score: number
  pass_score: number
}

export interface Suggestion {
  id: number
  stem: string
  topics: string[]
}

export const adaptive = {
  overview: (signal: AbortSignal, orgId?: number): Promise<Overview> =>
    request.get('/adaptive/overview', { signal, params: { org_id: orgId } }),
  saveTopic: (data: TopicInput, previous?: Topic): Promise<Topic> => previous
    ? request.put('/adaptive/topics/' + encodeURIComponent(previous.id), { ...data, revision: previous.revision })
    : request.post('/adaptive/topics', data),
  suggestions: (policyId: number, signal: AbortSignal): Promise<Suggestion[]> =>
    request.get('/adaptive/suggestions/' + policyId, { signal }),
  preview: (data: PaperTarget): Promise<Preview> => request.post('/adaptive/papers/preview', data, { timeout: 60000 }),
  confirm: (id: number, data: PaperDetails): Promise<{ id: number; title: string }> =>
    request.post('/adaptive/papers/' + id + '/confirm', { ...data, confirmed: true }),
}
