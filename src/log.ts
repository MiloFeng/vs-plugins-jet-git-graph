import { app, button, el, vscode } from './dom'
import { commitRows, renderDetails } from './historyView'
import { comparisonView } from './compareView'
import { LogData, Ref, Details, FileChange, Commit, branchOps, commitOps, caption, groups } from './model'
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
  if (e.key === 'Escape') close()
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
  menu?.remove()
  menu = el('div', 'popup menu')
  menu.tabIndex = -1
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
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
    for (const op of ref ? branchOps : commitOps) {
      if (ref && !ref.remote && (op === 'pullRebase' || op === 'pullMerge')) continue
      const label =
        c && op === 'working'
          ? '与本地比较'
          : c && op === 'create'
            ? '新建分支…'
            : caption(op, ref?.name ?? c!.id.slice(0, 9), s.current)
      const item = button(label, () => {
        close()
        send(ref ? 'branch' : 'commit', { ref: ref?.full, id: c?.id, op })
      })
      const blocked = ref && (s.op || s.locked || s.conflicts.length) && op !== 'compare' && op !== 'working'
      const disabled = ref
        ? (current && ['switch', 'switchRebase', 'compare', 'merge', 'rebase'].includes(op)) ||
          (op === 'deleteBranch' && (current || ref.remote)) ||
          (!s.head && op === 'compare')
        : (op === 'parent' && !c!.parents.length) ||
          (op === 'child' && !s.commits.some((x) => x.parents.includes(c!.id))) ||
          (op === 'undo' && (s.head !== c!.id || c!.parents.length !== 1)) ||
          (['pick', 'revert'].includes(op) && c!.parents.length > 1)
      if (
        blocked ||
        disabled ||
        (c &&
          ((op === 'drop' && c.parents.length !== 1) ||
            (['undo', 'reword', 'fixup', 'squash', 'drop', 'interactive', 'push'].includes(op) &&
              (s.current === 'HEAD' || s.op || s.conflicts.length))))
      ) {
        item.disabled = true
        item.title = blocked
          ? '请先完成当前 Git 操作或解决冲突'
          : op === 'child'
            ? '当前已加载的记录中没有子提交'
            : '当前选择不支持此操作'
      }
      if (
        [
          'compare',
          'rebase',
          'worktree',
          'pullRebase',
          'deleteBranch',
          'detach',
          'reset',
          'reword',
          'tag',
          'child',
        ].includes(op) ||
        (c && op === 'create')
      )
        menu.append(el('hr'))
      menu.append(item)
    }
  }
  const bounds = popup?.getBoundingClientRect()
  position(menu, bounds?.right ?? (pair ? rect.right : e.clientX), bounds ? rect.top : e.clientY)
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
      const b = button(
        (r.remote ? '↳  ' : r.name === s.current ? '◆  ' : '⑂  ') +
          (remote ? r.name.slice(remote.length + 1) : r.name),
        (e) => (dropdown ? actions(e, r) : choose(e, r)),
        '',
        r.full,
      )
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
  if (s.op || s.conflicts.length)
    header.append(
      button('⚠ ' + (s.op || '冲突') + ' · ' + s.conflicts.length, () => send('conflicts'), 'warn'),
    )
  header.append(
    button('⑂  ' + s.current + '  ▾', dropdown, 'branch'),
    button(s.busy ? '获取中…' : '↓ Fetch', () => send('fetch')),
    button('◷ ' + s.auto + ' ▾', () => send('auto')),
    button('↻', () => send('refresh'), '', '刷新'),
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
let comparing: ReturnType<typeof comparisonView> | undefined
function leaveComparison() {
  comparing?.close()
  comparing = undefined
  app.classList.remove('comparing')
}
search.oninput = () => branches(refs, search.value)
query.oninput = author.onchange = rows
window.addEventListener('message', ({ data: m }) => {
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return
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
    !d.refs.every((r: Ref) => typeof r?.name === 'string')
  )
    return
  const keepPair = menu?.classList.contains('pair') && selection.length === 2
  const open = popup?.querySelector('input')
  const old = s
  const changedRepo = old?.repos[old.index] !== d.repos[d.index]
  const validSelection = selection.every((id) => d.refs.some((r: Ref) => r.full === id))
  if (changedRepo || m.openBranches) leaveComparison()
  if (changedRepo || !keepPair || !validSelection) close()
  s = m.data
  if (changedRepo || old.branch !== s.branch) {
    chosen = ''
    log.scrollTop = 0
  }
  if (changedRepo || !validSelection) selection = []
  if (!selection.length && s.refs.some((r) => r.full === s.branch)) selection = [s.branch]
  if (changedRepo) search.value = query.value = author.value = ''
  if (!app.contains(header)) app.replaceChildren(header, columns)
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
  if (m.openBranches || (open && !changedRepo)) {
    header.querySelector<HTMLButtonElement>('.branch')?.click()
    const field = popup?.querySelector('input')
    if (field && open && !changedRepo) {
      field.value = open.value
      field.dispatchEvent(new Event('input'))
    }
    send('branchesOpened')
  }
})
send('ready')
