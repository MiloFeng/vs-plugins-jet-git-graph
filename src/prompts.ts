import { randomUUID } from 'node:crypto'
import { gitDiagnostic, RecoveryError } from './git'
import type { Prompt } from './model'

type Send = (data: object) => void
type Handle = (message: any, send: Send) => Promise<string | undefined>
export const diagnostic = (e: unknown) =>
  e instanceof RecoveryError ? e.message : gitDiagnostic(e instanceof Error ? e.message : String(e))

// One host-owned continuation at a time. A response can never supply a repository,
// operation, ref or confirmation callback. Each confirmation has a fresh key.
export class Prompts {
  private pending?: { key: string; finish: (value?: string) => void; handle: Handle; open: () => void }
  constructor(
    private send: Send,
    readonly focus: () => Promise<void>,
  ) {}
  get busy() {
    return !!this.pending
  }
  close() {
    this.pending?.finish()
  }
  ready() {
    this.pending?.open()
  }
  async ask(
    prompt: Prompt,
    handle: Handle = async (m) => (m.action === 'submit' && m.value === 'ok' ? 'ok' : undefined),
  ) {
    if (this.pending) throw Error('请先关闭当前对话框')
    await this.focus()
    if (this.pending) throw Error('请先关闭当前对话框')
    const key = randomUUID()
    return new Promise<string | undefined>((resolve) => {
      const finish = (value?: string) => {
        if (this.pending?.key !== key) return
        this.pending = undefined
        this.send({ type: 'dismiss', key })
        resolve(value)
      }
      const open = () => this.send({ type: 'prompt', key, prompt })
      this.pending = { key, finish, handle, open }
      open()
    })
  }
  async pick<T>(title: string, items: T[], render: (item: T) => string = String, root = '') {
    const value = await this.ask({ title, root, options: items.map(render) }, async (m) =>
      m.action === 'submit' && Number.isInteger(m.index) && items[m.index] !== undefined
        ? String(m.index)
        : undefined,
    )
    return value === undefined ? undefined : items[Number(value)]
  }
  async receive(m: any) {
    const p = this.pending
    if (!p || p.key !== m.key) return
    if (m.action === 'cancel') return p.finish()
    const send = (data: object) => {
      if (this.pending === p) this.send({ type: 'promptResult', key: p.key, seq: m.seq, ...data })
    }
    try {
      const value = await p.handle(m, send)
      if (value !== undefined) p.finish(value)
    } catch (error) {
      send({ error: diagnostic(error) })
    }
  }
}
