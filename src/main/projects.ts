import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Project, ProjectInput } from '../shared/projects'

export class Projects {
  private rows: Project[]
  private readonly index: string
  private readonly hasArticle: (id: string) => boolean
  constructor(index: string, hasArticle: (id: string) => boolean) {
    this.index = index
    this.hasArticle = hasArticle
    const stored = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : { version: 1, projects: [] }
    if (stored.version !== 1 || !Array.isArray(stored.projects)) throw new Error('项目文件格式不受支持。')
    this.rows = stored.projects
  }

  list(): Project[] {
    // The library owns articles. Deleting one must not leave a dead reference in a project.
    return this.rows.map((project) => ({ ...project, articleIds: project.articleIds.filter(this.hasArticle) }))
  }

  save(input: ProjectInput, id?: string): Project {
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 80) throw new Error('请输入 1–80 字的项目名称。')
    const ids = input.articleIds
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((articleId) => typeof articleId !== 'string' || !this.hasArticle(articleId))) {
      throw new Error('项目只能包含文库中现有的文章（最多 500 篇）。')
    }
    if (id !== undefined && !this.rows.some((project) => project.id === id)) throw new Error('找不到这个项目。')
    const project = { id: id ?? randomUUID(), name, articleIds: [...new Set(ids)] }
    const current = this.list()
    this.persist(id === undefined ? [project, ...current] : current.map((row) => row.id === id ? project : row))
    return project
  }

  remove(id: string): void { this.persist(this.list().filter((project) => project.id !== id)) }

  detachArticle(id: string): void {
    if (this.rows.some((project) => project.articleIds.includes(id))) this.persist(this.list())
  }

  private persist(projects: Project[]): void {
    writeFileSync(`${this.index}.tmp`, JSON.stringify({ version: 1, projects }), { mode: 0o600 })
    renameSync(`${this.index}.tmp`, this.index)
    this.rows = projects
  }
}
