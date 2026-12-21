import { button, el, vscode } from './dom'
import { commitRows, renderDetails } from './historyView'
import { Commit, Ref, FileChange } from './model'

function field(label: string, type = 'search') {
  const input = el('input')
  input.type = type
  input.placeholder = input.title = label
  input.setAttribute('aria-label', label)
  return input
}

export function comparisonView(key: string, refs: Ref[], leave: () => void) {
  const root = el('div', 'comparison')
  const send = (op: string, fields = {}) => vscode.postMessage({ type: 'comparison', key, op, ...fields })
  const bar = el('div', 'tools compare-bar')
  const label = el('strong', '', '比较：' + refs[0].name + ' 和 ' + refs[1].name)
  label.title = refs.map((r) => r.name + ' · ' + r.oid.slice(0, 9)).join(' → ')
  bar.append(
    button('×', leave, '', '关闭比较，返回分支图'),
    label,
    el('span', 'grow'),
    button('显示文件差异', () => send('files')),
  )
  root.append(bar)

  function pane(ref: Ref, side: number) {
    const other = refs[1 - side]
    const row = el('div', 'compare-pane')
    const left = el('section'),
      right = el('section', 'compare-details')
    const filters = el('div', 'tools compare-filters')
    const text = field('文本或哈希'),
      author = el('select'),
      date = field('日期', 'date'),
      path = field('路径：所有')
    text.title = '筛选已加载提交的标题或哈希'
    author.setAttribute('aria-label', '用户')
    author.add(new Option('全部用户', ''))
    path.maxLength = 4096
    path.title = '仓库相对路径，支持 / 和反斜杠，按回车确认。输入 / 清除路径筛选。'
    const note = el('div', 'compare-note')
    note.append(
      el('span', '', '⚠ '),
      '存在于 ',
      el('strong', '', ref.name),
      ' 但不存在于 ',
      el('strong', '', other.name),
      ' 中的提交',
    )
    note.title = note.textContent ?? ''
    const list = el('div', 'scroll log')
    filters.append(text, author, date, path)
    left.append(filters, note, list)
    row.append(left, right)
    root.append(row)
    let commits: Commit[] = [],
      active: Commit | undefined,
      more = false,
      file = '',
      loading = true,
      failure: string | undefined
    const request = (op: string, fields = {}) => send(op, { side, ...fields })

    function clear() {
      active = undefined
      right.replaceChildren(
        el('div', 'placeholder', '选择要查看更改的提交'),
        el('div', 'placeholder', '提交详细信息'),
      )
    }
    function select(c: Commit) {
      active = c
      for (const item of list.querySelectorAll<HTMLButtonElement>('.row'))
        item.classList.toggle('selected', item.dataset.id === c.id)
      right.replaceChildren(el('div', 'placeholder', '正在读取提交…'))
      request('detail', { id: c.id })
    }
    function render() {
      if (failure !== undefined) {
        list.replaceChildren(el('p', 'warn', failure), button('重新加载', reload))
        return
      }
      const q = text.value.trim().toLowerCase()
      const visible = commits.filter(
        (c) =>
          (!q || (c.title + ' ' + c.id).toLowerCase().includes(q)) &&
          (!author.value || c.author === author.value) &&
          (!date.value || c.date.slice(0, 10) === date.value),
      )
      const items = commitRows(visible, refs, '', !q && !author.value && !date.value && !file, select)
      if (active) {
        const selected = Array.from(items.querySelectorAll<HTMLButtonElement>('.row')).find(
          (b) => b.dataset.id === active?.id,
        )
        if (selected) selected.classList.add('selected')
        else clear()
      }
      if (!visible.length) {
        const message = loading
          ? '正在比较…'
          : commits.length || file || q || author.value || date.value
            ? '当前结果中没有匹配的提交'
            : other.name + ' 包含来自 ' + ref.name + ' 的所有提交'
        items.append(el('div', 'placeholder', message))
      }
      if (more) {
        const next = button(
          loading ? '正在加载…' : '再加载 250 条',
          () => {
            loading = true
            next.disabled = true
            next.textContent = '正在加载…'
            request('more')
          },
          'more',
        )
        next.disabled = loading
        items.append(next)
      }
      list.replaceChildren(items)
    }
    function filterPath() {
      const next = path.value.replaceAll('\\', '/').replace(/\/+$/, '')
      path.value = next
      if (next === file) return
      file = next
      reload()
    }
    function reload() {
      failure = undefined
      commits = []
      more = false
      loading = true
      clear()
      render()
      request('path', { path: file })
    }
    path.onchange = filterPath
    path.onkeydown = (e) => {
      if (e.key === 'Enter') filterPath()
    }
    path.oninput = () => {
      if (!path.value) filterPath()
    }
    text.oninput = author.onchange = date.onchange = render
    clear()
    render()
    return (m: any) => {
      if (
        m.event === 'page' &&
        m.path === file &&
        Array.isArray(m.commits) &&
        m.commits.every(
          (c: Commit) =>
            typeof c?.id === 'string' &&
            typeof c.title === 'string' &&
            typeof c.date === 'string' &&
            Array.isArray(c.parents),
        )
      ) {
        loading = false
        failure = undefined
        more = m.more
        if (!m.append) {
          commits = []
          clear()
          list.scrollTop = 0
        }
        commits.push(...m.commits)
        const previous = author.value
        author.replaceChildren(new Option('全部用户', ''))
        for (const name of new Set(commits.map((c) => c.author))) author.add(new Option(name, name))
        author.value = previous
        if (author.selectedIndex < 0) author.selectedIndex = 0
        render()
      } else if (m.event === 'error' && m.path === file) {
        loading = false
        failure = String(m.message || '读取提交失败')
        clear()
        render()
      } else if (
        m.event === 'details' &&
        active &&
        active.id === m.data?.id &&
        Array.isArray(m.data.files) &&
        m.data.files.every((f: FileChange) => typeof f?.path === 'string' && typeof f.status === 'string') &&
        Array.isArray(m.data.branches) &&
        typeof m.data.body === 'string'
      ) {
        const id = active.id
        renderDetails(right, active, m.data, (index) => request('diff', { id, index }))
      } else if (m.event === 'detailError' && active?.id === m.id) {
        right.replaceChildren(el('p', 'warn', String(m.message)))
      }
    }
  }
  const panes = refs.map(pane)
  return {
    root,
    key,
    close: () => {
      root.remove()
      send('close')
    },
    receive: (m: any) => {
      if (m.side === 0 || m.side === 1) panes[m.side](m)
    },
  }
}
