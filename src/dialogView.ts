import { button, el, vscode } from './dom'
import { fileTree } from './historyView'
import type { Commit, FileChange, Prompt } from './model'

type Send = (action: string, data?: object) => void

function pushView(
  p: NonNullable<Prompt['push']>,
  body: HTMLElement,
  footer: HTMLElement,
  primary: HTMLButtonElement,
  send: Send,
  error: HTMLElement,
  submit: (action: string) => void,
) {
  const left = el('section'),
    right = el('section'),
    mapping = el('div', 'mapping selected'),
    commits = el('div', 'scroll'),
    remote = el('select'),
    badge = el('small'),
    editor = el('input'),
    target = button(p.target, edit, 'target', '编辑远端分支名')
  const summary = button(p.local + ' →', () => select('', mapping), '', '全部变更 · ' + p.local)
  mapping.onclick = (e) => {
    if (e.target === mapping || e.target === badge) select('', mapping)
  }
  const split = button(
    '▾',
    () => {
      force.hidden = !force.hidden
    },
    'split',
    '更多推送方式',
  )
  const force = button('强制推送', () => submit('force'), 'force danger')
  force.hidden = true
  footer.append(split, force)
  let seq = 0,
    ready = false,
    behind = false,
    editing = false,
    pending = false,
    previous = p.target
  const enable = () => {
    primary.disabled = !ready || editing || pending
    split.disabled = force.disabled = (!ready && !behind) || editing || pending
    force.hidden = true
  }
  const request = (action: string, data: object) => {
    pending = true
    enable()
    error.textContent = ''
    right.replaceChildren(el('p', 'muted', '正在读取变更…'))
    send(action, { seq: ++seq, ...data })
  }
  const preview = (name: string) => {
    ready = behind = false
    badge.textContent = ''
    commits.replaceChildren()
    mapping.classList.add('selected')
    request('preview', { remote: remote.value, target: name })
  }
  function select(id: string, row: HTMLElement) {
    if (editing || !right.querySelector('.files')) return
    left.querySelector('.selected')?.classList.remove('selected')
    row.classList.add('selected')
    request('files', { id })
  }
  function edit() {
    if (editing || pending) return
    editing = true
    editor.value = previous
    editor.removeAttribute('aria-invalid')
    target.replaceWith(editor)
    enable()
    editor.focus()
    editor.select()
  }
  function restore(name: string) {
    editing = false
    previous = target.textContent = name
    target.title = '编辑远端分支名 · ' + name
    editor.replaceWith(target)
  }
  const accept = () => {
    if (!editing || pending) return
    editor.readOnly = true
    preview(editor.value)
  }
  editor.setAttribute('aria-label', '目标分支')
  editor.onblur = accept
  editor.onkeydown = (e) => {
    if (e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      restore(previous)
      preview(previous)
      target.focus()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      accept()
    }
  }
  remote.setAttribute('aria-label', '目标远端')
  for (const name of p.remotes) remote.add(new Option(name, name))
  remote.value = p.remote
  remote.onchange = () => {
    restore(remote.value === p.remote ? p.target : p.local)
    preview(previous)
  }
  mapping.append(summary, remote, ' : ', target, badge)
  left.append(mapping, commits)
  body.classList.add('push-body')
  body.append(left, right)
  primary.onclick = () => submit('submit')
  preview(previous)
  return {
    sequence: () => seq,
    receive(m: any) {
      if (m.seq !== seq) return
      pending = false
      editor.readOnly = false
      if (m.error) {
        error.textContent = m.error
        if (editing) {
          editor.setAttribute('aria-invalid', 'true')
          editor.focus()
        }
        if (!right.querySelector('.files')) {
          ready = behind = false
          right.replaceChildren(button('重新预览', () => preview(editing ? editor.value : previous)))
        }
        enable()
        return
      }
      if (!Array.isArray(m.files)) return
      if (Array.isArray(m.commits)) {
        if (editing) restore(editor.value)
        badge.textContent = m.fresh ? '[新建]' : ''
        ready = m.fresh || m.commits.length > 0
        behind = !ready && m.behind === true
        m.commits.forEach((c: Commit) => {
          const row = button(c.title, () => select(c.id, row), '', c.id.slice(0, 9) + ' · ' + c.title)
          commits.append(row)
        })
        if (behind)
          commits.append(el('p', 'warn', '本地分支落后于目标分支。可从下拉菜单选择强制推送，回退远端历史。'))
        else if (!m.commits.length)
          commits.append(
            el('p', 'muted', m.fresh ? '没有新增提交，可创建远端分支' : '所有提交均已推送到目标分支'),
          )
        if (m.more) commits.append(el('p', 'warn', '仅预览前 250 条，推送将包含完整提交'))
      }
      enable()
      const tree = fileTree(m.files as FileChange[], (index) => send('diff', { seq, index }), true)
      const expand = (open: boolean) => tree.querySelectorAll('details').forEach((d) => (d.open = open))
      const bar = el('div', 'tools', m.files.length + ' 个文件')
      bar.append(
        el('span', 'grow'),
        button('展开', () => expand(true)),
        button('折叠', () => expand(false)),
      )
      right.replaceChildren(bar, tree)
    },
  }
}

let active: { key: string; close: () => void; receive: (m: any) => void } | undefined
export function dialogMessage(m: any) {
  if (m.type === 'dismiss' || m.type === 'promptResult') {
    if (active && m.key === active.key) {
      if (m.type === 'dismiss') active.close()
      else active.receive(m)
    }
    return true
  }
  if (m.type !== 'prompt') return false
  const p: Prompt = m.prompt,
    key = m.key
  if (typeof key !== 'string' || typeof p?.title !== 'string' || active?.key === key) return true
  active?.close()
  const send: Send = (action, data) => vscode.postMessage({ type: 'prompt', key, action, ...data })
  const dialog = el('dialog', p.push ? 'push-dialog' : ''),
    body = el('div', 'modal-body'),
    heading = el('div', 'modal-heading'),
    title = el('strong', '', p.title),
    footer = el('div', 'modal-actions'),
    error = el('div', 'dialog-error'),
    icon = el('span', 'modal-icon')
  const focus = document.activeElement as HTMLElement | null
  let busy = false,
    value = 'ok',
    push: ReturnType<typeof pushView> | undefined
  const cancel = button('取消', () => {
    if (!busy) send('cancel')
  })
  cancel.autofocus = true
  const primary = button(p.push ? '推送' : p.label || '确认', () => submit('submit'))
  function submit(action: string, index?: number) {
    if (busy) return
    busy = true
    error.textContent = ''
    dialog.querySelectorAll('button,input,select').forEach((node) => node.setAttribute('disabled', ''))
    if (p.push || p.label === '强制推送') primary.textContent = '推送中…'
    send(action, { value, index, seq: push?.sequence() })
  }
  const danger = (on: boolean) => {
    dialog.classList.toggle('danger', on)
    icon.textContent = on ? '⚠' : '⑂'
  }
  danger(!!p.danger)
  dialog.setAttribute('aria-label', p.title)
  error.setAttribute('role', 'alert')
  const root = el('div', 'muted', p.root)
  root.title = p.root
  const labels = el('div')
  labels.append(title, root)
  heading.append(icon, labels)
  footer.append(cancel, primary)
  dialog.append(heading, body, error, footer)
  if (p.to) {
    const flow = el('div', 'modal-flow')
    const card = (label: string, text: string) => {
      const box = el('div')
      box.append(el('small', '', label), el('strong', '', text))
      return box
    }
    const checkout = p.title.startsWith('签出 ')
    if (p.from) flow.append(card(checkout ? '当前分支' : '源', p.from), el('span', '', '→'))
    flow.append(card(p.from ? (checkout ? '签出到' : '目标') : '操作对象', p.to))
    body.append(flow)
  }
  if (p.info) body.append(el('div', 'callout', p.info))
  const field = el('input')
  if (p.push) push = pushView(p.push, body, footer, primary, send, error, submit)
  else if (p.options) {
    primary.remove()
    const options = p.options
    field.placeholder = '搜索…'
    const list = el('div', 'scroll choices')
    const render = () => {
      list.replaceChildren()
      const q = field.value.toLowerCase()
      options.forEach((text, index) => {
        if (text.toLowerCase().includes(q)) list.append(button(text, () => submit('submit', index)))
      })
    }
    field.oninput = render
    if (options.length > 6) body.append(field)
    body.append(list)
    render()
  } else if (p.input === 'reset') {
    value = 'soft'
    for (const [mode, info] of [
      ['Soft', '保留工作区和暂存区'],
      ['Mixed', '保留工作区，重置暂存区'],
      ['Hard', '覆盖工作区和暂存区'],
    ]) {
      const label = el('label', 'reset-mode'),
        radio = el('input')
      radio.type = 'radio'
      radio.name = 'mode'
      radio.checked = mode === 'Soft'
      radio.onchange = () => {
        value = mode.toLowerCase()
        danger(value === 'hard')
      }
      label.append(radio, el('strong', '', mode), info)
      body.append(label)
    }
  } else if (p.input) {
    field.value = p.initial ?? ''
    field.placeholder = {
      create: '新本地分支名',
      tag: '标记名',
      reword: '新提交标题',
      minutes: '间隔（分钟）',
      worktree: '绝对路径',
    }[p.input]
    field.setAttribute('aria-label', field.placeholder)
    const input = el('div', 'modal-field')
    input.append(field)
    if (p.input === 'worktree') input.append(button('选择目录…', () => send('directory')))
    body.append(input)
    const update = () => {
      value = field.value
      primary.disabled = !value.trim() || (p.input === 'reword' && value === p.initial)
      error.textContent = ''
    }
    field.oninput = update
    field.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.repeat) return
      e.preventDefault()
      primary.click()
    }
    update()
  }
  active = {
    key,
    close() {
      active = undefined
      dialog.close()
      dialog.remove()
      focus?.focus({ preventScroll: true })
    },
    receive(m) {
      if (push) {
        if (!busy) push.receive(m)
        return
      }
      if (m.error) {
        error.textContent = m.error
        busy = false
        dialog.querySelectorAll('[disabled]').forEach((n) => n.removeAttribute('disabled'))
        field.focus()
      }
      if (typeof m.path === 'string') {
        field.value = m.path
        field.dispatchEvent(new Event('input'))
      }
    },
  }
  dialog.oncancel = (e) => {
    e.preventDefault()
    cancel.click()
  }
  dialog.onclick = (e) => {
    const r = dialog.getBoundingClientRect()
    if (
      e.target === dialog &&
      (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    )
      cancel.click()
  }
  dialog.onkeydown = (e) => {
    e.stopPropagation()
    if (busy) {
      e.preventDefault()
      return
    }
    if (e.key === 'Tab') {
      const nodes = [
        ...dialog.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,summary'),
      ].filter((n) => n.offsetHeight)
      const i = nodes.indexOf(document.activeElement as HTMLElement)
      e.preventDefault()
      nodes[(i + (e.shiftKey ? -1 : 1) + nodes.length) % nodes.length]?.focus()
    }
  }
  document.body.append(dialog)
  dialog.showModal()
  cancel.focus()
  return true
}
