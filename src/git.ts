import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { blocks, edits, lines, Commit, Details, FileChange, Overview, Ref, Operation } from './model'

export function hash(s: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s)) throw Error('无效修订号')
  return s
}
export function safePath(root: string, p: string) {
  if (
    !p ||
    p.includes('\0') ||
    p.includes('\\') ||
    path.isAbsolute(p) ||
    p.split('/').some((n) => !n || n === '.' || n === '..' || /^(?:\.git|git~1)[\s.]*(?::|$)/i.test(n)) ||
    (process.platform === 'win32' && p.includes(':')) ||
    /^[a-z]:/i.test(p)
  )
    throw Error('文件路径无效')
  const file = path.resolve(root, p)
  if (path.relative(root, file).split(path.sep)[0] === '..') throw Error('路径越界')
  return file
}
export function gitDiagnostic(message: string) {
  // Redact before truncation, including diagnostics that omit the URL scheme.
  return message
    .replace(/\b((?:proxy-)?authorization|cookie|set-cookie)\s*:[^\r\n]*/gi, '$1: ***')
    .replace(/\b[a-z][a-z0-9+.-]{0,63}:\/\/[^\s<>]+/gi, '[远端地址]')
    .replace(/(^|[\s"'(<])[^/\s"'<>]*@/g, '$1***@')
    .replace(/([?&;])[^\s'"<>]*/g, '$1***')
    .replace(/\b([\w.-]{0,64}(?:token|password|passwd|secret|key))\s*=\s*[^\s&]+/gi, '$1=***')
    .slice(0, 900)
}
export async function hasDirtyFile(target: string, dirtyPaths: string[]) {
  if (!dirtyPaths.length) return false
  const key = (file: string) =>
    process.platform === 'win32' || process.platform === 'darwin' ? file.toLowerCase() : file
  const canonical = key(await fs.realpath(target))
  for (const file of dirtyPaths) {
    if (key(file) === key(target) || key(file) === canonical) return true
    try {
      if (key(await fs.realpath(file)) === canonical) return true
    } catch (error) {
      // An unrelated document may have been deleted externally.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return false
}
function decode(b: Buffer) {
  if (b.includes(0)) throw Error('二进制文件请在源代码管理中处理')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b)
}
function splitZ(s: string) {
  return s.split('\0').slice(0, -1)
}
function changedFiles(changes: string) {
  const rows = splitZ(changes),
    files: FileChange[] = []
  for (let i = 0; i < rows.length;) {
    const status = rows[i++][0],
      old = rows[i++]
    files.push({ status, old, path: status === 'R' || status === 'C' ? rows[i++] : old })
  }
  return files
}
export class StaleOperation extends Error {
  constructor() {
    super('Git 操作或仓库状态已变化，请重新打开冲突列表并重新确认')
  }
}
type PickPlan = { head: string; commit: string; empty: boolean }
export class Repo {
  private busy = false
  private readonly lifetime = new AbortController()
  readonly executable: string
  constructor(
    readonly root: string,
    gitPath?: string,
  ) {
    this.executable =
      typeof gitPath === 'string' && path.isAbsolute(gitPath) && !gitPath.includes('\0') ? gitPath : 'git'
  }
  dispose() {
    this.lifetime.abort()
  }
  async exclusive<T>(action: () => Promise<T>) {
    if (this.busy) throw Error('仓库操作进行中，请稍后再试')
    this.busy = true
    try {
      return await action()
    } finally {
      this.busy = false
    }
  }
  async raw(
    args: string[],
    signal?: AbortSignal,
    allowed: number[] = [],
    maxBuffer = 16 * 1024 * 1024,
  ): Promise<Buffer> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_EDITOR: 'true',
      GIT_OPTIONAL_LOCKS: '0',
      GCM_INTERACTIVE: 'never',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      SSH_ASKPASS_REQUIRE: 'never',
    }
    // A shell that launched Code can point Git at another checkout or index.
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_COMMON_DIR',
      'GIT_INDEX_FILE',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_NAMESPACE',
      'GIT_PREFIX',
    ])
      delete env[key]
    for (const key of Object.keys(env)) {
      if (/^GIT_(?:TRACE.*|CURL_VERBOSE)$/i.test(key)) delete env[key]
    }
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      this.lifetime.signal.throwIfAborted()
      const child = execFile(
        this.executable,
        ['--no-pager', '--literal-pathspecs', ...args],
        {
          cwd: this.root,
          env,
          signal: signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
          encoding: 'buffer',
          maxBuffer,
          timeout: 30000,
          windowsHide: true,
        },
        (err, out, stderr) => {
          if (!err || (typeof err.code === 'number' && allowed.includes(err.code))) resolve(out)
          else if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && maxBuffer === 2_000_000)
            reject(Error('文件过大，单侧 Diff 上限为 2 MB'))
          else reject(Error(gitDiagnostic(stderr.toString() || err.message)))
        },
      )
      child.stdin?.end()
    })
  }
  async git(args: string[], signal?: AbortSignal, allowed?: number[]) {
    return (await this.raw(args, signal, allowed)).toString()
  }
  async stages(signal?: AbortSignal) {
    const data = new Map<string, Map<number, { mode: string; id: string }>>()
    const bytes = await this.raw(['ls-files', '-u', '-z', '--'], signal)
    for (const row of splitZ(new TextDecoder('utf8', { fatal: true }).decode(bytes))) {
      const pos = row.indexOf('\t'),
        name = row.slice(pos + 1)
      const [mode, id, n] = row.slice(0, pos).split(' ')
      if (!data.has(name)) data.set(name, new Map())
      data.get(name)!.set(Number(n), { mode, id: hash(id) })
    }
    return data
  }
  async dir(signal?: AbortSignal) {
    return (await this.git(['rev-parse', '--absolute-git-dir'], signal)).trimEnd()
  }
  async state(signal?: AbortSignal) {
    const [dir, stages] = await Promise.all([this.dir(signal), this.stages(signal)])
    const names = await fs.readdir(dir)
    const op =
      names.includes('rebase-merge') || names.includes('rebase-apply')
        ? 'rebase'
        : names.includes('MERGE_HEAD')
          ? 'merge'
          : names.includes('CHERRY_PICK_HEAD')
            ? 'cherry-pick'
            : names.includes('REVERT_HEAD')
              ? 'revert'
              : ''
    return {
      op,
      conflicts: [...stages.keys()],
      locked: names.includes('index.lock') || names.includes('sequencer'),
    }
  }
  async overview(signal?: AbortSignal): Promise<Overview> {
    const [state, head, branch, list, reflog, remoteList] = await Promise.all([
      this.state(signal),
      this.git(['rev-parse', '-q', '--verify', 'HEAD'], signal, [1]),
      this.git(['symbolic-ref', '-q', '--short', 'HEAD'], signal, [1]),
      this.git(
        [
          'for-each-ref',
          '--sort=refname',
          '--format=%(refname)%00%(objectname)%00%(symref)',
          'refs/heads',
          'refs/remotes',
        ],
        signal,
      ),
      this.git(['reflog', '-60', '--format=%gs', 'HEAD', '--'], signal, [128]),
      this.git(['remote'], signal),
    ])
    // A remote name may itself contain slashes. Resolve the longest configured prefix once.
    const remotes = remoteList
      .split('\n')
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    const refs = list
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        const [full, oid, symbolic] = line.split('\0')
        if (symbolic) return []
        const name = full.replace(/^refs\/(heads|remotes)\//, '')
        const remote = full.startsWith('refs/remotes/')
        const remoteName = remote ? remotes.find((r) => name.startsWith(r + '/')) : undefined
        return [{ full, oid: hash(oid), name, remote, remoteName }]
      })
    const recent = [
      ...new Set(
        reflog.split('\n').flatMap(
          (s) =>
            s
              .match(/^checkout: moving from (.+) to (.+)$/)
              ?.slice(1)
              .reverse() ?? [],
        ),
      ),
    ].slice(0, 6)
    return {
      ...state,
      head: head.trim(),
      current: branch.trim() || 'HEAD',
      refs,
      recent,
      remotes: remoteList.split('\n').filter(Boolean),
    }
  }
  async log(s: Overview, branch: string, count: number, signal?: AbortSignal): Promise<Commit[]> {
    const target = s.refs.find((r) => r.full === branch)
    const revs = target
      ? [hash(target.oid)]
      : branch === 'HEAD'
        ? s.head
          ? [hash(s.head)]
          : []
        : ['--branches', '--remotes', ...(s.head ? ['HEAD'] : [])]
    if (!revs.length) return []
    return this.history(revs, count, signal)
  }
  async uniqueCommits(
    include: string,
    exclude: string,
    count: number,
    signal?: AbortSignal,
    file = '',
    skip = 0,
  ) {
    if (file) safePath(this.root, file)
    return this.history([hash(exclude) + '..' + hash(include)], count, signal, file, skip)
  }
  async history(revs: string[], count: number, signal?: AbortSignal, file = '', skip = 0) {
    const fields = splitZ(
      await this.git(
        [
          'log',
          '--topo-order',
          '--no-show-signature',
          '-z',
          '-n',
          String(count),
          '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s',
          '--skip=' + skip,
          ...revs,
          '--',
          ...(file ? [file] : []),
        ],
        signal,
      ),
    )
    const commits: Commit[] = []
    for (let i = 0; i < fields.length; i += 6) {
      const [id, parents, author, email, date, title] = fields.slice(i, i + 6)
      commits.push({
        id: hash(id),
        parents: parents ? parents.split(' ').map(hash) : [],
        author,
        email,
        date,
        title,
      })
    }
    return commits
  }
  async details(c: Commit, signal?: AbortSignal): Promise<Details> {
    const id = hash(c.id)
    const [body, refs, changes] = await Promise.all([
      this.git(['show', '-s', '--no-show-signature', '--format=%B', id, '--'], signal),
      this.git(
        ['for-each-ref', '--contains=' + id, '--format=%(refname:short)', 'refs/heads', 'refs/remotes'],
        signal,
      ),
      this.commitFiles(id, c.parents[0], signal),
    ])
    return { id, body, files: changes, branches: refs.trim().split('\n').filter(Boolean) }
  }
  async commitFiles(id: string, parent?: string, signal?: AbortSignal) {
    return changedFiles(
      await this.git(
        [
          'diff-tree',
          '--root',
          '--no-commit-id',
          '-r',
          '-M',
          '--name-status',
          '-z',
          ...(parent ? [hash(parent)] : []),
          hash(id),
          '--',
        ],
        signal,
      ),
    )
  }
  async content(id: string, name: string, signal?: AbortSignal) {
    safePath(this.root, name)
    return decode(await this.raw(['cat-file', 'blob', hash(id) + ':' + name], signal, [], 2_000_000))
  }
  async differences(left: string, right?: string, signal?: AbortSignal) {
    const changes = await this.git(
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--name-status',
        '-z',
        '-M',
        hash(left),
        ...(right ? [hash(right)] : []),
        '--',
      ],
      signal,
    )
    return changedFiles(changes)
  }
  async workingContent(name: string) {
    const { bytes } = await snapshot(this.root, name)
    if (bytes.length > 2_000_000) throw Error('文件过大，单侧 Diff 上限为 2 MB')
    return decode(bytes)
  }
  async tree(id: string, signal?: AbortSignal) {
    return splitZ(await this.git(['ls-tree', '-r', '--name-only', '-z', hash(id), '--'], signal))
  }
  async patch(id: string, parent?: string) {
    return this.raw([
      'diff-tree',
      '--no-commit-id',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--binary',
      '--root',
      '-r',
      '-p',
      ...(parent ? [hash(parent)] : []),
      hash(id),
      '--',
    ])
  }
  async upstream(current: string) {
    const value = (
      await this.git([
        'for-each-ref',
        '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)',
        'refs/heads/' + current,
      ])
    )
      .split('\n')
      .find((row) => row.startsWith('refs/heads/' + current + '\0'))
    const [, remote, branch] = value?.split('\0') ?? []
    if (
      !remote ||
      remote.startsWith('-') ||
      remote === '.' ||
      !branch?.startsWith('refs/heads/') ||
      !(await this.git(['remote'])).split('\n').includes(remote)
    )
      throw Error('请先为当前分支配置远程上游')
    return remote + '\0' + branch
  }
  async indexTree() {
    const tree = hash((await this.git(['write-tree'])).trim())
    if (tree === (await this.git(['rev-parse', 'HEAD^{tree}'])).trim()) throw Error('请先暂存要合入的改动')
    return tree
  }
  async requireClean() {
    if (await this.git(['status', '--porcelain', '-uno'])) throw Error('请先提交或储藏工作树和暂存区的改动')
  }
  private async checkAncestor(s: Overview, id: string) {
    if (s.current === 'HEAD' || !s.head || s.op || s.conflicts.length) throw Error('请切换到正常的本地分支')
    if ((await this.git(['merge-base', hash(id), hash(s.head)], undefined, [1])).trim() !== id)
      throw Error('所选提交不属于当前分支')
  }
  async checkHistory(s: Overview, id: string) {
    await this.checkAncestor(s, id)
    const range = id + '..' + s.head
    if (
      (await this.git(['rev-list', '--merges', '-1', range, '--'])).trim() ||
      (await this.git(['show', '-s', '--format=%P', id, '--'])).trim().includes(' ')
    )
      throw Error('所选范围包含合并提交，请手动处理')
  }
  async fetch(auto: boolean) {
    return this.exclusive(async () => {
      const s = await this.state()
      if (s.op || s.locked || s.conflicts.length) {
        if (auto) return false
        throw Error('请先完成当前 Git 操作')
      }
      if (!(await this.git(['remote'])).trim()) {
        if (auto) return false
        throw Error('当前仓库没有配置远端')
      }
      await this.git(['fetch', '--prune', '--'])
      return true
    })
  }
  // Git takes -c's argument and reset's revision before the path separator.
  // Only validated names and full object IDs from the current snapshot reach those slots.
  async name(value: string, signal?: AbortSignal) {
    if (!value || value.startsWith('-') || value.startsWith('@{') || value === 'HEAD' || value.includes('\0'))
      throw Error('分支名无效')
    const checked = await this.git(['check-ref-format', '--branch', value], signal)
    if (checked.trimEnd() !== value) throw Error('分支名无效')
    return value
  }
  private async checkout(ref: Ref) {
    if (!ref.remote) return this.git(['switch', '--no-guess', '--', ref.name])
    if (!ref.remoteName) throw Error('远端不存在')
    return this.git([
      'switch',
      '--track',
      '-c',
      await this.name(ref.name.slice(ref.remoteName.length + 1)),
      '--',
      ref.full,
    ])
  }
  async tagName(value: string) {
    if (!value || value.startsWith('-') || value.includes('\0')) throw Error('标记名无效')
    await this.git(['check-ref-format', 'refs/tags/' + value])
  }
  async change(s: Overview, op: Operation, target: Ref | string, value = '', valid = () => true) {
    return this.exclusive(async () => {
      const now = await this.overview()
      if (
        !valid() ||
        now.op ||
        now.locked ||
        now.conflicts.length ||
        now.head !== s.head ||
        now.current !== s.current
      )
        throw Error('仓库状态已变化或有未完成操作，请刷新')
      const ref =
        typeof target === 'string'
          ? undefined
          : now.refs.find(
              (r) => r.full === target.full && r.oid === target.oid && r.remoteName === target.remoteName,
            )
      if (typeof target !== 'string' && !ref) throw Error('分支已更新，请刷新')
      const id = hash(typeof target === 'string' ? target : target.oid)
      if (ref) await this.name(ref.name)
      switch (op) {
        case 'tag':
          await this.tagName(value)
          return this.git(['tag', '--', value, id])
        case 'detach':
          return this.git(['switch', '--detach', '--', id])
        case 'deleteBranch':
          if (!ref || ref.remote || ref.name === now.current) throw Error('只能删除非当前本地分支')
          if ((await this.git(['merge-base', id, hash(now.head)], undefined, [1])).trim() !== id)
            throw Error('分支尚未合入当前分支')
          return this.git(['branch', '-d', '--', ref.name])
        case 'worktree':
          if (!path.isAbsolute(value)) throw Error('请选择工作树目录')
          return this.git(['worktree', 'add', '--detach', '--', value, id])
        case 'pullRebase':
        case 'pullMerge': {
          if (!ref?.remote) throw Error('请选择远程分支')
          const remote = ref.remoteName
          if (!remote || remote.startsWith('-') || remote === '.') throw Error('远端不存在')
          return this.git([
            'pull',
            op === 'pullRebase' ? '--rebase' : '--no-rebase',
            '--no-edit',
            '--',
            remote,
            'refs/heads/' + ref.name.slice(remote.length + 1),
          ])
        }
        case 'push': {
          await this.checkAncestor(now, id)
          const destination = await this.upstream(now.current)
          if (destination !== value) throw Error('上游已变化，请重新选择')
          const [remote, branch] = destination.split('\0')
          return this.git([
            'push',
            '--no-force',
            '--recurse-submodules=no',
            '--no-follow-tags',
            '--',
            remote,
            id + ':' + branch,
          ])
        }
        case 'undo':
        case 'reword':
        case 'drop':
        case 'fixup':
        case 'squash': {
          await this.checkHistory(now, id)
          if (op === 'fixup' || op === 'squash') {
            if (!value || value !== (await this.indexTree())) throw Error('暂存内容已变化，请重新确认')
            return this.git(['commit', '--no-edit', '--' + op + '=' + id])
          }
          await this.requireClean()
          if (op === 'reword') {
            if (now.head !== id || !value.trim()) throw Error('只能直接编辑最新提交，消息不能为空')
            return this.git(['commit', '--amend', '--only', '-m', value])
          }
          const parent = hash((await this.git(['rev-parse', '--verify', id + '^'])).trim())
          if (op === 'undo') {
            if (now.head !== id) throw Error('只能撤消最新提交')
            return this.git(['reset', '--soft', parent, '--'])
          }
          return this.git(['-c', 'rebase.updateRefs=false', 'rebase', '--onto', parent, id])
        }
        case 'switchRebase':
          if (!ref || !s.head || (!ref.remote && ref.name === s.current)) throw Error('请选择其他分支')
          await this.requireClean()
          await this.checkout(ref)
          if ((await this.overview()).head !== id) throw Error('签出后分支已变化，已停止变基')
          return this.git(['rebase', '--', hash(s.head)])
        case 'switch':
          if (!ref) throw Error('请选择分支')
          return this.checkout(ref)
        case 'create':
          return this.git(['switch', '-c', await this.name(value), '--', id])
        case 'merge':
          return this.git(['merge', '--no-edit', '--', ref?.full ?? id])
        case 'rebase':
          return this.git(['rebase', '--', ref?.full ?? id])
        case 'pick':
          return this.git(['cherry-pick', '--', id])
        case 'revert':
          return this.git(['revert', '--no-edit', '--', id])
        case 'reset':
          if (!['soft', 'mixed', 'hard'].includes(value)) throw Error('重置方式错误')
          return this.git(['reset', '--' + value, id, '--'])
        default:
          throw Error('未知操作')
      }
    })
  }
  async cherryPickPlan(): Promise<PickPlan> {
    const [head, commit] = (await this.git(['rev-parse', 'HEAD', 'CHERRY_PICK_HEAD', '--'])).split('\n')
    // Compare only the index to HEAD. Git's empty-pick diagnostic is localized.
    const staged = await this.git([
      'diff',
      '--cached',
      '--name-only',
      '-z',
      '--no-ext-diff',
      '--ignore-submodules=none',
      hash(head),
      '--',
    ])
    return { head, commit: hash(commit), empty: staged.length === 0 }
  }
  // HEAD alone cannot distinguish consecutive merges into the same branch.
  // Include the marker's identity even when the same operation is restarted.
  async finishSnapshot() {
    const [state, dir, head, current] = await Promise.all([
      this.state(),
      this.dir(),
      this.git(['rev-parse', '-q', '--verify', 'HEAD'], undefined, [1]),
      this.git(['symbolic-ref', '-q', 'HEAD'], undefined, [1]),
    ])
    const markers =
      state.op === 'rebase'
        ? [
            'REBASE_HEAD',
            'rebase-merge',
            'rebase-merge/msgnum',
            'rebase-merge/stopped-sha',
            'rebase-apply',
            'rebase-apply/next',
            'rebase-apply/original-commit',
          ]
        : state.op === 'merge'
          ? ['MERGE_HEAD']
          : state.op === 'cherry-pick'
            ? ['CHERRY_PICK_HEAD', 'sequencer/todo']
            : state.op === 'revert'
              ? ['REVERT_HEAD', 'sequencer/todo']
              : []
    const identity = await Promise.all(
      markers.map(async (name) => {
        const file = path.join(dir, name)
        try {
          const stat = await fs.lstat(file, { bigint: true })
          if (!stat.isFile() && !stat.isDirectory()) throw new StaleOperation()
          const value = stat.isFile() && name !== 'sequencer/todo' ? await fs.readFile(file, 'utf8') : ''
          return [name, String(stat.ino), String(stat.ctimeNs), value]
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
          return null
        }
      }),
    )
    if (state.op && (!identity.some(Boolean) || (await fs.readdir(dir)).includes('index.lock')))
      throw new StaleOperation()
    return { ...state, key: JSON.stringify([head, current, state, identity]) }
  }

  async finish(
    op: string,
    abort: boolean,
    expected?: PickPlan,
    guard?: { key: string; valid: () => boolean },
  ) {
    return this.exclusive(async () => {
      const now = await this.state()
      if (guard && (!guard.valid() || op !== now.op || (!abort && now.conflicts.length)))
        throw new StaleOperation()
      if (!op || op !== now.op || (!abort && now.conflicts.length)) throw Error('操作状态已变化或仍有冲突')
      let flag = abort ? '--abort' : '--continue'
      if (!abort && op === 'cherry-pick') {
        const plan = await this.cherryPickPlan()
        if (
          expected &&
          (expected.head !== plan.head || expected.commit !== plan.commit || expected.empty !== plan.empty)
        )
          throw Error('优选目标或暂存状态已变化，请重新打开冲突列表')
        if (plan.empty) {
          if (
            await this.git(['diff', '--name-only', '-z', '--no-ext-diff', '--ignore-submodules=none', '--'])
          )
            throw Error('有未暂存的改动，请先检查工作区再跳过空提交')
          flag = '--skip'
        }
      }
      if (guard && ((await this.finishSnapshot()).key !== guard.key || !guard.valid()))
        throw new StaleOperation()
      await this.git([now.op, flag])
    })
  }
}

async function snapshot(root: string, name: string) {
  const file = safePath(root, name)
  if ((await fs.realpath(path.dirname(file))) !== path.join(await fs.realpath(root), path.dirname(name)))
    throw Error('拒绝通过符号链接写入')
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 4_000_000n)
    throw Error('仅支持普通文本文件（最大 4 MB）')
  const bytes = await fs.readFile(file)
  return {
    file,
    bytes,
    stamp: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/'),
    mode: Number(stat.mode) & 0o777,
  }
}
export async function conflict(repo: Repo, name: string, signal?: AbortSignal) {
  const original = await snapshot(repo.root, name)
  const stages = (await repo.stages(signal)).get(name)
  if (!stages || [...stages.values()].some((s) => !['100644', '100755'].includes(s.mode)))
    throw Error('不支持的文件类型或冲突已解决')
  const get = async (n: number) => {
    const stage = stages.get(n)
    if (!stage) return ''
    const b = await repo.raw(['cat-file', 'blob', stage.id], signal)
    if (b.length > 2_000_000) throw Error('文件过大，请使用原生编辑器')
    const text = decode(b)
    if (/\r(?!\n)/.test(text)) throw Error('冲突文件含孤立 CR，请使用 VS Code 原生编辑器处理')
    return text
  }
  const [base, left, right] = await Promise.all([get(1), get(2), get(3)])
  const diff = async (n: number, text: string) => {
    if (!stages.has(1))
      return text === base ? [] : [{ from: 0, to: lines(base).length, start: 0, end: lines(text).length }]
    const patch = await repo.git(
      [
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--text',
        '-U0',
        stages.get(1)!.id,
        stages.get(n)!.id,
        '--',
      ],
      signal,
    )
    const result = edits(patch)
    if (text !== base && !result.length) throw Error('无法确定变更范围')
    return result
  }
  // A missing stage is a whole-file decision, even when the surviving blob
  // is empty. It cannot be inferred from the result's text length.
  const whole = (text: string) => ({ from: 0, to: lines(base).length, start: 0, end: lines(text).length })
  const deletion = !stages.has(2) || !stages.has(3)
  const [a, b] = deletion ? [[], []] : await Promise.all([diff(2, left), diff(3, right)])
  const chunks = deletion
    ? [{ from: 0, to: lines(base).length, left: whole(left), right: whole(right), kind: 'both' as const }]
    : blocks(a, b, left, right)
  if (chunks.length > 3000) throw Error('变更块过多，请使用原生编辑器')
  decode(original.bytes)
  // The conflict file can contain three different EOL styles. Let Git
  // materialize the selected blob using the path's checkout rules instead.
  const checkout = async (stage: number) => {
    const entry = stages.get(stage)
    if (!entry) throw Error('所选版本不存在，请重新打开冲突列表')
    return decode(await repo.raw(['cat-file', '--filters', '--path=' + name, entry.id], signal))
  }
  const worktreeText = async (text: string, custom: boolean) => {
    if (!custom) {
      if (stages.has(2) && text === left) return checkout(2)
      if (stages.has(3) && text === right) return checkout(3)
      return text
    }
    if (!text.includes('\n')) return text

    // For an edited result use the local checkout, or the incoming file
    // for a delete/modify conflict. Never sample the conflict markers.
    const local = await checkout(stages.has(2) ? 2 : 3)
    let eol = local.match(/\r?\n/)?.[0]
    if (!eol) {
      const attr = await repo.git(['check-attr', '-z', 'eol', 'text', '--', name], signal)
      const [, , rule, , , type] = attr.split('\0')
      if (type !== 'unset' && rule !== 'lf') {
        const auto = (await repo.git(['config', '--get', 'core.autocrlf'], signal, [1])).trim()
        if (rule === 'crlf' || auto === 'true') eol = '\r\n'
      }
    }
    return eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text
  }
  const fingerprint = JSON.stringify([...stages])
  return {
    base,
    left,
    right,
    blocks: chunks,
    hasLeft: stages.has(2),
    hasRight: stages.has(3),
    selectedText(side: 'left' | 'right') {
      if (side === 'left') return stages.has(2) ? left : null
      return stages.has(3) ? right : null
    },
    async apply(text: string | null, dirty: () => boolean | Promise<boolean>, custom = false) {
      return repo.exclusive(async () => {
        if (text === null && stages.has(2) && stages.has(3)) throw Error('禁止删除双方均存在的文件')
        const temp = path.join(path.dirname(original.file), '.jetgit-' + randomUUID())
        const check = async () => {
          const current = await snapshot(repo.root, name)
          if ((await dirty()) || original.stamp !== current.stamp || !original.bytes.equals(current.bytes))
            throw Error('文件已在外部修改或有未保存编辑，请重新打开')
        }
        await check()
        try {
          if (text !== null) {
            if (text.includes('\0') || text.length > 8_000_000) throw Error('合并结果无效')
            const content = await worktreeText(text, custom)
            await fs.writeFile(temp, content, { flag: 'wx', mode: original.mode })
          }
          if (fingerprint !== JSON.stringify([...((await repo.stages(signal)).get(name) ?? [])]))
            throw Error('暂存区已更新，请重新打开')
          await check()
          signal?.throwIfAborted()
          if (text === null) await fs.unlink(original.file)
          else await fs.rename(temp, original.file)
          try {
            await repo.git(['add', '--', name], signal)
          } catch (e) {
            throw Error('工作区已更新，暂存失败。请检查文件后从源代码管理暂存。' + String(e))
          }
        } finally {
          await fs.unlink(temp).catch(() => {})
        }
      })
    },
  }
}
