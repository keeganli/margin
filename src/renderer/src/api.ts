import type { MarginAPI } from '../../shared/articles'

declare global { interface Window { margin: MarginAPI } }
export const api: MarginAPI = window.margin
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(error)
export const mac = /Mac/.test(navigator.platform)
