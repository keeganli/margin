export const libraryWorkspace = 'library'
export type WorkspaceTab = { kind: 'article' | 'chat'; id: string }
export type TabBucket = { tabs: WorkspaceTab[]; active: string | null }
export type WorkspaceLayout = { active: string; buckets: Record<string, TabBucket> }
export const emptyBucket: TabBucket = { tabs: [], active: null }
export const initialLayout: WorkspaceLayout = { active: libraryWorkspace, buckets: {} }
export const tabKey = (tab: WorkspaceTab) => `${tab.kind}:${tab.id}`
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const validScope = (value: unknown): value is string => typeof value === 'string' && (value === libraryWorkspace || uuid.test(value))
const validTab = (value: unknown): value is WorkspaceTab => {
  if (!value || typeof value !== 'object') return false
  const row = value as WorkspaceTab
  return typeof row.id === 'string' && (row.kind === 'article' ? /^[a-f0-9]{64}$/.test(row.id) : row.kind === 'chat' && uuid.test(row.id))
}

export function normalizeLayout(value: unknown): WorkspaceLayout {
  if (!value || typeof value !== 'object') return initialLayout
  const raw = value as WorkspaceLayout
  const buckets: Record<string, TabBucket> = {}
  for (const [scope, row] of Object.entries(raw.buckets ?? {})) {
    if (!validScope(scope) || !Array.isArray(row?.tabs)) continue
    const tabs = [...new Map(row.tabs.filter(validTab).map((tab) => [tabKey(tab), { kind: tab.kind, id: tab.id }])).values()].slice(0, 60)
    buckets[scope] = { tabs, active: tabs.some((tab) => tabKey(tab) === row.active) ? row.active : null }
  }
  return { active: validScope(raw.active) ? raw.active : libraryWorkspace, buckets }
}

export function focusTab(layout: WorkspaceLayout, scope: string, key: string | null): WorkspaceLayout {
  const current = layout.buckets[scope] ?? emptyBucket
  if (key && !current.tabs.some((tab) => tabKey(tab) === key)) return layout
  return { active: scope, buckets: { ...layout.buckets, [scope]: { ...current, active: key } } }
}

export function openTab(layout: WorkspaceLayout, scope: string, tab: WorkspaceTab): WorkspaceLayout {
  const current = layout.buckets[scope] ?? emptyBucket
  const key = tabKey(tab)
  if (current.tabs.some((other) => tabKey(other) === key)) return focusTab(layout, scope, key)
  return { active: scope, buckets: { ...layout.buckets, [scope]: { tabs: [...current.tabs.slice(-59), tab], active: key } } }
}

export function closeTab(layout: WorkspaceLayout, scope: string, key: string): WorkspaceLayout {
  const current = layout.buckets[scope]
  if (!current) return layout
  const at = current.tabs.findIndex((tab) => tabKey(tab) === key)
  if (at < 0) return layout
  const tabs = current.tabs.filter((_, i) => i !== at)
  const neighbor = tabs[at] ?? tabs[at - 1]
  return { ...layout, buckets: { ...layout.buckets, [scope]: { tabs, active: current.active !== key ? current.active : neighbor ? tabKey(neighbor) : null } } }
}

export function moveTab(layout: WorkspaceLayout, scope: string, from: string, to: string): WorkspaceLayout {
  const current = layout.buckets[scope]
  if (!current || from === to) return layout
  const a = current.tabs.findIndex((tab) => tabKey(tab) === from), b = current.tabs.findIndex((tab) => tabKey(tab) === to)
  if (a < 0 || b < 0) return layout
  const tabs = [...current.tabs]
  tabs.splice(b, 0, tabs.splice(a, 1)[0])
  return { ...layout, buckets: { ...layout.buckets, [scope]: { ...current, tabs } } }
}

export function pruneLayout(layout: WorkspaceLayout, available: ReadonlyMap<string, ReadonlySet<string>>): WorkspaceLayout {
  let next = layout
  for (const [scope, bucket] of Object.entries(layout.buckets)) {
    const keys = available.get(scope)
    if (!keys) {
      if (next === layout) next = { ...layout, buckets: { ...layout.buckets } }
      else next = { ...next, buckets: { ...next.buckets } }
      delete next.buckets[scope]
    } else for (const tab of bucket.tabs) if (!keys.has(tabKey(tab))) next = closeTab(next, scope, tabKey(tab))
  }
  return available.has(next.active) ? next : { ...next, active: libraryWorkspace }
}
