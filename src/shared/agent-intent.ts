export type AgentIntent = 'greeting' | 'overview' | 'paper-access' | 'question'

export function agentIntent(text: string): AgentIntent {
  const clean = text.normalize('NFKC').trim().toLowerCase().replace(/[\s!！?？。.,，~～]+$/u, '')
  if (/^(?:hi+|hey+|hello|你好|您好|嗨|哈喽|在吗|hello margin|hi margin|thanks|thank you|谢谢|多谢)$/u.test(clean)) return 'greeting'
  if (/^(?:请问[，,\s]*)?(?:你(?:现在)?(?:能|可以)(?:看到|看见|读取|读到)|你(?:现在)?(?:看得见|看得到|有没有看到)|(?:能否|能不能)(?:看到|看见|读取|读到))\s*(?:我(?:刚)?选(?:中|择)的|这篇|当前(?:这篇)?|这份|本篇)?\s*(?:文章|论文|文献)(?:的?(?:原文|正文))?(?:吗|么|不)?$/u.test(clean) || /^(?:(?:can|could|do) you (?:see|read|access|have access to)) (?:this|the|my|the selected|the current) (?:paper|article)$/u.test(clean)) return 'paper-access'
  if (/^(?:请|能否|帮我|可以|麻烦|给我|能不能|请帮我)*(?:(?:详细|简单|完整|通俗地|系统地|全面地|先|整体|全面|通俗)\s*)*(?:(?:讲解|解读|介绍|总结|概述|解释|讲讲|讲一讲|讲|读懂|分析|精读)(?:一下|一遍|下)?\s*(?:这篇|这一篇|本篇|当前这篇|当前|这份|整篇|这个)?\s*(?:文章|论文|文献)|(?:这篇|这份|当前)\s*(?:文章|论文|文献)(?:的)?(?:讲了什么|主要说了什么|讲的是什么|是做什么的))/u.test(clean) &&
      !/(?:的|里(?:的)?|中(?:的)?|里边的)\s*(?:图|表|公式|算法|实验|参数|结果|方法|数据集|一节|一段|术语|指标|消融|基线|证明|条件)/u.test(clean)) return 'overview'
  if (/^(?:(?:please|can you|could you)\s+)?(?:walk me through|explain|summari[sz]e|give me an overview of|what is)\s+(?:this|the|current)\s+(?:paper|article)(?:\s+(?:about|in plain (?:language|english)|in detail|please))?$/u.test(clean)) return 'overview'
  return 'question'
}

export function greetingReply(text: string): string {
  if (/^(?:谢谢|多谢|thanks|thank you)/i.test(text.trim())) return '不客气！有哪段方法、公式或实验想再细看，直接问我就好。'
  return '你好，我在。你可以直接问论文里的一个细节，也可以选一篇论文后说「讲解文章」，我会先帮你讲清它在解决什么问题。'
}

export const verificationRequested = (text: string): boolean => /(?:^|[，。！？；])\s*(?:请|帮我|麻烦|再)*(?:核对|查证|查阅(?:原文|论文)|检索(?:原文|论文)|查(?:找|一下|一查)(?:原文|文中|论文))|^\s*(?:please\s+)?(?:verify|check|look up)\s+(?:this in )?(?:the|this)\s+(?:original text|paper)/i.test(text)

export const paperAccessInstruction = '简短说明选了哪篇论文、本轮实际收到哪些正文；没收到就直说。'