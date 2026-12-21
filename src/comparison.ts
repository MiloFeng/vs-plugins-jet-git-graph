import { Repo } from './git'
import { Commit, Details, Ref } from './model'

const pageSize = 250

// The two directions share a fixed pair of revisions, but never a selection or read controller.
export class ComparisonSide {
  private rows = new Map<string, Commit>()
  private details?: Details
  private listRead?: AbortController
  private detailRead?: AbortController
  private path = ''
  private more = false

  constructor(
    private repo: Repo,
    private include: Ref,
    private exclude: Ref,
    private post: (message: object) => void,
  ) {}

  dispose() {
    this.listRead?.abort()
    this.detailRead?.abort()
  }

  async load(path?: string) {
    const append = path === undefined
    if (append && (!this.more || this.listRead)) return
    if (!append) {
      this.dispose()
      this.details = undefined
      this.rows.clear()
      this.path = path
      this.more = false
    }
    const controller = (this.listRead = new AbortController())
    const { signal } = controller
    try {
      const page = await this.repo.uniqueCommits(
        this.include.oid,
        this.exclude.oid,
        pageSize + 1,
        signal,
        this.path,
        this.rows.size,
      )
      if (signal.aborted) return
      this.more = page.length > pageSize
      const commits = page.slice(0, pageSize)
      for (const c of commits) this.rows.set(c.id, c)
      this.post({ event: 'page', commits, more: this.more, append, path: this.path })
    } catch (error) {
      if (!signal.aborted) this.post({ event: 'error', path: this.path, message: String(error) })
    } finally {
      if (this.listRead === controller) this.listRead = undefined
    }
  }

  async select(id: string) {
    const c = this.rows.get(id)
    if (!c) return
    this.detailRead?.abort()
    this.details = undefined
    this.detailRead = new AbortController()
    const { signal } = this.detailRead
    try {
      const data = await this.repo.details(c, signal)
      if (signal.aborted) return
      this.details = data
      this.post({ event: 'details', data })
    } catch (error) {
      if (!signal.aborted) this.post({ event: 'detailError', id, message: String(error) })
    }
  }

  file(id: string, index: number) {
    const commit = this.rows.get(id)
    if (!commit || this.details?.id !== id || !Number.isInteger(index)) return
    const file = this.details.files[index]
    if (file) return { commit, file }
  }
}
