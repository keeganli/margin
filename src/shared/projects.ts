export type ProjectMemory = { text: string; updated: number; source: 'user'; threadId?: string }
export type Project = { id: string; name: string; articleIds: string[]; memory?: ProjectMemory }
export type PartnerPreferences = { explanation: string; wholePaperConsent: boolean }
export type ProjectInput = Pick<Project, 'name' | 'articleIds'>
