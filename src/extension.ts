import * as v from 'vscode'
import { ComparisonSide } from './comparison'
import { basename } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Repo, conflict, hasDirtyFile } from './git'
import {
  branchOps,
  commitOps,
  caption,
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
    let explanation = caption(op, id, s.current)
    if (op === 'tag') {
      value = (await v.window.showInputBox({ title: '新建轻量标记 · ' + id, prompt: '标记名' })) ?? ''
      if (!value) return
      explanation += ' ' + value
    } else if (op === 'worktree') {
      const dir = await v.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: '选择空目录',
      })
      if (!dir?.length || dir[0].scheme !== 'file') return
      value = dir[0].fsPath
      explanation += ' ' + value + '（分离 HEAD）'
    } else if (op === 'push') {
      value = await this.repo.upstream(s.current)
      explanation = '推送截至 ' + id + ' 的提交到 ' + value.replace('\0refs/heads/', '/') + '（不强推）'
    } else if (op === 'reword') {
      const old = await this.repo.git(['show', '-s', '--format=%B', id, '--'])
      const [title, ...body] = old.trimEnd().split('\n')
      const subject = await v.window.showInputBox({ title: '编辑提交标题（保留正文）', value: title })
      if (!subject?.trim() || subject === title) return
      value = [subject, ...body].join('\n')
      explanation = '改写最新提交标题为 ' + subject
    } else if (op === 'fixup' || op === 'squash') {
      value = await this.repo.indexTree()
      explanation = '将全部暂存改动创建为 ' + op + '! 提交。之后可用交互式变基自动整理。'
    } else if (op === 'drop') {
      explanation = '删除所选提交及其改动，重写后续历史。请勿用于已共享的分支。'
    } else if (op === 'undo') {
      explanation = '撤消最新提交，保留其改动在暂存区'
    } else if (op === 'detach') {
      explanation = '签出修订（分离 HEAD）'
    } else if (op === 'create') {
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
    }
    if (
      op !== 'create' &&
      op !== 'reset' &&
      !(await confirm(this.repo.root + ' · ' + s.current + ' · ' + id + ' · ' + explanation, '执行'))
    )
      return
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
  let openBranches = false
  let focusId = ''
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
      void view.webview.postMessage({ type: 'log', data: state, openBranches, focusId })
      if (focusId && !state.commits.some((c) => c.id === focusId))
        void v.window.showInformationMessage('目标提交不在已加载的历史中，请加载更多记录')
      focusId = ''
    } catch (e) {
      if (n === seq && view?.visible) void view.webview.postMessage({ type: 'empty', message: String(e) })
    }
  }
  function select(w?: Workspace) {
    endComparison()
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
      void v.window.showInformationMessage(title + ' · 没有文件差异')
      return
    }
    const choice = await v.window.showQuickPick(
      files.map((file) => ({
        label: file.status + '  ' + file.path,
        description: file.old !== file.path ? file.old : '',
        file,
      })),
      { title, matchOnDescription: true, placeHolder: '选择文件查看只读差异' },
    )
    if (choice) await showDiff(w, choice.file, left, right, title)
  }
  async function commitAction(w: Workspace, s: LogData, c: Commit, op: Operation) {
    const id = c.id,
      short = id.slice(0, 9)
    switch (op) {
      case 'working':
        return compareFiles(w, id, undefined, short + ' → 工作树')
      case 'context': {
        const d = await w.repo.details(c)
        await v.env.clipboard.writeText(
          [id, d.body, ...d.files.map((f) => f.status + '  ' + f.path)].join('\n'),
        )
        void v.window.showInformationMessage('已复制修订号、提交消息和变更文件列表，可粘贴到智能体对话')
        return
      }
      case 'patch': {
        const patch = await w.repo.patch(id, c.parents[0])
        if (!patch.length) throw Error('该提交没有可导出的补丁')
        const file = await v.window.showSaveDialog({
          defaultUri: v.Uri.joinPath(w.source.rootUri, short + '.patch'),
          filters: { Patch: ['patch'] },
        })
        if (file?.scheme === 'file') await v.workspace.fs.writeFile(file, patch)
        return
      }
      case 'browse': {
        const files = await w.repo.tree(id)
        const path = await v.window.showQuickPick(files, { title: '修订版 ' + short + ' · 选择文件' })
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
          ids.length === 1 ? ids[0] : await v.window.showQuickPick(ids, { title: caption(op, id, s.current) })
        if (!next || w !== selected) return
        if (!s.commits.some((x) => x.id === next)) count += 250
        focusId = next
        return refresh()
      }
      case 'interactive':
      case 'reword':
        if (op === 'reword' && id === s.head) break
        if (
          !(await confirm(
            w.repo.root +
              ' · ' +
              s.current +
              ' · 从 ' +
              short +
              ' 开始重写历史。将在集成终端打开 Git 序列编辑器。' +
              (op === 'reword' ? '请把该提交的 pick 改为 reword 并保存。' : ''),
            '开始变基',
          ))
        )
          return
        await w.repo.exclusive(async () => {
          const now = await w.repo.overview()
          if (w !== selected || now.head !== s.head || now.current !== s.current || now.locked)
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
        })
        return
    }
    return w.action(s, op, id)
  }
  async function receive(m: any) {
    if (!m || typeof m.type !== 'string') return
    if (m.type === 'ready') {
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
        const listener = panel.webview.onDidReceiveMessage((m) => void receive(m).catch(showError))
        const visible = panel.onDidChangeVisibility(() => {
          if (panel.visible) void refresh()
        })
        panel.onDidDispose(() => {
          listener.dispose()
          visible.dispose()
          if (view === panel) {
            endComparison()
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
      endComparison()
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
