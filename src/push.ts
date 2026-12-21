import { basename } from 'node:path'
import type { Prompts } from './prompts'
import { hash, Repo } from './git'
import type { Overview, Ref, FileChange } from './model'

async function tracking(repo: Repo, ref: Ref, signal?: AbortSignal) {
  const row = (
    await repo.git(
      [
        'for-each-ref',
        '--format=%(refname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
        ref.full,
      ],
      signal,
    )
  )
    .split('\n')
    .find((line) => line.startsWith(ref.full + '\0'))
  if (!row) throw Error('本地分支已变化，请刷新')
  const [, upstream, remote, branch] = row.split('\0')
  return { upstream, remote, branch: branch.replace(/^refs\/heads\//, '') }
}

export async function pushDefaults(repo: Repo, s: Overview, ref: Ref) {
  if (ref.remote || !s.remotes.length || s.op || s.locked || s.conflicts.length)
    throw Error('请确认已配置远端，并完成当前 Git 操作')
  const up = await tracking(repo, ref)
  const remote = s.remotes.includes(up.remote)
    ? up.remote
    : s.remotes.includes('origin')
      ? 'origin'
      : s.remotes[0]
  return {
    local: ref.name,
    remotes: s.remotes,
    remote,
    target: (remote === up.remote && up.branch) || ref.name,
  }
}

// Keep URLs and lease data in the extension. A preview represents exactly one destination.
async function destination(repo: Repo, remote: string, signal?: AbortSignal) {
  const urls = (await repo.git(['remote', 'get-url', '--push', '--all', '--', remote], signal)).trimEnd()
  if (!urls || urls.includes('\n')) throw Error('请选择仅配置一个推送地址的远端')
  return urls
}

export async function previewPush(
  repo: Repo,
  s: Overview,
  ref: Ref,
  remote: string,
  target: string,
  signal?: AbortSignal,
) {
  if (ref.remote || !s.remotes.includes(remote) || remote.startsWith('-') || remote === '.')
    throw Error('无效推送分支或远端')
  await repo.name(target, signal)
  const full = 'refs/remotes/' + remote + '/' + target
  const tracked = s.refs.find((r) => r.full === full)
  if (tracked && tracked.remoteName !== remote) throw Error('远端跟踪引用有歧义，请检查远端名称')
  const expected = tracked?.oid ?? ''
  const tip = hash(ref.oid)
  const others = [...new Set(s.refs.filter((r) => r.remoteName === remote).map((r) => hash(r.oid)))]
  const [url, up, commits] = await Promise.all([
    destination(repo, remote, signal),
    tracking(repo, ref, signal),
    repo.history(expected ? [hash(expected) + '..' + tip] : [tip, '--not', ...others], 251, signal),
  ])
  // For a new branch compare against the common history, even for truncated previews.
  let base = expected
  if (!base && others.length) base = (await repo.git(['merge-base', tip, ...others], signal, [1])).trim()
  const files = base
    ? await repo.differences(base, tip, signal)
    : (await repo.tree(tip, signal)).map((path) => ({ status: 'A', path, old: path }))
  return {
    ref,
    remote,
    target,
    expected,
    url,
    upstream: up.upstream,
    base,
    files,
    commits: commits.slice(0, 250),
    more: commits.length > 250,
  }
}
export type PushPreview = Awaited<ReturnType<typeof previewPush>>

export function executePush(
  repo: Repo,
  s: Overview,
  preview: PushPreview,
  force: boolean,
  valid: () => boolean,
) {
  return repo.exclusive(async () => {
    const { ref, remote, target, expected, upstream, url } = preview
    const now = await repo.overview()
    if (
      !now.remotes.includes(remote) ||
      now.op ||
      now.locked ||
      now.conflicts.length ||
      now.head !== s.head ||
      now.current !== s.current ||
      !valid()
    )
      throw Error('仓库状态已变化，请刷新推送预览')
    const local = now.refs.find((r) => !r.remote && r.full === ref.full)
    if (!local || local.oid !== ref.oid) throw Error('本地分支已更新，请刷新推送预览')
    if ((await destination(repo, remote)) !== url || (await tracking(repo, ref)).upstream !== upstream)
      throw Error('远端或上游已变化，请刷新推送预览')
    const branch = 'refs/heads/' + (await repo.name(target))
    if (expected && !preview.commits.length) throw Error('没有待推送的提交')
    const bind = !expected && !upstream
    if ((await repo.git(['rev-parse', '--verify', ref.full])).trim() !== ref.oid || !valid())
      throw Error('本地分支或预览已变化，请刷新推送预览')
    // Never use an implicit lease: background fetch can advance remote-tracking refs.
    await repo.git([
      'push',
      force ? '--force-with-lease=' + branch + ':' + expected : '--no-force',
      '--no-follow-tags',
      '--recurse-submodules=no',
      ...(bind ? ['-u'] : []),
      '--',
      remote,
      (bind ? ref.full : hash(ref.oid)) + ':' + branch,
    ])
  })
}

export async function pushDialog(
  ui: Prompts,
  repo: Repo,
  s: Overview,
  ref: Ref,
  valid: () => boolean,
  diff: (file: FileChange, left: string, right: string) => Promise<void>,
) {
  const push = await pushDefaults(repo, s, ref)
  let request: AbortController | undefined
  let preview: PushPreview | undefined
  let selection: { files: FileChange[]; left: string; right: string } | undefined
  let seq = 0
  let running: Promise<void> | undefined
  const check = () => {
    if (!valid()) throw Error('仓库已刷新，请重新打开推送预览')
  }
  const run = async (plan: PushPreview, force: boolean) => {
    // Losing the webview after submit must not lose the actual Git result.
    running = executePush(repo, s, plan, force, valid)
    await running.catch(() => {})
    return 'done'
  }
  try {
    const root = repo.root
    const result = await ui.ask({ title: '将提交推送到 ' + basename(root), root, push }, async (m, send) => {
      if (running) return
      if (m.action === 'preview' || m.action === 'files') {
        check()
        if (!Number.isSafeInteger(m.seq) || m.seq <= seq) return
        seq = m.seq
        request?.abort()
        request = new AbortController()
        const signal = request.signal
        selection = undefined
        if (m.action === 'preview') {
          preview = undefined
          if (typeof m.target !== 'string' || m.target.length > 1024 || typeof m.remote !== 'string')
            throw Error('无效推送目标')
          const plan = await previewPush(repo, s, ref, m.remote, m.target, signal)
          if (signal.aborted) return
          preview = plan
          selection = { files: plan.files, left: plan.base, right: ref.oid }
          send({ commits: plan.commits, files: plan.files, more: plan.more, fresh: !plan.expected })
        } else if (preview) {
          const c = preview.commits.find((x) => x.id === m.id)
          if (!c && m.id !== '') return
          const files = c ? await repo.commitFiles(c.id, c.parents[0], signal) : preview.files
          if (signal.aborted) return
          selection = { files, left: c ? (c.parents[0] ?? '') : preview.base, right: c?.id ?? ref.oid }
          send({ files })
        }
      } else if (seq === m.seq && selection && preview) {
        if (m.action === 'diff' && Number.isInteger(m.index) && selection.files[m.index]) {
          check()
          await diff(selection.files[m.index], selection.left, selection.right)
        }
        if (m.action === 'force') return 'force'
        if (m.action === 'submit') return run(preview, false)
      }
    })
    const plan = preview as PushPreview | undefined
    if (!plan || (!result && !running)) return
    const to = plan.remote + '/' + plan.target
    if (result === 'force') {
      check()
      await ui.ask(
        {
          title: '确认强制推送',
          root,
          from: ref.name + ' · ' + ref.oid.slice(0, 9),
          to: to + ' · ' + (plan.expected.slice(0, 9) || '新建'),
          danger: true,
          label: '强制推送',
          info: '可能永久覆盖其他人的提交。仅在远端仍与预览一致时执行，远端已变化将拒绝推送。',
        },
        async (m) => {
          if (!running && m.action === 'submit' && m.value === 'ok') return run(plan, true)
        },
      )
    }
    if (!running) return
    await running
    return '已将 ' + ref.name + ' 推送到 ' + to
  } finally {
    request?.abort()
  }
}
