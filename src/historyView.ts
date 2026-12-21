import { button, el, svg } from './dom'
import { Commit, Ref, Details, FileChange, graph } from './model'

export function commitRows(
  commits: Commit[],
  refs: Ref[],
  head: string,
  drawLines: boolean,
  select: (commit: Commit) => void,
  context?: (event: MouseEvent, commit: Commit) => void,
) {
  const ids = new Set(commits.map((c) => c.id))
  // A comparison stops at the common history. Do not draw dangling lanes into that history.
  const layout = graph(
    head
      ? commits
      : commits.map((c) => ({ ...c, parents: drawLines ? c.parents.filter((p) => ids.has(p)) : [] })),
  )
  const width = 16 * Math.max(2, ...layout.map((x) => x.width)) + 6
  const color = (lane: number) =>
    'var(--vscode-charts-' +
    ['blue', 'green', 'orange', 'purple', 'yellow', 'red'][lane % 6] +
    ',var(--vscode-foreground))'
  const labels = new Map<string, HTMLElement[]>()
  for (const r of refs) {
    const a = labels.get(r.oid) ?? []
    a.push(el('span', r.remote ? 'tag remote' : 'tag', r.name))
    labels.set(r.oid, a)
  }
  const fragment = document.createDocumentFragment()
  commits.forEach((c, i) => {
    const { col, edges } = layout[i],
      x = (v: number) => v * 16 + 10
    const diagram = svg('svg', { width, height: 26 })
    if (drawLines) {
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
    diagram.append(svg('circle', { cx: x(col), cy: 13, r: c.id === head ? 5 : 3.7, fill: color(col) }))
    const row = button('', () => select(c), 'row', c.title + ' · ' + c.id)
    row.dataset.id = c.id
    if (context) row.oncontextmenu = (e) => context(e, c)
    const title = el('span', 'title')
    if (c.id === head) title.append(el('span', 'tag head', 'HEAD'))
    title.append(...(labels.get(c.id) ?? []), document.createTextNode(c.title))
    row.append(
      diagram,
      title,
      el('span', 'author', c.author),
      el('time', '', head ? c.date.slice(2, 10) : c.date.slice(0, 16).replace('T', ' ')),
    )
    fragment.append(row)
  })
  return fragment
}

export function renderDetails(detail: HTMLElement, c: Commit, d: Details, diff: (index: number) => void) {
  const tree = fileTree(d.files, diff)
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

export function fileTree(files: FileChange[], diff: (index: number) => void, counts = false) {
  const totals = new Map<HTMLElement, number>()
  const tree = el('div', 'scroll files'),
    dirs = new Map<string, HTMLElement>([['', tree]])
  files.forEach((file, index) => {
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
      if (counts) totals.set(parent, (totals.get(parent) ?? 0) + 1)
    }
    parent.append(button(file.status + '   ' + name, () => diff(index), 'file ' + file.status, file.path))
  })
  for (const [folder, count] of totals)
    folder.firstElementChild?.append(el('small', '', '  ' + count + ' 个文件'))
  return tree
}
