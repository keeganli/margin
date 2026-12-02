import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { MarginAPI } from '../shared/articles'
import type { ChatEvent } from '../shared/chat'

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)
const api: MarginAPI = {
  projects: call('project:list'),
  saveProject: call('project:save'),
  deleteProject: call('project:delete'),
  list: call('article:list'),
  importPdf: call('article:pdf'),
  importUrl: call('article:url'),
  retry: call('article:retry'),
  reparse: call('article:reparse'),
  rename: call('article:rename'),
  remove: call('article:remove'),
  read: call('article:read'),
  sourceBlock: call('article:sourceBlock'),
  originalSource: call('article:originalSource'),
  originalPdfRange: call('article:originalPdfRange'),
  copyOriginalUrl: call('article:copyOriginalUrl'),
  saveAgentAnswer: call('article:saveAgentAnswer'),
  version: call('app:version'),
  saveNote: call('article:note'),
  deleteNote: call('article:deleteNote'),
  explain: call('article:explain'),
  mark: call('article:mark'),
  unmark: call('article:unmark'),
  exportMarkdown: call('article:export'),
  exportAllNotes: call('article:exportNotes'),
  translation: call('article:translation'),
  translate: call('article:translate'),
  cancelTranslation: call('article:cancelTranslation'),
  testTranslation: call('settings:testTranslation'),
  settings: call('settings:get'),
  saveSettings: call('settings:save'),
  secrets: call('secrets:get'),
  setSecret: call('secrets:set'),
  testModel: call('settings:testModel'),
  tokenHubModels: call('settings:tokenHubModels'),
  piAgentPath: call('settings:piAgentPath'),
  choosePiExecutable: call('settings:choosePiExecutable'),
  testMineru: call('settings:testMineru'),
  dataPath: call('data:path'),
  revealData: call('data:reveal'),
  clearCache: call('data:clearCache'),
  chats: call('chat:list'),
  chat: call('chat:get'),
  createChat: call('chat:create'),
  renameChat: call('chat:rename'),
  deleteChat: call('chat:delete'),
  send: call('chat:send'),
  previewChat: call('chat:preview'),
  regenerate: call('chat:regenerate'),
  stop: call('chat:stop'),
  onChatEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: ChatEvent) => listener(payload)
    ipcRenderer.on('chat:event', wrapped)
    return () => { ipcRenderer.removeListener('chat:event', wrapped) }
  },
} as MarginAPI
contextBridge.exposeInMainWorld('margin', api)
