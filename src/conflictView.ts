import { app, button, el, vscode } from './dom'
import type { ConflictList, ConflictRow } from './model'

export function conflictView(initial: ConflictList) {
  const root = el('section', 'conflict-view')
  const bar = el('header'),
    title = el('strong'),
    search = el('input'),
    report = el('details', 'conflict-report')
  const list = el('div', 'conflict-scroll'),
    foot = el('div', 'tools')
  const folded = new Set<boolean>()
  const selected = new Set<string>()
  let data = initial,
    anchor = '',
    menu: HTMLElement | undefined
  let visible: string[] = []
  const send = (op: string, extra = {}) =>
    vscode.postMessage({ type: 'conflicts', key: data.key, op, ...extra })
  const close = () => send('close')
  const hide = () => {
    menu?.remove()
    menu = undefined
  }
  const accept = (side: 'left' | 'right', paths?: string[]) => {
    hide()
    send('accept', paths ? { scope: 'selected', paths, side } : { scope: 'all', side })
  }
  const open = (path: string) => send('open', { scope: 'selected', paths: [path] })
  function highlight() {
    for (const node of list.querySelectorAll<HTMLElement>('.conflict-file'))
      node.setAttribute('aria-selected', String(selected.has(node.title)))
  }
  function select(e: MouseEvent, path: string) {
    if (!e.ctrlKey && !e.metaKey) selected.clear()
    if (e.shiftKey && visible.includes(anchor)) {
      const start = visible.indexOf(anchor),
        end = visible.indexOf(path)
      visible.slice(Math.min(start, end), Math.max(start, end) + 1).forEach((p) => selected.add(p))
    } else {
      if (selected.has(path)) selected.delete(path)
      else selected.add(path)
      anchor = path
    }
    highlight()
  }
  function context(e: MouseEvent, path?: string) {
    e.preventDefault()
    hide()
    if (path && !selected.has(path)) {
      selected.clear()
      selected.add(path)
      anchor = path
      highlight()
    }
    const rows = data.rows.filter((r) => r.code && (!path || selected.has(r.path)))
    if (!rows.length) return
    const paths = path ? rows.map((r) => r.path) : undefined
    menu = el('div', 'popup menu conflict-menu')
    const count = '（' + rows.length + '）'
    if (rows.every((r) => r.code === 'DD'))
      menu.append(button('仅移除冲突记录' + count, () => accept('left', paths)))
    else
      for (const side of ['left', 'right'] as const)
        menu.append(button((path ? '接受 ' : '全部接受 ') + data[side] + count, () => accept(side, paths)))
    root.append(menu)
    menu.style.left = Math.max(3, Math.min(e.clientX, innerWidth - menu.offsetWidth - 4)) + 'px'
    menu.style.top = Math.max(3, Math.min(e.clientY, innerHeight - menu.offsetHeight - 4)) + 'px'
    menu.querySelector('button')?.focus()
  }
  function row(item: ConflictRow) {
    const path = item.path,
      slash = path.lastIndexOf('/')
    const node = el('div', 'conflict-grid conflict-file')
    node.title = path
    const file = el('div', 'conflict-name')
    file.append(el('span', '', path.slice(slash + 1)), el('small', 'muted', path.slice(0, slash + 1) || './'))
    node.append(file)
    if (!item.code) node.append(el('div', 'resolved-result', item.result))
    else {
      node.tabIndex = 0
      node.setAttribute('role', 'option')
      node.onclick = (e) => select(e, path)
      node.oncontextmenu = (e) => context(e, path)
      node.ondblclick = () => open(path)
      node.onkeydown = (e) => {
        if (e.key === 'Enter' && e.target === node) open(path)
      }
      for (const side of ['left', 'right'] as const) {
        const status = el('div', 'conflict-status', item[side])
        const dd = item.code === 'DD'
        if (!item.blocked && (!dd || side === 'right')) {
          const take = button(
            dd ? '移除记录' : '接受',
            (e) => {
              e.stopPropagation()
              accept(side, [path])
            },
            'take',
            dd ? '仅移除冲突记录' : '接受 ' + data[side],
          )
          take.ondblclick = (e) => e.stopPropagation()
          status.append(take)
        }
        node.append(status)
      }
      if (item.blocked) node.append(el('small', 'warn', item.blocked))
    }
    return node
  }
  function render() {
    hide()
    const header = el('div', 'conflict-grid conflict-head')
    for (const text of ['文件', data.left, data.right]) {
      const cell = el('strong', '', text)
      cell.title = text
      header.append(cell)
    }
    const pending = data.rows.filter((r) => r.code)
    const term = search.value.toLowerCase()
    visible = []
    list.replaceChildren(header)
    for (const active of [true, false]) {
      const group = active ? pending : data.rows.filter((r) => !r.code)
      const toggle = button(
        (folded.has(active) ? '▸ ' : '▾ ') + (active ? '未解决' : '已解决') + '（' + group.length + '）',
        () => {
          if (folded.has(active)) folded.delete(active)
          else folded.add(active)
          render()
        },
        'conflict-group',
      )
      if (active) toggle.oncontextmenu = (e) => context(e)
      list.append(toggle)
      if (!folded.has(active))
        for (const item of group) {
          if (!item.path.toLowerCase().includes(term)) continue
          if (active) visible.push(item.path)
          list.append(row(item))
        }
    }
    const showing = new Set(visible)
    for (const p of selected) if (!showing.has(p)) selected.delete(p)
    highlight()
    foot.replaceChildren()
    const label: Record<string, string> = {
      merge: '合并',
      rebase: '变基',
      'cherry-pick': '优选',
      revert: '还原',
    }
    if (data.op) foot.append(button('中止' + label[data.op], () => send('abort'), 'danger'))
    foot.append(el('span', 'grow'), button('关闭', close))
    if (data.op) {
      const go = button('继续' + label[data.op], () => send('continue'), 'primary')
      go.disabled = pending.length > 0
      foot.append(go)
    }
  }
  function update(next: ConflictList) {
    data = next
    title.textContent = title.title = data.title
    report.hidden = !data.report
    const [summary, ...lines] = (data.report || '').split('\n')
    report.replaceChildren(el('summary', '', summary), el('p', '', lines.join('\n')))
    render()
  }
  root.onpointerdown = (e) => {
    if (!menu?.contains(e.target as Node)) hide()
  }
  root.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (menu) hide()
      else close()
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && e.target !== search) {
      e.preventDefault()
      visible.forEach((p) => selected.add(p))
      highlight()
    }
  }
  search.placeholder = '搜索文件或路径'
  search.oninput = render
  list.onscroll = hide
  bar.append(
    title,
    search,
    button('刷新', () => send('refresh')),
    button('×', close, '', '关闭冲突列表'),
  )
  root.append(bar, report, list, foot)
  root.tabIndex = -1
  app.inert = true
  document.body.append(root)
  root.focus()
  update(initial)
  return {
    update,
    dispose() {
      root.remove()
      app.inert = false
    },
  }
}
