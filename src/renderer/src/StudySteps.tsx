import type { Article } from '../../shared/articles'
import { effortLabel, engineNames } from '../../shared/settings'

type Step = { label: string; state: 'done' | 'now' | 'fail' | 'todo' }
const parseLabel: Record<Article['status'], string> = { queued: '排队解析', uploading: '上传中', parsing: '解析中', downloading: '下载结果', ready: '解析', failed: '解析失败' }

/** Parse → read-through → translate k/N → done, as shown on the home page and the study gate. */
export function studySteps(article: Article): Step[] {
  const study = article.study
  const parsed = article.status === 'ready'
  const status = study?.status
  const read = parsed && (status === 'translating' || status === 'done' || (study?.done ?? 0) > 0 || (status === 'failed' || status === 'paused') && (study?.total ?? 0) > 0)
  const translate = `翻译${study?.total ? ` ${study.done}/${study.total}` : ''}`
  return [
    { label: parseLabel[article.status], state: parsed ? 'done' : article.status === 'failed' ? 'fail' : 'now' },
    { label: '通读', state: read ? 'done' : status === 'reading' ? 'now' : status === 'failed' && parsed ? 'fail' : 'todo' },
    { label: translate, state: status === 'done' ? 'done' : status === 'translating' ? 'now' : status === 'failed' && read ? 'fail' : 'todo' },
    { label: '完成', state: status === 'done' ? 'done' : 'todo' },
  ]
}

export function StudySteps({ article }: { article: Article }) {
  const steps = studySteps(article)
  return <div className="steps">{steps.map((step, i) => <span key={step.label} className="step-wrap">
    {i > 0 && <span className="step-line" />}
    <span className={`step ${step.state}`}><i />{step.label}</span>
  </span>)}</div>
}

export function studyPercent(article: Article): number {
  const study = article.study
  if (!study || article.status !== 'ready') return 0
  if (study.status === 'done') return 100
  if (!study.total) return study.status === 'reading' ? 6 : 0
  return Math.round(8 + (study.done / study.total) * 90)
}

export const studyEngine = (article: Article) => article.study?.engine ? `${engineNames[article.study.engine]}${article.study.effort ? ` · 思考 ${effortLabel(article.study.effort)}` : ''}` : ''
