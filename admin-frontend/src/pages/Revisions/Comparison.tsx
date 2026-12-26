import { useMemo } from 'react'
import type { Change, Draft } from '../../services/revisions'
import { compareText, choiceKeys } from './diff'
import './comparison.css'

export const types: Record<string, string> = {
  single_choice: '单选题', multi_choice: '多选题', true_false: '判断题',
}

interface PairProps {
  before: string
  after: string
  label: string
  left?: string
  right?: string
  emphasize?: boolean
}

export function Pair({ before, after, label, left = '修改前', right = '修改后', emphasize }: PairProps) {
  const sides = useMemo(() => compareText(before || '', after || ''), [before, after])
  const changed = before !== after
  return (
    <div className={'rev-pair' + (changed && emphasize ? ' rev-key-change' : '')}>
      <div className="rev-field">{label}{changed && <strong>有变化</strong>}</div>
      {sides.map((side, k) => <div key={k} className="rev-side">
        <span className="rev-side-name">{k ? right : left}</span>
        <div>{!side.length ? '—' : side.map(({ changed, text }, i) =>
          !changed ? text : k ? <ins key={i}>{text}</ins> : <del key={i}>{text}</del>
        )}</div>
      </div>)}
    </div>
  )
}

export function ClauseComparison({ change }: { change: Change }) {
  return <Pair label="条文依据" before={change.old_text} after={change.new_text}
    left={`旧版 ${change.old_label || ''}`} right={`新版 ${change.new_label || ''}`} />
}

function answerText(draft: Draft, type: string) {
  return choiceKeys(draft.answer, type).map(key => {
    const option = draft.options.find(item => item.key === key)
    return option && option.text !== key ? `${key} · ${option.text}` : key
  }).join('、')
}

export function QuestionComparison({ before, after, type, previousType = type, change }: {
  before: Draft; after: Draft; type: string; previousType?: string; change?: Change
}) {
  const keys = Array.from(new Set([...before.options, ...after.options].map(item => item.key)))
  return <div className="rev-comparison">
    {change && <ClauseComparison change={change} />}
    {previousType !== type && <Pair label="题型" before={types[previousType]} after={types[type]} />}
    <Pair label="题干" before={before.stem} after={after.stem} />
    {keys.map(key => <Pair key={key} label={`选项 ${key}`}
      before={before.options.find(o => o.key === key)?.text ?? ''}
      after={after.options.find(o => o.key === key)?.text ?? ''} />)}
    <Pair label="正确答案" before={answerText(before, previousType)} after={answerText(after, type)} emphasize />
    <Pair label="解析" before={before.analysis ?? ''} after={after.analysis ?? ''} />
  </div>
}
