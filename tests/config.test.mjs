import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configTemplate, parseConfig } from '../src/shared/config.ts'
import { defaultSettings, normalizeSettings } from '../src/shared/settings.ts'
const current = normalizeSettings({ ...defaultSettings, ai: { ...defaultSettings.ai, pi: { path: '/opt/pi/bin/pi', model: '', effort: '' } } })
const file = (settings, secrets = {}) => JSON.stringify({ format: 'margin-config', version: 2, secrets, settings })

test('the exported template has every non-secret setting and no keys, and imports back unchanged', () => {
  const text = configTemplate(current)
  const data = JSON.parse(text)
  assert.equal(data.format, 'margin-config')
  assert.equal(data.version, 2)
  assert.deepEqual(data.secrets, { deepseek: '', tokenhub: '', mineru: '' })
  assert.equal(data.settings.ai.pi.path, undefined, 'executable paths are never exported')
  assert.equal(data.settings.ai.deepseek.effort, 'max')
  const parsed = parseConfig(text, current)
  assert.deepEqual(parsed.secrets, {})
  assert.deepEqual(parsed.warnings, [])
  assert.equal(parsed.settings.ai.deepseek.baseUrl, current.ai.deepseek.baseUrl)
  assert.equal(parsed.settings.ai.pi.path, '/opt/pi/bin/pi', 'import keeps the path that was chosen in the app')
})
test('a config file sets the engine, models, efforts and keys; blank keys stay unchanged', () => {
  const parsed = parseConfig(file({ ai: { engine: 'tokenhub', target: '英语', tokenhub: { model: 'glm-5.4', effort: 'high' }, codex: { model: 'gpt-6.2-sol', effort: 'xhigh' } }, network: { proxy: '' } },
    { deepseek: '  sk-abc  ', tokenhub: '', mineru: 'mineru-key' }), current)
  assert.deepEqual(parsed.secrets, { deepseek: 'sk-abc', mineru: 'mineru-key' })
  assert.equal(parsed.settings.ai.engine, 'tokenhub')
  assert.equal(parsed.settings.ai.target, '英语')
  assert.equal(parsed.settings.ai.tokenhub.model, 'glm-5.4')
  assert.equal(parsed.settings.ai.tokenhub.effort, 'high')
  assert.equal(parsed.settings.ai.codex.model, 'gpt-6.2-sol')
  assert.match(parsed.applied.join(' '), /DeepSeek Key/)
  assert.doesNotMatch(parsed.applied.join(' '), /TokenHub Key/)
})
test('invalid values are reported and leave the current setting in place', () => {
  const parsed = parseConfig(file({ ai: { engine: 'gpt', deepseek: { baseUrl: 'http://insecure.example', effort: 'huge' }, pi: { path: '/evil', model: 'not a model' } }, network: { proxy: 'javascript:alert(1)' } }, { deepseek: 'a\nb' }), current)
  assert.equal(parsed.settings.ai.engine, current.ai.engine)
  assert.equal(parsed.settings.ai.deepseek.baseUrl, current.ai.deepseek.baseUrl)
  assert.equal(parsed.settings.ai.deepseek.effort, current.ai.deepseek.effort)
  assert.equal(parsed.settings.ai.pi.path, '/opt/pi/bin/pi')
  assert.equal(parsed.settings.network.proxy, current.network.proxy)
  assert.deepEqual(parsed.secrets, {})
  assert.ok(parsed.warnings.length >= 5, parsed.warnings.join(' | '))
})
test('files that are not Margin 0.4 config are rejected', () => {
  assert.throws(() => parseConfig('not json', current), /不是合法的 JSON/)
  assert.throws(() => parseConfig('{"format":"other","version":2}', current), /不是 Margin 0.4 的配置文件/)
  assert.throws(() => parseConfig('{"format":"margin-config","version":1}', current), /版本不受支持/)
})
