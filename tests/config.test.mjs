import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configTemplate, parseConfig } from '../src/shared/config.ts'
import { defaultSettings, normalizeSettings } from '../src/shared/settings.ts'

const current = normalizeSettings({ ...defaultSettings, model: { ...defaultSettings.model, piPath: '/opt/pi/bin/pi', piEnabled: false } })

test('the exported template has every non-secret setting and no keys, and imports back unchanged', () => {
  const text = configTemplate(current)
  const data = JSON.parse(text)
  assert.equal(data.format, 'margin-config')
  assert.equal(data.version, 1)
  assert.deepEqual(data.secrets, { deepseek: '', tokenhub: '', mineru: '', translate: '' })
  assert.equal(data.settings.model.piPath, undefined, 'the Pi executable path is never exported')
  const parsed = parseConfig(text, current)
  assert.deepEqual(parsed.secrets, {})
  assert.deepEqual(parsed.warnings, [])
  assert.equal(parsed.settings.model.baseUrl, current.model.baseUrl)
  assert.equal(parsed.settings.model.piPath, '/opt/pi/bin/pi', 'import keeps the Pi path that was chosen in the app')
})

test('a config file sets keys and endpoints, trims keys, and keeps blank keys unchanged', () => {
  const text = JSON.stringify({ format: 'margin-config', version: 1, secrets: { deepseek: '  sk-abc  ', tokenhub: '', mineru: 'mineru-key' },
    settings: { model: { backend: 'tokenhub', tokenHubModel: 'glm-5.4', contextWindow: 1048576, thinking: false }, translation: { target: '英语' }, network: { proxy: '' } } })
  const parsed = parseConfig(text, current)
  assert.deepEqual(parsed.secrets, { deepseek: 'sk-abc', mineru: 'mineru-key' })
  assert.equal(parsed.settings.model.backend, 'tokenhub')
  assert.equal(parsed.settings.model.tokenHubModel, 'glm-5.4')
  assert.equal(parsed.settings.model.contextWindow, 1048576)
  assert.equal(parsed.settings.model.thinking, false)
  assert.equal(parsed.settings.translation.target, '英语')
  assert.match(parsed.applied.join(' '), /DeepSeek Key/)
  assert.doesNotMatch(parsed.applied.join(' '), /TokenHub Key/)
})

test('invalid values are reported and leave the current setting in place', () => {
  const text = JSON.stringify({ format: 'margin-config', version: 1, secrets: { deepseek: 'a\nb' },
    settings: { model: { baseUrl: 'http://insecure.example', contextWindow: 123, backend: 'pi', piPath: '/evil' }, network: { proxy: 'javascript:alert(1)' } } })
  const parsed = parseConfig(text, current)
  assert.equal(parsed.settings.model.baseUrl, current.model.baseUrl)
  assert.equal(parsed.settings.model.contextWindow, current.model.contextWindow)
  assert.equal(parsed.settings.model.backend, current.model.backend)
  assert.equal(parsed.settings.model.piPath, '/opt/pi/bin/pi')
  assert.equal(parsed.settings.network.proxy, current.network.proxy)
  assert.deepEqual(parsed.secrets, {})
  assert.ok(parsed.warnings.length >= 4, parsed.warnings.join(' | '))
})

test('files that are not Margin config are rejected', () => {
  assert.throws(() => parseConfig('not json', current), /不是合法的 JSON/)
  assert.throws(() => parseConfig('{"format":"other","version":1}', current), /不是 Margin 配置文件/)
  assert.throws(() => parseConfig('{"format":"margin-config","version":2}', current), /版本不受支持/)
})
