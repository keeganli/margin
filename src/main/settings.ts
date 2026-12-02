import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { normalizeSettings, type Settings } from '../shared/settings'
import type { Secrets } from '../shared/articles'

const write = (file: string, data: string | Uint8Array) => {
  writeFileSync(`${file}.tmp`, data, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

/** Preferences in `settings.json`; API keys encrypted with the OS keychain via `safeStorage`. */
export class SettingsStore {
  private value: Settings
  private readonly file: string
  constructor(private readonly root: string) {
    this.file = join(root, 'settings.json')
    let raw: unknown
    try { raw = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined } catch { raw = undefined }
    this.value = normalizeSettings(raw)
  }
  get(): Settings { return this.value }
  save(input: unknown): Settings {
    this.value = normalizeSettings(input)
    write(this.file, JSON.stringify(this.value, null, 2))
    return this.value
  }

  private secretPath(service: keyof Secrets) {
    if (service !== 'mineru' && service !== 'deepseek' && service !== 'tokenhub' && service !== 'translate') throw new Error('未知的服务。')
    return join(this.root, `${service}.secret`)
  }
  secret(service: keyof Secrets): string {
    const file = this.secretPath(service)
    if (!existsSync(file) || !safeStorage.isEncryptionAvailable()) return ''
    try { return safeStorage.decryptString(readFileSync(file)) } catch { return '' }
  }
  secrets(): Secrets { return { mineru: Boolean(this.secret('mineru')), deepseek: Boolean(this.secret('deepseek')), tokenhub: Boolean(this.secret('tokenhub')), translate: Boolean(this.secret('translate')) } }
  setSecret(service: keyof Secrets, value: string): void {
    const file = this.secretPath(service)
    if (typeof value !== 'string' || value.length > 512 || /[\r\n]/.test(value)) throw new Error('无效的 API Key。')
    if (!value.trim()) { if (existsSync(file)) unlinkSync(file); return }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，未保存 API Key。')
    write(file, safeStorage.encryptString(value.trim()))
  }
}
