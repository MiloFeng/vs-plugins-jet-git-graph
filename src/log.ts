import { app, button, el, svg, vscode } from './dom'
import {
  LogData,
  Ref,
  Details,
  FileChange,
  Commit,
  branchOps,
  commitOps,
  caption,
  groups,
  graph,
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
function close() {
  menu?.remove()
  popup?.remove()
  menu = popup = undefined
}
document.addEventListener('pointerdown', (e) => {
  if (!menu?.contains(e.target as Node) && !popup?.contains(e.target as Node)) close()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close()
})
function position(box: HTMLElement, x: number, y: number) {
  document.body.append(box)
  box.style.left = Math.max(3, Math.min(x, innerWidth - box.offsetWidth - 4)) + 'px'
  box.style.top = Math.max(3, Math.min(y, innerHeight - box.offsetHeight - 4)) + 'px'
}
function actions(e: MouseEvent, ref?: Ref, c?: Commit) {
  e.preventDefault()
  menu?.remove()
  menu = el('div', 'popup menu')
  for (const op of ref ? branchOps : commitOps) {
    menu.append(
      button(caption(op, ref?.name ?? c!.id.slice(0, 9), s.current), () => {
        close()
        send(ref ? 'branch' : 'commit', { ref: ref?.full, id: c?.id, op })
      }),
    )
  }
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  position(menu, popup ? rect.right : e.clientX, popup ? rect.top : e.clientY)
  if (popup && menu.offsetLeft < rect.right && rect.left > menu.offsetWidth)
    menu.style.left = rect.left - menu.offsetWidth + 'px'
}
function match(name: string, q: string) {
  let i = -1
  return [...q.toLowerCase()].every((c) => (i = name.toLowerCase().indexOf(c, i + 1)) !== -1)
}
function branches(box: HTMLElement, q: string, dropdown = false) {
  box.replaceChildren()
  if (!dropdown) {
    for (const [ref, text] of [
      ['', '◎  全部'],
      ['HEAD', '◉  HEAD · ' + s.current],
    ]) {
      const b = button(text, () => send('filter', { ref }), s.branch === ref ? 'selected' : '')
      const current = s.refs.find((r) => !r.remote && r.name === s.current)
      if (ref && current) b.oncontextmenu = (e) => actions(e, current)
      box.append(b)
    }
  }
  for (const [group, list] of groups(s)) {
    const visible = list.filter((r) => match(r.name, q))
    if (!visible.length) continue
    const section = el('details')
    section.open = true
    section.append(el('summary', '', group + '  ' + visible.length))
    for (const r of visible) {
      const b = button(
        (r.remote ? '↳  ' : r.name === s.current ? '◆  ' : '⑂  ') + r.name,
        (e) => (dropdown ? actions(e, r) : send('filter', { ref: r.full })),
        !dropdown && s.branch === r.full ? 'selected' : '',
        r.full,
      )
      b.oncontextmenu = (e) => actions(e, r)
      if (dropdown) b.onmouseenter = (e) => actions(e, r)
      section.append(b)
    }
    box.append(section)
  }
}
function dropdown(e: MouseEvent) {
  close()
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  popup = el('div', 'popup branches')
  const tools = el('div', 'tools'),
    field = input('搜索分支…'),
    list = el('div', 'scroll')
  tools.append(
    field,
    button('↓ Fetch', () => {
      close()
      send('fetch')
    }),
  )
  popup.append(tools, list)
  field.oninput = () => {
    menu?.remove()
    branches(list, field.value, true)
  }
  branches(list, '', true)
  position(popup, rect.right - 320, rect.bottom)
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
  const layout = graph(commits)
  const width = 16 * Math.max(2, ...layout.map((x) => x.width)) + 6
  const color = (lane: number) =>
    'var(--vscode-charts-' +
    ['blue', 'green', 'orange', 'purple', 'yellow', 'red'][lane % 6] +
    ',var(--vscode-foreground))'
  const labels = new Map<string, HTMLElement[]>()
  for (const r of s.refs) {
    const a = labels.get(r.oid) ?? []
    a.push(el('span', r.remote ? 'tag remote' : 'tag', r.name))
    labels.set(r.oid, a)
  }
  const fragment = document.createDocumentFragment()
  commits.forEach((c, i) => {
    const { col, edges } = layout[i],
      x = (v: number) => v * 16 + 10
    const diagram = svg('svg', { width, height: 26 })
    if (!q && !author.value) {
      if (i && layout[i - 1].edges.some(([, j]) => j === col))
        diagram.append(svg('path', { d: 'M' + x(col) + ' 0v13', stroke: color(col) }))
      for (const [a, b] of edges) {
        const start = a === col ? 13 : 0
        diagram.append(
          svg('path', {
            d: `M${x(a)} ${start} C${x(a)} 21 ${x(b)} 17 ${x(b)} 26`,
            stroke: color(b),
            fill: 'none',
            'stroke-width': 1.6,
          }),
        )
      }
    }
    diagram.append(svg('circle', { cx: x(col), cy: 13, r: c.id === s.head ? 5 : 3.7, fill: color(col) }))
    const row = button('', () => select(c), 'row', c.title + ' · ' + c.id)
    row.dataset.id = c.id
    row.oncontextmenu = (e) => {
      select(c)
      actions(e, undefined, c)
    }
    const title = el('span', 'title')
    if (c.id === s.head) title.append(el('span', 'tag head', 'HEAD'))
    title.append(...(labels.get(c.id) ?? []), document.createTextNode(c.title))
    row.append(diagram, title, el('span', 'author', c.author), el('time', '', c.date.slice(2, 10)))
    fragment.append(row)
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
  const tree = el('div', 'scroll files'),
    dirs = new Map<string, HTMLElement>([['', tree]])
  d.files.forEach((file, index) => {
    const parts = file.path.split('/'),
      name = parts.pop()
    let key = '',
      parent: HTMLElement = tree
    for (const part of parts) {
      key += '/' + part
      if (!dirs.has(key)) {
        const folder = el('details')
        folder.open = true
        folder.append(el('summary', '', part))
        parent.append(folder)
        dirs.set(key, folder)
      }
      parent = dirs.get(key)!
    }
    parent.append(
      button(
        file.status + '   ' + name,
        () => send('diff', { id: c.id, index }),
        'file ' + file.status,
        file.path,
      ),
    )
  })
  const meta = el('div', 'meta')
  meta.append(
    el('strong', '', c.id.slice(0, 9) + '  ·  ' + c.author),
    el('div', 'muted', c.email + ' · ' + new Date(c.date).toLocaleString()),
    el('p', '', d.body.trim()),
    el('div', 'muted', d.branches.join('  ·  ')),
  )
  detail.replaceChildren(
    el('div', 'tools', '变更文件  ' + d.files.length + '    ·    单击查看 Diff'),
    tree,
    meta,
  )
}
search.oninput = () => branches(refs, search.value)
query.oninput = author.onchange = rows
window.addEventListener('message', ({ data: m }) => {
  if (!m || typeof m !== 'object' || typeof m.type !== 'string') return
  if (m.type === 'empty') {
    if (typeof m.message !== 'string') return
    close()
    app.replaceChildren(
      el('p', 'muted', m.message),
      button('重新加载', () => send('ready')),
    )
    return
  }
  // Ignore transient updates before the first log or after the repository is closed.
  if (m.type !== 'log' && (!s || !app.contains(header))) return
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
  close()
  const old = s
  s = m.data
  if (old?.index !== s.index || old.branch !== s.branch) {
    chosen = ''
    log.scrollTop = 0
  }
  if (old?.index !== s.index) search.value = query.value = author.value = ''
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
        () => send('filter', { ref: '' }),
        'tag',
      ),
    )
  filters.append(author, el('small', 'muted', s.commits.length + ' 条'))
  rows()
})
send('ready')
