import { chatModelIds, tokenHubModelPattern, type ChatModelId } from './settings'

export const thinkingOptions = { default: '默认', off: '关闭', low: '低', high: '高', max: '最高' } as const
export type AgentThinking = keyof typeof thinkingOptions
/** Per-turn model choice. Which papers a chat reads is stored on the chat itself (`Chat.paperIds`). */
export type TurnOptions = { thinking?: AgentThinking; modelId?: ChatModelId; tokenHubModel?: string }

export function cleanTurnOptions(value?: TurnOptions): TurnOptions {
  return {
    ...(value?.modelId && chatModelIds.includes(value.modelId) ? { modelId: value.modelId } : {}),
    ...(value?.modelId === 'tokenhub' && typeof value.tokenHubModel === 'string' && tokenHubModelPattern.test(value.tokenHubModel) ? { tokenHubModel: value.tokenHubModel } : {}),
    ...(typeof value?.thinking === 'string' && Object.hasOwn(thinkingOptions, value.thinking) && value.thinking !== 'default' ? { thinking: value.thinking } : {}),
  }
}
