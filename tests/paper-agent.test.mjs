import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relevantBlocks } from '../src/main/paper-agent.ts'
import { overviewEvidence } from '../src/main/overview-evidence.ts'
import { agentIntent, greetingReply, verificationRequested } from '../src/shared/agent-intent.ts'
import { researchPartner } from '../src/shared/research-partner.ts'
import { cleanTurnOptions } from '../src/shared/paper-agent.ts'
import { modelMessages } from '../src/main/chats.ts'

const id = 'a'.repeat(64)
const block = (key, text, kind = 'text') => ({ id: `b-${key}`, kind, text, md: text })

test('bare greetings are local, whole-paper requests have their own prompt, and details remain ordinary questions', () => {
  for (const text of ['hi', 'HI！', '你好', '在吗？', '谢谢。']) assert.equal(agentIntent(text), 'greeting', text)
  for (const text of ['讲解文章', '请详细讲解一下这篇文章', '这篇论文讲了什么？', 'Explain this paper', '帮我解读这篇论文']) assert.equal(agentIntent(text), 'overview', text)
  for (const text of ['hi, can you explain this method?', '讲解这篇文章的公式', '讲解论文中的实验', '为什么这个模型比基线快？']) assert.equal(agentIntent(text), 'question', text)
  assert.match(greetingReply('hi'), /你好/)
  assert.equal(verificationRequested('讲解文章'), false)
  assert.equal(verificationRequested('请核对原文报了多少样本'), true)
})

test('whole-paper explanations use section diversity instead of matching generic request words', () => {
  const rows = [block('ha', 'Abstract', 'heading'), block('a', 'Paper abstract.'), block('hm', 'Methods', 'heading'), block('m', 'Command-free method description.'), block('hr', 'Results', 'heading'), block('r', 'Main results.'), block('figure', 'Figure 2 effect size.', 'figure'), block('hl', 'Limitations', 'heading'), block('l', 'The study did not test generalization.'), block('refs', 'References', 'refs')]
  const evidence = overviewEvidence(id, rows, [], 5)
  assert.deepEqual(evidence.map((ref) => ref.blockId), ['b-a', 'b-m', 'b-r', 'b-figure', 'b-l'])
  const last = { id: 'turn', role: 'user', content: '讲解文章', created: 2, sources: evidence.map((ref, i) => ({ id: `S${i + 1}`, ref, label: ref.blockId })) }
  const wire = modelMessages([last], (ref) => ({ label: ref.blockId, text: rows.find((b) => b.id === ref.blockId).md }))
  assert.equal(wire[0].content, researchPartner.prompt)
  assert.ok(wire[0].content.length < 160)
  assert.match(wire[1].content, /generalization/)
  assert.doesNotMatch(wire[1].content, /工作记忆/)
})

test('question retrieval uses direct terms and bilingual section cues, without repeating the selected block', () => {
  const rows = [block('abstract', 'Abstract', 'heading'), block('intro', 'Opening remarks.'), block('methods', 'Methods', 'heading'), block('cut', 'Use a frozen tokenizer.'), block('setup', 'We tune the model on held-out data.'), block('results', 'Results', 'heading'), block('effect', 'The tokenizer changed CPU runtime.')]
  const omit = { kind: 'quote', articleId: id, blockId: 'b-cut', text: 'Use a frozen' }
  assert.deepEqual(relevantBlocks(id, rows, '作者的方法怎么设置？', [omit]).map((ref) => ref.blockId), ['b-setup'])
  assert.equal(relevantBlocks(id, rows, 'tokenizer runtime', [omit])[0].blockId, 'b-effect')
  assert.deepEqual(cleanTurnOptions({ thinking: 'invalid', paperId: '../outside' }), {})
})
