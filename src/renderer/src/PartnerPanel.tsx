import { useState } from 'react'
import type { PartnerPreferences, Project } from '../../shared/projects'
import { researchPartner } from '../../shared/research-partner'
import { errorText } from './api'

export function PartnerPanel({ project, preferences, onSave, onRemember }: {
  project?: Project; preferences: PartnerPreferences; onSave: (next: PartnerPreferences) => Promise<unknown>; onRemember: (text: string) => Promise<unknown>
}) {
  const [explanation, setExplanation] = useState<string | undefined>()
  const [memory, setMemory] = useState<string | undefined>()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async (job: () => Promise<unknown>, message: string) => {
    setBusy(true); setStatus('')
    try { await job(); setStatus(message) } catch (error) { setStatus(errorText(error)) } finally { setBusy(false) }
  }
  return <details className="chat-partner">
    <summary>{researchPartner.name}{project ? ` · ${project.name}` : ''}</summary>
    <div className="partner-panel">
      <strong>我怎样帮你</strong><p>一起读论文、拆解方法、推敲例子和下一步验证。切换模型后，仍在同一场讨论里。</p>
      <label>个人讲解偏好（跨项目，不要填写项目资料）<textarea disabled={busy} maxLength={400} rows={2} value={explanation ?? preferences.explanation} onChange={(event) => setExplanation(event.target.value)} /></label>
      <button disabled={busy || explanation === undefined} type="button" onClick={() => void save(async () => {
        await onSave({ ...preferences, explanation: explanation ?? '' }); setExplanation(undefined)
      }, '已保存个人讲解偏好。')}>保存偏好</button>
      <label className="partner-consent"><input type="checkbox" checked={preferences.wholePaperConsent} disabled={busy} onChange={(event) => {
        const wholePaperConsent = event.target.checked
        void save(() => onSave({ ...preferences, wholePaperConsent }), wholePaperConsent ? '已允许发送解析正文。' : '已关闭整篇阅读。')
      }} />允许向所选模型服务商发送整篇解析正文或补读小节（包括本机 Pi 转发至云端的情况，不发送 PDF 图像）</label>
      {project && <section>
        <strong>我记得这个项目什么</strong>
        <p>只在本项目的新旧对话中使用，不是论文证据，也不自动保存聊天。填写目标、已有做法或限制，然后确认。{project.memory && ` 上次确认：${new Date(project.memory.updated).toLocaleDateString()}。`}</p>
        <textarea disabled={busy} aria-label="项目背景" placeholder="例如：我们只有点击日志，先验证是否能减少推理延迟。" maxLength={2000} rows={3} value={memory ?? project.memory?.text ?? ''} onChange={(event) => setMemory(event.target.value)} />
        <button disabled={busy || !memory?.trim()} type="button" onClick={() => void save(async () => {
          await onRemember(memory ?? ''); setMemory(undefined)
        }, '已确认项目背景。')}>确认保存项目背景</button>
        {project.memory && <button disabled={busy} type="button" onClick={() => void save(async () => {
          await onRemember(''); setMemory(undefined)
        }, '已删除项目背景。')}>删除项目背景</button>}
      </section>}
      {status && <p role="status">{status}</p>}
    </div>
  </details>
}
