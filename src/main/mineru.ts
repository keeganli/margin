import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { unzipSync } from 'fflate'
import type { ContentItem } from '../shared/articles'

export type Job = { kind: 'batch' | 'single'; id: string }
export type ParseOptions = { modelVersion: 'vlm' | 'pipeline'; language: string; ocr: boolean; formula: boolean; table: boolean }
type Fetch = typeof fetch
let http: Fetch = (...args) => fetch(...args)
/** Main process injects Electron's dedicated direct session for every MinerU request. */
export function useFetch(implementation: Fetch): void { http = implementation }
type Result = { state: string; full_zip_url?: string; err_msg?: string; extract_progress?: { extracted_pages: number; total_pages: number } }
const apiBase = 'https://mineru.net/api/v4'
const maxZIP = 128 * 1024 * 1024
const maxExpanded = 192 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
export const assetPattern = /^[a-f0-9]{64}\.(?:png|jpe?g|gif|webp)$/

export function publicUrl(input: string): URL {
  const url = new URL(input.trim())
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.includes('.') || /^\d+(?:\.\d+){3}$/.test(url.hostname) || /\.(?:localhost|local|internal|test|invalid|lan|home|onion)$/i.test(url.hostname.replace(/\.$/, ''))) {
    throw new Error('请输入公开 HTTPS 链接，不能使用本地地址、IP 或登录凭据。')
  }
  url.hash = ''
  return url
}

async function request(url: string, init: RequestInit, stage: string): Promise<Response> {
  try { return await http(url, init) }
  catch (cause) {
    // Avoid showing raw signed URLs in errors from object storage or the CDN.
    const problem = init.signal?.aborted ? '超时' : '失败'
    throw new Error(`MinerU 直连${problem}（${stage}）。请检查网络后重试。`, { cause })
  }
}

export async function testConnection(): Promise<string> {
  const start = Date.now()
  const response = await request('https://mineru.net/', { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15_000) }, '连接测试')
  if (!response.ok) throw new Error(`已连到 MinerU，但服务返回 HTTP ${response.status}。`)
  return `MinerU 直连正常（HTTP ${response.status}，${Date.now() - start} ms）`
}

async function call<T>(path: string, token: string, payload?: object): Promise<T> {
  const response = await request(`${apiBase}${path}`, {
    method: payload ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  }, payload ? '提交解析任务' : '查询解析状态')
  if (!response.ok) throw new Error(`MinerU 请求失败（HTTP ${response.status}）。请检查 Key 或稍后重试。`)
  const result = await response.json() as { code: number; msg?: string; data: T }
  if (result.code !== 0 || !result.data) throw new Error(`MinerU：${result.msg?.slice(0, 300) || `错误 ${result.code}`}`)
  return result.data
}

const tuning = (options: ParseOptions) => ({ enable_formula: options.formula, enable_table: options.table, language: options.language })

export async function submitUrl(token: string, url: string, format: 'pdf' | 'html', options: ParseOptions): Promise<Job> {
  const body = format === 'html' ? { url, model_version: 'MinerU-HTML' } : { url, model_version: options.modelVersion, is_ocr: options.ocr, ...tuning(options) }
  const data = await call<{ task_id: string }>('/extract/task', token, body)
  if (!data.task_id) throw new Error('MinerU 未返回任务编号。')
  return { kind: 'single', id: data.task_id }
}

export async function uploadPdf(token: string, bytes: Uint8Array, options: ParseOptions, onUpload: () => void): Promise<Job> {
  const data = await call<{ batch_id: string; file_urls: string[] }>('/file-urls/batch', token,
    { files: [{ name: 'article.pdf', is_ocr: options.ocr }], model_version: options.modelVersion, ...tuning(options) })
  if (!data.batch_id || !data.file_urls?.[0]) throw new Error('MinerU 未返回上传地址。')
  onUpload()
  const response = await request(publicUrl(data.file_urls[0]).href, { method: 'PUT', body: bytes as BodyInit, redirect: 'error', signal: AbortSignal.timeout(120_000) }, '上传 PDF')
  if (!response.ok) throw new Error(`PDF 上传失败（HTTP ${response.status}）。`)
  return { kind: 'batch', id: data.batch_id }
}

export async function checkJob(token: string, job: Job): Promise<Result | undefined> {
  if (job.kind === 'single') return call(`/extract/task/${encodeURIComponent(job.id)}`, token)
  return (await call<{ extract_result: Result[] }>(`/extract-results/batch/${encodeURIComponent(job.id)}`, token)).extract_result?.[0]
}

export function unpack(bytes: Uint8Array) {
  let expanded = 0
  const files = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || !/(?:^|\/)full\.md$|content_list\.json$|\.(?:png|jpe?g|gif|webp)$/i.test(name)) return false
    if (originalSize > 32 * 1024 * 1024 || (expanded += originalSize) > maxExpanded) throw new Error('MinerU 结果超过本地大小限制。')
    return true
  } })
  const md = Object.keys(files).find((name) => /(?:^|\/)full\.md$/i.test(name))
  if (!md || files[md].length > 8 * 1024 * 1024) throw new Error('MinerU 结果缺少受支持的 full.md。')
  let markdown: string
  try { markdown = utf8.decode(files[md]).trim() }
  catch (cause) { throw new Error('MinerU 返回的 Markdown 不是有效的 UTF-8。请重新解析，不会自动替换损坏字符。', { cause }) }
  if (!markdown) throw new Error('MinerU 没有提取到可阅读的正文。')
  // content_list.json (V1, a flat array) gives captions and page numbers; v2 is grouped by page and not used.
  const listName = Object.keys(files).find((name) => /content_list\.json$/i.test(name) && !/_v2\.json$/i.test(name) && posix.dirname(name) === posix.dirname(md))
  let contentList: ContentItem[] | undefined
  if (listName && files[listName].length <= 32 * 1024 * 1024) {
    try {
      const parsed: unknown = JSON.parse(utf8.decode(files[listName]))
      if (Array.isArray(parsed) && parsed.every((item) => item && typeof item === 'object' && typeof (item as ContentItem).type === 'string')) contentList = parsed as ContentItem[]
    } catch { /* fall back to markdown layout */ }
  }
  const assets = Object.create(null) as Record<string, string>
  const images: { file: string; bytes: Uint8Array }[] = []
  for (const [name, data] of Object.entries(files)) {
    if (name === md || name === listName || !/\.(?:png|jpe?g|gif|webp)$/i.test(name)) continue
    const file = createHash('sha256').update(name).digest('hex') + posix.extname(name).toLowerCase()
    if (!assetPattern.test(file)) continue
    assets[posix.relative(posix.dirname(md), name)] = file
    images.push({ file, bytes: data })
  }
  return { markdown, assets, images, contentList }
}

export async function download(url: string) {
  const response = await request(publicUrl(url).href, { redirect: 'error', signal: AbortSignal.timeout(120_000) }, '下载解析结果')
  if (!response.ok || !response.body) throw new Error(`MinerU 结果下载失败（HTTP ${response.status}）。`)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > maxZIP) { await reader.cancel(); throw new Error('MinerU 压缩包超过本地大小限制。') }
      chunks.push(chunk.value)
    }
  } finally { reader.releaseLock() }
  return unpack(Buffer.concat(chunks, size))
}
