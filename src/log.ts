import { conflictView } from './conflictView'
import { dialogMessage } from './dialogView'
import { app, button, el, svg, vscode } from './dom'
import { commitRows, renderDetails } from './historyView'
import { comparisonView } from './compareView'
import {
  LogData,
  Ref,
  Details,
  FileChange,
  Commit,
  Notice,
  branchOps,
  commitOps,
  commitGroups,
  caption,
  deletionBlock,
  groups,
} from './model'
let s: LogData,
  chosen = '',
  popup: HTMLElement | undefined,
  menu: HTMLElement | undefined
const send = (type: string, fields = {}) => vscode.postMessage({ type, token: s?.token, ...fields })
function input(hint: string) {
  const field = el('input')
  field.placeholder = hint
  field.setAttribute('aria-label', hint)
  field.type = 'search'
  return field
}
const header = el('header'),
  columns = el('div', 'columns'),
  tree = el('section'),
  middle = el('section'),
  detail = el('section')
const search = input('筛选分支…'),
  query = input('搜索文本或哈希…'),
  author = el('select'),
  refs = el('div', 'scroll'),
  log = el('div', 'scroll log'),
  filters = el('div', 'tools')
author.setAttribute('aria-label', '按作者筛选')
const treeTools = el('div', 'tools')
treeTools.append(search)
tree.append(treeTools, refs)
middle.append(filters, log)
columns.append(tree, middle, detail)
const banner = el('div', 'warning-banner')
const panel = el('section', 'notice-panel')
function bellIcon() {
  const icon = svg('svg', {
    width: 17,
    height: 17,
    viewBox: '0 0 24 24',
    stroke: 'currentColor',
    fill: 'none',
    'stroke-width': 1.7,
  })
  icon.append(svg('path', { d: 'M5 10a7 7 0 0 1 14 0v4l2 4H3l2-4z M10 20a2 2 0 0 0 4 0' }))
  return icon
}
let notices: Notice[] = [],
  showing = false
const toast = el('div', 'toast')
toast.setAttribute('role', 'status')
toast.setAttribute('aria-live', 'polite')
document.body.append(toast)
let timer: number | undefined
function flash(text: string) {
  clearTimeout(timer)
  toast.textContent = text
  timer = window.setTimeout(() => (toast.textContent = ''), 2400)
}
function timeline() {
  const bar = el('div', 'tools', '通知 · 时间线')
  const clear = button('全部清除', () => send('clearNotices'))
  clear.disabled = !notices.length
  bar.append(el('span', 'grow'), clear)
  const list = el('div', 'scroll')
  for (const n of notices) {
    const row = el('div', 'notice ' + n.kind)
    row.append(
      el('span', '', n.kind === 'success' ? '✓' : n.kind === 'warning' ? '⚠' : '×'),
      el('strong', '', n.title),
      el('time', '', n.time),
      el('div', 'muted', n.detail),
    )
    list.append(row)
  }
  if (!notices.length) {
    const empty = el('div', 'placeholder', '暂无通知。本次会话的操作结果将显示在这里。')
    empty.prepend(bellIcon())
    list.append(empty)
  }
  panel.replaceChildren(bar, list)
}
function toggleNotices(open: boolean) {
  showing = open
  if (open) {
    leaveComparison()
    timeline()
  }
  columns.replaceChildren(tree, middle, open ? panel : detail)
  renderHeader()
}
function close() {
  menu?.remove()
  popup?.remove()
  menu = popup = undefined
}
function dismissOutside(e: Event) {
  const target = e.target as Node
  // The trigger handles its own toggle after the capture phase.
  if (menu?.contains(target) || (popup && header.querySelector('.branch')?.contains(target))) return
  if (popup?.contains(target)) {
    menu?.remove()
    menu = undefined
  } else close()
}
document.addEventListener('pointerdown', dismissOutside, true)
document.addEventListener('click', dismissOutside, true)
window.addEventListener('blur', close)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) close()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (menu || popup) {
      const picker = !!popup
      close()
      if (picker) header.querySelector<HTMLButtonElement>('.branch')?.focus()
    } else leaveComparison()
    return
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const box = menu?.contains(e.target as Node) ? menu : popup
  if (!box) return
  const rows = [
    ...box.querySelectorAll<HTMLButtonElement>(box === menu ? 'button:enabled' : '[data-ref]'),
  ].filter((n) => n.offsetHeight)
  if (!rows.length) return
  e.preventDefault()
  const i = rows.indexOf(document.activeElement as HTMLButtonElement)
  if (box === popup) {
    menu?.remove()
    menu = undefined
  }
  rows[
    i < 0
      ? e.key === 'ArrowUp'
        ? rows.length - 1
        : 0
      : (i + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
  ].focus()
})
function position(box: HTMLElement, x: number, y: number) {
  document.body.append(box)
  box.style.left = Math.max(3, Math.min(x, innerWidth - box.offsetWidth - 4)) + 'px'
  box.style.top = Math.max(3, Math.min(y, innerHeight - box.offsetHeight - 4)) + 'px'
}
let selection: string[] = []
function highlight() {
  for (const row of refs.querySelectorAll<HTMLButtonElement>('[data-ref]')) {
    const selected = selection.length ? selection.includes(row.dataset.ref!) : s.branch === row.dataset.ref
    row.classList.toggle('selected', selected)
    row.setAttribute('aria-pressed', String(selected))
  }
}
function actions(e: MouseEvent, ref?: Ref, c?: Commit, pair = false) {
  e.preventDefault()
  showActions(e.currentTarget as HTMLElement, e.clientX, e.clientY, ref, c, pair)
}
function menuTrigger(branch?: string, commit?: string, head = false) {
  if (commit)
    return [...log.querySelectorAll<HTMLElement>('[data-id]')].find((row) => row.dataset.id === commit)
  if (!branch) return
  const rows = [...(popup ?? refs).querySelectorAll<HTMLElement>('[data-ref]')]
  const current = !popup && branch === 'refs/heads/' + s.current
  const exact = rows.find((row) => row.dataset.ref === branch)
  if (head || (!exact && current)) return current ? rows.find((row) => row.dataset.ref === 'HEAD') : undefined
  return exact
}
function showActions(trigger: HTMLElement, x: number, y: number, ref?: Ref, c?: Commit, pair = false) {
  menu?.remove()
  menu = el('div', 'popup menu')
  menu.tabIndex = -1
  const head = trigger.dataset.ref === 'HEAD'
  if (head) menu.dataset.head = 'true'
  if (ref && !pair) menu.dataset.branch = ref.full
  if (c) menu.dataset.commit = c.id
  const rect = trigger.getBoundingClientRect()
  menu.onkeydown = (ev) => {
    if (ev.key === 'ArrowLeft' && popup) {
      menu?.remove()
      menu = undefined
      menuTrigger(ref?.full, c?.id, head)?.focus()
    }
  }
  if (pair) {
    menu.classList.add('pair')
    const [left, right] = selection
    const names = selection.map((id) => s.refs.find((r) => r.full === id)!.name)
    const heading = el('div', 'pair-label', names.join(' → '))
    heading.title = left + ' → ' + right
    menu.append(heading, el('hr'))
    for (const [label, op] of [
      ['比较分支', 'compare'],
      ['显示文件差异', 'files'],
    ]) {
      menu.append(
        button(
          label,
          () => {
            close()
            send('pair', { left, right, op })
          },
          '',
          left + ' → ' + right,
        ),
      )
    }
  } else {
    const current = ref && !ref.remote && ref.name === s.current
    const locked = !!(s.op || s.locked || s.conflicts.length)
    for (const op of ref ? branchOps : commitOps) {
      if (op === 'pushBranch' && ref?.remote) continue
      const group = c && commitGroups.find(([, ops]) => ops[0] === op)
      if (group) menu.append(el('div', 'menu-label', group[0]))
      if (ref && !ref.remote && (op === 'pullRebase' || op === 'pullMerge')) continue
      const label =
        c && op === 'working'
          ? '与本地比较'
          : c && op === 'create'
            ? '新建分支…'
            : caption(op, ref?.name ?? c!.id.slice(0, 9), s.current)
      const item = button(label, () => {
        const origin = popup
          ? header.querySelector<HTMLButtonElement>('.branch')
          : menuTrigger(ref?.full, c?.id, head)
        close()
        origin?.focus({ preventScroll: true })
        send(ref ? 'branch' : 'commit', { ref: ref?.full, id: c?.id, op })
      })
      if (op === 'deleteBranch' && ref?.remote) item.textContent = item.title = '删除远端分支…'
      if (['reset', 'undo', 'drop', 'interactive', 'deleteBranch'].includes(op)) item.classList.add('danger')
      const blocked =
        locked &&
        !['compare', 'working', 'copy', 'context', 'patch', 'parent', 'child', 'browse'].includes(op)
      const noRemote = op === 'pushBranch' && !s.remotes?.length
      const disabled = ref
        ? (current && ['switch', 'switchRebase', 'compare', 'merge', 'rebase'].includes(op)) ||
          (op === 'deleteBranch' && deletionBlock(ref, s.current)) ||
          (!s.head && op === 'compare')
        : (op === 'parent' && !c!.parents.length) ||
          (op === 'child' && !s.commits.some((x) => x.parents.includes(c!.id))) ||
          (op === 'undo' && (s.head !== c!.id || c!.parents.length !== 1)) ||
          (['pick', 'revert'].includes(op) && c!.parents.length > 1)
      if (
        noRemote ||
        blocked ||
        disabled ||
        (c &&
          ((op === 'drop' && c.parents.length !== 1) ||
            (['reset', 'undo', 'reword', 'fixup', 'squash', 'drop', 'interactive', 'push'].includes(op) &&
              (s.current === 'HEAD' || s.op || s.conflicts.length))))
      ) {
        item.disabled = true
        item.title = blocked
          ? '请先完成当前 Git 操作或解决冲突'
          : noRemote
            ? '当前仓库未配置远端'
            : op === 'child'
              ? '当前已加载的记录中没有子提交'
              : '当前选择不支持此操作'
      }
      if (item.disabled && !blocked && !noRemote) {
        if (op === 'parent') item.title = '根提交没有父提交'
        else if (op === 'undo') item.title = '仅可撤消有一个父提交的 HEAD'
        else if (op === 'deleteBranch' && ref) item.title = deletionBlock(ref, s.current)
        else if (current) item.title = '当前分支不支持该操作'
        else if (!s.head) item.title = '仓库尚无当前提交'
        else if (c && c.parents.length > 1) item.title = '合并提交不支持该操作'
        else if (s.current === 'HEAD') item.title = '请先切换到本地分支'
      }
      if (ref && ['compare', 'rebase', 'pushBranch', 'worktree', 'pullRebase', 'deleteBranch'].includes(op))
        menu.append(el('hr'))
      menu.append(item)
    }
    if (ref && locked) menu.append(el('div', 'menu-label warn', '分支写操作已暂停，请先完成操作或解决冲突'))
  }
  const bounds = popup?.getBoundingClientRect()
  position(menu, bounds?.right ?? (pair ? rect.right : x), bounds ? rect.top : y)
  if (bounds && menu.offsetLeft < bounds.right && bounds.left > menu.offsetWidth)
    menu.style.left = bounds.left - menu.offsetWidth + 'px'
  if (!popup) menu.focus({ preventScroll: true })
}
function choose(e: MouseEvent, ref: Ref) {
  if (e.metaKey || e.ctrlKey) {
    selection = selection.includes(ref.full)
      ? selection.filter((x) => x !== ref.full)
      : [...selection.slice(-1), ref.full]
    highlight()
    if (selection.length === 2) flash('已选择 2 个分支，可右键打开比较')
    if (selection.length < 2) send('filter', { ref: selection[0] ?? '' })
  } else {
    selection = [ref.full]
    highlight()
    send('filter', { ref: ref.full })
  }
}
function match(name: string, q: string) {
  let i = -1
  const text = name.toLowerCase()
  return [...q.toLowerCase()].every((c) => (i = text.indexOf(c, i + 1)) !== -1)
}
function trackingLabel(b: HTMLButtonElement, r: Ref) {
  if (!r.upstream || r.remote) return
  if (r.upstreamGone) {
    b.title += ' · 上游 ' + r.upstream + ' 不可用（远端分支可能已删除）'
    b.append(el('small', 'tracking gone', '⚠'))
    return
  }
  const counts = el('small', 'tracking')
  const detail: string[] = []
  for (const [key, arrow, label] of [
    ['ahead', '↑', '领先'],
    ['behind', '↓', '落后'],
  ] as const) {
    const n = r[key]
    if (!n || !Number.isSafeInteger(n) || n < 0) continue
    if (detail.length) counts.append(' ')
    counts.append(el('span', key, arrow + n))
    detail.push(label + ' ' + n)
  }
  if (detail.length) {
    b.title += ' · 相对 ' + r.upstream + ' ' + detail.join('、') + ' 个提交'
    b.append(counts)
  } else if (!r.ahead && !r.behind) b.title += ' · 已与 ' + r.upstream + ' 同步'
}
function branches(box: HTMLElement, q: string, dropdown = false) {
  box.replaceChildren()
  if (!dropdown) {
    for (const [ref, text] of [
      ['', '◎  全部'],
      ['HEAD', s.current === 'HEAD' ? '◉  HEAD' : '◉  HEAD · ' + s.current],
    ]) {
      const b = button(text, () => {
        selection = []
        send('filter', { ref })
      })
      b.dataset.ref = ref
      const current = s.refs.find((r) => !r.remote && r.name === s.current)
      if (ref && current) b.oncontextmenu = (e) => actions(e, current)
      box.append(b)
    }
  }
  for (const [group, list] of groups(s, dropdown)) {
    const visible = list.filter((r) => match(r.name, q))
    if (!visible.length) continue
    const section = el('details')
    section.open = true
    section.append(el('summary', '', dropdown ? group + '  ' + visible.length : group))
    const remotes = new Map<string, HTMLElement>()
    for (const r of visible) {
      let parent: HTMLElement = section
      const remote = dropdown && r.remote ? r.remoteName : undefined
      if (remote) {
        if (!remotes.has(remote)) {
          const folder = el('details')
          folder.open = true
          folder.append(el('summary', '', remote))
          remotes.set(remote, folder)
          section.append(folder)
        }
        parent = remotes.get(remote)!
      }
      const label = (r.remote && dropdown ? '↳  ' : '') + (remote ? r.name.slice(remote.length + 1) : r.name)
      const b = button('', (e) => (dropdown ? actions(e, r) : choose(e, r)), 'branch-row', r.full)
      b.append(el('span', 'branch-name', label))
      trackingLabel(b, r)
      const current = !r.remote && r.name === s.current
      b.prepend(el('span', 'menu-dot ' + (current ? 'current' : r.remote ? 'purple' : '')))
      if (current) b.append(el('small', 'current-label', '当前'))
      b.dataset.ref = r.full
      b.oncontextmenu = (e) =>
        actions(e, r, undefined, !dropdown && selection.length === 2 && selection.includes(r.full))
      if (dropdown) {
        b.prepend(el('span', 'arrow', '›'))
        b.onmouseenter = (e) => actions(e, r)
        b.onkeydown = (e) => {
          if (e.key === 'ArrowRight') {
            b.click()
            menu?.querySelector<HTMLButtonElement>('button:enabled')?.focus()
          }
        }
      }
      parent.append(b)
    }
    box.append(section)
  }
  if (!dropdown) highlight()
  if ((dropdown || q) && !box.querySelector('details'))
    box.append(el('p', 'muted', q ? '没有匹配的分支' : '暂无分支'))
}
function dropdown(e: MouseEvent) {
  if (popup) return close()
  close()
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  popup = el('div', 'popup branches')
  const tools = el('div', 'tools'),
    field = input('搜索分支…'),
    list = el('div', 'scroll')
  tools.append(
    field,
    button(s.busy ? '获取中…' : '↓ Fetch', () => {
      if (!s.busy) send('fetch')
    }),
  )
  list.onscroll = () => menu?.remove()
  popup.append(tools, list)
  field.oninput = () => {
    menu?.remove()
    branches(list, field.value, true)
  }
  branches(list, '', true)
  position(popup, Math.max(4, Math.min(rect.right - 320, innerWidth - 645)), rect.bottom)
  field.focus()
}
function renderHeader() {
  header.replaceChildren()
  const repos = el('select')
  repos.setAttribute('aria-label', '仓库')
  s.repos.forEach((path, i) => {
    const option = new Option(path.split(/[\\/]/).pop(), String(i))
    option.title = path
    repos.add(option)
  })
  repos.selectedIndex = s.index
  repos.title = s.repos[s.index]
  repos.onchange = () => send('repo', { index: repos.selectedIndex })
  header.append(repos, el('span', 'grow'))
  banner.replaceChildren()
  if (s.op || s.conflicts.length)
    banner.append(
      el(
        'span',
        'grow',
        (s.conflicts.length ? '存在未解决的冲突' : s.op + ' 进行中') + ' · 分支写操作已暂停',
      ),
      button('处理冲突（' + s.conflicts.length + '）', () => send('conflicts')),
    )
  const bell = button('', () => toggleNotices(!showing), 'bell', '通知')
  bell.setAttribute('aria-label', '通知')
  bell.setAttribute('aria-expanded', String(showing))
  bell.append(bellIcon())
  if (notices.length) bell.append(el('span', 'badge', String(notices.length)))
  header.append(
    button('⑂  ' + s.current + '  ▾', dropdown, 'branch'),
    button(s.busy ? '获取中…' : '↓ Fetch', () => send('fetch')),
    button('◷ ' + s.auto + ' ▾', () => send('auto')),
    button('↻', () => send('refresh'), '', '刷新'),
    bell,
  )
}
function select(c: Commit) {
  chosen = c.id
  for (const row of log.querySelectorAll('button')) row.classList.toggle('selected', row.dataset.id === c.id)
  detail.replaceChildren(el('p', 'muted', '正在读取提交…'))
  send('detail', { id: c.id })
}
function rows() {
  const q = query.value.toLowerCase()
  const commits = s.commits.filter(
    (c) => (!author.value || c.author === author.value) && (c.title + ' ' + c.id).toLowerCase().includes(q),
  )
  const fragment = commitRows(commits, s.refs, s.head, !q && !author.value, select, (e, c) => {
    select(c)
    actions(e, undefined, c)
  })
  if (!commits.length)
    fragment.append(el('p', 'muted', s.commits.length ? '当前已加载的记录中无匹配项' : '暂无提交'))
  if (s.more) fragment.append(button('再加载 250 条', () => send('more'), 'more'))
  log.replaceChildren(fragment)
  if (commits.length) select(commits.find((c) => c.id === chosen) ?? commits[0])
  else detail.replaceChildren()
}
function info(d: Details) {
  const c = s.commits.find((x) => x.id === chosen)
  if (!c || c.id !== d.id) return
  renderDetails(detail, c, d, (index) => send('diff', { id: c.id, index }))
}
let conflicts: ReturnType<typeof conflictView> | undefined
let comparing: ReturnType<typeof comparisonView> | undefined
function leaveComparison() {
  comparing?.close()
  comparing = undefined
  app.classList.remove('comparing')
}
// A scheduled refresh may land between the first right-click and the menu action.
// Keep the button nodes for equivalent snapshots so a pending click isn't lost.
function refreshMenu(old: LogData) {
  if (!menu?.isConnected) return
  if (menu.classList.contains('pair')) {
    if (selection.length !== 2) close()
    return
  }
  const { branch, commit, head } = menu.dataset
  const before = old.refs.find((r) => r.full === branch)
  const ref = s.refs.find((r) => r.full === branch)
  const c = s.commits.find((row) => row.id === commit)
  const trigger = menuTrigger(branch, commit, !!head)
  if (
    !trigger ||
    (!c && (!before || !ref || ref.oid !== before.oid || ref.remoteName !== before.remoteName))
  ) {
    menu.remove()
    menu = undefined
    return
  }
  const hasChild = (data: LogData) => data.commits.some((row) => row.parents.includes(commit!))
  const sameCommit =
    !c ||
    (old.commits.find((row) => row.id === commit)?.parents.join() === c.parents.join() &&
      hasChild(old) === hasChild(s))
  if (
    sameCommit &&
    old.current === s.current &&
    old.head === s.head &&
    old.op === s.op &&
    old.locked === s.locked &&
    !!old.conflicts.length === !!s.conflicts.length &&
    !!old.remotes?.length === !!s.remotes?.length
  )
    return
  showActions(trigger, menu.offsetLeft, menu.offsetTop, ref, c)
}
search.oninput = () => branches(refs, search.value)
query.oninput = author.onchange = rows
window.addEventListener('message', ({ data: m }) => {
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return
  if (dialogMessage(m)) return
  if (m.type === 'conflicts') {
    if (m.event === 'close') {
      conflicts?.dispose()
      conflicts = undefined
      return
    }
    const d = m.data
    if (
      typeof d?.key !== 'string' ||
      !Array.isArray(d.rows) ||
      !d.rows.every((r: any) => typeof r?.path === 'string' && typeof r.code === 'string')
    )
      return
    close()
    leaveComparison()
    if (conflicts) conflicts.update(d)
    else conflicts = conflictView(d)
    return
  }
  if (m.type === 'toast' && typeof m.message === 'string') return flash(m.message)
  if (m.type === 'notices' && Array.isArray(m.notices)) {
    notices = m.notices
    if (showing) timeline()
    if (s) renderHeader()
    return
  }
  if (m.type === 'empty') {
    if (typeof m.message !== 'string') return
    close()
    leaveComparison()
    app.replaceChildren(
      el('p', 'muted', m.message),
      button('重新加载', () => send('ready')),
    )
    return
  }
  // Ignore transient updates before the first log or after the repository is closed.
  if (m.type !== 'log' && (!s || !app.contains(header))) return
  if (m.type === 'comparison') {
    if (typeof m.key !== 'string') return
    if (
      m.event === 'open' &&
      Array.isArray(m.refs) &&
      m.refs.length === 2 &&
      m.refs.every((ref: Ref) => typeof ref?.name === 'string' && typeof ref.oid === 'string')
    ) {
      close()
      leaveComparison()
      if (showing) toggleNotices(false)
      comparing = comparisonView(m.key, m.refs, leaveComparison)
      app.classList.add('comparing')
      app.append(comparing.root)
    } else if (comparing?.key === m.key) comparing?.receive(m)
    return
  }
  const d = m.data
  if (m.type === 'details') {
    if (
      typeof d?.body === 'string' &&
      Array.isArray(d.branches) &&
      Array.isArray(d.files) &&
      d.files.every((f: FileChange) => typeof f?.path === 'string' && typeof f.status === 'string')
    )
      info(d)
    return
  }
  if (m.type === 'busy') {
    flash('正在获取远端更新…')
    s.busy = true
    const fetch = popup?.querySelector('button')
    if (fetch) fetch.textContent = '获取中…'
    renderHeader()
    return
  }
  if (
    m.type !== 'log' ||
    !d ||
    ![d.repos, d.commits, d.refs, d.conflicts, d.recent].every(Array.isArray) ||
    !d.repos.every((p: unknown) => typeof p === 'string') ||
    !d.commits.every(
      (c: Commit) => typeof c?.id === 'string' && typeof c.date === 'string' && Array.isArray(c.parents),
    ) ||
    !d.refs.every((r: Ref) => typeof r?.name === 'string' && typeof r.full === 'string')
  )
    return
  const old = s
  const changedRepo = old?.repos[old.index] !== d.repos[d.index]
  const validSelection = selection.every((id) => d.refs.some((r: Ref) => r.full === id))
  if (changedRepo || m.openBranches) {
    leaveComparison()
    close()
  }
  s = m.data
  if (changedRepo || old.branch !== s.branch) {
    chosen = ''
    log.scrollTop = 0
  }
  if (changedRepo || !validSelection) selection = []
  if (!selection.length && s.refs.some((r) => r.full === s.branch)) selection = [s.branch]
  if (changedRepo) search.value = query.value = author.value = ''
  if (!app.contains(header)) app.replaceChildren(header, banner, columns)
  renderHeader()
  branches(refs, search.value)
  const previous = author.value
  author.replaceChildren(new Option('全部作者', ''))
  for (const name of new Set(s.commits.map((c) => c.author))) author.add(new Option(name, name))
  author.value = previous
  if (author.selectedIndex === -1) author.selectedIndex = 0
  filters.replaceChildren(query)
  if (s.branch)
    filters.append(
      button(
        (s.refs.find((r) => r.full === s.branch)?.name ?? s.branch) + '  ×',
        () => {
          selection = []
          send('filter', { ref: '' })
        },
        'tag',
      ),
    )
  filters.append(author, el('small', 'muted', s.commits.length + ' 条'))
  const focus = m.focusId && s.commits.find((c) => c.id === m.focusId)
  if (focus) {
    query.value = author.value = ''
    chosen = focus.id
  }
  rows()
  if (focus) log.querySelector('.selected')?.scrollIntoView({ block: 'center' })
  if (m.openBranches) {
    header.querySelector<HTMLButtonElement>('.branch')?.click()
    send('branchesOpened')
  } else {
    if (popup) {
      popup.querySelector('button')!.textContent = s.busy ? '获取中…' : '↓ Fetch'
      branches(popup.querySelector('.scroll')!, popup.querySelector('input')!.value, true)
    }
    refreshMenu(old)
  }
})
send('ready')
