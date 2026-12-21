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
type PickPlan = { head: string; commit: string; empty: boolean }
export class Repo {
  private busy = false
  private readonly lifetime = new AbortController()
  private readonly executable: string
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
    const [state, head, branch, list, reflog] = await Promise.all([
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
    ])
    const refs = list
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        const [full, oid, symbolic] = line.split('\0')
        return symbolic
          ? []
          : [
              {
                full,
                oid: hash(oid),
                name: full.replace(/^refs\/(heads|remotes)\//, ''),
                remote: full.startsWith('refs/remotes/'),
              },
            ]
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
    return { ...state, head: head.trim(), current: branch.trim() || 'HEAD', refs, recent }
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
          ...revs,
          '--',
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
      this.git(
        [
          'diff-tree',
          '--root',
          '--no-commit-id',
          '-r',
          '-M',
          '--name-status',
          '-z',
          ...(c.parents.length ? [hash(c.parents[0])] : []),
          id,
          '--',
        ],
        signal,
      ),
    ])
    const rows = splitZ(changes),
      files: FileChange[] = []
    for (let i = 0; i < rows.length;) {
      const status = rows[i++][0],
        old = rows[i++]
      files.push({ status, old, path: status === 'R' ? rows[i++] : old })
    }
    return { id, body, files, branches: refs.trim().split('\n').filter(Boolean) }
  }
  async content(id: string, name: string, signal?: AbortSignal) {
    safePath(this.root, name)
    return decode(await this.raw(['cat-file', 'blob', hash(id) + ':' + name], signal, [], 2_000_000))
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
  async name(value: string) {
    if (!value || value.startsWith('-') || value.startsWith('@{') || value === 'HEAD' || value.includes('\0'))
      throw Error('分支名无效')
    const checked = await this.git(['check-ref-format', '--branch', value])
    if (checked.trimEnd() !== value) throw Error('分支名无效')
    return value
  }
  async change(s: Overview, op: Operation, target: Ref | string, value = '') {
    return this.exclusive(async () => {
      const now = await this.overview()
      if (now.op || now.conflicts.length || now.head !== s.head || now.current !== s.current)
        throw Error('仓库状态已变化或有未完成操作，请刷新')
      const ref =
        typeof target === 'string'
          ? undefined
          : now.refs.find((r) => r.full === target.full && r.oid === target.oid)
      if (typeof target !== 'string' && !ref) throw Error('分支已更新，请刷新')
      const id = hash(typeof target === 'string' ? target : target.oid)
      if (ref) await this.name(ref.name)
      switch (op) {
        case 'switch':
          if (!ref) throw Error('请选择分支')
          if (!ref.remote) return this.git(['switch', '--no-guess', '--', ref.name])
          return this.git([
            'switch',
            '--track',
            '-c',
            await this.name(ref.name.slice(ref.name.indexOf('/') + 1)),
            '--',
            ref.full,
          ])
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
  async finish(op: string, abort: boolean, expected?: PickPlan) {
    return this.exclusive(async () => {
      const now = await this.state()
      if (!op || op !== now.op || (!abort && now.conflicts.length)) throw Error('操作状态已变化或仍有冲突')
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
          await this.git(['cherry-pick', '--skip'])
          return
        }
      }
      await this.git([now.op, abort ? '--abort' : '--continue'])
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
