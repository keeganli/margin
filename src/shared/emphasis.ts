/**
 * CommonMark only closes `**` when the closing run is "right-flanking": after punctuation it must be followed
 * by whitespace or punctuation. Chinese text puts a letter straight after `**问题定义。**遵循`, so the asterisks
 * show literally. Paired `**…**` on one line becomes `<strong>` before Markdown parsing. Code is left alone:
 * fenced blocks (``` or ~~~, any length, closed or not) and code spans of any backtick length.
 */
const bold = (text: string) => text.replace(/\*\*(?=\S)([^*\n]*?[^\s*\\])\*\*/g, '<strong>$1</strong>')

/** Applies `bold` outside code spans; a backtick run only opens a span when a run of the same length closes it. */
function outsideSpans(text: string): string {
  let out = '', at = 0
  for (const match of text.matchAll(/`+/g)) {
    const start = match.index!
    if (start < at) continue
    const run = match[0]
    const close = text.slice(start + run.length).search(new RegExp(`(?<!\`)${run}(?!\`)`))
    if (close < 0) continue
    const end = start + run.length + close + run.length
    out += bold(text.slice(at, start)) + text.slice(start, end)
    at = end
  }
  return out + bold(text.slice(at))
}

export function strongMarks(markdown: string): string {
  const lines = markdown.split('\n')
  const out: string[] = []
  let prose: string[] = [], fence: string | null = null
  const flush = () => { if (prose.length) out.push(outsideSpans(prose.join('\n'))); prose = [] }
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      out.push(line)
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = null
    } else if (marker && !(marker[0] === '`' && line.slice(line.indexOf(marker) + marker.length).includes('`'))) {
      flush(); out.push(line); fence = marker
    } else prose.push(line)
  }
  flush()
  return out.join('\n')
}
