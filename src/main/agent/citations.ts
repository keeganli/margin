import { aliasPaper, anchorRegex, type Chat, type Part, type Source } from '../../shared/chat'

/** Turns the [P1:b-3f2a] anchors in an answer into sources the reader can jump to, in order of first use. */
export function citedSources(chat: Pick<Chat, 'paperSlots'>, parts: Part[], lookup: (articleId: string, blockId: string, id: string) => Source | undefined, limit = 80): Source[] {
  const found = new Map<string, Source>()
  for (const part of parts) if (part.type === 'text') for (const match of part.text.matchAll(anchorRegex)) {
    for (const item of match[1].split(/\s*[,，;；]\s*/)) {
      const [alias, blockId] = item.split(':')
      const articleId = aliasPaper(chat, alias)
      if (!articleId || found.has(item) || found.size >= limit) continue
      const source = lookup(articleId, blockId, item)
      if (source) found.set(item, source)
    }
  }
  return [...found.values()]
}

/** The answer proper: text after the last tool call, so "let me check" preambles are not copied or saved. */
export function answerText(parts: Part[]): string {
  const lastTool = parts.findLastIndex((part) => part.type === 'tool')
  const after = parts.slice(lastTool + 1).flatMap((part) => part.type === 'text' ? [part.text] : []).join('')
  return (after.trim() ? after : parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n\n')).trim()
}
