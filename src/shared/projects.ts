export type Project = { id: string; name: string; articleIds: string[] }
export type ProjectInput = Pick<Project, 'name' | 'articleIds'>
