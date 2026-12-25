export type Ref = {
  full: string
  name: string
  oid: string
  remote: boolean
  remoteName?: string
  upstream?: string
  ahead?: number
  behind?: number
  upstreamGone?: boolean
}
export function remoteBranch(ref: Ref) {
  const remote = ref.remoteName
  if (
    !ref.remote ||
    !remote ||
    remote.startsWith('-') ||
    remote === '.' ||
    !ref.full.startsWith('refs/remotes/' + remote + '/')
  )
    return ''
  return ref.full.slice('refs/remotes/'.length + remote.length + 1)
}
export function deletionBlock(ref: Ref, current: string) {
  if (!ref.remote) return ref.name === current ? '不能删除当前分支' : ''
  const branch = remoteBranch(ref)
  if (!branch) return '无法确定所属远端'
  return branch === 'master' ? '禁止删除远端 master 分支' : ''
}

export type Commit = {
  id: string
  parents: string[]
  author: string
  email: string
  date: string
  title: string
}
export type FileChange = { status: string; path: string; old: string }
export const branchOps = [
  'switch',
  'create',
  'switchRebase',
  'compare',
  'working',
  'rebase',
  'merge',
  'pushBranch',
  'worktree',
  'pullRebase',
  'pullMerge',
  'deleteBranch',
] as const
export const commitGroups = [
  ['读取与导航', ['copy', 'context', 'browse', 'working', 'parent', 'child']],
  ['应用变更', ['patch', 'pick', 'detach', 'reset', 'revert', 'undo']],
  ['历史改写', ['reword', 'fixup', 'squash', 'drop', 'interactive', 'push']],
  ['引用与跳转', ['create', 'tag']],
] as const
export const commitOps = commitGroups.flatMap(([, ops]) => [...ops])
export type Operation = (typeof branchOps)[number] | (typeof commitOps)[number]
export function caption(op: Operation, target: string, current: string) {
  return {
    switch: '签出 ' + target,
    create: '从 ' + target + ' 新建分支…',
    switchRebase: '签出并变基到 ' + current,
    compare: '与 ' + current + ' 比较',
    working: '显示与工作树的差异',
    rebase: '将 ' + current + ' 变基到 ' + target,
    merge: '将 ' + target + ' 合并到 ' + current + ' 中',
    pushBranch: '推送…',
    worktree: '从 ' + target + ' 新建工作树…',
    pullRebase: '使用“变基”拉入 ' + current,
    pullMerge: '使用“合并”拉入 ' + current,
    deleteBranch: '删除分支…',
    copy: '复制修订号',
    context: '复制智能体上下文',
    patch: '创建补丁…',
    pick: '优选 (Cherry-Pick)',
    detach: '签出修订',
    browse: '在修订版中显示仓库',
    reset: '将当前分支重置到此处…',
    revert: '还原提交',
    undo: '撤消提交…',
    reword: '编辑提交消息…',
    fixup: 'Fixup…',
    squash: '压缩到…',
    drop: '删除提交',
    interactive: '从这里进行交互式变基…',
    push: '推送此前所有提交…',
    tag: '新建标记…',
    child: '转到子提交',
    parent: '转到父提交',
  }[op]
}
export type Overview = {
  refs: Ref[]
  head: string
  current: string
  locked: boolean
  op: string
  conflicts: string[]
  recent: string[]
  remotes: string[]
}
export type LogData = Overview & {
  repos: string[]
  index: number
  auto: string
  busy: boolean
  branch: string
  commits: Commit[]
  more: boolean
  token: string
}
export type Details = { id: string; body: string; files: FileChange[]; branches: string[] }

export function groups(s: Overview, includeRecent: boolean): [string, Ref[]][] {
  const local = s.refs.filter((r) => !r.remote)
  const remotes = new Map<string, Ref[]>()
  for (const ref of s.refs) {
    if (!ref.remote) continue
    const name = ref.remoteName ?? ''
    const group = remotes.get(name) ?? []
    if (remoteBranch(ref) === 'master') group.unshift(ref)
    else group.push(ref)
    remotes.set(name, group)
  }
  const result: [string, Ref[]][] = [
    ['本地', local],
    ['远程', [...remotes.values()].flat()],
  ]
  if (includeRecent)
    result.unshift(['最近', s.recent.flatMap((name) => local.filter((r) => r.name === name))])
  return result
}

// Pending parent ids occupy stable lanes until that commit is reached.
export function graph(commits: Commit[]) {
  let lanes: string[] = []
  return commits.map((c) => {
    let col = lanes.indexOf(c.id)
    if (col < 0) {
      col = lanes.length
      lanes.push(c.id)
    }
    const before = lanes.slice()
    lanes.splice(col, 1)
    c.parents.forEach((p, i) => {
      if (!lanes.includes(p)) lanes.splice(col + i, 0, p)
    })
    const edges = before.flatMap((v, i) =>
      i === col ? c.parents.map((p) => [i, lanes.indexOf(p)]) : [[i, lanes.indexOf(v)]],
    )
    return { col, edges, width: Math.max(before.length, lanes.length) }
  })
}

export type Edit = { from: number; to: number; start: number; end: number }
export type Block = {
  from: number
  to: number
  left: Edit
  right: Edit
  kind: 'both' | 'left' | 'right' | 'same'
}
export function edits(diff: string): Edit[] {
  const chunks: Edit[] = []
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const a = Number(m[2] ?? 1),
      b = Number(m[4] ?? 1)
    const from = Number(m[1]) - Number(a > 0),
      start = Number(m[3]) - Number(b > 0)
    chunks.push({ from, to: from + a, start, end: start + b })
  }
  return chunks
}
export function lines(s: string) {
  return s.match(/[^\n]*\n|[^\n]+$/g) ?? []
}
export function blocks(a: Edit[], b: Edit[], left: string, right: string) {
  const changes = [...a.map((e) => ({ ...e, side: 0 })), ...b.map((e) => ({ ...e, side: 1 }))].sort(
    (x, y) => x.from - y.from || x.to - y.to,
  )
  const result: Block[] = [],
    delta = [0, 0],
    l = lines(left),
    r = lines(right)
  for (let i = 0; i < changes.length;) {
    const from = changes[i].from
    let to = changes[i].to
    const starts = delta.map((n) => from + n),
      changed = [false, false]
    do {
      const e = changes[i++]
      to = Math.max(to, e.to)
      delta[e.side] += e.end - e.start - (e.to - e.from)
      changed[e.side] = true
    } while (i < changes.length && changes[i].from <= to)
    const range = (s: number) => ({ from, to, start: starts[s], end: to + delta[s] })
    const x = range(0),
      y = range(1)
    const same = l.slice(x.start, x.end).join('') === r.slice(y.start, y.end).join('')
    result.push({
      from,
      to,
      left: x,
      right: y,
      kind: same ? 'same' : changed[0] && changed[1] ? 'both' : changed[0] ? 'left' : 'right',
    })
  }
  return result
}
export type MergeData = {
  leftLabel?: string
  rightLabel?: string
  hasLeft?: boolean
  hasRight?: boolean
  base: string
  left: string
  right: string
  blocks: Block[]
  path: string
  rebase: boolean
  nonce: string
}

export function isMergeData(value: unknown): value is MergeData {
  if (!value || typeof value !== 'object') return false
  const d = value as Partial<MergeData>
  if (
    typeof d.path !== 'string' ||
    !d.path ||
    typeof d.nonce !== 'string' ||
    !d.nonce ||
    typeof d.base !== 'string' ||
    typeof d.left !== 'string' ||
    typeof d.right !== 'string' ||
    [d.leftLabel, d.rightLabel].some((v) => v !== undefined && typeof v !== 'string') ||
    [d.rebase, d.hasLeft, d.hasRight].some((v) => v !== undefined && typeof v !== 'boolean') ||
    !Array.isArray(d.blocks) ||
    d.blocks.length > 3000
  )
    return false
  const valid = (start: number, end: number, limit: number) =>
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end && end <= limit
  const count = (s: string) => lines(s).length
  const base = count(d.base),
    left = count(d.left),
    right = count(d.right)
  return d.blocks.every(
    (b, i, all) =>
      b &&
      b.left &&
      b.right &&
      ['both', 'left', 'right', 'same'].includes(b.kind) &&
      valid(b.from, b.to, base) &&
      (!i || all[i - 1].to <= b.from) &&
      valid(b.left.start, b.left.end, left) &&
      valid(b.right.start, b.right.end, right),
  )
}

export type Notice = { kind: 'success' | 'failure' | 'warning'; title: string; detail: string; time: string }
export type Prompt = {
  title: string
  root: string
  label?: string
  from?: string
  to?: string
  info?: string
  danger?: boolean
  input?: 'create' | 'tag' | 'reword' | 'worktree' | 'minutes' | 'reset'
  initial?: string
  options?: string[]
  push?: { local: string; remotes: string[]; remote: string; target: string }
}

export type ConflictRow = {
  path: string
  code: string
  left: string
  right: string
  blocked?: string
  result?: string
}
export type ConflictList = {
  key: string
  op: string
  title: string
  left: string
  right: string
  rows: ConflictRow[]
  report?: string
}
