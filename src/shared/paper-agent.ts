import type { Source } from './chat'
import { chatModelIds, tokenHubModelPattern, type ChatModelId } from './settings'

export const thinkingOptions = { default: '默认', off: '关闭', low: '低', high: '高', max: '最高' } as const
export type AgentThinking = keyof typeof thinkingOptions
export type TurnOptions = { thinking?: AgentThinking; paperId?: string; focusBlockId?: string; manualEvidence?: true; modelId?: ChatModelId; tokenHubModel?: string }
export type ContextPreview = { chars: number; historyTurns: number; added: Source[]; local: boolean; reading?: 'full' | 'sections' | 'nearby'; maySupplement?: boolean; tokens?: number; budget?: number }

export function cleanTurnOptions(value?: TurnOptions): TurnOptions {
  return {
    ...(value?.modelId && chatModelIds.includes(value.modelId) ? { modelId: value.modelId } : {}),
    ...(value?.modelId === 'tokenhub' && typeof value.tokenHubModel === 'string' && tokenHubModelPattern.test(value.tokenHubModel) ? { tokenHubModel: value.tokenHubModel } : {}),
    ...(typeof value?.thinking === 'string' && Object.hasOwn(thinkingOptions, value.thinking) && value.thinking !== 'default' ? { thinking: value.thinking } : {}),
    ...(value?.manualEvidence === true ? { manualEvidence: true as const } : {}),
    ...(value?.manualEvidence !== true && typeof value?.paperId === 'string' && /^[a-f0-9]{64}$/.test(value.paperId) ? { paperId: value.paperId,
      ...(typeof value.focusBlockId === 'string' && /^b-[a-z0-9]{1,8}(?:-\d{1,5})?$/.test(value.focusBlockId) ? { focusBlockId: value.focusBlockId } : {}) } : {}),
  }
}
