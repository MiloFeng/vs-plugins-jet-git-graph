import { EditorState, StateEffect, StateField, Text } from '@codemirror/state'
import { EditorView, lineNumbers, keymap, highlightActiveLine } from '@codemirror/view'
import {
  history,
  historyKeymap,
  defaultKeymap,
  undo,
  redo,
  invertedEffects,
  isolateHistory,
} from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { tags } from '@lezer/highlight'
import { MergeData, lines, isMergeData } from './model'
import { app, button, el, svg, vscode } from './dom'

type Side = 'left' | 'right'
type Mark = {
  from: number
  to: number
  left?: 'take' | 'ignore'
  right?: 'take' | 'ignore'
  manual?: boolean
  confirmed?: boolean
}
const replace = StateEffect.define<Mark[]>()
const clean = (s: string) => s.replace(/\r\n/g, '\n')
const offset = (doc: Text, line: number) => (line >= doc.lines ? doc.length : doc.line(line + 1).from)
const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--vscode-charts-purple)' },
  { tag: tags.string, color: 'var(--vscode-charts-orange)' },
  { tag: tags.comment, color: 'var(--vscode-descriptionForeground)', fontStyle: 'italic' },
  { tag: tags.number, color: 'var(--vscode-charts-green)' },
  { tag: tags.function(tags.variableName), color: 'var(--vscode-charts-blue)' },
])
function mount(data: MergeData) {
  const chunks = data.blocks
  const sides = { left: lines(clean(data.left)), right: lines(clean(data.right)) }
  const marks = StateField.define<Mark[]>({
    create: (state) => chunks.map((b) => ({ from: offset(state.doc, b.from), to: offset(state.doc, b.to) })),
    update(old, tr) {
      // Grouped keystrokes undo in reverse order. Restore the earliest snapshot last.
      for (let k = tr.effects.length - 1; k >= 0; k--) {
        const e = tr.effects[k]
        if (e.is(replace)) return e.value
      }
      if (!tr.docChanged) return old
      return old.map((m) => {
        // Typing at the start of the next unchanged line must not resolve this hunk.
        const limit = m.to === tr.startState.doc.length ? m.to : Math.max(m.from, m.to - 1)
        const touched = tr.changes.touchesRange(m.from, limit)
        return {
          ...m,
          from: tr.changes.mapPos(m.from, -1),
          to: tr.changes.mapPos(m.to, touched ? 1 : -1),
          manual: m.manual || !!touched,
        }
      })
    },
  })
  const bar = el('header', 'mergebar'),
    count = el('span', 'warn'),
    grid = el('div', 'mergegrid')
  const l = el('div', 'pane'),
    r = el('div', 'pane'),
    mid = el('div', 'pane'),
    lg = el('div', 'ribbon'),
    rg = el('div', 'ribbon')
  const label = (text: string) => el('div', 'label', text)
  grid.append(
    label(
      data.leftLabel ??
        (data.hasLeft === false ? '左侧已删除' : data.rebase ? '变基基线 · Ours' : '本地 · Yours'),
    ),
    el('div'),
    label('合并结果 · 可编辑'),
    el('div'),
    label(
      data.rightLabel ??
        (data.hasRight === false ? '右侧已删除' : data.rebase ? '重放提交 · Theirs' : '目标 · Theirs'),
    ),
    l,
    lg,
    mid,
    rg,
    r,
  )
  app.replaceChildren(bar, grid)
  let dirty = false
  function resolved(event: MessageEvent) {
    if (event.data?.type === 'resume') app.inert = false
    if (event.data?.type === 'resolved' && !dirty) {
      app.inert = true
      vscode.postMessage({ type: 'closeClean' })
    }
  }
  window.addEventListener('message', resolved)
  let frame = 0
  function repaint() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  }
  function editor(parent: HTMLElement, doc: string, write = false) {
    return new EditorView({
      parent,
      doc: clean(doc),
      extensions: [
        EditorView.cspNonce.of(data.nonce),
        lineNumbers(),
        EditorView.lineWrapping,
        /\.[cm]?[jt]sx?$|\.json$|\.vue$/i.test(data.path) ? javascript({ typescript: true, jsx: true }) : [],
        syntaxHighlighting(highlight),
        EditorView.updateListener.of((u) => {
          const changed = u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(replace)))
          if (write && changed) {
            dirty =
              !u.state.doc.eq(initialDoc) ||
              u.state.field(marks).some((m) => !!(m.left || m.right || m.manual || m.confirmed))
            vscode.postMessage({ type: 'draft', dirty })
            syncStatus()
          }
          if (changed || u.geometryChanged) repaint()
        }),
        write
          ? [
              marks,
              history(),
              highlightActiveLine(),
              keymap.of([...historyKeymap, ...defaultKeymap]),
              invertedEffects.of((tr) =>
                tr.docChanged || tr.effects.some((e) => e.is(replace))
                  ? [replace.of(tr.startState.field(marks))]
                  : [],
              ),
            ]
          : [EditorState.readOnly.of(true), EditorView.editable.of(false)],
      ],
    })
  }
  const left = editor(l, data.left),
    right = editor(r, data.right),
    result = editor(mid, data.base, true)
  const initialDoc = result.state.doc
  const current = () => result.state.field(marks)
  const unresolved = (m: Mark, i: number) =>
    (chunks[i].kind === 'both' || m.manual) && !m.confirmed && !(m.left && m.right)
  const remaining = () =>
    current()
      .map((m, i) => (unresolved(m, i) ? i : -1))
      .filter((i) => i >= 0)
  function part(i: number, side: Side) {
    const range = chunks[i][side]
    return sides[side].slice(range.start, range.end).join('')
  }
  function change(ids: number[], side?: Side, ignore = false, all = false) {
    // Controls may outlive their action until the next frame. Read the live
    // CodeMirror state before appending text or recording an undo step.
    if (side && !all) {
      const items = current()
      ids = ids.filter((i) => !items[i][side] && !items[i].manual && !items[i].confirmed)
    }
    // A manual replacement spanning two hunks can collapse their ranges.
    if (all && side && current().some((m, i) => i > 0 && m.from < current()[i - 1].to)) {
      const doc = clean(data[side])
      const offsets = [0]
      for (const line of lines(doc)) offsets.push(offsets[offsets.length - 1] + line.length)
      const next = chunks.map((b) => ({
        from: offsets[b[side].start],
        to: offsets[b[side].end],
        [side]: 'take' as const,
        confirmed: true,
      }))
      result.dispatch({
        changes: { from: 0, to: result.state.doc.length, insert: doc },
        effects: replace.of(next),
        annotations: isolateHistory.of('full'),
      })
      return
    }
    if (!ids.length) return
    const updates = new Set(ids)
    const changes: { from: number; to: number; insert: string }[] = []
    let shift = 0
    const next = current().map((m, i) => {
      const n = { ...m, from: m.from + shift, to: m.to + shift }
      if (!updates.has(i)) return n
      const which = side ?? (chunks[i].kind === 'right' ? 'right' : 'left')
      const other = which === 'left' ? 'right' : 'left'
      n[which] = ignore ? 'ignore' : 'take'
      if (all) n.manual = false
      if (all || chunks[i].kind !== 'both') n[other] = 'ignore'
      if (!ignore) {
        let insert = part(i, which)
        if (!all && m[other] === 'take') {
          const old = result.state.sliceDoc(m.from, m.to)
          insert = old + (old && insert && !old.endsWith('\n') ? '\n' : '') + insert
        }
        changes.push({ from: m.from, to: m.to, insert })
        shift += insert.length - (m.to - m.from)
        n.to = n.from + insert.length
      }
      return n
    })
    result.dispatch({ changes, effects: replace.of(next), annotations: isolateHistory.of('full') })
    repaint()
  }
  function simple() {
    change(
      current().flatMap((m, i) =>
        chunks[i].kind !== 'both' && !m.left && !m.right && !m.manual && !m.confirmed ? [i] : [],
      ),
    )
  }
  let selected = -1
  function jump(delta: number) {
    const ids = remaining()
    if (!ids.length) return
    selected =
      (delta > 0
        ? ids.find((i) => i > selected)
        : ids
            .slice()
            .reverse()
            .find((i) => i < selected)) ?? ids[delta > 0 ? 0 : ids.length - 1]
    const pos = current()[selected].from
    result.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    result.focus()
  }
  function markManual(i: number) {
    if (!current()[i].manual || !unresolved(current()[i], i)) return
    const next = current().map((m, j) => (i === j ? { ...m, confirmed: true } : m))
    result.dispatch({ effects: replace.of(next), annotations: isolateHistory.of('full') })
  }
  const apply = button(
    '应用并标记已解决',
    () => {
      if (remaining().length) return
      simple()
      // CodeMirror normalizes CRLF. Recover the original bytes only for an
      // intact single-side selection, including after undo/redo.
      const text = result.state.doc.toString()
      const items = current()
      const source = (['left', 'right'] as const).find(
        (side) =>
          items.length > 0 &&
          items.every(
            (m) => !m.manual && m[side] === 'take' && m[side === 'left' ? 'right' : 'left'] !== 'take',
          ) &&
          clean(data[side]) === text,
      )
      if (data.leftLabel) app.inert = true
      vscode.postMessage({ type: 'apply', text: source ? data[source] : text, source: source ?? 'manual' })
    },
    'primary',
  )
  bar.append(
    button('✦ 应用非冲突变更', simple),
    button('↑', () => jump(-1), '', '上一处冲突'),
    button('↓', () => jump(1), '', '下一处冲突'),
    button(data.hasLeft === false ? '接受左侧删除' : '全部接受左侧', () =>
      change(
        chunks.map((_, i) => i),
        'left',
        false,
        true,
      ),
    ),
    button(data.hasRight === false ? '接受右侧删除' : '全部接受右侧', () =>
      change(
        chunks.map((_, i) => i),
        'right',
        false,
        true,
      ),
    ),
    button('↶', () => undo(result), '', '撤销'),
    button('↷', () => redo(result), '', '重做'),
    el('span', 'grow'),
    count,
    apply,
  )
  function bounds(view: EditorView, from: number, to: number) {
    const y = view.documentTop - view.scrollDOM.getBoundingClientRect().top
    const start = view.lineBlockAt(from).top + y
    const end = to === view.state.doc.length ? view.contentHeight + y : view.lineBlockAt(to).top + y
    return [start, Math.max(start + 3, from === to ? start + 3 : end)]
  }
  function shade(pane: HTMLElement, from: number, to: number, color: string) {
    if (to <= 0 || from >= pane.clientHeight) return
    const band = el('div', 'shade')
    band.style.top = from + 'px'
    band.style.height = to - from + 'px'
    band.style.backgroundColor = color
    pane.append(band)
  }
  function syncStatus() {
    const n = remaining().length
    count.textContent = n ? n + ' 处冲突待处理' : '✓ 冲突已处理'
    apply.disabled = n > 0
  }
  syncStatus()
  function draw() {
    for (const pane of [l, mid, r]) pane.querySelectorAll('.shade').forEach((node) => node.remove())
    const items = current()
    for (const [side, view, gutter] of [
      ['left', left, lg],
      ['right', right, rg],
    ] as const) {
      const w = gutter.clientWidth,
        h = gutter.clientHeight
      const ribbon = svg('svg', { width: w, height: h })
      gutter.replaceChildren(ribbon)
      let last = -24
      items.forEach((m, i) => {
        const block = chunks[i],
          range = block[side]
        const [a, b] = bounds(view, offset(view.state.doc, range.start), offset(view.state.doc, range.end))
        const [c, d] = bounds(result, m.from, m.to)
        if (Math.max(b, d) < 0 || Math.min(a, c) > h) return
        const [u, v, x, y] = side === 'left' ? [a, b, c, d] : [c, d, a, b]
        const color = unresolved(m, i)
          ? 'var(--vscode-charts-orange)'
          : m[side] || m.confirmed
            ? 'var(--vscode-charts-green)'
            : 'var(--vscode-charts-blue)'
        if (side === 'left') shade(mid, c, d, color)
        if (block.kind !== (side === 'left' ? 'right' : 'left')) shade(side === 'left' ? l : r, a, b, color)
        ribbon.append(
          svg('path', {
            d: `M0 ${u} C${w / 2} ${u} ${w / 2} ${x} ${w} ${x} V${y} C${w / 2} ${y} ${w / 2} ${v} 0 ${v} Z`,
            fill: color,
            'fill-opacity': 0.21,
            stroke: color,
            'stroke-opacity': 0.5,
          }),
        )
        const manual = m.manual && unresolved(m, i)
        if (
          m.confirmed ||
          (manual && side === 'right') ||
          (!manual && (m[side] || (block.kind !== 'both' && block.kind !== side && block.kind !== 'same')))
        )
          return
        const controls = el('div', 'hunk')
        const mark = side === 'left' ? '»' : '«'
        const take = button(
          mark,
          () => change([i], side),
          '',
          '采纳' + (side === 'left' ? '左侧' : '右侧') + ' · ' + (i + 1),
        )
        const skip = button('×', () => change([i], side, true), '', '忽略 · ' + (i + 1))
        if (manual) controls.append(button('✓', () => markManual(i), 'manual', '标记手动已解决 · ' + (i + 1)))
        else controls.append(...(side === 'left' ? [skip, take] : [take, skip]))
        last = Math.max(0, last + 23, Math.min(h - 23, (a + c) / 2))
        controls.style.top = last + 'px'
        gutter.append(controls)
      })
    }
  }
  const views = [left, result, right]
  let source: EditorView | undefined,
    reset = 0
  for (const view of views)
    view.scrollDOM.addEventListener('scroll', () => {
      repaint()
      if (source && source !== view) return
      source = view
      clearTimeout(reset)
      reset = window.setTimeout(() => (source = undefined), 70)
      const dom = view.scrollDOM
      const ratio = dom.scrollTop / Math.max(1, dom.scrollHeight - dom.clientHeight)
      for (const dest of views)
        if (dest !== view) {
          dest.scrollDOM.scrollTop = ratio * (dest.scrollDOM.scrollHeight - dest.scrollDOM.clientHeight)
          dest.scrollDOM.scrollLeft = dom.scrollLeft
        }
    })
  const observer = new ResizeObserver(repaint)
  observer.observe(grid)
  window.addEventListener(
    'pagehide',
    () => {
      window.removeEventListener('message', resolved)
      observer.disconnect()
      clearTimeout(reset)
      cancelAnimationFrame(frame)
      views.forEach((v) => v.destroy())
    },
    { once: true },
  )
  repaint()
}
function initialize(event: MessageEvent<unknown>) {
  if (!isMergeData(event.data)) return
  window.removeEventListener('message', initialize)
  mount(event.data)
}
window.addEventListener('message', initialize)
vscode.postMessage({ type: 'ready' })
