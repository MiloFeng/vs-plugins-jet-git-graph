const { devNull } = require('node:os')
process.env.GIT_CONFIG_GLOBAL = devNull
process.env.GIT_CONFIG_NOSYSTEM = '1'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Repo, conflict, safePath, hash } = require('../.build/git')
const { graph, blocks, edits } = require('../.build/model')
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jetgit-'))
  const r = new Repo(root),
    g = (...args) => r.git(args)
  t.after(async () => {
    r.dispose()
    await fs.rm(root, { recursive: true, force: true })
  })
  await g('init', '-b', 'main')
  await g('config', 'user.name', '<svg onload=alert(1)>')
  await g('config', 'user.email', 'test@example.org')
  await g('config', 'commit.gpgsign', 'false')
  await g('config', 'core.hooksPath', path.join(root, 'empty-hooks'))
  const write = async (text, file = 'a.js') => fs.writeFile(path.join(root, file), text)
  const commit = async (text, file = 'a.js') => {
    await write(text, file)
    await g('add', '--', file)
    await g('commit', '-m', '<script>test</script>')
    return (await r.overview()).head
  }
  const id = await commit('base\n2\n3\n4\n')
  return { r, g, write, commit, id, root }
}
test('路径、修订号与选项边界', async (t) => {
  const { r, root } = await fixture(t)
  for (const s of ['../foo', 'a/../x', '/x', '.git/config', 'C:\\x', 'x\0', 'a\\b'])
    assert.throws(() => safePath(root, s))
  for (const s of ['-x', 'main', '0'.repeat(41)]) assert.throws(() => hash(s))
  for (const s of ['--detach', '@{-1}', '..', 'bad name', 'HEAD']) await assert.rejects(r.name(s))
  await r.exclusive(() => assert.rejects(r.fetch(true), /进行中/))
})
test('分支创建、日志、重命名、根提交、只读内容与软混硬重置', async (t) => {
  const { r, g, id, commit, root } = await fixture(t)
  const s = await r.overview()
  await r.change(s, 'create', s.refs[0], 'topic/a')
  await fs.rename(path.join(root, 'a.js'), path.join(root, '-foo [1]'))
  await g('add', '-A')
  await g('commit', '-m', 'rename')
  const list = await r.log(await r.overview(), '', 100)
  assert.equal(list.length, 2)
  assert.equal((await r.details(list[0])).files[0].status, 'R')
  assert.equal((await r.details(list[1])).files[0].status, 'A')
  assert.match(await r.content(list[0].id, '-foo [1]'), /^base/)
  await assert.rejects(r.change(s, 'switch', s.refs[0]))
  for (const mode of ['soft', 'mixed', 'hard']) {
    await r.change(await r.overview(), 'reset', id, mode)
    assert.equal((await r.overview()).head, id)
  }
  await r.change(await r.overview(), 'switch', s.refs[0])
  assert.equal((await r.overview()).current, 'main')
})
test('隔离本地远端 Fetch、远端跟踪签出、指定分支过滤', async (t) => {
  const a = await fixture(t),
    b = await fixture(t)
  await a.g('switch', '-c', 'feature/x')
  await a.commit('remote')
  await b.g('remote', 'add', 'origin', a.root)
  assert.equal(await b.r.fetch(true), true)
  const s = await b.r.overview(),
    ref = s.refs.find((x) => x.name === 'origin/feature/x')
  await b.r.change(s, 'switch', ref)
  assert.equal((await b.g('rev-parse', '--abbrev-ref', '@{u}')).trim(), ref.name)
  assert.equal((await b.r.log(s, ref.full, 1))[0].id, ref.oid)
})
for (const op of ['merge', 'rebase', 'pick']) {
  test(op + ' 冲突检测、跳过后台 Fetch、三方快照、暂存与继续', async (t) => {
    const { r, g, id, commit } = await fixture(t)
    await g('switch', '-c', 'topic')
    const other = await commit('theirs\n2\n3\n4\n')
    await g('switch', 'main')
    await commit('ours\n2\n3\nextra\n')
    const s = await r.overview()
    await assert.rejects(r.change(s, op, op === 'pick' ? other : s.refs.find((x) => x.name === 'topic')))
    assert.deepEqual((await r.state()).conflicts, ['a.js'])
    assert.equal(await r.fetch(true), false)
    const c = await conflict(r, 'a.js')
    assert.deepEqual(
      c.blocks.map((b) => b.kind),
      ['both', op === 'rebase' ? 'right' : 'left'],
    )
    await assert.rejects(c.apply('bad', () => true))
    await c.apply('merged\n2\n3\nextra\n', () => false)
    assert.deepEqual((await r.state()).conflicts, [])
    const { key } = await r.finishSnapshot()
    await r.finish(op === 'pick' ? 'cherry-pick' : op, false, undefined, { key, valid: () => true })
    assert.equal((await r.state()).op, '')
    assert.match(await g('show', 'HEAD:a.js'), /^merged/)
  })
}
async function emptyPick(t, queue = false) {
  const { r, g, commit, write } = await fixture(t)
  await g('switch', '-c', 'topic')
  const first = await commit('theirs\n')
  const rest = queue ? [await commit('next\n', 'next.js')] : []
  await g('switch', 'main')
  const head = await commit('ours\n')
  await assert.rejects(g('cherry-pick', '--', first, ...rest))
  await assert.rejects(r.finish('cherry-pick', false), /仍有冲突/)
  const c = await conflict(r, 'a.js')
  await c.apply(c.left, () => false)
  const plan = await r.cherryPickPlan()
  assert.deepEqual(plan, { head, commit: first, empty: true })
  return { r, g, write, plan }
}
test('TC-16b 选择本地后跳过空优选，不生成空提交', async (t) => {
  const { r, g, plan } = await emptyPick(t)
  await r.finish('cherry-pick', false, plan)
  assert.equal((await r.state()).op, '')
  assert.equal((await g('rev-parse', 'HEAD')).trim(), plan.head)
  assert.equal(await g('status', '--porcelain'), '')
})
test('TC-16b 跳过只影响当前空提交，后续优选仍继续', async (t) => {
  const { r, g, plan } = await emptyPick(t, true)
  await r.finish('cherry-pick', false, plan)
  assert.equal((await r.state()).op, '')
  assert.equal((await g('rev-parse', 'HEAD^')).trim(), plan.head)
  assert.equal(await g('show', 'HEAD:next.js'), 'next\n')
  assert.equal(await g('show', 'HEAD:a.js'), 'ours\n')
})
test('TC-16b 确认前外部改动不会被跳过或误提交', async (t) => {
  const { r, g, plan, write } = await emptyPick(t)
  await write('late edit\n')
  await assert.rejects(r.finish('cherry-pick', false, plan), /未暂存/)
  await g('add', '--', 'a.js')
  await assert.rejects(r.finish('cherry-pick', false, plan), /状态已变化/)
  assert.equal(await g('show', ':a.js'), 'late edit\n')
  assert.equal((await r.state()).op, 'cherry-pick')
  const next = await r.cherryPickPlan()
  assert.equal(next.empty, false)
  await r.finish('cherry-pick', false, next)
  assert.equal(await g('show', 'HEAD:a.js'), 'late edit\n')
})
test('外部编辑拦截与中止', async (t) => {
  const { r, g, commit, write } = await fixture(t)
  await g('switch', '-c', 'x')
  await commit('new')
  await g('switch', 'main')
  await commit('mine')
  await assert.rejects(g('merge', 'x'))
  const c = await conflict(r, 'a.js')
  await write('external')
  await assert.rejects(
    c.apply('lost', () => false),
    /外部修改/,
  )
  const { key } = await r.finishSnapshot()
  await r.finish('merge', true, undefined, { key, valid: () => true })
  assert.equal((await r.state()).op, '')
})
test('DAG 分叉汇合与同侧插入', () => {
  const rows = graph([
    { id: 'A', parents: ['B', 'C'] },
    { id: 'B', parents: ['D'] },
    { id: 'C', parents: ['D'] },
    { id: 'D', parents: [] },
  ])
  assert.deepEqual(rows[0].edges, [
    [0, 0],
    [0, 1],
  ])
  assert.deepEqual(rows[2].edges, [
    [0, 0],
    [1, 0],
  ])
  const a = edits('@@ -0,0 +1 @@\n+hello')
  assert.equal(blocks(a, a, 'hello', 'hello')[0].kind, 'same')
})
test('还原提交产生反向提交，索引锁阻止自动获取', async (t) => {
  const { r, commit, root, g } = await fixture(t)
  const id = await commit('revert me')
  await r.change(await r.overview(), 'revert', id)
  assert.match(await g('show', 'HEAD:a.js'), /^base/)
  await fs.writeFile(path.join(root, '.git', 'index.lock'), '')
  assert.equal(await r.fetch(true), false)
})
test('新增冲突、删除冲突和特殊路径按单文件解决', async (t) => {
  const { r, g, write, root } = await fixture(t)
  const name = '-特殊 [a] * 文件'
  await g('switch', '-c', 'x')
  await write('new', name)
  await g('rm', 'a.js')
  await g('add', '--', name)
  await g('commit', '-m', 'right')
  await g('switch', 'main')
  await write('left', name)
  await write('local change')
  await g('add', '--', name, 'a.js')
  await g('commit', '-m', 'left')
  await assert.rejects(g('merge', 'x'))
  const first = await conflict(r, name)
  assert.equal(first.base, '')
  assert.equal(first.blocks[0].kind, 'both')
  await first.apply(first.right, () => false)
  assert.deepEqual((await r.state()).conflicts, ['a.js'])
  const second = await conflict(r, 'a.js')
  assert.equal(second.hasRight, false)
  await second.apply(null, () => false)
  assert.deepEqual((await r.state()).conflicts, [])
  await assert.rejects(fs.stat(path.join(root, 'a.js')))
})
test('拒绝符号链接与过期索引', async (t) => {
  const { r, g, root, commit } = await fixture(t)
  await g('switch', '-c', 'x')
  await commit('new')
  await g('switch', 'main')
  await commit('mine')
  await assert.rejects(g('merge', 'x'))
  const c = await conflict(r, 'a.js')
  await g('add', 'a.js')
  await assert.rejects(
    c.apply('overwrite', () => false),
    /暂存区/,
  )
  if (process.platform !== 'win32') {
    await fs.symlink('a.js', path.join(root, 'link'))
    await assert.rejects(conflict(r, 'link'), /普通文本/)
  }
})
test('空仓库和取消读取', async (t) => {
  const { r, g } = await fixture(t)
  await g('switch', '--orphan', 'empty')
  const s = await r.overview()
  assert.equal(s.head, '')
  assert.deepEqual(await r.log(s, 'HEAD', 10), [])
  await assert.rejects(r.git(['status'], AbortSignal.abort()))
})

async function lineEndingConflict(t, { base, left, right, attr, autocrlf = 'false' }) {
  const { r, g, root, commit } = await fixture(t)
  await g('config', 'core.autocrlf', autocrlf)
  await g('config', 'merge.conflictStyle', 'diff3')
  if (attr) await commit('sample.js ' + attr + '\n', '.gitattributes')
  const name = 'sample.js'
  await commit(base, name)
  await g('switch', '-c', 'topic')
  const pick = await commit(right, name)
  await g('switch', 'main')
  await commit(left, name)
  const start = async () => {
    await assert.rejects(g('cherry-pick', '--', pick))
    assert.deepEqual((await r.state()).conflicts, [name])
    return conflict(r, name)
  }
  const read = async () => ({
    worktree: await fs.readFile(path.join(root, name)),
    staged: await r.raw(['cat-file', 'blob', ':' + name]),
    oid: (await g('rev-parse', ':' + name)).trim(),
    empty: (await r.cherryPickPlan()).empty,
  })
  return { r, g, start, read, name }
}

for (const [label, fixtureData] of [
  ['本地 LF、目标 CRLF', { base: 'base\nkeep\n', left: 'left\nkeep\n', right: 'right\r\nkeep\r\n' }],
  ['本地 CRLF、目标 LF', { base: 'base\nkeep\n', left: 'left\r\nkeep\r\n', right: 'right\nkeep\n' }],
  ['只有 diff3 基线为 CRLF', { base: 'base\r\nkeep\r\n', left: 'left\nkeep\n', right: 'right\nkeep\n' }],
  [
    '混合换行、BOM 与无末尾换行',
    { base: 'base\nkeep\nlast', left: '\ufeffleft\r\nkeep\nlast', right: 'right\nkeep\r\nlast' },
  ],
  ['属性指定 CRLF', { base: 'base\n', left: 'left\n', right: 'right\n', attr: 'text eol=crlf' }],
  [
    '属性指定 LF 优先于自动转换',
    { base: 'base\n', left: 'left\n', right: 'right\n', attr: 'text eol=lf', autocrlf: 'true' },
  ],
  ['core.autocrlf=true', { base: 'base\n', left: 'left\n', right: 'right\n', autocrlf: 'true' }],
]) {
  test('跨换行优选与 git restore 字节一致 · ' + label, async (t) => {
    const { r, g, start, read, name } = await lineEndingConflict(t, fixtureData)
    for (const side of ['left', 'right']) {
      await start()
      const expectedOid = (await g('rev-parse', (side === 'left' ? ':2:' : ':3:') + name)).trim()
      await g('restore', side === 'left' ? '--ours' : '--theirs', '--worktree', '--', name)
      await g('add', '--', name)
      const native = await read()
      assert.equal(native.oid, expectedOid)
      await r.finish('cherry-pick', true)
      const data = await start()
      await data.apply(data[side], () => false)
      const actual = await read()
      assert.deepEqual(actual, native)
      assert.equal(actual.empty, side === 'left')
      await r.finish('cherry-pick', true)
    }
  })
}
test('手动编辑即使与目标文本相同，也按本地工作区换行写入', async (t) => {
  const { start, read } = await lineEndingConflict(t, { base: 'base\n', left: 'left\r\n', right: 'right\n' })
  const data = await start()
  await data.apply('right\n', () => false, true)
  assert.equal((await read()).worktree.toString(), 'right\r\n')
})
for (const [label, left, right, attr, expectedEol, indexEol] of [
  ['本地 LF', 'left\n', 'right\r\n', undefined, '\n', '\n'],
  ['本地 CRLF', 'left\r\n', 'right\n', undefined, '\r\n', '\r\n'],
  ['属性指定 CRLF', 'left\n', 'right\n', 'text eol=crlf', '\r\n', '\n'],
  ['原文件无换行且属性指定 CRLF', 'left', 'right', 'text eol=crlf', '\r\n', '\n'],
]) {
  test('手动合并保留新增内容和末行状态 · ' + label, async (t) => {
    const { start, read } = await lineEndingConflict(t, { base: 'base\n', left, right, attr })
    const data = await start()
    await data.apply('edited\nlast', () => false, true)
    const actual = await read()
    assert.equal(actual.worktree.toString(), 'edited' + expectedEol + 'last')
    assert.equal(actual.staged.toString(), 'edited' + indexEol + 'last')
  })
}

test('Git 诊断信息先隐藏地址、用户信息、查询参数和请求头再截断', () => {
  const { gitDiagnostic } = require('../.build/git')
  for (const line of [
    'fatal: git://demo:PLACEHOLDER@example.invalid/repo',
    'fatal: ssh://demo:PLACEHOLDER@example.invalid/repo',
    "fatal: 'demo:PLACEHOLDER@example.invalid:1'",
    'fatal: /repo.git?private_token=PLACEHOLDER&alt=PLACEHOLDER',
    'fatal: HTTPS://example.invalid/repo.git?token=PLACEHOLDER',
    'fatal: Authorization: Bearer PLACEHOLDER',
    'fatal: private_token=PLACEHOLDER',
    'fatal: git://demo:PLACEHOLDER' + 'x'.repeat(1200) + '@example.invalid/repo',
  ]) {
    assert.doesNotMatch(gitDiagnostic(line), /PLACEHOLDER/)
    assert.match(gitDiagnostic(line), /^fatal:/)
  }
})

test('优先使用指定的绝对路径，过滤子进程诊断变量', async (t) => {
  const { root } = await fixture(t)
  const names = [
    'GIT_CURL_VERBOSE',
    'GIT_TRACE_CURL',
    'GIT_TRACE_CURL_NO_DATA',
    'GIT_TRACE_PACKET',
    'GIT_TRACE2_EVENT',
  ]
  const original = { ...process.env }
  const selected = new Repo(root, process.execPath)
  const fallback = new Repo(root, 'relative/git')
  try {
    for (const key of names) process.env[key] = '1'
    // Only inspect the five synthetic environment flags in a local test process.
    const spy = t.mock.method(require('node:child_process'), 'execFile', (file, args, options, cb) => {
      for (const key of names) assert.equal(options.env[key], undefined)
      cb(null, Buffer.from(file), Buffer.alloc(0))
      return { stdin: null }
    })
    assert.equal(await selected.git(['--version']), process.execPath)
    assert.equal(await fallback.git(['--version']), 'git')
    spy.mock.restore()
  } finally {
    for (const key of names) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    selected.dispose()
    fallback.dispose()
  }
})

test('路径别名与未保存文档保护', async (t) => {
  const { hasDirtyFile } = require('../.build/git')
  const { root } = await fixture(t)
  for (const name of [
    '.git./config',
    'dir/.Git /index',
    'GIT~1/config',
    'a/git~1./HEAD',
    '.git:stream/config',
  ]) {
    assert.throws(() => safePath(root, name), /路径/)
  }
  assert.equal(safePath(root, '.github/workflows/test.yml'), path.join(root, '.github/workflows/test.yml'))
  const file = path.join(root, 'a.js')
  assert.equal(await hasDirtyFile(file, [file]), true)
  assert.equal(await hasDirtyFile(file, [path.join(root, 'other')]), false)
  if (process.platform !== 'win32') {
    const link = path.join(root, 'alias')
    await fs.symlink(root, link, 'dir')
    assert.equal(await hasDirtyFile(file, [path.join(link, 'a.js')]), true)
    assert.equal(await hasDirtyFile(path.join(link, 'a.js'), [file]), true)
  }
  if (process.platform !== 'linux') assert.equal(await hasDirtyFile(file, [file.toUpperCase()]), true)
})

test('Diff 读取限制以字节计算，允许恰好 2 MB', async (t) => {
  const { commit, r } = await fixture(t)
  const limit = 'x'.repeat(2_000_000)
  const id = await commit(limit)
  assert.equal((await r.content(id, 'a.js')).length, limit.length)
  const large = await commit(limit + 'a')
  await assert.rejects(r.content(large, 'a.js'), /2 MB/)
})

test('孤立 CR 拒绝进入合并器且不修改冲突文件或索引', async (t) => {
  const { r, g, root, commit } = await fixture(t)
  await commit('a\rb\nline2\n')
  await g('switch', '-c', 'topic')
  await commit('a\rY\nline2\n')
  await g('switch', 'main')
  await commit('a\rX\nline2\n')
  await assert.rejects(g('merge', 'topic'))
  const file = path.join(root, 'a.js')
  const bytes = await fs.readFile(file),
    stages = await r.stages()
  await assert.rejects(conflict(r, 'a.js'), /孤立 CR/)
  assert.deepEqual(await fs.readFile(file), bytes)
  assert.deepEqual(await r.stages(), stages)
})

for (const missing of ['left', 'right']) {
  test('修改与删除冲突识别缺失侧 · ' + missing, async (t) => {
    const { r, g, root, commit } = await fixture(t)
    async function change(side) {
      if (side !== missing) return commit('')
      await g('rm', '--', 'a.js')
      await g('commit', '-m', 'delete')
    }
    await g('switch', '-c', 'topic')
    await change('right')
    await g('switch', 'main')
    await change('left')
    const start = async () => {
      await assert.rejects(g('merge', 'topic'))
      return conflict(r, 'a.js')
    }
    const c = await start()
    const other = missing === 'left' ? 'right' : 'left'
    assert.equal(c.selectedText(missing), null)
    assert.equal(c.selectedText(other), '')
    assert.equal(c.blocks[0].kind, 'both')
    await assert.rejects(
      c.apply(null, async () => true),
      /未保存/,
    )
    await c.apply(c.selectedText(missing), async () => false)
    assert.equal(await g('ls-files', '--', 'a.js'), '')
    await assert.rejects(fs.stat(path.join(root, 'a.js')), { code: 'ENOENT' })
    await r.finish('merge', true)
    const again = await start()
    await again.apply(again.selectedText(other), () => false)
    assert.equal(await g('ls-files', '--', 'a.js'), 'a.js\n')
    assert.equal((await fs.stat(path.join(root, 'a.js'))).size, 0)
  })
}

test('双向独有提交、重命名、增删、工作树只读比较及补丁', async (t) => {
  const { r, g, root, id, commit, write } = await fixture(t)
  await g('switch', '-c', 'left')
  const left = await commit('left', 'left.txt')
  await g('switch', 'main')
  await g('mv', 'a.js', 'a 2.js')
  const right = await commit('right', 'right.txt')
  const items = await r.uniqueCommits(left, right, 251)
  assert.deepEqual(
    items.map((c) => c.id),
    [left],
  )
  assert.deepEqual(items[0].parents, [id])
  assert.ok(items[0].date && items[0].author)
  assert.deepEqual(
    (await r.uniqueCommits(right, left, 251)).map((c) => c.id),
    [right],
  )
  assert.deepEqual(await r.uniqueCommits(left, left, 251), [])
  assert.deepEqual(await r.uniqueCommits(id, left, 251), [])
  assert.deepEqual(await r.uniqueCommits(left, id, 251, undefined, 'right.txt'), [])
  assert.equal((await r.uniqueCommits(left, id, 251, undefined, 'left.txt'))[0].id, left)
  await assert.rejects(r.uniqueCommits(left, id, 251, undefined, '../secret'))
  await assert.rejects(r.uniqueCommits('HEAD', id, 251))
  assert.deepEqual(
    (await r.differences(left, right)).map((f) => [f.status, f.old, f.path]),
    [
      ['R', 'a.js', 'a 2.js'],
      ['D', 'left.txt', 'left.txt'],
      ['A', 'right.txt', 'right.txt'],
    ],
  )
  await write('working', 'right.txt')
  assert.equal((await r.differences(right))[0].status, 'M')
  assert.equal(await r.workingContent('right.txt'), 'working')
  assert.equal(await r.content(right, 'right.txt'), 'right')
  await assert.rejects(r.differences('HEAD', left))
  await assert.rejects(r.workingContent('../secret'))
  assert.ok((await r.tree(right)).includes('right.txt'))
  assert.match((await r.patch(right)).toString(), /right.txt/)
  assert.match((await r.patch(id)).toString(), /a.js/)
  assert.equal((await r.overview()).head, right)
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(root, 'right.txt'), path.join(root, 'link'))
    await assert.rejects(r.workingContent('link'))
  }
})

test('标记、编辑、删除中间提交、撤消以及过期快照保护', async (t) => {
  const { r, g, commit, id } = await fixture(t)
  const first = await commit('first', 'first')
  const second = await commit('second', 'second')
  const s = await r.overview()
  await assert.rejects(r.change(s, 'tag', id, '-d'))
  await r.change(s, 'tag', id, 'v1')
  assert.equal((await g('rev-parse', 'v1')).trim(), id)
  await r.change(s, 'reword', second, 'changed')
  assert.equal((await g('log', '-1', '--format=%s')).trim(), 'changed')
  await assert.rejects(r.change(s, 'drop', first))
  await r.change(await r.overview(), 'drop', first)
  const now = await r.overview()
  assert.deepEqual(await r.tree(now.head), ['a.js', 'second'])
  await r.change(now, 'undo', now.head)
  assert.equal((await r.overview()).head, id)
  assert.equal((await g('diff', '--cached', '--name-only')).trim(), 'second')
})

for (const op of ['squash', 'fixup'])
  test(op + ' 暂存内容确认后变化应中止', async (t) => {
    const { r, g, id, write } = await fixture(t)
    const s = await r.overview()
    await assert.rejects(r.indexTree())
    await write('first')
    await g('add', 'a.js')
    const tree = await r.indexTree()
    await write('second')
    await g('add', 'a.js')
    await assert.rejects(r.change(s, op, id, tree), /暂存/)
    await r.change(s, op, id, await r.indexTree())
    assert.ok((await g('log', '-1', '--format=%s')).startsWith(op + '!'))
  })

test('签出后变基、仅删除已合并本地分支、分离签出与新工作树', async (t) => {
  const { r, g, id, commit, root } = await fixture(t)
  await g('branch', 'topic')
  const head = await commit('main')
  let s = await r.overview()
  await r.change(
    s,
    'switchRebase',
    s.refs.find((x) => x.name === 'topic'),
  )
  s = await r.overview()
  assert.equal(s.current, 'topic')
  assert.equal(s.head, head)
  await assert.rejects(
    r.change(
      s,
      'deleteBranch',
      s.refs.find((x) => x.name === 'topic'),
    ),
  )
  await r.change(
    s,
    'deleteBranch',
    s.refs.find((x) => x.name === 'main'),
  )
  await r.change(
    await r.overview(),
    'worktree',
    s.refs.find((x) => x.name === 'topic'),
    path.join(root, 'other'),
  )
  assert.equal(await fs.readFile(path.join(root, 'other', 'a.js'), 'utf8'), 'main')
  await r.change(await r.overview(), 'detach', id)
  assert.equal((await r.overview()).current, 'HEAD')
})

for (const mode of ['pullMerge', 'pullRebase'])
  test(mode + ' 仅向所选本地测试远端拉取，并推送到已确认的上游', async (t) => {
    const { r, g, root, commit } = await fixture(t)
    const bare = path.join(root, 'remote.git')
    await g('init', '--bare', bare)
    await g('remote', 'add', 'origin', bare)
    await g('push', '-u', 'origin', 'main')
    await g('switch', '-c', 'incoming')
    const incoming = await commit('incoming')
    await g('push', 'origin', 'incoming')
    await g('switch', 'main')
    const s = await r.overview()
    await r.change(
      s,
      mode,
      s.refs.find((x) => x.name === 'origin/incoming'),
    )
    assert.equal((await r.overview()).head, incoming)
    const next = await commit('next')
    await commit('later')
    const newer = await r.overview()
    const dest = await r.upstream('main')
    assert.equal(dest, 'origin\0refs/heads/main')
    await assert.rejects(r.change(newer, 'push', next, 'other'), /上游/)
    await r.change(newer, 'push', next, dest)
    assert.equal((await g('rev-parse', 'refs/remotes/origin/main')).trim(), next)
  })

test('比较视图各自保留选中项，分页和筛选不允许访问过期文件', async (t) => {
  const { ComparisonSide } = require('../.build/comparison')
  const { r, commit, id } = await fixture(t)
  const a = await commit('first', 'one')
  const b = await commit('second', 'two')
  const page = await r.uniqueCommits(b, id, 1, undefined, '', 1)
  assert.equal(page[0].id, a)
  const messages = []
  const side = new ComparisonSide(r, { oid: b }, { oid: id }, (m) => messages.push(m))
  await side.load('')
  await side.select(id)
  assert.equal(messages.length, 1)
  await side.select(a)
  assert.equal(side.file(a, 0).file.path, 'one')
  assert.equal(side.file(b, 0), undefined)
  await side.select(b)
  assert.equal(side.file(a, 0), undefined)
  assert.equal(side.file(b, 0).file.path, 'two')
  await side.load('one')
  assert.equal(side.file(b, 0), undefined)
  assert.deepEqual(
    messages.at(-1).commits.map((c) => c.id),
    [a],
  )
  const count = messages.length
  const read = side.select(a)
  side.dispose()
  await read
  assert.equal(messages.length, count)
})

test('推送允许包含合并的历史，仍拦截不在当前分支的提交、非快进和改写合并历史', async (t) => {
  const { r, g, root, commit } = await fixture(t)
  const bare = path.join(root, 'upstream.git')
  await g('init', '--bare', bare)
  await g('remote', 'add', 'origin', bare)
  await g('push', '-u', 'origin', 'main')
  const before = await commit('before', 'base')
  await g('switch', '-c', 'topic')
  await commit('feature', 'feature')
  await g('switch', 'main')
  await g('merge', '--no-ff', '-m', 'merge topic', 'topic')
  const merged = (await r.overview()).head
  await commit('after', 'after')
  const s = await r.overview()
  const upstream = await r.upstream('main')
  const tip = async () => (await g('--git-dir=' + bare, 'rev-parse', 'refs/heads/main')).trim()
  await r.change(s, 'push', before, upstream)
  assert.equal(await tip(), before)
  await r.change(s, 'push', merged, upstream)
  assert.equal(await tip(), merged)
  await assert.rejects(r.change(s, 'push', before, upstream))
  await assert.rejects(r.change(s, 'drop', merged), /合并提交/)
  await assert.rejects(r.checkHistory(s, before), /合并提交/)
  await g('switch', 'topic')
  const other = await commit('not merged', 'unrelated')
  await g('switch', 'main')
  await assert.rejects(r.change(s, 'push', other, upstream), /不属于当前分支/)
  await g('switch', '--detach', s.head)
  await assert.rejects(r.change(await r.overview(), 'push', merged, upstream), /正常的本地分支/)
  assert.equal(await tip(), merged)
})

for (const op of ['pullMerge', 'pullRebase', 'switch'])
  test(op + ' 正确识别含斜杠的远端和多级分支', async (t) => {
    const { r, g, root, commit } = await fixture(t)
    const bare = path.join(root, 'upstream.git')
    await g('init', '--bare', bare)
    await g('remote', 'add', 'team/origin', bare)
    await g('switch', '-c', 'source')
    const incoming = await commit('incoming')
    await g('push', 'team/origin', 'HEAD:refs/heads/feature/x')
    // A shorter configured prefix must not take precedence over team/origin.
    await g('config', 'remote.team.url', path.join(root, 'unused'))
    await g('switch', 'main')
    const s = await r.overview()
    const ref = s.refs.find((x) => x.name === 'team/origin/feature/x')
    assert.ok(ref)
    await r.change(s, op, ref)
    const after = await r.overview()
    assert.equal(after.head, incoming)
    assert.equal(after.current, op === 'switch' ? 'feature/x' : 'main')
    if (op === 'switch') assert.equal(await r.upstream('feature/x'), 'team/origin\0refs/heads/feature/x')
  })

const { pushDefaults, previewPush, executePush, pushDialog } = require('../.build/push')
const { Prompts } = require('../.build/prompts')

async function pushFixture(t) {
  const f = await fixture(t)
  const { g, r, id, commit, root } = f
  await g('remote', 'add', 'team/origin', path.join(root, 'isolated.git'))
  await g('remote', 'add', 'origin', path.join(root, 'other.git'))
  await g('update-ref', 'refs/remotes/team/origin/main', id)
  const tip = await commit('new', 'b.js')
  await g('branch', 'topic')
  await g('switch', '-c', 'other', id)
  const state = await r.overview()
  const ref = state.refs.find((x) => x.name === 'topic')
  // Intercept every push, including force-with-lease. Tests never write to a remote.
  const calls = []
  const git = r.git.bind(r)
  r.git = async (args, ...rest) => {
    if (args.includes('push')) {
      calls.push(args)
      return ''
    }
    return git(args, ...rest)
  }
  return { ...f, state, ref, tip, calls }
}

test('分支推送预览、默认上游、空历史新建与危险参数边界', async (t) => {
  const { r, ref, state, id, tip, g, calls } = await pushFixture(t)
  const preview = (target) => previewPush(r, state, ref, 'team/origin', target)
  assert.equal((await pushDefaults(r, state, ref)).remote, 'origin')
  for (const bad of ['', 'HEAD', '-bad', '@{-1}', 'a..b', 'a b', 'x\0y']) await assert.rejects(preview(bad))
  await assert.rejects(previewPush(r, state, ref, 'bad', 'topic'))
  const fresh = await preview('new/path')
  assert.equal(fresh.base, id)
  assert.deepEqual(
    fresh.commits.map((c) => c.id),
    [tip],
  )
  assert.deepEqual(
    fresh.files.map((f) => f.path),
    ['b.js'],
  )
  await executePush(r, state, fresh, false, () => true)
  assert.deepEqual(calls.pop(), [
    'push',
    '--no-force',
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--',
    'team/origin',
    tip + ':refs/heads/new/path',
  ])
  const shared = state.refs.find((x) => x.name === 'other')
  const empty = await previewPush(r, state, shared, 'team/origin', 'new')
  assert.equal(empty.commits.length, 0)
  await executePush(r, state, empty, false, () => true)
  await assert.rejects(
    executePush(r, state, await previewPush(r, state, shared, 'team/origin', 'main'), false, () => true),
    /没有待推送/,
  )
  await g('branch', '--set-upstream-to=team/origin/main', 'topic')
  const up = await pushDefaults(r, state, ref)
  assert.equal(up.remote, 'team/origin')
  assert.equal(up.target, 'main')
  await executePush(r, state, await preview('new'), false, () => true)
  assert.ok(!calls.pop().includes('-u'))
  assert.equal((await r.overview()).current, 'other')
})

test('拒绝失效票据、变化的本地分支与上游，租约始终固定为预览时的目标 OID', async (t) => {
  const { r, state, ref, id, g, calls, tip } = await pushFixture(t)
  const preview = await previewPush(r, state, ref, 'team/origin', 'main')
  await assert.rejects(
    executePush(r, state, preview, false, () => false),
    /已变化/,
  )
  await g('update-ref', 'refs/remotes/team/origin/main', tip)
  await executePush(r, state, preview, true, () => true)
  assert.deepEqual(calls.pop(), [
    'push',
    '--force-with-lease=refs/heads/main:' + id,
    '--no-follow-tags',
    '--recurse-submodules=no',
    '--',
    'team/origin',
    tip + ':refs/heads/main',
  ])
  await g('branch', '--set-upstream-to=team/origin/main', 'topic')
  await assert.rejects(
    executePush(r, state, preview, true, () => true),
    /上游/,
  )
  await g('update-ref', 'refs/heads/topic', id)
  await assert.rejects(
    executePush(r, state, preview, true, () => true),
    /本地分支/,
  )
  assert.equal(calls.length, 0)
})

test('强推二次确认绑定新票据，取消、过期响应及重复提交不执行写入', async (t) => {
  const { r, state, ref, calls } = await pushFixture(t)
  const messages = []
  const ui = new Prompts(
    (m) => messages.push(m),
    async () => {},
  )
  const waitFor = async (predicate) => {
    for (let i = 0; i < 300; i++) {
      const msg = messages.find(predicate)
      if (msg) return msg
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.fail('未收到弹窗消息')
  }
  for (const action of ['cancel', 'submit']) {
    messages.length = 0
    const done = pushDialog(
      ui,
      r,
      state,
      ref,
      () => true,
      async () => {},
    )
    const { key } = await waitFor((m) => m.type === 'prompt')
    const preview = { key, action: 'preview', remote: 'team/origin', target: 'main', seq: 1 }
    await Promise.all([ui.receive(preview), ui.receive({ ...preview, target: 'new', seq: 2 })])
    await ui.receive({ key, action: 'force', seq: 1 })
    assert.equal(messages.filter((m) => m.type === 'prompt').length, 1)
    await ui.receive({ key, action: 'force', seq: 2 })
    const danger = await waitFor((m) => m.prompt?.danger)
    assert.notEqual(danger.key, key)
    assert.match(danger.prompt.to, /team\/origin\/new/)
    await ui.receive({ key, action: 'submit', value: 'ok' })
    assert.equal(calls.length, 0)
    const msg = { key: danger.key, action, value: 'ok' }
    await Promise.all([ui.receive(msg), ui.receive(msg)])
    await done
    assert.equal(calls.length, action === 'submit' ? 1 : 0)
    if (calls.length) {
      assert.ok(calls[0].includes('--force-with-lease=refs/heads/new:'))
      assert.equal(calls[0].at(-1), ref.oid + ':refs/heads/new')
      assert.ok(!calls[0].includes('-u'))
    }
  }
})

test('预览后刷新导致的过期提交关闭推送弹窗并报告失败', async (t) => {
  const { r, state, ref, calls } = await pushFixture(t)
  let valid = true
  const messages = []
  const ui = new Prompts(
    (m) => messages.push(m),
    async () => {},
  )
  const done = pushDialog(
    ui,
    r,
    state,
    ref,
    () => valid,
    async () => {},
  )
  for (let i = 0; i < 200 && !messages.length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const { key } = messages[0]
  await ui.receive({ key, action: 'preview', remote: 'team/origin', target: 'main', seq: 1 })
  valid = false
  await ui.receive({ key, action: 'submit', seq: 1 })
  await assert.rejects(done, /刷新/)
  assert.equal(messages.at(-1).type, 'dismiss')
  assert.equal(calls.length, 0)
})

test('临时本地裸仓库只接收指定分支，不跟随标记，新分支绑定上游且不切换工作区', async (t) => {
  const { r, root, g, commit } = await fixture(t)
  const bare = path.join(root, 'test.git')
  await g('init', '--bare', bare)
  await g('remote', 'add', 'team/origin', bare)
  await g('config', 'push.followTags', 'true')
  await g('tag', '-a', 'local-tag', '-m', 'private')
  await g('branch', 'topic')
  await commit('new content')
  const s = await r.overview()
  const ref = s.refs.find((x) => x.name === 'topic')
  const plan = await previewPush(r, s, ref, 'team/origin', 'review/topic')
  assert.equal(plan.files[0].status, 'A')
  await executePush(r, s, plan, false, () => true)
  assert.equal(await r.upstream('topic'), 'team/origin\0refs/heads/review/topic')
  assert.equal((await r.overview()).current, 'main')
  assert.equal(
    (await g('--git-dir=' + bare, 'for-each-ref', '--format=%(refname)')).trim(),
    'refs/heads/review/topic',
  )
})

test('推送最后校验后本地分支移动，仅发送预览 OID 并跳过上游绑定', async (t) => {
  const { r, root, g, id, commit } = await fixture(t)
  const bare = path.join(root, 'target.git')
  await g('init', '--bare', bare)
  await g('remote', 'add', 'origin', bare)
  await g('branch', 'topic')
  const moved = await commit('not reviewed')
  const s = await r.overview()
  const plan = await previewPush(
    r,
    s,
    s.refs.find((x) => x.name === 'topic'),
    'origin',
    'new',
  )
  const git = r.git.bind(r)
  r.git = async (args, ...rest) => {
    if (args[0] === 'push') await git(['update-ref', 'refs/heads/topic', moved])
    return git(args, ...rest)
  }
  const warning = await executePush(r, s, plan, false, () => true)
  assert.equal((await g('--git-dir=' + bare, 'rev-parse', 'refs/heads/new')).trim(), id)
  assert.match(warning, /未自动绑定/)
  await assert.rejects(g('config', '--get', 'branch.topic.remote'))
})

test('受限 Fetch 仍能识别上游、保留既有配置并检测预览期间的配置变化', async (t) => {
  const { r, g, root } = await fixture(t)
  const bare = path.join(root, 'target.git')
  await g('init', '--bare', bare)
  await g('remote', 'add', '-t', 'main', 'team/origin', bare)
  await g('remote', 'add', 'origin', bare)
  await g('config', 'branch.main.remote', 'team/origin')
  await g('config', 'branch.main.merge', 'refs/heads/other')
  const s = await r.overview()
  const ref = s.refs.find((x) => x.name === 'main')
  const defaults = await pushDefaults(r, s, ref)
  assert.equal(defaults.remote, 'team/origin')
  assert.equal(defaults.target, 'other')
  const plan = await previewPush(r, s, ref, 'team/origin', 'new-target')
  await executePush(r, s, plan, false, () => true)
  assert.equal((await g('config', 'branch.main.merge')).trim(), 'refs/heads/other')
  await g('config', 'branch.main.merge', 'refs/heads/changed')
  await assert.rejects(
    executePush(r, s, plan, false, () => true),
    /上游/,
  )
})

test('回退时无领先提交，普通推送禁用，仅允许固定远端 OID 的强推，完全同步时均禁用', async (t) => {
  const { r, state, g, calls, id, tip } = await pushFixture(t)
  const local = state.refs.find((x) => x.name === 'other')
  const same = await previewPush(r, state, local, 'team/origin', 'main')
  await assert.rejects(
    executePush(r, state, same, true, () => true),
    /没有待推送/,
  )
  await g('update-ref', 'refs/remotes/team/origin/main', tip)
  const s = await r.overview()
  const plan = await previewPush(r, s, local, 'team/origin', 'main')
  assert.equal(plan.commits.length, 0)
  assert.equal(plan.behind, true)
  assert.equal(same.behind, false)
  await assert.rejects(
    executePush(r, s, plan, false, () => true),
    /没有待推送/,
  )
  await executePush(r, s, plan, true, () => true)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('--force-with-lease=refs/heads/main:' + tip))
  assert.equal(calls[0].at(-1), id + ':refs/heads/main')
})

test('过期的中止和继续确认不能操作另一场合并，即使当前分支和 HEAD 不变', async (t) => {
  const { r, g, write, commit, id, root } = await fixture(t)
  await g('switch', '-c', 'first')
  await commit('first')
  await g('switch', '-c', 'second', id)
  const second = await commit('second')
  await g('switch', 'main')
  await commit('mine')
  await assert.rejects(g('merge', 'first'))
  const first = await r.finishSnapshot()
  await g('merge', '--abort')
  await assert.rejects(g('merge', 'second'))
  await write('keep this resolution')
  const current = await r.finishSnapshot()
  await assert.rejects(
    r.finish('merge', true, undefined, { key: current.key, valid: () => false }),
    /重新确认/,
  )
  await assert.rejects(r.finish('merge', true, undefined, { key: first.key, valid: () => true }), /重新确认/)
  assert.equal((await g('rev-parse', 'MERGE_HEAD')).trim(), second)
  assert.equal(await fs.readFile(path.join(root, 'a.js'), 'utf8'), 'keep this resolution')
  await g('add', 'a.js')
  await assert.rejects(r.finish('merge', false, undefined, { key: first.key, valid: () => true }), /重新确认/)
  assert.equal((await g('rev-parse', 'MERGE_HEAD')).trim(), second)
  const active = await r.finishSnapshot()
  await r.finish('merge', false, undefined, { key: active.key, valid: () => true })
  assert.equal(await g('show', 'HEAD:a.js'), 'keep this resolution')
})

test('推送期间新增上游配置，成功回执不覆盖已有配置', async (t) => {
  const { r, g, root } = await fixture(t)
  const bare = path.join(root, 'target.git')
  await g('init', '--bare', bare)
  await g('remote', 'add', 'origin', bare)
  const s = await r.overview()
  const ref = s.refs.find((x) => x.name === 'main')
  const plan = await previewPush(r, s, ref, 'origin', 'new')
  const git = r.git.bind(r)
  r.git = async (args, ...rest) => {
    const result = await git(args, ...rest)
    if (args[0] === 'push') {
      await git(['config', 'branch.main.remote', 'origin'])
      await git(['config', 'branch.main.merge', 'refs/heads/manual'])
    }
    return result
  }
  assert.match(await executePush(r, s, plan, false, () => true), /未自动绑定/)
  assert.equal((await g('config', 'branch.main.merge')).trim(), 'refs/heads/manual')
  assert.equal((await g('--git-dir=' + bare, 'rev-parse', 'refs/heads/new')).trim(), ref.oid)
})
