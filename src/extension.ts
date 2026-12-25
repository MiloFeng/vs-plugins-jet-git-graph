import * as v from 'vscode'
import { ComparisonSide } from './comparison'
import { Prompts, diagnostic } from './prompts'
import { pushDialog } from './push'
import { Notice, Prompt } from './model'
import { basename, isAbsolute } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  Repo,
  StaleOperation,
  conflict,
  hasDirtyFile,
  conflictSnapshot,
  ConflictSnapshot,
  prepareAbort,
  previewStage,
  removes,
  resolveConflictBatch,
} from './git'
import {
  branchOps,
  commitOps,
  caption,
  deletionBlock,
  remoteBranch,
  FileChange,
  Details,
  LogData,
  Operation,
  Overview,
  Ref,
  Commit,
} from './model'

type GitRepository = { rootUri: v.Uri; state: { onDidChange: v.Event<void> } }
type GitApi = {
  git?: { path?: string }
  repositories: GitRepository[]
  onDidOpenRepository: v.Event<GitRepository>
  onDidCloseRepository: v.Event<GitRepository>
}
const nonce = () => randomBytes(18).toString('base64')
const config = () => v.workspace.getConfiguration('jetgit.autoFetch')
function minutes() {
  const value = config().get<number>('intervalMinutes', 10)
  return Number.isFinite(value) ? Math.min(35791, Math.max(1, value)) : 10
}
const automatic = () => config().get<boolean>('enabled', true) === true
const autoText = () => (automatic() ? 'AutoFetch ' + minutes() + 'm' : 'AutoFetch 关')
const operation: Record<string, string> = {
  rebase: '继续变基',
  merge: '完成合并',
  'cherry-pick': '继续优选',
  revert: '继续还原',
}
const showError = (error: unknown) => {
  void v.window.showErrorMessage('JetGit · ' + diagnostic(error))
}
function init(web: v.Webview, root: v.Uri, page: string) {
  web.options = {
    enableScripts: true,
    localResourceRoots: ['media', 'out'].map((x) => v.Uri.joinPath(root, x)),
  }
  const uri = (p: string) => web.asWebviewUri(v.Uri.joinPath(root, p))
  const key = nonce()
  web.html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-${key}'; style-src ${web.cspSource} 'nonce-${key}'; font-src ${web.cspSource};">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <link rel="stylesheet" href="${uri('media/ui.css')}"></head>
 <body><main id="app"></main><script nonce="${key}" src="${uri('out/' + page + '.js')}"></script></body></html>`
  return key
}

class Workspace {
  readonly repo: Repo
  private subs: v.Disposable[] = []
  private timer?: NodeJS.Timeout
  private previous = ''
  private known = new Set<string>()
  private session?: { key: string; snapshot: ConflictSnapshot; report?: string }
  private generation = 0
  private handling = false
  private activeOperation = ''
  private drafts = new Set<string>()
  private writing = new Set<string>()
  private editors = new Map<string, v.WebviewPanel>()
  private controller = new AbortController()
  constructor(
    readonly source: GitRepository,
    readonly changed: () => void,
    readonly root: v.Uri,
    readonly ui: Prompts,
    readonly currentLog: () => LogData | undefined,
    readonly failure: (e: unknown) => void,
    readonly notify: (title: string, detail: string, kind?: Notice['kind']) => void,
    readonly post: (data: object) => void,
    readonly active: () => boolean,
    readonly preview: (name: string, text: string) => Promise<void>,
    gitPath?: string,
  ) {
    this.repo = new Repo(source.rootUri.fsPath, gitPath, async () => {
      const session = await v.authentication.getSession('github', ['repo'], { createIfNone: true })
      return session.accessToken
    })
    this.subs.push(source.state.onDidChange(() => this.schedule()))
    void this.watch().catch(() => {})
  }
  valid(s: LogData) {
    return !this.disposed && this.currentLog()?.token === s.token
  }
  get disposed() {
    return this.controller.signal.aborted
  }
  private async watch() {
    const dir = await this.repo.dir()
    if (this.disposed) return
    const w = v.workspace.createFileSystemWatcher(
      new v.RelativePattern(
        v.Uri.file(dir),
        '{HEAD,index,MERGE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,rebase-merge,rebase-apply,rebase-merge/*,rebase-apply/*}',
      ),
    )
    this.subs.push(
      w,
      w.onDidCreate(() => this.schedule()),
      w.onDidChange(() => this.schedule()),
      w.onDidDelete(() => this.schedule()),
    )
  }
  schedule() {
    clearTimeout(this.timer)
    if (!this.disposed) this.timer = setTimeout(this.changed, 250)
  }
  dispose() {
    this.controller.abort()
    clearTimeout(this.timer)
    for (const d of this.subs) d.dispose()
    for (const panel of this.editors.values()) panel.dispose()
    this.repo.dispose()
  }
  observe(s: Overview) {
    if (this.session && !this.handling && !this.writing.size)
      void this.list(false).catch((e) => {
        if (e instanceof StaleOperation) this.schedule()
        else this.failure(e)
      })
    if (!s.op && !s.conflicts.length && !this.session) this.known.clear()
    s.conflicts.forEach((p) => this.known.add(p))
    const key = s.op + '|' + s.conflicts.join('\0')
    if (
      this.previous !== key &&
      s.conflicts.length &&
      !this.session &&
      !this.handling &&
      !this.editors.size
    ) {
      this.notify('存在未解决的冲突', (s.op || '冲突') + ' · ' + s.conflicts.length + ' 个文件', 'warning')
      if (!this.ui.busy) void this.list().catch(this.failure)
    }
    this.previous = key
  }
  async action(s: LogData, op: Operation, target: Ref | string) {
    const id = typeof target === 'string' ? target : target.name
    const c = typeof target === 'string' ? s.commits.find((c) => c.id === id) : undefined
    const object = c ? c.id.slice(0, 9) + ' · ' + c.title : id
    let value = ''
    let body: string[] = []
    const prompt: Prompt = {
      root: this.repo.root,
      title: caption(op, c ? c.id.slice(0, 9) : id, s.current),
      to: object,
      danger: ['drop', 'undo', 'deleteBranch'].includes(op),
      label: '确认执行',
    }
    if (op === 'push') {
      value = await this.repo.upstream(s.current)
      prompt.from = s.current + ' · ' + object
      prompt.to = value.replace('\0refs/heads/', '/')
    } else if (op === 'fixup' || op === 'squash') value = await this.repo.indexTree()
    else if (op === 'create' || op === 'tag' || op === 'worktree' || op === 'reset' || op === 'reword') {
      prompt.input = op
      if (op === 'reword') {
        const old = await this.repo.git(['show', '-s', '--no-show-signature', '--format=%B', id, '--'])
        const [title, ...lines] = old.trimEnd().split('\n')
        prompt.initial = title
        body = lines
      }
    }
    if (['switch', 'rebase', 'reset', 'detach'].includes(op)) prompt.from = s.current
    if (['switchRebase', 'merge', 'pullMerge', 'pullRebase', 'pick', 'revert'].includes(op)) {
      prompt.from = object
      prompt.to = s.current
    }
    const notes: Partial<Record<Operation, string>> = {
      switch: '切换工作区到目标分支。若未提交的更改会被覆盖，签出将中止。',
      switchRebase: '签出源分支，再将其提交重放到目标分支。变基将改写提交历史。',
      merge: '将源分支合入当前分支。遇到冲突时，请先处理冲突再继续。',
      rebase: '在目标分支上重放当前分支的提交。变基将改写提交历史。',
      pullRebase: '获取远程分支，再将当前分支变基到获取的提交。这会改写历史。',
      pullMerge: '获取远程分支并合并到当前分支。',
      deleteBranch: '未合入的提交也会失去此分支引用。不会删除远端分支。',
      create: '在所选位置创建并签出本地分支。',
      tag: '为该提交创建本地轻量标记。',
      worktree: '请输入绝对路径或选择空目录。新工作树使用分离 HEAD。',
      reword: '仅修改最新提交的标题，保留正文。提交哈希将改变。',
      drop: '删除该提交及其改动，重写后续历史。请勿用于已共享的分支。',
      undo: '撤消最新提交，保留改动在暂存区。',
      detach: '签出该提交，进入分离 HEAD 状态。',
      push: '快进推送截至该提交的历史，不推送标记。',
      pick: '将所选提交的改动应用到当前分支。',
      revert: '创建一个新提交，抵消所选提交的改动。',
    }
    if (op === 'reset') prompt.label = '重置'
    else prompt.info = notes[op] ?? '用全部暂存改动创建 ' + op + '! 提交，后续可通过交互式变基整理。'
    if (op === 'deleteBranch') {
      if (typeof target === 'string') throw Error('请选择要删除的分支')
      const reason = deletionBlock(target, s.current)
      if (reason) throw Error(reason)
      prompt.title = prompt.label = target.remote ? '删除远端分支' : '删除本地分支'
      prompt.to = target.name + ' · ' + target.oid.slice(0, 9)
      if (target.remote) {
        const preview = await this.repo.deletionPreview(target)
        value = preview.key
        if (preview.label) prompt.from = preview.label
        if (!this.valid(s)) throw Error('仓库已刷新，请重新选择分支')
        prompt.info =
          '将从远端「' +
          target.remoteName +
          '」删除 refs/heads/' +
          remoteBranch(target) +
          '，会影响所有协作者。本地分支不受影响。'
      }
    }
    if (op === 'create') prompt.title = '新建分支'
    if (op === 'worktree') prompt.title = '新建工作树'
    const answer = await this.ui.ask(prompt, async (m, send) => {
      if (op === 'worktree' && m.action === 'directory') {
        const dir = await v.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: '选择空目录',
        })
        if (dir?.[0]?.scheme === 'file') send({ path: dir[0].fsPath })
        return
      }
      if (m.action !== 'submit' || typeof m.value !== 'string') return
      const text = m.value
      if (!prompt.input) return text === 'ok' ? text : undefined
      if (!text.trim() || text.includes('\0') || text.length > 4096) throw Error('请输入有效内容')
      if (op === 'reset' && !['soft', 'mixed', 'hard'].includes(text)) throw Error('请选择重置模式')
      if (op === 'create') await this.repo.name(text)
      if (op === 'tag') await this.repo.tagName(text)
      if (op === 'worktree' && !isAbsolute(text)) throw Error('请输入绝对路径')
      if (op === 'reword' && (text === prompt.initial || /[\r\n]/.test(text))) throw Error('请输入新标题')
      return text
    })
    if (!answer) return
    if (!this.valid(s)) throw Error('仓库已刷新，请重新确认操作')
    if (prompt.input) value = op === 'reword' ? [answer, ...body].join('\n') : answer
    if (
      op === 'reset' &&
      value === 'hard' &&
      !(await this.ui.ask({
        ...prompt,
        input: undefined,
        title: '确认 Hard 重置',
        danger: true,
        label: '丢弃并重置',
        info: '工作区和暂存区的未提交改动可能永久丢失。确定执行 git reset --hard？',
      }))
    )
      return
    await this.run(
      async () => {
        const result = await this.repo.change(s, op, target, value, () => this.valid(s))
        if (result && typeof result === 'object' && 'warning' in result)
          this.notify('请核对上游配置', result.warning, 'warning')
      },
      prompt.title.replace(/…$/, ''),
      op === 'deleteBranch' && typeof target !== 'string'
        ? target.full + ' · 原提交 ' + target.oid
        : [prompt.from, prompt.to, prompt.input && answer].filter(Boolean).join(' → '),
    )
  }

  private confirm(info: string, label = '确认', danger = true) {
    return this.ui.ask({ title: '处理冲突', root: this.repo.root, info, label, danger })
  }
  private async run(fn: () => Promise<unknown>, title: string, detail: string, abort = false) {
    try {
      await fn()
      this.notify(title + (abort ? '' : '成功'), detail, abort ? 'warning' : 'success')
    } catch (e) {
      if (e instanceof StaleOperation || abort) throw e
      const now = await this.repo.state()
      if (!now.conflicts.length) throw e
      this.notify(title + '遇到冲突', diagnostic(e), 'warning')
      this.previous = now.op + '|' + now.conflicts.join('\0')
      if (!this.session && !this.handling && !this.ui.busy) void this.list().catch(this.failure)
    } finally {
      this.schedule()
    }
  }
  closeList() {
    this.generation++
    this.session = undefined
    if (this.active()) this.post({ type: 'conflicts', event: 'close' })
  }
  async list(focus = true, report = this.session?.report) {
    if (!this.active() || this.disposed || this.handling) return
    const generation = ++this.generation
    if (focus) await this.ui.focus()
    const snapshot = await conflictSnapshot(this.repo, this.known)
    if (generation !== this.generation || !this.active() || this.disposed) return
    const { op, operationKey, title, left, right, conflicts } = snapshot
    if (this.activeOperation !== operationKey) {
      this.known.clear()
      snapshot.rows = snapshot.rows.filter((r) => r.code)
      this.activeOperation = operationKey
      report = undefined
    }
    if (!op && !conflicts.length && !this.known.size) {
      this.closeList()
      if (focus) this.notify('当前没有冲突', this.repo.root)
      return
    }
    conflicts.forEach((name) => this.known.add(name))
    const key = nonce()
    this.session = { key, snapshot, report }
    this.post({ type: 'conflicts', data: { key, op, title, left, right, rows: snapshot.rows, report } })
  }
  private dirty(name: string) {
    return hasDirtyFile(
      v.Uri.joinPath(this.source.rootUri, name).fsPath,
      v.workspace.textDocuments
        .filter((doc) => doc.isDirty && doc.uri.scheme === 'file')
        .map((doc) => doc.uri.fsPath),
    )
  }
  private async blocked(name: string) {
    if (this.writing.has(name)) return '三栏正在写入'
    if (this.drafts.has(name)) return '三栏有未应用草稿'
    if (await this.dirty(name)) return '有未保存编辑'
  }
  async handleConflict(m: any) {
    const session = this.session
    if (!session || session.key !== m.key || !this.active()) return
    if (m.op === 'close') return this.closeList()
    if (this.handling || this.ui.busy) return
    this.handling = true
    this.generation++
    const valid = () => this.session === session && this.active() && !this.disposed
    let report = session.report
    try {
      if (m.op === 'refresh') return
      const old = session.snapshot
      const current = await conflictSnapshot(this.repo, this.known)
      if (!valid() || old.key !== current.key || old.left !== current.left || old.right !== current.right)
        throw new StaleOperation()
      const { op, conflicts } = current
      if (m.op === 'abort' || m.op === 'continue') {
        const abort = m.op === 'abort'
        if (!op || (!abort && conflicts.length)) throw new StaleOperation()
        const plan = op === 'cherry-pick' && !abort ? await this.repo.cherryPickPlan() : undefined
        const label = abort
          ? '中止 ' + op
          : plan?.empty
            ? '跳过空提交 ' + plan.commit.slice(0, 9)
            : operation[op]
        if (this.drafts.size || this.writing.size) throw Error('请先处理三栏草稿或等待写入完成')
        const verifyAbort = abort
          ? await prepareAbort(this.repo, current, (name) => this.dirty(name))
          : undefined
        if (!valid()) throw new StaleOperation()
        if (
          !(await this.confirm(
            current.title +
              ' · ' +
              label +
              '？' +
              (abort
                ? '将放弃本次冲突处理结果。'
                : plan?.empty
                  ? '暂存区与 HEAD 相同。'
                  : '将继续操作并使用全部暂存改动。'),
            label,
          ))
        )
          return
        if (abort && !(await this.confirm('确认丢弃本次冲突处理结果？', '中止操作'))) return
        await this.run(
          () =>
            this.repo.finish(op, abort, plan, {
              key: current.key,
              verifyAbort,
              valid: () => valid() && !this.drafts.size && !this.writing.size,
            }),
          label,
          op,
          abort,
        )
        for (const name of this.editors.keys()) this.closeClean(name)
        if (valid() && !(await this.repo.state()).conflicts.length) this.closeList()
        return
      }
      if (m.op !== 'open' && m.op !== 'accept') return
      const all = m.scope === 'all' && m.op === 'accept'
      const paths = all
        ? conflicts
        : m.scope === 'selected' && Array.isArray(m.paths)
          ? [...new Set<unknown>(m.paths)]
          : []
      if (!paths.length || paths.length > conflicts.length || (m.op === 'open' && paths.length !== 1)) return
      const wanted = new Set(paths)
      const rows = current.rows.filter((r) => r.code && wanted.has(r.path))
      if (
        rows.length !== paths.length ||
        rows.some((r) => current.stamps.get(r.path) !== old.stamps.get(r.path))
      )
        throw new StaleOperation()
      let side: unknown = m.side
      if (m.op === 'open') {
        side = await this.openFile(current, rows[0].path, valid)
        if (!side) return
      }
      if (side !== 'left' && side !== 'right') return
      const selected = side
      const skip = new Map<string, string>()
      for (const row of rows) {
        const reason = row.blocked || (await this.blocked(row.path).catch(diagnostic))
        if (reason) skip.set(row.path, reason)
      }
      const ready = rows.filter((r) => !skip.has(r.path))
      const deletions = ready.filter((r) => removes(r, selected))
      const records = ready.filter((r) => r.code === 'DD').length
      const scope = all
        ? '全部未解决文件（含搜索隐藏项）'
        : rows.length === 1
          ? JSON.stringify(rows[0].path)
          : '所选未解决文件'
      const action = records && records === ready.length ? '仅移除冲突记录' : '接受 ' + current[selected]
      const info = [
        scope + ' · 共 ' + rows.length + ' 个',
        '保留并覆盖 ' +
          (ready.length - deletions.length - records) +
          ' · 删除 ' +
          deletions.length +
          ' · 仅移除记录 ' +
          records +
          ' · 跳过 ' +
          skip.size,
        ...deletions.slice(0, 5).map((r) => '删除 ' + JSON.stringify(r.path)),
        ...(records ? ['双方均无该路径时保留现有工作区文件。'] : []),
        ...(all ? ['仅处理冲突文件，自动合并的资源可能仍需检查。'] : []),
      ].join('\n')
      if (!valid()) return
      if (
        ready.length &&
        !(await this.ui.ask({
          root: this.repo.root,
          title: action,
          info,
          label: '确认并暂存',
          danger: !!(deletions.length || records),
        }))
      )
        return
      if (!valid()) return
      const result = await resolveConflictBatch(
        this.repo,
        current,
        rows.map((r) => r.path),
        selected,
        async (name) => skip.get(name) || (await this.blocked(name)),
        valid,
        this.failure,
      )
      const { succeeded, failed, skipped, pending, warnings } = result
      for (const warning of warnings) this.backupWarning(warning)
      for (const name of succeeded) this.closeClean(name)
      const summary =
        '成功 ' +
        succeeded.length +
        ' · 失败 ' +
        failed.length +
        ' · 跳过 ' +
        skipped.length +
        ' · 状态变化未执行 ' +
        pending.length +
        (warnings.length ? ' · 警告 ' + warnings.length : '')
      report = [
        summary,
        ...warnings,
        ...failed.map((x) => '失败 ' + x),
        ...skipped.map((x) => '跳过 ' + x),
        ...pending.map((x) => '未执行 ' + x),
        ...succeeded.map((x) => '已暂存 ' + x),
      ].join('\n')
      this.notify(
        summary,
        report,
        !warnings.length && succeeded.length === rows.length ? 'success' : 'warning',
      )
      this.schedule()
    } catch (e) {
      report = diagnostic(e)
      throw e
    } finally {
      this.handling = false
      if (valid()) await this.list(false, report)
    }
  }
  private backupWarning(message: string) {
    this.notify('已暂存，请检查备份', message, 'warning')
    void v.window.showWarningMessage('JetGit · ' + message)
  }
  private closeClean(name: string) {
    if (!this.drafts.has(name) && !this.writing.has(name))
      void this.editors.get(name)?.webview.postMessage({ type: 'resolved' })
  }
  private async openFile(snapshot: ConflictSnapshot, name: string, valid: () => boolean) {
    const existing = this.editors.get(name)
    if (existing) {
      existing.reveal()
      return
    }
    const row = snapshot.rows.find((r) => r.path === name)!
    if (row.blocked) throw Error(row.blocked)
    const ctrl = new AbortController()
    let data: Awaited<ReturnType<typeof conflict>>
    try {
      if (!['UU', 'AA'].includes(row.code))
        throw Error(row.code === 'DD' ? '双方均无此路径' : '仅一侧存在，无法三栏合并')
      data = await conflict(this.repo, name, ctrl.signal)
    } catch (e) {
      if (!valid()) return
      const entries = snapshot.entries.get(name)!
      const options = [
        {
          label: row.code === 'DD' ? '仅移除冲突记录' : '接受 ' + snapshot.left + ' · ' + row.left,
          side: 'left',
        },
      ]
      if (row.code !== 'DD')
        options.push({ label: '接受 ' + snapshot.right + ' · ' + row.right, side: 'right' })
      for (const n of entries.keys())
        options.push({ label: '只读查看 ' + ['', '基线', snapshot.left, snapshot.right][n], side: String(n) })
      const choice = await this.ui.pick(diagnostic(e) + ' · ' + name, options, (x) => x.label, this.repo.root)
      if (!choice || !valid()) return
      if (choice.side === 'left' || choice.side === 'right') return choice.side
      const text = await previewStage(this.repo, entries.get(Number(choice.side))!.id)
      if (valid()) await this.preview(name, text)
      return
    }
    if (
      !valid() ||
      data.operationKey !== snapshot.operationKey ||
      data.fingerprint !== snapshot.stamps.get(name)
    )
      throw new StaleOperation()
    const panel = v.window.createWebviewPanel(
      'jetgit.merge',
      '合并 · ' + basename(name),
      v.ViewColumn.Active,
      { retainContextWhenHidden: true },
    )
    this.editors.set(name, panel)
    let revision = 0
    const receive = async (msg: any) => {
      if (!msg || ctrl.signal.aborted) return
      if (msg.type === 'ready')
        return panel.webview.postMessage({
          base: data.base,
          left: data.left,
          right: data.right,
          hasLeft: data.hasLeft,
          hasRight: data.hasRight,
          blocks: data.blocks,
          path: name,
          rebase: snapshot.op === 'rebase',
          nonce: key,
          leftLabel: snapshot.left,
          rightLabel: snapshot.right,
        })
      if (msg.type === 'draft' && typeof msg.dirty === 'boolean') {
        revision++
        if (msg.dirty) this.drafts.add(name)
        else this.drafts.delete(name)
        return
      }
      if (msg.type === 'closeClean' && !this.drafts.has(name) && !this.writing.has(name))
        return panel.dispose()
      if (msg.type !== 'apply' || typeof msg.text !== 'string' || this.writing.has(name)) return
      const source: unknown = msg.source
      if (source !== 'manual' && source !== 'left' && source !== 'right') return
      if (source !== 'manual' && msg.text !== data[source]) return
      const version = revision
      this.writing.add(name)
      try {
        if (!this.active()) throw Error('请先切回对应仓库')
        if (!(await this.confirm('将中栏结果写入并暂存 ' + name + '？', '应用'))) return
        if (ctrl.signal.aborted || version !== revision || !this.active()) throw new StaleOperation()
        const warning = await data.apply(
          msg.text,
          async () => (await this.dirty(name)) || version !== revision || !this.active(),
          source === 'manual',
          source === 'manual' ? undefined : source,
        )
        if (warning) this.backupWarning(warning)
        else this.notify('合并结果已暂存', name)
        if (version === revision) panel.dispose()
        this.schedule()
        if (this.active()) await this.list(false)
      } finally {
        this.writing.delete(name)
        if (!ctrl.signal.aborted) void panel.webview.postMessage({ type: 'resume' })
      }
    }
    const sub = panel.webview.onDidReceiveMessage((msg) => void receive(msg).catch(this.failure))
    panel.onDidDispose(() => {
      ctrl.abort()
      sub.dispose()
      this.editors.delete(name)
      this.drafts.delete(name)
    })
    const key = init(panel.webview, this.root, 'editor')
  }
}

export async function activate(context: v.ExtensionContext) {
  if (!v.workspace.isTrusted) return
  const ext = v.extensions.getExtension('vscode.git')
  if (!ext) return
  const api: GitApi = (await ext.activate()).getAPI(1)
  const work = new Map<GitRepository, Workspace>()
  const subs = context.subscriptions
  const activeFetch = new Set<Workspace>()
  let selected: Workspace | undefined,
    view: v.WebviewView | undefined,
    branch = '',
    count = 250,
    seq = 0
  let read = new AbortController(),
    detailRead = new AbortController(),
    state: LogData | undefined,
    details: Details | undefined
  let openBranches = false
  let focusId = ''
  let interval: NodeJS.Timeout | undefined
  const notices: Notice[] = []
  const post = (data: object) => {
    void view?.webview.postMessage(data)
  }
  const ui = new Prompts(post, async () => {
    if (!view?.visible) await v.commands.executeCommand('jetgit.log.focus')
    if (!view) throw Error('请先打开 JetGit 面板')
  })
  function notify(title: string, detail: string, kind: Notice['kind'] = 'success') {
    const time = new Date().toTimeString().slice(0, 5)
    notices.unshift({ title, detail, kind, time })
    post({ type: 'notices', notices })
    if (kind === 'success') post({ type: 'toast', message: title })
  }
  function failure(e: unknown) {
    notify('操作失败', diagnostic(e), 'failure')
    showError(e)
  }
  const content = new Map<string, string>()
  subs.push(
    v.workspace.registerTextDocumentContentProvider('jetgit', {
      provideTextDocumentContent: (uri) => content.get(uri.toString()) ?? '',
    }),
    v.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === 'jetgit') content.delete(doc.uri.toString())
    }),
  )
  function status(id: string, priority: number, title: string) {
    const item = v.window.createStatusBarItem(v.StatusBarAlignment.Left, priority)
    item.command = 'jetgit.' + id
    item.tooltip = title
    subs.push(item)
    return item
  }
  const bar = status('branch', 48, 'JetGit · 分支操作'),
    fetchBar = status('fetch', 47, '立即 Fetch'),
    auto = status('auto', 46, '配置 AutoFetch'),
    warning = status('conflicts', 49, '处理冲突 / 继续 / 中止')
  async function refresh() {
    const current = selected,
      n = ++seq
    read.abort()
    detailRead.abort()
    read = new AbortController()
    const signal = read.signal
    if (!current) {
      for (const i of [bar, fetchBar, auto, warning]) i.hide()
      void view?.webview.postMessage({ type: 'empty', message: '请打开包含 Git 仓库的工作区' })
      return
    }
    try {
      const s = await current.repo.overview(signal)
      if (n !== seq) return
      const fetching = activeFetch.has(current)
      bar.text = '$(git-branch) ' + s.current
      auto.text = '$(clock) ' + autoText()
      fetchBar.text = fetching ? '$(sync~spin)' : '$(cloud-download) Fetch'
      for (const i of [bar, auto, fetchBar]) i.show()
      if (s.op || s.conflicts.length) {
        warning.text = '$(warning) ' + (s.op || '冲突') + ' ' + s.conflicts.length
        warning.show()
      } else warning.hide()
      current.observe(s)
      if (!view?.visible) return
      if (branch !== 'HEAD' && !s.refs.some((r) => r.full === branch)) branch = ''
      const commits = await current.repo.log(s, branch, count + 1, signal)
      if (n !== seq) return
      const all = [...work.values()]
      state = {
        ...s,
        commits: commits.slice(0, count),
        more: commits.length > count,
        branch,
        repos: all.map((w) => w.repo.root),
        index: all.indexOf(current),
        auto: autoText(),
        busy: fetching,
        token: nonce(),
      }
      details = undefined
      void view.webview.postMessage({ type: 'log', data: state, openBranches, focusId })
      if (focusId && !state.commits.some((c) => c.id === focusId))
        post({ type: 'toast', message: '目标提交不在已加载的历史中，请加载更多记录' })
      focusId = ''
    } catch (e) {
      if (n === seq && view?.visible) void view.webview.postMessage({ type: 'empty', message: diagnostic(e) })
    }
  }
  function select(w?: Workspace) {
    ui.close()
    endComparison()
    selected?.closeList()
    selected = w
    focusId = ''
    openBranches = false
    branch = ''
    count = 250
    state = undefined
    details = undefined
    void refresh()
  }
  async function fetchNow(silent = false) {
    const w = selected
    if (!w || activeFetch.has(w)) return
    activeFetch.add(w)
    if (!silent) {
      fetchBar.text = '$(sync~spin) Fetch'
      void view?.webview.postMessage({ type: 'busy' })
    }
    try {
      await w.repo.fetch(silent)
      if (!silent) notify('Fetch 完成', w.repo.root)
    } catch (e) {
      if (!silent) failure(e)
    } finally {
      activeFetch.delete(w)
      if (w === selected) void refresh()
    }
  }
  function schedule() {
    clearInterval(interval)
    if (automatic()) interval = setInterval(() => void fetchNow(true), minutes() * 60000)
  }
  async function settings() {
    const choice = await ui.pick(
      autoText(),
      ['立即 Fetch', automatic() ? '关闭自动获取' : '开启自动获取', '设置间隔（分钟）', '打开设置'],
      String,
      selected?.repo.root,
    )
    if (!choice) return
    if (choice === '立即 Fetch') return fetchNow()
    if (choice === '打开设置') {
      await v.commands.executeCommand('workbench.action.openSettings', 'jetgit.autoFetch')
      return
    }
    if (choice.startsWith('设置')) {
      const value = await ui.ask(
        {
          title: '自动获取间隔（分钟）',
          root: selected?.repo.root ?? '',
          input: 'minutes',
          initial: String(minutes()),
        },
        async (m) => {
          if (m.action !== 'submit') return
          if (typeof m.value !== 'string' || !(Number(m.value) >= 1 && Number(m.value) <= 35791))
            throw Error('请输入 1 到 35791 之间的数字')
          return m.value
        },
      )
      if (!value) return
      await config().update('intervalMinutes', Number(value), v.ConfigurationTarget.Workspace)
    } else await config().update('enabled', !automatic(), v.ConfigurationTarget.Workspace)
    notify('AutoFetch 设置已更新', autoText())
  }
  function virtual(path: string, text: string) {
    const uri = v.Uri.from({ scheme: 'jetgit', path: '/' + path, query: randomBytes(12).toString('hex') })
    content.set(uri.toString(), text)
    return uri
  }
  async function showDiff(
    w: Workspace,
    f: FileChange,
    left: string,
    right: string | undefined,
    title: string,
  ) {
    const pair = await Promise.all([
      f.status === 'A' || !left ? '' : w.repo.content(left, f.old),
      f.status === 'D' ? '' : right ? w.repo.content(right, f.path) : w.repo.workingContent(f.path),
    ])
    if (w.disposed || w !== selected) return
    const uris = [virtual(f.old, pair[0]), virtual(f.path, pair[1])]
    try {
      await v.commands.executeCommand('vscode.diff', ...uris, f.path + ' · ' + title)
    } catch (error) {
      for (const uri of uris) content.delete(uri.toString())
      throw error
    }
  }
  let comparison: { key: string; refs: Ref[]; sides: ComparisonSide[] } | undefined
  function endComparison() {
    comparison?.sides.forEach((side) => side.dispose())
    comparison = undefined
  }
  function startComparison(w: Workspace, first: Ref, second: Ref) {
    w.closeList()
    endComparison()
    const key = nonce()
    const refs = [first, second]
    const sides = refs.map(
      (ref, side) =>
        new ComparisonSide(w.repo, ref, refs[1 - side], (message) => {
          if (comparison?.key === key)
            void view?.webview.postMessage({ type: 'comparison', key, side, ...message })
        }),
    )
    comparison = { key, refs, sides }
    void view?.webview.postMessage({ type: 'comparison', event: 'open', key, refs })
    return Promise.all(sides.map((side) => side.load('')))
  }

  async function compareFiles(w: Workspace, left: string, right: string | undefined, title: string) {
    const files = await w.repo.differences(left, right)
    return pickDiff(w, files, left, right, title)
  }
  async function pickDiff(
    w: Workspace,
    files: FileChange[],
    left: string,
    right: string | undefined,
    title: string,
  ) {
    if (w !== selected || w.disposed) return
    if (!files.length) {
      post({ type: 'toast', message: title + ' · 没有文件差异' })
      return
    }
    const choice = await ui.pick(
      title + ' · 选择文件查看只读差异',
      files,
      (file) => file.status + '  ' + file.path + (file.old !== file.path ? ' ← ' + file.old : ''),
      w.repo.root,
    )
    if (choice) await showDiff(w, choice, left, right, title)
  }
  async function commitAction(w: Workspace, s: LogData, c: Commit, op: Operation) {
    const id = c.id,
      short = id.slice(0, 9)
    switch (op) {
      case 'copy':
        await v.env.clipboard.writeText(id)
        return notify('已复制修订号', id)
      case 'working':
        return compareFiles(w, id, undefined, short + ' → 工作树')
      case 'context': {
        const d = await w.repo.details(c)
        await v.env.clipboard.writeText(
          [id, d.body, ...d.files.map((f) => f.status + '  ' + f.path)].join('\n'),
        )
        notify('已复制智能体上下文', short)
        return
      }
      case 'patch': {
        const patch = await w.repo.patch(id, c.parents[0])
        if (!patch.length) throw Error('该提交没有可导出的补丁')
        if (
          !(await ui.ask({
            title: '创建补丁',
            root: w.repo.root,
            to: short + ' · ' + c.title,
            info: '将所选提交的变更导出为补丁文件。',
            label: '选择保存位置…',
          }))
        )
          return
        const file = await v.window.showSaveDialog({
          defaultUri: v.Uri.joinPath(w.source.rootUri, short + '.patch'),
          filters: { Patch: ['patch'] },
        })
        if (file?.scheme === 'file') {
          await v.workspace.fs.writeFile(file, patch)
          notify('补丁已保存', file.fsPath)
        }
        return
      }
      case 'browse': {
        const files = await w.repo.tree(id)
        const path = await ui.pick('修订版 ' + short + ' · 选择文件', files, String, w.repo.root)
        if (!path) return
        const uri = virtual(path, await w.repo.content(id, path))
        try {
          await v.window.showTextDocument(uri)
        } catch (error) {
          content.delete(uri.toString())
          throw error
        }
        return
      }
      case 'child':
      case 'parent': {
        const ids =
          op === 'parent' ? c.parents : s.commits.filter((x) => x.parents.includes(id)).map((x) => x.id)
        const next =
          ids.length === 1 ? ids[0] : await ui.pick(caption(op, id, s.current), ids, String, w.repo.root)
        if (!next || w !== selected) return
        if (!s.commits.some((x) => x.id === next)) count += 250
        focusId = next
        return refresh()
      }
      case 'interactive':
      case 'reword':
        if (op === 'reword' && id === s.head) break
        if (
          !(await ui.ask({
            title: '交互式变基',
            root: w.repo.root,
            from: s.current,
            to: short + ' · ' + c.title,
            info:
              '从该提交开始重写历史，将在终端打开 Git 序列编辑器。' +
              (op === 'reword' ? '请将该提交的 pick 改为 reword 并保存。' : ''),
            label: '开始变基',
            danger: true,
          }))
        )
          return
        await w.repo.exclusive(async () => {
          const now = await w.repo.overview()
          if (
            !w.valid(s) ||
            now.op ||
            now.conflicts.length ||
            now.head !== s.head ||
            now.current !== s.current ||
            now.locked
          )
            throw Error('仓库状态已变化，请刷新')
          await w.repo.checkHistory(now, id)
          await w.repo.requireClean()
          const terminal = v.window.createTerminal({
            name: 'JetGit · 交互式变基',
            cwd: w.source.rootUri,
            shellPath: w.repo.executable,
            shellArgs: [
              '-c',
              'rebase.updateRefs=false',
              'rebase',
              '-i',
              '--autosquash',
              c.parents[0] ?? '--root',
            ],
            env: {
              GIT_DIR: null,
              GIT_WORK_TREE: null,
              GIT_INDEX_FILE: null,
              GIT_COMMON_DIR: null,
              GIT_SEQUENCE_EDITOR: null,
              GIT_OBJECT_DIRECTORY: null,
              GIT_ALTERNATE_OBJECT_DIRECTORIES: null,
              GIT_NAMESPACE: null,
              GIT_PREFIX: null,
            },
          })
          terminal.show()
          notify('已打开交互式变基终端', short)
        })
        return
    }
    return w.action(s, op, id)
  }
  async function receive(m: any) {
    if (!m || typeof m.type !== 'string') return
    // The log banner uses the current log token. Only overlay actions use a session key.
    if (m.type === 'conflicts' && (m.key !== undefined || m.op !== undefined))
      return selected?.handleConflict(m)
    if (m.type === 'prompt') return ui.receive(m)
    if (m.type === 'ready') {
      ui.ready()
      post({ type: 'notices', notices })
      endComparison()
      return refresh()
    }
    if (m.type === 'comparison') {
      const session = comparison
      if (!selected || !session || m.key !== session.key) return
      const [a, b] = session.refs
      if (m.op === 'close') return endComparison()
      if (m.op === 'files') return compareFiles(selected, a.oid, b.oid, a.name + ' → ' + b.name)
      if (m.side !== 0 && m.side !== 1) return
      const side = session.sides[m.side]
      if (m.op === 'path' && typeof m.path === 'string' && m.path.length <= 4096) return side.load(m.path)
      if (m.op === 'more') return side.load()
      if (m.op === 'detail') return side.select(m.id)
      if (m.op === 'diff') {
        const target = side.file(m.id, m.index)
        if (target)
          return showDiff(
            selected,
            target.file,
            target.commit.parents[0],
            target.commit.id,
            target.commit.id.slice(0, 8),
          )
      }
      return
    }
    const s = state,
      w = selected
    if (!s || !w || typeof m.token !== 'string' || m.token !== s.token) return
    const c = s.commits.find((x) => x.id === m.id)
    const ref = s.refs.find((x) => x.full === m.ref)
    switch (m.type) {
      case 'clearNotices':
        notices.length = 0
        return post({ type: 'notices', notices })
      case 'refresh':
        return refresh()
      case 'repo':
        if (Number.isInteger(m.index) && s.repos[m.index])
          select([...work.values()].find((x) => x.repo.root === s.repos[m.index]))
        return
      case 'filter':
        if (ref || m.ref === '' || m.ref === 'HEAD') {
          branch = m.ref
          count = 250
          await refresh()
        }
        return
      case 'more':
        if (s.more) {
          count += 250
          await refresh()
        }
        return
      case 'fetch':
        return fetchNow()
      case 'auto':
        return settings()
      case 'conflicts':
        return w.list()
      case 'branchesOpened':
        openBranches = false
        return
      case 'pair': {
        const a = s.refs.find((r) => r.full === m.left)
        const b = s.refs.find((r) => r.full === m.right)
        if (a && b && a !== b) {
          if (m.op === 'compare') return startComparison(w, a, b)
          if (m.op === 'files') return compareFiles(w, a.oid, b.oid, a.name + ' → ' + b.name)
        }
        return
      }
      case 'branch':
        if (ref && m.op === 'compare' && s.head)
          return startComparison(w, ref, { name: s.current, full: 'HEAD', oid: s.head, remote: false })
        if (ref && m.op === 'working') return compareFiles(w, ref.oid, undefined, ref.name + ' → 工作树')
        if (ref && m.op === 'pushBranch') {
          try {
            const result = await pushDialog(
              ui,
              w.repo,
              s,
              ref,
              () => w.valid(s),
              (file, left, right) => showDiff(w, file, left, right, '推送预览'),
            )
            if (result) {
              notify('推送成功', result.detail)
              if (result.warning) notify('未自动绑定上游', result.detail + '。' + result.warning, 'warning')
              await refresh()
            }
          } catch (e) {
            notify('推送失败', ref.name + ' · ' + diagnostic(e), 'failure')
            showError(e)
            await refresh()
          }
          return
        }
        if (ref && branchOps.includes(m.op)) return w.action(s, m.op, ref)
        return
      case 'commit':
        if (c && commitOps.includes(m.op)) return commitAction(w, s, c, m.op)
        return
      case 'diff':
        if (c && details?.id === c.id && Number.isInteger(m.index)) {
          const f = details.files[m.index]
          if (f) return showDiff(w, f, c.parents[0], c.id, c.id.slice(0, 8))
        }
        return
      case 'detail':
        if (c) {
          detailRead.abort()
          detailRead = new AbortController()
          const signal = detailRead.signal
          try {
            const data = await w.repo.details(c, signal)
            if (!signal.aborted) {
              details = data
              void view?.webview.postMessage({ type: 'details', data })
            }
          } catch (e) {
            if (!signal.aborted) throw e
          }
        }
    }
  }
  subs.push(
    v.window.registerWebviewViewProvider('jetgit.log', {
      resolveWebviewView(panel) {
        view = panel
        const listener = panel.webview.onDidReceiveMessage((m) => void receive(m).catch(failure))
        const visible = panel.onDidChangeVisibility(() => {
          if (panel.visible) void refresh()
          else ui.close()
        })
        panel.onDidDispose(() => {
          listener.dispose()
          visible.dispose()
          if (view === panel) {
            endComparison()
            ui.close()
            selected?.closeList()
            view = undefined
            read.abort()
            detailRead.abort()
          }
        })
        init(panel.webview, context.extensionUri, 'log')
      },
    }),
  )
  const commands: Record<string, () => Promise<unknown>> = {
    show: async () => v.commands.executeCommand('jetgit.log.focus'),
    fetch: fetchNow,
    auto: settings,
    branch: async () => {
      openBranches = true
      await v.commands.executeCommand('jetgit.log.focus')
      await refresh()
    },
    conflicts: async () => selected?.list(),
  }
  for (const [id, fn] of Object.entries(commands))
    subs.push(v.commands.registerCommand('jetgit.' + id, () => void fn().catch(failure)))
  function add(r: GitRepository) {
    if (r.rootUri.scheme !== 'file' || work.has(r)) return
    const w: Workspace = new Workspace(
      r,
      () => {
        if (selected === w) void refresh()
      },
      context.extensionUri,
      ui,
      () => (selected === w ? state : undefined),
      failure,
      notify,
      (data) => {
        if (selected === w) {
          endComparison()
          post(data)
        }
      },
      () => selected === w,
      async (name, text) => {
        const uri = virtual(name, text)
        try {
          await v.window.showTextDocument(uri)
        } catch (e) {
          content.delete(uri.toString())
          throw e
        }
      },
      api.git?.path,
    )
    work.set(r, w)
    if (!selected) select(w)
    else void refresh()
  }
  subs.push(
    api.onDidOpenRepository(add),
    api.onDidCloseRepository((r) => {
      const w = work.get(r)
      work.delete(r)
      w?.dispose()
      if (w === selected) select(work.values().next().value)
      else void refresh()
    }),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('jetgit.autoFetch')) {
        schedule()
        void refresh()
      }
    }),
    new v.Disposable(() => {
      endComparison()
      ui.close()
      clearInterval(interval)
      read.abort()
      detailRead.abort()
      for (const w of work.values()) w.dispose()
      content.clear()
    }),
  )
  api.repositories.forEach(add)
  schedule()
}
