import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { githubDeletion, githubRepository } from './githubDeletion'
import {
  ConflictRow,
  deletionBlock,
  remoteBranch,
  blocks,
  edits,
  lines,
  Commit,
  Details,
  FileChange,
  Overview,
  Ref,
  Operation,
} from './model'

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
    (process.platform === 'win32' &&
      p.split('/').some((part) => /[:. ]$|:|^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) ||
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
  async function canonical(file: string): Promise<string> {
    try {
      return key(await fs.realpath(file))
    } catch (e) {
      const parent = path.dirname(file)
      if (!missing(e) || parent === file) throw e
      return path.join(await canonical(parent), key(path.basename(file)))
    }
  }
  const resolved = await canonical(target)
  for (const file of dirtyPaths)
    if (key(file) === key(target) || (await canonical(file)) === resolved) return true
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
function mapRef(pattern: string, target: string | undefined, name: string) {
  const [prefix, suffix] = pattern.split('*')
  if (suffix === undefined) return pattern === name ? (target ?? '') : undefined
  if (!name.startsWith(prefix) || !name.endsWith(suffix) || name.length < prefix.length + suffix.length)
    return undefined
  return target?.replace('*', () => name.slice(prefix.length, name.length - suffix.length)) ?? ''
}

async function worktreeDirs(common: string) {
  const linked = path.join(common, 'worktrees')
  const dirs = await fs.readdir(linked).catch((e) => {
    if (missing(e)) return []
    throw e
  })
  return [common, ...dirs.sort().map((name) => path.join(linked, name))]
}

// Detached worktrees may still reserve branches for rebase --update-refs or bisect.
async function checkBranchOperations(dirs: string[], ref: Ref) {
  for (const dir of dirs) {
    for (const marker of [
      'rebase-merge/head-name',
      'rebase-apply/head-name',
      'rebase-merge/update-refs',
      'BISECT_START',
    ]) {
      const text = await fs.readFile(path.join(dir, marker), 'utf8').catch((e) => {
        if (missing(e)) return ''
        throw e
      })
      if (text.split('\n').includes(ref.full) || (marker === 'BISECT_START' && text.trim() === ref.name))
        throw Error('分支正在工作树中变基或二分查找，请先完成操作')
    }
  }
}

// A ref lock alone doesn't stop another checkout from attaching its HEAD.
// Hold Git's index and HEAD locks through commit. update-ref verifies and
// locks the caller's HEAD itself. Never remove another operation's lock.
async function withCheckoutLocks<T>(dirs: string[], active: string, run: () => Promise<T>) {
  const owned: { file: string; handle: fs.FileHandle }[] = []
  try {
    for (const dir of dirs) {
      if (!(await fs.lstat(dir)).isDirectory()) throw Error('工作树目录已变化，请刷新')
      for (const name of dir === active ? ['index.lock'] : ['index.lock', 'HEAD.lock']) {
        const file = path.join(dir, name)
        const handle = await fs.open(file, 'wx').catch(() => {
          throw Error('工作树正在使用或无法加锁，已阻止删除')
        })
        owned.push({ file, handle })
      }
    }
    return await run()
  } finally {
    await Promise.all(
      owned.map(async ({ file, handle }) => {
        try {
          const mine = await handle.stat({ bigint: true })
          const current = await fs.lstat(file, { bigint: true }).catch(() => undefined)
          if (mine.dev === current?.dev && mine.ino === current.ino) await fs.unlink(file)
        } finally {
          await handle.close()
        }
      }),
    )
  }
}

type DeleteGuard =
  | { prepare: string; check: () => Promise<void> }
  | {
      directory: string
      physical: string
      expected: string
      remote: string
      url: string
      fetch: string
      pushes: string
    }

// Git's lease compares objects, not direct vs symbolic refs. Check the actual
// locked deletion in receive-pack, alongside the repository's own hooks.
// The shell programs are constants. No path, ref or configuration is shell code.
const verifyBare = `physical=$(stat -c '%d:%i' . 2>/dev/null || stat -f '%d:%i' .) || exit 1
  test "$physical" = "$JETGIT_PHYSICAL" && test . -ef "$JETGIT_DIRECTORY" || exit 1`
const transactionGuard = `guard() {
  test "$1" != prepared || {
    ${verifyBare}
    IFS= read -r line && test "$line" = "$JETGIT_EXPECTED" && ! IFS= read -r extra
  }
}; guard`
const guardedReceiver = `receive() {
  # Re-check the selection on entry, but never resolve the write through it.
  client() { git -C "$JETGIT_CLIENT" "$@"; }
  test "$(client remote get-url --all -- "$JETGIT_REMOTE")" = "$JETGIT_URL" &&
    test "$(client remote get-url --push --all -- "$JETGIT_REMOTE")" = "$JETGIT_URL" &&
    test "$(client config --get-all "remote.$JETGIT_REMOTE.fetch")" = "$JETGIT_FETCH" &&
    test "$(client config --get-all "remote.$JETGIT_REMOTE.push")" = "$JETGIT_PUSH" || exit 1
  test "$#" = 1 && test "$1" = "$JETGIT_DIRECTORY" && cd -P "$1" &&
    test "$PWD" = "$JETGIT_DIRECTORY" || exit 1
  # Inspect the pinned working directory before opening the repository.
  ${verifyBare}
  protected_git() {
    git --git-dir=. -c hook.jetgit-guard.event=reference-transaction \
      -c "hook.jetgit-guard.command=$JETGIT_GUARD" "$@"
  }
  test "$(protected_git rev-parse --is-bare-repository)" = true || exit 1
  protected_git config --get-all receive.procReceiveRefs >/dev/null
  test "$?" = 1 || exit 1
  protected_git hook list reference-transaction | grep -Fxq jetgit-guard || exit 1
  protected_git receive-pack .
}; receive`

type PickPlan = { head: string; commit: string; empty: boolean }
export class Repo {
  private busy = false
  private readonly lifetime = new AbortController()
  readonly executable: string
  constructor(
    readonly root: string,
    gitPath?: string,
    private readonly githubSession?: () => Promise<string>,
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
    indexFile?: string,
    guard?: DeleteGuard,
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
    // Git translates upstream:track. Keep only this machine-readable output in English.
    if (args[0] === 'for-each-ref' && args.some((arg) => arg.includes('%(upstream:track'))) {
      for (const key of Object.keys(env))
        if (/^(?:LC_ALL|LC_MESSAGES|LANGUAGE|LANG)$/i.test(key)) delete env[key]
      env.LC_ALL = env.LANGUAGE = 'C'
    }
    if (indexFile) env.GIT_INDEX_FILE = indexFile
    if (guard && 'directory' in guard) {
      env.GIT_ALLOW_PROTOCOL = 'file'
      env.JETGIT_CLIENT = this.root
      env.JETGIT_REMOTE = guard.remote
      env.JETGIT_URL = guard.url
      env.JETGIT_FETCH = splitZ(guard.fetch).join('\n')
      env.JETGIT_PUSH = splitZ(guard.pushes).join('\n')
      env.JETGIT_DIRECTORY = guard.directory
      env.JETGIT_PHYSICAL = guard.physical
      env.JETGIT_EXPECTED = guard.expected
      env.JETGIT_GUARD = transactionGuard
    }
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      this.lifetime.signal.throwIfAborted()
      let aborted: unknown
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
          if (aborted) return reject(aborted)
          if (!err && guard && 'prepare' in guard && !out.toString().endsWith('commit: ok\n'))
            return reject(Error('Git 未确认删除事务，请刷新后核对分支'))
          if (!err || (typeof err.code === 'number' && allowed.includes(err.code))) resolve(out)
          else if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && maxBuffer === 2_000_000)
            reject(Error('文件过大，单侧 Diff 上限为 2 MB'))
          else if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && maxBuffer === limit)
            reject(Error('文件过大，单侧接受上限为 32 MB'))
          else reject(Error(gitDiagnostic(stderr.toString() || err.message)))
        },
      )
      if (!guard || !('prepare' in guard)) {
        child.stdin?.end()
        return
      }
      // Inspect worktrees while Git holds the ref locks. EOF without commit aborts.
      const input = child.stdin!
      input.on('error', (e) => {
        aborted ??= e
      })
      let output = ''
      const ready = (chunk: Buffer) => {
        output += chunk.toString()
        if (!output.endsWith('prepare: ok\n')) return
        child.stdout?.off('data', ready)
        void guard.check().then(
          () => input.end('commit\n'),
          (error) => {
            aborted = error
            input.end('abort\n')
          },
        )
      }
      child.stdout?.on('data', ready)
      input.write(guard.prepare)
    })
  }
  async git(args: string[], signal?: AbortSignal, allowed?: number[], guard?: DeleteGuard) {
    return (await this.raw(args, signal, allowed, undefined, undefined, guard)).toString()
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
  async state(signal?: AbortSignal, ownIndexLock = false) {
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
      locked: (!ownIndexLock && names.includes('index.lock')) || names.includes('sequencer'),
    }
  }
  async overview(signal?: AbortSignal): Promise<Overview> {
    const [state, head, branch, list, reflog, remoteList] = await Promise.all([
      this.state(signal),
      this.git(['rev-parse', '-q', '--verify', 'HEAD'], signal, [1]),
      this.git(['symbolic-ref', '-q', 'HEAD'], signal, [1]),
      this.git(
        [
          'for-each-ref',
          '--sort=refname',
          '--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream:short)%00%(upstream:track,nobracket)',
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
        const [full, oid, symbolic, upstream, track] = line.split('\0')
        if (symbolic) return []
        const name = full.replace(/^refs\/(heads|remotes)\//, '')
        const remote = full.startsWith('refs/remotes/')
        const remoteName = remote ? remotes.find((r) => name.startsWith(r + '/')) : undefined
        const ref: Ref = { full, oid: hash(oid), name, remote, remoteName }
        if (!remote && upstream && /^(?:gone|ahead \d+(?:, behind \d+)?|behind \d+|)$/.test(track)) {
          ref.upstream = upstream
          const ahead = track.match(/\bahead (\d+)/)
          const behind = track.match(/\bbehind (\d+)/)
          if (ahead) ref.ahead = Number(ahead[1])
          if (behind) ref.behind = Number(behind[1])
          if (track === 'gone') ref.upstreamGone = true
        }
        return [ref]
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
      current: branch.trim().replace(/^refs\/heads\//, '') || 'HEAD',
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
  // Keep URLs and lease data in the extension. A preview represents exactly one destination.
  async destination(remote: string, signal?: AbortSignal) {
    const urls = (await this.git(['remote', 'get-url', '--push', '--all', '--', remote], signal)).replace(
      /\n$/,
      '',
    )
    if (!urls || urls.includes('\n')) throw Error('请选择仅配置一个推送地址的远端')
    return urls
  }
  async deletionDestination(ref: Ref) {
    return (await this.deletionPlan(ref)).key
  }
  async deletionPreview(ref: Ref) {
    const plan = await this.deletionPlan(ref)
    return { key: plan.key, label: plan.hosted?.label }
  }
  private async deletionSelection(ref: Ref) {
    const remote = ref.remoteName
    const branch = remoteBranch(ref)
    if (!remote || !branch || branch === 'master') throw Error('不能删除远端 master 或未知分支')
    await this.name(branch)
    const [push, url, fetch, pushes] = await Promise.all([
      this.destination(remote),
      this.git(['remote', 'get-url', '--all', '--', remote]),
      this.git(['config', '--null', '--get-all', 'remote.' + remote + '.fetch'], undefined, [1]),
      this.git(['config', '--null', '--get-all', 'remote.' + remote + '.push'], undefined, [1]),
    ])
    if (url !== push + '\n') throw Error('Fetch 与推送地址已变化或不唯一，已阻止删除')
    const source = 'refs/heads/' + branch
    let matched = false
    for (const line of splitZ(fetch)) {
      const [from, to] = line.replace(/^[+^]/, '').split(':')
      const forward = mapRef(from, to, source)
      const reverse = to && mapRef(to, from, ref.full)
      if (forward === undefined && reverse === undefined) continue
      if (line.startsWith('^') || forward !== ref.full || reverse !== source)
        throw Error('远端分支映射有歧义，请检查 Fetch 配置')
      matched = true
    }
    if (!matched) throw Error('找不到对应的远端分支映射，请检查 Fetch 配置')

    const selection = digest(JSON.stringify([ref.full, ref.oid, remote, url, push, fetch, pushes]))
    return { remote, source, push, fetch, pushes, selection }
  }
  private async deletionPlan(ref: Ref) {
    const { remote, source, push, fetch, pushes, selection } = await this.deletionSelection(ref)
    const github = githubRepository(push)
    if (github) {
      const hosted = await githubDeletion(github, source, ref.oid, this.githubSession, this.lifetime.signal)
      return { hosted, selection, key: digest(JSON.stringify([selection, ...hosted.identity])) }
    }
    // ls-remote cannot certify that a server will still delete the same direct
    // ref at commit time. Never fall back to plain push for an unguarded server.
    const local = push.startsWith('file://') ? fileURLToPath(push) : push
    if (
      (!path.isAbsolute(local) && local.includes(':')) ||
      local.startsWith('//') ||
      local.startsWith('\\\\')
    )
      throw Error('无法验证网络远端的引用事务保护，已阻止删除。请在托管平台核对并删除分支。')
    const directory = await fs.realpath(path.resolve(this.root, local))
    const stat = await fs.stat(directory, { bigint: true })
    const server = ['--git-dir=' + directory]
    if ((await this.git([...server, 'rev-parse', '--is-bare-repository'])).trim() !== 'true')
      throw Error('只能对支持引用事务保护的本地裸远端执行删除')
    if (await this.git([...server, 'symbolic-ref', '-q', source], undefined, [1]))
      throw Error('远端分支为符号引用，拒绝删除以保护其指向的分支')
    const hooks = await this.git([
      ...server,
      '-c',
      'hook.jetgit-guard.event=reference-transaction',
      '-c',
      'hook.jetgit-guard.command=' + transactionGuard,
      'hook',
      'list',
      'reference-transaction',
    ]).catch(() => '')
    if (!hooks.split('\n').includes('jetgit-guard'))
      throw Error('当前 Git 无法启用引用事务保护，已阻止远端删除')
    const physical = stat.dev + ':' + stat.ino
    const key = digest(JSON.stringify([selection, directory, physical]))
    return { hosted: undefined, directory, physical, source, key, remote, url: push, fetch, pushes }
  }
  private async deleteLocal(s: Overview, ref: Ref, valid: () => boolean) {
    const head = s.current === 'HEAD' ? 'HEAD' : 'refs/heads/' + s.current
    const commands = [
      'start',
      'verify ' + head + ' ' + (s.head || '0'.repeat(ref.oid.length)),
      'delete ' + ref.full + ' ' + hash(ref.oid),
      'prepare',
      '',
    ]
    const [commonDir, active, storage] = await Promise.all([
      this.git(['rev-parse', '--git-common-dir']),
      this.dir().then((dir) => fs.realpath(dir)),
      this.git(['config', '--get', 'extensions.refStorage'], undefined, [1]),
    ])
    if (storage.trim() && storage.trim() !== 'files') throw Error('当前 Git 引用存储不支持工作树签出保护')
    const common = await fs.realpath(path.resolve(this.root, commonDir.replace(/\n$/, '')))
    const dirs = await worktreeDirs(common)
    if (!dirs.includes(active)) throw Error('工作树目录已变化，请刷新')
    const occupied = async () => {
      const trees = await this.git(['worktree', 'list', '--porcelain', '-z'])
        .then(splitZ)
        .catch(async () => (await this.git(['worktree', 'list', '--porcelain'])).split('\n'))
      return trees.includes('branch ' + ref.full)
    }
    await withCheckoutLocks(dirs, active, async () => {
      await this.git(['update-ref', '--no-deref', '--stdin'], undefined, [], {
        prepare: commands.join('\n'),
        check: async () => {
          if (await occupied()) throw Error('分支 ' + ref.name + ' 正被工作树使用，请先在该工作树切换分支')
          await checkBranchOperations(dirs, ref)
          const [state, current, symbolic, now] = await Promise.all([
            this.state(undefined, true),
            this.git(['symbolic-ref', '-q', 'HEAD'], undefined, [1]),
            this.git(['symbolic-ref', '-q', ref.full], undefined, [1]),
            worktreeDirs(common),
          ])
          if (
            !valid() ||
            symbolic ||
            (current.trim() || 'HEAD') !== head ||
            state.locked ||
            state.op ||
            state.conflicts.length ||
            now.join('\0') !== dirs.join('\0')
          )
            throw Error('仓库或分支状态已变化，请刷新后重新确认')
        },
      })
      // Git has no registry lock for newly added worktrees. Restore only if
      // the deleted name is still absent and a new worktree attached to it.
      if ((await worktreeDirs(common)).join('\0') !== dirs.join('\0') && (await occupied())) {
        await this.git(['update-ref', '--no-deref', ref.full, ref.oid, '0'.repeat(ref.oid.length)])
        throw Error('新工作树正在使用此分支，已恢复原提交 ' + ref.oid)
      }
    })

    // Guard cleanup with a second transaction. A concurrent recreation either
    // wins first (and keeps its config) or waits until the old settings are gone.
    try {
      await this.git(['update-ref', '--no-deref', '--stdin'], undefined, [], {
        prepare: 'start\nverify ' + ref.full + ' ' + '0'.repeat(ref.oid.length) + '\nprepare\n',
        check: async () => {
          for (const key of ['merge', 'remote', 'pushRemote']) {
            await this.git(
              ['config', '--local', '--unset-all', 'branch.' + ref.name + '.' + key],
              undefined,
              [5],
            )
          }
        },
      })
    } catch {
      return { warning: '分支已重新创建或上游配置未能清理，请核对同名分支的上游。' }
    }
    return ''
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
      await this.git(['fetch', '--all', '--prune', '--'])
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
        case 'deleteBranch': {
          if (!ref) throw Error('请选择要删除的分支')
          const reason = deletionBlock(ref, now.current)
          if (reason) throw Error(reason)
          if (!ref.remote) return this.deleteLocal(now, ref, valid)
          const plan = await this.deletionPlan(ref)
          if (plan.key !== value) throw Error('远端地址或引用映射已变化，请刷新并重新确认')
          if ((await this.git(['rev-parse', '--verify', ref.full])).trim() !== id || !valid())
            throw Error('分支已更新，请刷新并重新确认')
          if (plan.hosted) {
            if ((await this.deletionSelection(ref)).selection !== plan.selection || !valid())
              throw Error('远端地址或引用映射已变化，请重新确认')
            await plan.hosted.execute()
          } else {
            try {
              await this.git(
                [
                  'push',
                  '--receive-pack=' + guardedReceiver,
                  '--force-with-lease=' + plan.source + ':' + id,
                  '--no-follow-tags',
                  '--recurse-submodules=no',
                  '--',
                  plan.directory,
                  ':' + plan.source,
                ],
                undefined,
                [],
                {
                  ...plan,
                  expected: id + ' ' + '0'.repeat(id.length) + ' ' + plan.source,
                },
              )
            } catch (e) {
              throw Error(
                '删除远端分支失败，目标已变化、服务器拒绝删除或不支持引用事务保护。请 Fetch 后核对分支和权限。\n' +
                  gitDiagnostic(e instanceof Error ? e.message : String(e)),
              )
            }
          }
          // Neither a pinned path nor the hosted API prunes a named tracking ref.
          // Preserve concurrent fetches and never follow a replacement symref.
          await this.git(['update-ref', '--no-deref', '-d', ref.full, id]).catch(() => {
            throw Error('远端分支已删除，本地跟踪引用已变化或无法清理，请 Fetch 后核对')
          })
          return ''
        }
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
  async finishSnapshot(ownLock = false) {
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
            'rebase-merge/orig-head',
            'rebase-merge/onto',
            'rebase-merge/head-name',
            'rebase-apply/orig-head',
            'rebase-apply/onto',
            'rebase-apply/head-name',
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
            ? ['CHERRY_PICK_HEAD', 'sequencer/head', 'sequencer/todo']
            : state.op === 'revert'
              ? ['REVERT_HEAD', 'sequencer/head', 'sequencer/todo']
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
    if ((state.op && !identity.some(Boolean)) || (!ownLock && (await fs.readdir(dir)).includes('index.lock')))
      throw new StaleOperation()
    const operationKey = digest(JSON.stringify([head, current, state.op, identity]))
    const index = await this.indexFingerprint()
    const marker = (name: string) => identity.find((row) => row?.[0] === name)?.[3].trim() ?? ''
    return {
      ...state,
      dir,
      operationKey,
      marker,
      current: current.trim().replace(/^refs\/heads\//, '') || head.slice(0, 9),
      index,
      key: operationKey + index,
    }
  }
  async indexFingerprint(indexFile?: string) {
    return digest(await this.raw(['ls-files', '--stage', '-z', '--'], undefined, [], undefined, indexFile))
  }

  async finish(
    op: string,
    abort: boolean,
    expected?: PickPlan,
    guard?: { key: string; valid: () => boolean; verifyAbort?: () => Promise<void> },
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
      if (abort && guard?.verifyAbort) {
        await guard.verifyAbort()
        if (!guard.valid()) throw new StaleOperation()
      }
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
  const context = await repo.finishSnapshot()
  const stages = (await repo.stages(signal)).get(name)
  if (!stages || unsupported(stages)) throw Error('仅支持普通文本文件，或冲突已解决')
  const original = await inspectFile(repo.root, name)
  if (!original.exists) throw Error('工作区文件缺失，可直接接受一侧或查看版本')
  if (original.size > 4_000_000) throw Error('工作区文件超过 4 MB')
  const get = async (n: number) => {
    const stage = stages.get(n)
    if (!stage) return ''
    const b = await repo.raw(['cat-file', 'blob', stage.id], signal, [], 2_000_000)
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
  if (/\r(?!\n)/.test(decode(await fs.readFile(original.file)))) throw Error('工作区文件含孤立 CR')
  // The conflict file can contain three different EOL styles. Let Git
  // materialize the selected blob using the path's checkout rules instead.
  const checkout = async (stage: number) => {
    const entry = stages.get(stage)
    if (!entry) throw Error('所选版本不存在，请重新打开冲突列表')
    return decode(await repo.raw(['cat-file', '--filters', '--path=' + name, entry.id], signal))
  }
  const worktreeText = async (text: string) => {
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
  const expected = fingerprint(stages, original)
  return {
    operationKey: context.operationKey,
    fingerprint: expected,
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
    async apply(text: string | null, dirty: Dirty, custom = false, selected?: Side) {
      return repo.exclusive(async () => {
        if (text === null && stages.has(2) && stages.has(3)) throw Error('禁止删除双方均存在的文件')
        if (text !== null && (text.includes('\0') || text.length > 8_000_000)) throw Error('合并结果无效')
        const side =
          selected ??
          (!custom && text !== null
            ? stages.has(2) && text === left
              ? 'left'
              : stages.has(3) && text === right
                ? 'right'
                : undefined
            : undefined)
        const manual = !side && text !== null ? Buffer.from(await worktreeText(text)) : undefined
        const result = await resolveOne(
          repo,
          context.operationKey,
          undefined,
          name,
          expected,
          side,
          dirty,
          manual,
          signal,
        )
        return result.warning
      })
    },
  }
}

type Side = 'left' | 'right'
type Dirty = () => boolean | Promise<boolean>
type Stages = Map<number, { mode: string; id: string }>
const limit = 32 * 1024 * 1024
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const unsupported = (stages: Stages) => {
  for (const { mode } of stages.values()) {
    if (mode === '160000') return '子模块，请在源代码管理中处理'
    if (mode === '120000') return '符号链接，请在源代码管理中处理'
    if (!['100644', '100755'].includes(mode)) return '不支持的文件类型'
  }
}

// Aborting can affect already resolved files, cleanly merged paths and earlier
// commits in a sequence. A stage fingerprint alone misses saves to these files.
export async function prepareAbort(
  repo: Repo,
  state: ConflictSnapshot,
  dirty: (name: string) => Promise<boolean>,
) {
  const paths = new Set(state.rows.map((row) => row.path))
  const original =
    state.marker('rebase-merge/orig-head') ||
    state.marker('rebase-apply/orig-head') ||
    state.marker('sequencer/head')
  if (original) {
    const changed = await repo.git([
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      hash(original),
      'HEAD',
      '--',
    ])
    for (const name of splitZ(changed)) paths.add(name)
  }
  const capture = async () => {
    const status = await repo.raw(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no'])
    const names = new Set(paths)
    for (const line of splitZ(new TextDecoder('utf8', { fatal: true }).decode(status)))
      names.add(line.slice(3))
    for (const name of names) {
      if (await dirty(name)) throw Error(name + ' 有未保存编辑，请处理后重新确认')
    }
    if ((await repo.finishSnapshot()).key !== state.key) throw new StaleOperation()
    const stamps = []
    for (const name of names) {
      const stat = await worktreeStat(repo.root, name, false)
      stamps.push([name, stat ? fileStamp(stat) : 'missing'])
    }
    return digest(JSON.stringify(stamps))
  }
  const before = await capture()
  return async () => {
    if ((await capture()) !== before) throw new StaleOperation()
  }
}

// A rename changes ctime. The other attributes and content must still match.
function fileIdentity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.mode].join('/')
}
function fileStamp(stat: BigIntStats) {
  return fileIdentity(stat) + '/' + stat.ctimeNs
}
async function matchesMovedFile(file: string, identity: string, expected: string) {
  const stat = await fs.lstat(file, { bigint: true })
  return (
    stat.isFile() &&
    stat.nlink === 1n &&
    fileIdentity(stat) === identity &&
    digest(await fs.readFile(file)) === expected
  )
}

// Walk one component at a time. Never create a directory through an existing link.
async function worktreeStat(root: string, name: string, create: boolean) {
  const file = safePath(root, name)
  const parts = name.split('/')
  let dir = root
  const canonical = await fs.realpath(root)
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part)
    if (create)
      await fs.mkdir(dir).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
    const stat = await fs.lstat(dir).catch((e) => {
      if (!missing(e)) throw e
    })
    if (!stat) return
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('拒绝通过符号链接或非目录写入')
    if ((await fs.realpath(dir)) !== path.join(canonical, path.relative(root, dir)))
      throw Error('目录路径已变化')
  }
  return fs.lstat(file, { bigint: true }).catch((e) => {
    if (!missing(e)) throw e
  })
}
async function inspectFile(root: string, name: string, create = false) {
  const file = safePath(root, name)
  const stat = await worktreeStat(root, name, create)
  if (!stat) return { file, exists: false as const, stamp: 'missing', identity: '', size: 0, mode: 0 }
  if (!stat.isFile() || stat.nlink !== 1n) throw Error('拒绝覆盖目录、符号链接或硬链接')
  if (stat.size > BigInt(limit)) throw Error('工作区文件超过 32 MB')
  if (process.platform !== 'linux' && (await fs.realpath(file)) !== path.join(await fs.realpath(root), name))
    throw Error('文件路径大小写不匹配')
  return {
    file,
    exists: true as const,
    size: Number(stat.size),
    mode: Number(stat.mode) & 0o777,
    stamp: fileStamp(stat),
    identity: fileIdentity(stat),
  }
}
function fingerprint(stages: Stages, file: Awaited<ReturnType<typeof inspectFile>>) {
  return digest(JSON.stringify([[...stages], file.stamp]))
}
const codes = ['', 'DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']
export function conflictCode(stages: Stages) {
  return codes[Number(stages.has(1)) + 2 * Number(stages.has(2)) + 4 * Number(stages.has(3))]
}
export function removes(row: ConflictRow, side: Side) {
  return (side === 'left' ? ['DU', 'UA'] : ['UD', 'AU']).includes(row.code)
}
type Context = Awaited<ReturnType<Repo['finishSnapshot']>>
async function labels(repo: Repo, state: Context) {
  const { op, current, marker } = state
  const left = '当前分支 · ' + current
  const refName = async (id: string) => {
    if (!id) return '未知'
    const refs = (
      await repo.git([
        'for-each-ref',
        '--points-at=' + hash(id),
        '--format=%(refname:short)',
        'refs/heads',
        'refs/remotes',
        'refs/tags',
      ])
    )
      .trim()
      .split('\n')
      .filter(Boolean)
    if (refs.length > 1 && op === 'merge') {
      // A message can disambiguate refs pointing at MERGE_HEAD, never supply a new ref.
      const message = path.join(state.dir, 'MERGE_MSG')
      if ((await fs.lstat(message).catch(() => undefined))?.isFile()) {
        const title = (await fs.readFile(message, 'utf8')).split('\n', 1)[0]
        const matches = refs.filter((ref) => title.includes("'" + ref + "'"))
        if (matches.length === 1) return matches[0]
      }
    }
    return refs.length === 1 ? refs[0] : id.slice(0, 9)
  }
  if (op === 'merge') {
    const source = (await Promise.all(marker('MERGE_HEAD').split('\n').map(refName))).join('、')
    return {
      title: '将 ' + source + ' 合并到 ' + current,
      left: '您的更改 · ' + current,
      right: '他人的更改 · ' + source,
    }
  }
  if (op === 'rebase') {
    const get = (name: string) => marker('rebase-merge/' + name) || marker('rebase-apply/' + name)
    const head = get('head-name').replace(/^refs\/heads\//, '')
    const commit = (marker('REBASE_HEAD') || get('stopped-sha') || get('original-commit')).slice(0, 9)
    const onto = await refName(get('onto'))
    return {
      title: '将 ' + head + ' 变基到 ' + onto,
      left: '变基基线 · ' + onto,
      right: '重放提交 · ' + head + ' ' + commit,
    }
  }
  if (op === 'cherry-pick' || op === 'revert') {
    const right =
      (op === 'revert' ? '还原提交 · ' : '优选提交 · ') +
      marker(op === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD').slice(0, 9)
    return { title: current + ' · ' + right, left, right }
  }
  return { title: '处理冲突', left, right: '合并来源' }
}
export async function conflictSnapshot(repo: Repo, known: Iterable<string> = []) {
  const state = await repo.finishSnapshot()
  const [entries, status, caption] = await Promise.all([
    repo.stages(),
    repo.git(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=no']),
    labels(repo, state),
  ])
  const rows: ConflictRow[] = []
  const stamps = new Map<string, string>()
  for (const [name, stages] of entries) {
    const code = conflictCode(stages)
    const label = (n: number) =>
      stages.has(n) ? (stages.has(1) ? '已修改' : '已新增') : stages.has(1) ? '已删除' : '无对应文件'
    let blocked = unsupported(stages)
    if (!blocked)
      try {
        const file = await inspectFile(repo.root, name)
        stamps.set(name, fingerprint(stages, file))
      } catch (e) {
        blocked = gitDiagnostic(String(e))
      }
    rows.push({ path: name, code, left: label(2), right: label(3), blocked })
  }
  const changes = new Map(splitZ(status).map((line) => [line.slice(3), line.slice(0, 2)]))
  const resolved = [...known].filter((name) => !entries.has(name))
  const tracked = new Set(resolved.length ? splitZ(await repo.git(['ls-files', '--cached', '-z', '--'])) : [])
  for (const name of resolved) {
    const [x, y] = changes.get(name) ?? '  '
    let extra = y !== ' '
    if (!extra && (x === ' ' || x === 'D')) {
      try {
        const file = await inspectFile(repo.root, name)
        if (file.exists) extra = x === 'D' || !tracked.has(name)
      } catch {
        extra = true
      }
    }
    const outcome: Record<string, string> = {
      A: '已新增',
      M: '已修改',
      D: '已删除',
      T: '类型变更',
      ' ': '与当前版本一致',
    }
    rows.push({
      path: name,
      code: '',
      left: '',
      right: '',
      result: (outcome[x] || '已暂存') + (extra ? ' · 另有未暂存更改' : ''),
    })
  }
  if ((await repo.finishSnapshot()).key !== state.key) throw new StaleOperation()
  return { ...caption, ...state, rows, stamps, entries }
}
export type ConflictSnapshot = Awaited<ReturnType<typeof conflictSnapshot>>
export async function previewStage(repo: Repo, id: string) {
  const bytes = await repo.raw(['cat-file', 'blob', hash(id)], undefined, [], 2_000_000)
  return decode(bytes)
}

class AppliedFailure extends Error {}

// Keep local recovery paths intact, independent of the lifetime of the list.
export class RecoveryError extends AppliedFailure {
  constructor(name: string, backup?: string, other?: string) {
    super(
      '暂存失败，无法安全恢复 ' +
        name +
        '。' +
        (backup ? '原文件备份位于 ' + backup : '原路径不存在') +
        (other ? '。另一个版本保存在 ' + other : '') +
        '。请检查工作区后手动恢复。',
    )
  }
}

// The index is already live. Cleanup must never enter the rollback path.
// A writer with the original descriptor can still change the moved inode.
async function cleanPublishedBackup(name: string, backup: string, identity: string, originalDigest: string) {
  const saved = name + ' 已暂存，检测到外部编辑器的额外保存。该内容未暂存，请检查备份 ' + backup
  let removed = false
  try {
    if (!(await matchesMovedFile(backup, identity, originalDigest))) return saved
    // Keep a reader across unlink so a save racing the unlink itself can
    // still be copied out even if the last directory entry is gone.
    const reader = await fs.open(backup, 'r')
    try {
      const stat = await reader.stat({ bigint: true })
      if (!stat.isFile() || stat.nlink !== 1n || fileIdentity(stat) !== identity) return saved
      await fs.unlink(backup)
      removed = true
      if (fileIdentity(await reader.stat({ bigint: true })) !== identity) {
        await fs.writeFile(backup, reader.createReadStream({ start: 0, autoClose: false }), {
          flag: 'wx',
          mode: 0o600,
        })
        return saved
      }
    } finally {
      await reader.close()
    }
  } catch {
    return (
      name +
      ' 已暂存，' +
      (removed
        ? '无法确认外部保存是否已保留，请立即检查编辑器及备份路径 '
        : '无法核验或清理原文件，请检查备份路径 ') +
      backup
    )
  }
}

// Prepare and inspect the replacement index under Git's normal lock. No clean
// filter or core.fileMode setting can rewrite an explicitly chosen stage.
async function resolveOne(
  repo: Repo,
  operationKey: string,
  index: string | undefined,
  name: string,
  expected: string,
  side: Side | undefined,
  dirty: Dirty,
  manual?: Buffer,
  signal?: AbortSignal,
) {
  const state = await repo.finishSnapshot()
  if (state.operationKey !== operationKey || (index && state.index !== index)) throw new StaleOperation()
  const stages = (await repo.stages()).get(name)
  if (!stages || unsupported(stages)) throw Error('暂存区已更新，请重新打开')
  const code = conflictCode(stages)
  const recordOnly = code === 'DD'
  const entry = side && stages.get(side === 'left' ? 2 : 3)
  if (!entry && !manual && stages.has(2) && stages.has(3)) throw Error('禁止删除双方均存在的文件')
  if (recordOnly && manual) throw Error('双方均无该路径，只能移除冲突记录')
  const check = async (create = false) => {
    if (await dirty()) throw Error('文件有未保存编辑，请重新打开')
    const file = await inspectFile(repo.root, name, create)
    if (fingerprint(stages, file) !== expected) throw Error('文件已在外部修改或有未保存编辑，请重新打开')
    signal?.throwIfAborted()
    return file
  }
  const original = await check()
  const content =
    manual ??
    (entry
      ? await repo.raw(['cat-file', '--filters', '--path=' + name, entry.id], signal, [], limit)
      : undefined)
  const file = original.file
  const token = '.jetgit-' + randomUUID()
  const temp = path.join(path.dirname(file), token)
  const backup = path.join(state.dir, token)
  const live = path.join(state.dir, 'index')
  const lock = live + '.lock'
  let locked = false,
    created = false,
    saved = false,
    changed = false
  let next: string
  let written: string | undefined
  let installed = ''
  let originalDigest = ''
  try {
    let target = entry
    if (content) {
      await check(true)
      const mode = entry ? (entry.mode === '100755' ? 0o755 : 0o644) : original.mode
      await fs.writeFile(temp, content, { flag: 'wx', mode })
      created = true
      await fs.chmod(temp, mode)
      if (manual) {
        const id = hash((await repo.git(['hash-object', '-w', '--path=' + name, '--', temp], signal)).trim())
        target = {
          id,
          mode:
            process.platform === 'win32'
              ? (stages.get(2) ?? stages.get(3))!.mode
              : original.mode & 0o111
                ? '100755'
                : '100644',
        }
      }
    }
    await fs.copyFile(live, lock, fs.constants.COPYFILE_EXCL).catch((e) => {
      if (e.code === 'EEXIST') throw new StaleOperation()
      throw e
    })
    locked = true
    if ((await repo.indexFingerprint(lock)) !== state.index) throw new StaleOperation()
    const args = target
      ? ['update-index', '--add', '--cacheinfo', target.mode, target.id, name]
      : ['update-index', '--force-remove', '--', name]
    await repo.raw(args, signal, [], undefined, lock)
    const actual = await repo.raw(['ls-files', '--stage', '-z', '--', name], signal, [], undefined, lock)
    if (actual.toString() !== (target ? target.mode + ' ' + target.id + ' 0\t' + name + '\0' : ''))
      throw Error('暂存版本或文件模式校验失败')
    next = await repo.indexFingerprint(lock)
    if (!recordOnly && original.exists) {
      await check()
      originalDigest = digest(await fs.readFile(file))
    }
    if ((await repo.finishSnapshot(true)).key !== state.key) throw new StaleOperation()
    await check()
    if (!recordOnly && original.exists) {
      // Move the actual occupant, including any editor replacement after check().
      // Never overwrite a new arrival when installing or restoring a version.
      await fs.rename(file, backup).catch((e) => {
        if (e.code === 'EXDEV') throw Error('工作区与 Git 目录跨卷，无法安全移动原文件，请使用源代码管理处理')
        throw e
      })
      saved = changed = true
      written = 'missing'
      if (!(await matchesMovedFile(backup, original.identity, originalDigest)))
        throw Error('文件已在外部修改，请重新确认')
    }
    if (!recordOnly && content) {
      if ((await inspectFile(repo.root, name)).exists) throw Error('工作区已被外部修改')
      await fs.link(temp, file)
      changed = true
      await fs.unlink(temp)
      created = false
      const current = await inspectFile(repo.root, name)
      if (!current.exists || !content.equals(await fs.readFile(file))) throw Error('工作区已被外部修改')
      written = current.stamp
      installed = current.identity
    }
    if (target) {
      // --cacheinfo leaves an empty stat cache. Refresh it without re-adding
      // the file. -q allows other dirty paths while --unmerged permits later conflicts.
      await repo.raw(['update-index', '-q', '--unmerged', '--refresh'], signal, [], undefined, lock)
      if ((await repo.indexFingerprint(lock)) !== next) throw Error('刷新后暂存内容变化')
    }
    if ((await repo.finishSnapshot(true)).key !== state.key) throw new StaleOperation()
    if (await dirty()) throw Error('文件有未保存编辑，请重新确认')
    if (saved && !(await matchesMovedFile(backup, original.identity, originalDigest)))
      throw Error('原文件已在外部修改，请重新确认')
    if ((await inspectFile(repo.root, name)).stamp !== (written ?? original.stamp))
      throw Error('工作区已修改或有未保存编辑')
    signal?.throwIfAborted()
    await fs.rename(lock, live)
    locked = false
  } catch (e) {
    if (changed) {
      let displaced = false
      try {
        if (!written || (await inspectFile(repo.root, name)).stamp !== written) throw Error()
        if (written !== 'missing') {
          // Check the actual file moved out during rollback as well. If an
          // editor won this race, put its version back and retain the backup.
          await fs.rename(file, temp)
          displaced = true
          if (!content || !(await matchesMovedFile(temp, installed, digest(content)))) {
            await fs.link(temp, file)
            displaced = false
            created = true
            throw Error()
          }
          displaced = false
          created = true
        }
        if (saved) {
          if ((await inspectFile(repo.root, name)).exists || !(await fs.lstat(backup)).isFile()) throw Error()
          await fs.link(backup, file)
          await fs.unlink(backup).catch(() => {})
        }
      } catch {
        throw new RecoveryError(name, saved ? backup : undefined, displaced ? temp : undefined)
      }
      throw new AppliedFailure('暂存失败，已恢复原工作区文件 · ' + String(e))
    }
    throw e
  } finally {
    if (locked) await fs.unlink(lock).catch(() => {})
    if (created) await fs.unlink(temp).catch(() => {})
  }
  const warning = saved
    ? await cleanPublishedBackup(name, backup, original.identity, originalDigest)
    : undefined
  return { index: next, warning }
}

export async function resolveConflictBatch(
  repo: Repo,
  snapshot: ConflictSnapshot,
  paths: string[],
  side: Side,
  blocked: (name: string) => Promise<string | undefined>,
  valid: () => boolean,
  onRecoveryFailure?: (error: RecoveryError) => void,
) {
  return repo.exclusive(async () => {
    const succeeded: string[] = [],
      failed: string[] = [],
      skipped: string[] = [],
      pending: string[] = [],
      warnings: string[] = []
    let index = snapshot.index
    const names = [...new Set(paths)]
    for (const [i, name] of names.entries()) {
      try {
        if (!valid()) throw new StaleOperation()
        const stamp = snapshot.stamps.get(name)
        const reason = await blocked(name)
        if (reason || !stamp) {
          skipped.push(name + ' · ' + (reason || '路径或文件类型不支持'))
          continue
        }
        const result = await resolveOne(
          repo,
          snapshot.operationKey,
          index,
          name,
          stamp,
          side,
          async () => !!(await blocked(name)) || !valid(),
        )
        index = result.index
        if (result.warning) warnings.push(result.warning)
        succeeded.push(name)
      } catch (e) {
        // A closed view cannot undo a write. Account for this attempt before
        // marking the remaining paths as unexecuted.
        if (e instanceof RecoveryError) {
          failed.push(e.message)
          onRecoveryFailure?.(e)
        } else if (e instanceof StaleOperation || (!valid() && !(e instanceof AppliedFailure))) {
          pending.push(...names.slice(i))
          break
        } else {
          failed.push(
            name + ' · ' + (missing(e) ? '工作区路径已变化，请刷新后重试' : gitDiagnostic(String(e))),
          )
        }
        if (!valid()) {
          pending.push(...names.slice(i + 1))
          break
        }
      }
    }
    return { succeeded, failed, skipped, pending, warnings }
  })
}
