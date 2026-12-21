import * as v from 'vscode'
import { basename } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Repo, conflict, hasDirtyFile } from './git'
import {
  branchOps,
  commitOps,
  caption,
  groups,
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
const confirm = async (message: string, label = '确认') =>
  (await v.window.showWarningMessage(message, { modal: true }, label)) === label
const operation: Record<string, string> = {
  rebase: '继续变基',
  merge: '完成合并',
  'cherry-pick': '继续优选',
  revert: '继续还原',
}
const showError = (error: unknown) => {
  void v.window.showErrorMessage('JetGit · ' + (error instanceof Error ? error.message : String(error)))
}
function guard(fn: () => Promise<unknown>) {
  return () => void fn().catch(showError)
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
  private prompt = false
  private editors = new Map<string, v.WebviewPanel>()
  private controller = new AbortController()
  constructor(
    readonly source: GitRepository,
    readonly changed: () => void,
    readonly root: v.Uri,
    gitPath?: string,
  ) {
    this.repo = new Repo(source.rootUri.fsPath, gitPath)
    this.subs.push(source.state.onDidChange(() => this.schedule()))
    void this.watch().catch(() => {})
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
    if (!s.op && !s.conflicts.length) this.known.clear()
    s.conflicts.forEach((p) => this.known.add(p))
    const key = s.op + '|' + s.conflicts.join('\0')
    if (this.previous !== key && s.conflicts.length && !this.prompt && !this.editors.size)
      void this.list().catch(showError)
    this.previous = key
  }
  async action(s: Overview, op: Operation, target: Ref | string) {
    const id = typeof target === 'string' ? target : target.name
    if (op === 'copy') return v.env.clipboard.writeText(id)
    let value = ''
    if (op === 'create') {
      value =
        (await v.window.showInputBox({ title: '从 ' + id + ' 新建并签出', prompt: '新的本地分支名' })) ?? ''
      if (!value) return
    } else if (op === 'reset') {
      const mode = await v.window.showQuickPick(
        [
          { label: 'Soft', description: '保留工作区和暂存区' },
          { label: 'Mixed', description: '保留工作区，重置暂存区' },
          { label: 'Hard', description: '覆盖工作区与暂存区' },
        ],
        { title: '将 ' + s.current + ' 重置到 ' + id },
      )
      if (!mode) return
      value = mode.label.toLowerCase()
      if (!(await confirm(this.repo.root + ' · ' + s.current + ' → ' + id + ' (' + mode.label + ')', '重置')))
        return
      if (
        value === 'hard' &&
        !(await confirm('未提交的改动可能永久丢失。确认执行 git reset --hard？', '丢弃并重置'))
      )
        return
    } else if (!(await confirm(this.repo.root + ' · ' + caption(op, id, s.current), '执行'))) return
    await this.run(() => this.repo.change(s, op, target, value))
  }
  private async run(fn: () => Promise<unknown>) {
    try {
      await fn()
    } catch (e) {
      if (!(await this.repo.state()).conflicts.length) throw e
      this.previous = ''
    } finally {
      this.schedule()
    }
  }
  async quick() {
    const s = await this.repo.overview()
    const items: v.QuickPickItem[] = []
    const targets = new Map<v.QuickPickItem, Ref>()
    for (const [group, refs] of groups(s)) {
      if (!refs.length) continue
      items.push({ label: group, kind: v.QuickPickItemKind.Separator })
      for (const ref of refs) {
        const item = {
          label: ref.name,
          description: ref.remote ? '远程' : ref.name === s.current ? 'HEAD' : '',
        }
        items.push(item)
        targets.set(item, ref)
      }
    }
    const item = await v.window.showQuickPick(items, {
      title: 'JetGit · ' + this.repo.root,
      placeHolder: '搜索分支',
    })
    const ref = item && targets.get(item)
    if (!ref) return
    const choice = await v.window.showQuickPick(
      branchOps.map((op) => ({ op, label: caption(op, ref.name, s.current) })),
      { title: ref.full },
    )
    if (choice) await this.action(s, choice.op, ref)
  }
  async list() {
    if (this.prompt) return
    this.prompt = true
    try {
      while (!this.disposed) {
        const { op, conflicts } = await this.repo.state()
        if (!op && !conflicts.length) {
          void v.window.showInformationMessage('当前没有冲突')
          return
        }
        conflicts.forEach((p) => this.known.add(p))
        const items = [...this.known].map((path) => ({
          label: (conflicts.includes(path) ? '$(warning) ' : '$(check) ') + path,
          description: conflicts.includes(path) ? '待解决' : '已解决',
          path,
          action: 'file',
        }))
        const plan = op === 'cherry-pick' && !conflicts.length ? await this.repo.cherryPickPlan() : undefined
        if (op) {
          if (!conflicts.length)
            items.unshift({
              label: plan?.empty ? '跳过空提交 · ' + plan.commit.slice(0, 9) : operation[op],
              description: plan?.empty ? '暂存区与 HEAD 相同，跳过本次优选并继续' : '提交已暂存的内容',
              path: '',
              action: 'continue',
            })
          items.push({ label: '中止 ' + op, description: '放弃本次操作', path: '', action: 'abort' })
        }
        const pick = await v.window.showQuickPick(items, {
          title: '冲突文件 · ' + basename(this.repo.root) + ' · ' + conflicts.length + ' 待解决',
          ignoreFocusOut: false,
        })
        if (!pick) return
        if (pick.action !== 'file') {
          const abort = pick.action === 'abort'
          if (!(await confirm(this.repo.root + ' · ' + pick.label + '？'))) continue
          if (abort && !(await confirm('将丢弃本次冲突处理结果，确定中止？', '中止操作'))) continue
          await this.run(() => this.repo.finish(op, abort, plan))
          if (abort) for (const panel of this.editors.values()) panel.dispose()
          return
        }
        const name = pick.path
        if (!conflicts.includes(name)) continue
        const existing = this.editors.get(name)
        if (existing) {
          existing.reveal()
          return
        }
        const ctrl = new AbortController()
        const data = await conflict(this.repo, name, ctrl.signal)
        const rebase = op === 'rebase'
        const left = rebase ? '变基基线' : '本地',
          right = rebase ? '重放提交' : '目标'
        const choice = await v.window.showQuickPick(
          [
            '三栏合并…',
            data.hasLeft ? '接受' + left + ' (Ours)' : '接受左侧删除',
            data.hasRight ? '接受' + right + ' (Theirs)' : '接受右侧删除',
          ],
          { title: name },
        )
        if (!choice) continue
        if (this.disposed) return
        const target = v.Uri.joinPath(this.source.rootUri, name).fsPath
        const dirty = () =>
          hasDirtyFile(
            target,
            v.workspace.textDocuments
              .filter((doc) => doc.isDirty && doc.uri.scheme === 'file')
              .map((doc) => doc.uri.fsPath),
          )
        if (choice !== '三栏合并…') {
          const l = choice.includes('Ours') || choice.includes('左侧')
          const text = data.selectedText(l ? 'left' : 'right')
          if (
            !(await confirm(
              choice + (text === null ? '，将删除并暂存 ' : '，覆盖工作区并暂存 ') + name + '？',
            ))
          )
            continue
          await data.apply(text, dirty)
          this.schedule()
          continue
        }
        const panel = v.window.createWebviewPanel(
          'jetgit.merge',
          '合并 · ' + basename(name),
          v.ViewColumn.Active,
          { retainContextWhenHidden: true },
        )
        this.editors.set(name, panel)
        let writing = false
        const receiveMerge = async (msg: unknown) => {
          if (!msg || typeof msg !== 'object' || !('type' in msg) || ctrl.signal.aborted) return
          if (msg?.type === 'ready') {
            await panel.webview.postMessage({
              base: data.base,
              left: data.left,
              right: data.right,
              hasLeft: data.hasLeft,
              hasRight: data.hasRight,
              blocks: data.blocks,
              path: name,
              rebase,
              nonce: key,
            })
          } else if (
            msg.type === 'apply' &&
            'source' in msg &&
            'text' in msg &&
            typeof msg.text === 'string' &&
            !writing
          ) {
            const source: unknown = msg.source
            if (source !== 'manual' && source !== 'left' && source !== 'right') return
            if (source !== 'manual' && msg.text !== data[source]) return
            const text = source === 'manual' ? msg.text : data.selectedText(source)
            writing = true
            try {
              const prompt =
                text === null
                  ? '将删除文件并暂存删除操作 '
                  : text === ''
                    ? '将保留空文件并暂存 '
                    : '将中栏结果写入并暂存 '
              if (!(await confirm(prompt + name + '？', text === null ? '删除并暂存' : '应用'))) return
              if (ctrl.signal.aborted) return
              await data.apply(text, dirty, source === 'manual')
              panel.dispose()
              this.schedule()
              await this.list()
            } finally {
              writing = false
            }
          }
        }
        const sub = panel.webview.onDidReceiveMessage((msg) => void receiveMerge(msg).catch(showError))
        panel.onDidDispose(() => {
          ctrl.abort()
          sub.dispose()
          this.editors.delete(name)
        })
        const key = init(panel.webview, this.root, 'editor')
        return
      }
    } finally {
      this.prompt = false
    }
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
  let interval: NodeJS.Timeout | undefined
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
      void view.webview.postMessage({ type: 'log', data: state })
    } catch (e) {
      if (n === seq && view?.visible) void view.webview.postMessage({ type: 'empty', message: String(e) })
    }
  }
  function select(w?: Workspace) {
    selected = w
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
      if (!silent) void v.window.showInformationMessage('Fetch 完成 · ' + basename(w.repo.root))
    } catch (e) {
      if (!silent) showError(e)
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
    const choice = await v.window.showQuickPick(
      ['立即 Fetch', automatic() ? '关闭自动获取' : '开启自动获取', '设置间隔（分钟）', '打开设置'],
      { title: autoText() },
    )
    if (!choice) return
    if (choice === '立即 Fetch') return fetchNow()
    if (choice === '打开设置') {
      await v.commands.executeCommand('workbench.action.openSettings', 'jetgit.autoFetch')
      return
    }
    if (choice.startsWith('设置')) {
      const value = await v.window.showInputBox({
        title: '自动获取间隔（分钟）',
        value: String(minutes()),
        validateInput: (s) =>
          Number(s) >= 1 && Number(s) <= 35791 ? undefined : '请输入 1 到 35791 之间的数字',
      })
      if (value) await config().update('intervalMinutes', Number(value), v.ConfigurationTarget.Workspace)
    } else await config().update('enabled', !automatic(), v.ConfigurationTarget.Workspace)
  }
  async function diff(w: Workspace, c: Commit, i: number) {
    const f = details?.id === c.id && details.files[i]
    if (!f) return
    const signal = read.signal
    const pair = await Promise.all([
      f.status === 'A' || !c.parents.length ? '' : w.repo.content(c.parents[0], f.old, signal),
      f.status === 'D' ? '' : w.repo.content(c.id, f.path, signal),
    ])
    if (signal.aborted) return
    const uris = pair.map((text, j) => {
      const uri = v.Uri.from({
        scheme: 'jetgit',
        path: '/' + (j ? f.path : f.old),
        query: randomBytes(12).toString('hex'),
      })
      content.set(uri.toString(), text)
      return uri
    })
    try {
      await v.commands.executeCommand('vscode.diff', ...uris, f.path + ' · ' + c.id.slice(0, 8))
    } catch (error) {
      for (const uri of uris) content.delete(uri.toString())
      throw error
    }
  }
  async function receive(m: any) {
    if (!m || typeof m.type !== 'string') return
    if (m.type === 'ready') return refresh()
    const s = state,
      w = selected
    if (!s || !w || typeof m.token !== 'string' || m.token !== s.token) return
    const c = s.commits.find((x) => x.id === m.id)
    const ref = s.refs.find((x) => x.full === m.ref)
    switch (m.type) {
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
      case 'branch':
        if (ref && branchOps.includes(m.op)) return w.action(s, m.op, ref)
        return
      case 'commit':
        if (c && commitOps.includes(m.op)) return w.action(s, m.op, c.id)
        return
      case 'diff':
        if (c && Number.isInteger(m.index)) return diff(w, c, m.index)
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
        const listener = panel.webview.onDidReceiveMessage((m) => void receive(m).catch(showError))
        const visible = panel.onDidChangeVisibility(() => {
          if (panel.visible) void refresh()
        })
        panel.onDidDispose(() => {
          listener.dispose()
          visible.dispose()
          if (view === panel) {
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
    branch: async () => selected?.quick(),
    conflicts: async () => selected?.list(),
  }
  for (const [id, fn] of Object.entries(commands))
    subs.push(v.commands.registerCommand('jetgit.' + id, guard(fn)))
  function add(r: GitRepository) {
    if (r.rootUri.scheme !== 'file' || work.has(r)) return
    const w = new Workspace(
      r,
      () => {
        if (selected === w) void refresh()
      },
      context.extensionUri,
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
