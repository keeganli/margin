import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { MarginAPI } from '../shared/articles'
import type { ThreadEvent } from '../shared/study'

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)
const api: MarginAPI = {
  list: call('article:list'),
  cards: call('article:cards'),
  importPdf: call('article:pdf'),
  importPath: call('article:path'),
  importUrl: call('article:url'),
  retry: call('article:retry'),
  reparse: call('article:reparse'),
  rename: call('article:rename'),
  remove: call('article:remove'),
  read: call('article:read'),
  originalSource: call('article:originalSource'),
  originalPdfRange: call('article:originalPdfRange'),
  copyOriginalUrl: call('article:copyOriginalUrl'),
  mark: call('article:mark'),
  unmark: call('article:unmark'),
  exportMarkdown: call('article:export'),
  exportAllNotes: call('article:exportNotes'),
  translation: call('study:translation'),
  studyNotes: call('study:notes'),
  startStudy: call('study:start'),
  pauseStudy: call('study:pause'),
  restartStudy: call('study:restart'),
  threads: call('thread:list'),
  createThread: call('thread:create'),
  reply: call('thread:reply'),
  askThread: call('thread:ask'),
  editThread: call('thread:edit'),
  deleteThread: call('thread:delete'),
  regenerate: call('thread:regenerate'),
  stopThread: call('thread:stop'),
  onThreadEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: ThreadEvent) => listener(payload)
    ipcRenderer.on('thread:event', wrapped)
    return () => { ipcRenderer.removeListener('thread:event', wrapped) }
  },
  engines: call('engine:list'),
  chooseExecutable: call('engine:choose'),
  testEngine: call('engine:test'),
  tokenHubModels: call('engine:tokenHubModels'),
  version: call('app:version'),
  settings: call('settings:get'),
  saveSettings: call('settings:save'),
  secrets: call('secrets:get'),
  setSecret: call('secrets:set'),
  testMineru: call('settings:testMineru'),
  dataPath: call('data:path'),
  revealData: call('data:reveal'),
  clearCache: call('data:clearCache'),
  exportConfig: call('config:export'),
  importConfig: call('config:import'),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
} as MarginAPI
contextBridge.exposeInMainWorld('margin', api)
