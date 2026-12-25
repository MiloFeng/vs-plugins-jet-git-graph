const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const { blocks, edits } = require('../.build/model')
async function run() {
  const browser = await chromium.launch({ headless: true })
  try {
    const errors = []
    const page = await browser.newPage({ viewport: { width: 1350, height: 620 } })
    page.on('pageerror', (e) => {
      console.error(e)
      errors.push(e)
    })
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.setContent('<main></main>')
    await page.evaluate(() => (window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.output = m) })))
    await page.addStyleTag({ path: 'media/ui.css' })
    await page.addScriptTag({ path: 'out/editor.js' })
    await page.evaluate(() => {
      const incomplete = { base: '', left: '', right: '', nonce: 'test', path: 'x', blocks: [null] }
      for (const data of [null, 'unrelated', { type: 'busy' }, {}, incomplete])
        window.dispatchEvent(new MessageEvent('message', { data }))
    })
    assert.equal(await page.locator('.mergegrid').count(), 0)
    const base = 'const v = 0\n// stable\n// base\n',
      left = 'const v = 1\n// stable\n// updated\n',
      right = 'const v = 2\n// stable\n// base\n'
    await page.evaluate((data) => window.postMessage(data, '*'), {
      base,
      left,
      right,
      nonce: 'test',
      path: 'foo.ts',
      blocks: blocks(edits('@@ -1 +1 @@\n@@ -3 +3 @@'), edits('@@ -1 +1 @@'), left, right),
    })
    page.setDefaultTimeout(3000)
    const click = (title) => page.getByTitle(title, { exact: true }).click()
    // Force both events through the same DOM node before requestAnimationFrame.
    const doubleClick = (title) =>
      page.getByTitle(title, { exact: true }).evaluate((node) => {
        node.click()
        node.click()
      })
    const output = () => page.evaluate(() => window.output.text)
    await page.locator('.pane .cm-content').nth(1).click()
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.type('/* resolved */')
    assert.deepEqual(await page.evaluate(() => window.output), { type: 'draft', dirty: true })
    await page.evaluate(() =>
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'resolved' } })),
    )
    assert.equal(await page.locator('main').evaluate((node) => node.inert), false)
    await click('标记手动已解决 · 1')
    await page.locator('.primary').click()
    assert.match(await output(), /resolved/)
    await click('撤销')
    await click('撤销')
    await click('撤销')
    await click('采纳右侧 · 1')
    assert.ok(await page.locator('.primary').isDisabled())
    await doubleClick('采纳左侧 · 1')
    await click('撤销')
    await page.locator('.primary:disabled').waitFor()
    await click('重做')
    await page.locator('.primary').click()
    assert.equal(await output(), 'const v = 2\nconst v = 1\n// stable\n// updated\n')
    await click('撤销')
    await click('撤销')
    await click('撤销')
    await click('采纳左侧 · 1')
    await doubleClick('采纳右侧 · 1')
    await page.locator('.primary').click()
    assert.equal(await output(), 'const v = 1\nconst v = 2\n// stable\n// updated\n')
    await page.locator('.pane .cm-content').nth(1).click()
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.type('/* edit */')
    await page.locator('.primary').click()
    assert.match(await output(), /edit/)
    for (const [ours, theirs] of [
      ['left\nkeep\n', 'right\r\nkeep\r\n'],
      ['left\r\nkeep\r\n', 'right\nkeep\n'],
      ['same\r\nkeep\nlast', 'same\nkeep\r\nlast'],
    ]) {
      const merge = await browser.newPage()
      merge.setDefaultTimeout(3000)
      merge.on('pageerror', (e) => errors.push(e))
      await merge.setContent('<main></main>')
      await merge.evaluate(
        () => (window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.output = m) })),
      )
      await merge.addStyleTag({ path: 'media/ui.css' })
      await merge.addScriptTag({ path: 'out/editor.js' })
      const count = ours.includes('last') ? 3 : 2
      const diff = edits('@@ -1,2 +1,' + count + ' @@')
      await merge.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), {
        base: 'base\nkeep\n',
        left: ours,
        right: theirs,
        blocks: blocks(diff, diff, ours, theirs),
        path: 'sample.js',
        nonce: 'test',
      })
      const apply = async () => {
        await merge.locator('.primary').click()
        return merge.evaluate(() => window.output)
      }
      const select = (title) => merge.getByTitle(title, { exact: true }).click()
      await select('全部接受左侧')
      assert.deepEqual(await apply(), { type: 'apply', text: ours, source: 'left' })
      await select('全部接受右侧')
      assert.deepEqual(await apply(), { type: 'apply', text: theirs, source: 'right' })
      await select('撤销')
      assert.equal((await apply()).text, ours)
      await select('重做')
      assert.equal((await apply()).text, theirs)
      await merge.locator('.pane .cm-content').nth(1).click()
      await merge.keyboard.press('ControlOrMeta+Home')
      await merge.keyboard.insertText('edited ')
      const edited = await apply()
      assert.equal(edited.source, 'manual')
      assert.equal(edited.text, 'edited ' + theirs.replace(/\r\n/g, '\n'))
      await merge.close()
    }
    for (const missing of ['left', 'right']) {
      const merge = await browser.newPage()
      merge.setDefaultTimeout(3000)
      merge.on('pageerror', (e) => errors.push(e))
      await merge.setContent('<main></main>')
      await merge.evaluate(
        () => (window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.output = m) })),
      )
      await merge.addStyleTag({ path: 'media/ui.css' })
      await merge.addScriptTag({ path: 'out/editor.js' })
      const range = { from: 0, to: 1, start: 0, end: 0 }
      await merge.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), {
        base: 'old\n',
        left: '',
        right: '',
        hasLeft: missing !== 'left',
        hasRight: missing !== 'right',
        path: 'a.js',
        nonce: 'test',
        blocks: [{ from: 0, to: 1, kind: 'both', left: range, right: range }],
      })
      const apply = async () => {
        await merge.locator('.primary').click()
        return merge.evaluate(() => window.output)
      }
      assert.equal(await merge.locator('.primary').isDisabled(), true)
      await merge.getByTitle(missing === 'left' ? '接受左侧删除' : '接受右侧删除').click()
      assert.deepEqual(await apply(), { type: 'apply', source: missing, text: '' })
      await merge.getByTitle('撤销').click()
      assert.equal(await merge.locator('.primary').isDisabled(), true)
      await merge.getByTitle(missing === 'left' ? '全部接受右侧' : '全部接受左侧').click()
      assert.deepEqual(await apply(), {
        type: 'apply',
        source: missing === 'left' ? 'right' : 'left',
        text: '',
      })
      await merge.close()
    }
    const log = await browser.newPage()
    log.on('pageerror', (e) => errors.push(e))
    log.setDefaultTimeout(3000)
    await log.setContent('<main></main>')
    await log.evaluate(() => (window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.output = m) })))
    await log.addStyleTag({ path: 'media/ui.css' })
    await log.addScriptTag({ path: 'out/log.js' })
    await log.evaluate(() => {
      for (const data of [null, {}, false, { type: 'log', data: {} }, { type: 'empty' }])
        window.dispatchEvent(new MessageEvent('message', { data }))
      for (const type of ['busy', 'details', 'empty', 'busy', 'details'])
        window.dispatchEvent(new MessageEvent('message', { data: { type, message: '暂无仓库' } }))
    })
    assert.equal(await log.locator('main p').innerText(), '暂无仓库')
    const unsafe = '<img src=x onerror=alert(1)>'
    await log.evaluate(
      (title) =>
        window.postMessage(
          {
            type: 'log',
            data: {
              repos: ['test'],
              index: 0,
              current: 'main',
              head: 'a',
              refs: [
                { full: 'refs/heads/main', name: 'main', oid: 'a', remote: false },
                { full: 'refs/heads/topic', name: 'topic', oid: 'b', remote: false },
                {
                  full: 'refs/remotes/origin/feature/test',
                  name: 'origin/feature/test',
                  remoteName: 'origin',
                  oid: 'c',
                  remote: true,
                },
              ],
              commits: [{ id: 'a', title, author: title, parents: [], date: '2026-01-01' }],
              recent: ['main'],
              token: 'test',
              conflicts: [],
              branch: '',
            },
          },
          '*',
        ),
      unsafe,
    )
    await log.locator('.row').waitFor()
    await log.evaluate(() => {
      for (const data of [null, { type: 'log' }, { type: 'details', data: null }])
        window.dispatchEvent(new MessageEvent('message', { data }))
    })
    await log.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'busy' } })))
    await log.getByText('获取中…').waitFor()
    assert.equal(await log.locator('img').count(), 0)
    assert.ok((await log.locator('.row').innerText()).includes(unsafe))
    await log.locator('.row').click({ button: 'right' })
    assert.equal(await log.locator('.menu button').count(), 20)
    assert.equal(await log.locator('.menu').getByText('转到父提交').isDisabled(), true)
    await log.locator('.menu').getByText('复制修订号').click()
    assert.equal((await log.evaluate(() => window.output)).op, 'copy')
    // FT-02: a second trigger click must close both levels, including the hover menu.
    const branchButton = log.locator('header .branch')
    await branchButton.click()
    await log.locator('.branches [data-ref="refs/heads/topic"]').hover()
    await log.locator('.menu').waitFor()
    await branchButton.click()
    assert.equal(await log.locator('.popup').count(), 0)
    await branchButton.click()
    await branchButton.click()
    assert.equal(await log.locator('.popup').count(), 0)
    await branchButton.click()
    await log.locator('.popup input').fill('ftst')
    await log.locator('.popup details button').first().hover()
    await log
      .locator('.menu')
      .getByText(/将 main 变基到 origin/)
      .click()
    assert.equal((await log.evaluate(() => window.output)).op, 'rebase')
    assert.equal((await log.evaluate(() => window.output)).ref, 'refs/remotes/origin/feature/test')
    const topic = log.locator('[data-ref="refs/heads/topic"]')
    const other = log.locator('[data-ref="refs/remotes/origin/feature/test"]')
    await topic.click()
    await other.click({ modifiers: ['Meta'] })
    assert.equal(await log.locator('.menu').count(), 0)
    assert.equal(await topic.getAttribute('aria-pressed'), 'true')
    assert.equal(await other.getAttribute('aria-pressed'), 'true')
    await other.click({ button: 'right' })
    await log.locator('.menu').getByText('比较分支').click()
    assert.deepEqual(await log.evaluate(() => window.output), {
      type: 'pair',
      op: 'compare',
      token: 'test',
      left: 'refs/heads/topic',
      right: 'refs/remotes/origin/feature/test',
    })
    await topic.click({ button: 'right' })
    await log.locator('.menu').getByText('显示文件差异').click()
    assert.equal((await log.evaluate(() => window.output)).op, 'files')
    await other.dispatchEvent('click', { ctrlKey: true })
    await topic.click({ button: 'right' })
    await log.locator('.menu').getByText('显示与工作树的差异').click()
    assert.equal((await log.evaluate(() => window.output)).op, 'working')
    await other.dispatchEvent('click', { ctrlKey: true })
    assert.equal(await log.locator('.menu').count(), 0)
    await log.locator('[data-ref="refs/heads/main"]').click({ button: 'right' })
    assert.equal(await log.locator('.menu.pair').count(), 0)
    await log.locator('.menu').getByText('显示与工作树的差异').waitFor()
    await log.keyboard.press('Escape')
    await topic.click({ button: 'right' })
    assert.equal(await log.locator('.menu.pair button').count(), 2)
    await log.keyboard.press('Escape')
    assert.equal(await log.locator('.menu').count(), 0)
    const tree = log.locator('.columns > section').first()
    assert.deepEqual(await tree.locator('summary').allTextContents(), ['本地', '远程'])
    assert.equal(await tree.locator('[data-ref="refs/heads/main"]').count(), 1)
    assert.equal(await tree.locator('[data-ref="HEAD"]').count(), 1)
    await tree.locator('input').fill('ftst')
    assert.deepEqual(await tree.locator('summary').allTextContents(), ['远程'])
    await tree.locator('input').fill('')
    await topic.click({ button: 'right' })
    await log.locator('.menu').waitFor()
    await tree.locator('.scroll').click({ position: { x: 30, y: 360 } })
    assert.equal(await log.locator('.menu').count(), 0)
    await log.locator('.row').click({ button: 'right' })
    await log.evaluate(() => window.dispatchEvent(new Event('blur')))
    assert.equal(await log.locator('.menu').count(), 0)
    await log.locator('.branch').click()
    await log.locator('.branches [data-ref="refs/heads/topic"]').hover()
    await log.locator('.menu').waitFor()
    await log.locator('.branches input').click()
    assert.equal(await log.locator('.menu').count(), 0)
    await log.keyboard.press('Escape')
    const compare = (msg) =>
      log.evaluate(
        (msg) =>
          window.dispatchEvent(
            new MessageEvent('message', { data: { type: 'comparison', key: 'session', ...msg } }),
          ),
        msg,
      )
    await compare({
      event: 'open',
      refs: [
        { name: 'origin/master', oid: 'a' },
        { name: 'local', oid: 'b' },
      ],
    })
    const panes = log.locator('.compare-pane')
    const upper = panes.first(),
      lower = panes.last()
    assert.equal(await panes.count(), 2)
    const commit = (id, title) => ({
      id,
      title,
      author: 'Demo',
      parents: [],
      date: '2026-12-15T15:32:00+08:00',
    })
    // FT-08: filtering a failed query cannot establish branch containment.
    await compare({ event: 'page', side: 1, path: '', commits: [commit('b', unsafe)], more: true })
    await compare({ event: 'error', side: 0, path: '', message: 'Error: git log failed' })
    const retry = upper.getByText('重新加载')
    const assertFailure = async () => {
      assert.match(await upper.innerText(), /git log failed/)
      assert.doesNotMatch(await upper.innerText(), /包含来自|没有匹配/)
      assert.equal(await retry.count(), 1)
      assert.equal(await lower.locator('.row').count(), 1)
    }
    await upper.locator('input').first().fill('abc')
    await assertFailure()
    await upper.locator('input').first().fill('')
    await assertFailure()
    await upper.locator('input[type=date]').fill('2026-12-15')
    await upper.locator('input[type=date]').fill('')
    await upper.locator('select').dispatchEvent('change')
    await assertFailure()
    await retry.click()
    assert.deepEqual(await log.evaluate(() => window.output), {
      type: 'comparison',
      key: 'session',
      side: 0,
      op: 'path',
      path: '',
    })
    assert.match(await upper.innerText(), /正在比较/)
    assert.equal(await retry.count(), 0)
    await compare({ event: 'page', side: 0, path: '', commits: [] })
    assert.match(await upper.innerText(), /local 包含来自 origin\/master 的所有提交/)
    assert.equal(await lower.locator('img').count(), 0)
    await lower.locator('.more').click()
    assert.equal((await log.evaluate(() => window.output)).op, 'more')
    await compare({ event: 'page', side: 1, path: '', commits: [commit('c', 'second')], append: true })
    await lower.locator('input[type=date]').fill('2026-12-14')
    assert.equal(await lower.locator('.row').count(), 0)
    await lower.locator('input[type=date]').fill('2026-12-15')
    assert.equal(await lower.locator('.row').count(), 2)
    await lower.locator('select').selectOption('Demo')
    await lower.locator('input').first().fill('second')
    assert.equal(await lower.locator('.row').count(), 1)
    await lower.locator('.row').click()
    const details = (id) => ({
      id,
      body: 'selected ' + id,
      files: [{ path: 'test.txt', status: 'M' }],
      branches: [],
    })
    await compare({ event: 'details', side: 1, data: details('b') })
    assert.equal(await lower.locator('.file').count(), 0)
    await compare({ event: 'details', side: 1, data: details('c') })
    await lower.locator('.file').click()
    assert.deepEqual(await log.evaluate(() => window.output), {
      type: 'comparison',
      key: 'session',
      op: 'diff',
      side: 1,
      id: 'c',
      index: 0,
    })
    await compare({ event: 'page', side: 0, path: '', commits: [commit('a', 'top')] })
    await upper.locator('.row').click()
    await compare({ event: 'details', side: 0, data: details('a') })
    assert.match(await upper.innerText(), /selected a/)
    assert.match(await lower.innerText(), /selected c/)
    await compare({ event: 'error', side: 0, path: '', message: 'Error: git log failed' })
    await upper.locator('select').selectOption('Demo')
    assert.equal(await retry.count(), 1)
    assert.match(await lower.innerText(), /selected c/)
    await upper.getByPlaceholder('路径：所有').fill('src')
    await upper.getByPlaceholder('路径：所有').press('Enter')
    assert.equal((await log.evaluate(() => window.output)).path, 'src')
    await compare({ event: 'error', side: 0, path: '', message: 'stale error' })
    assert.match(await upper.innerText(), /正在比较/)
    await compare({ event: 'page', side: 0, path: 'src', commits: [] })
    assert.match(await upper.innerText(), /没有匹配/)
    const pathField = upper.getByPlaceholder('路径：所有')
    for (const [input, expected] of [
      ['src\\git.ts', 'src/git.ts'],
      ['///', ''],
      ['/', ''],
    ]) {
      await pathField.fill(input)
      await pathField.press('Enter')
      assert.equal(await pathField.inputValue(), expected)
      assert.equal((await log.evaluate(() => window.output)).path, expected)
    }
    await log.getByTitle('关闭比较，返回分支图').click()
    assert.equal(await panes.count(), 0)
    assert.equal(await tree.isVisible(), true)
    const state = (extra) =>
      log.evaluate((extra) => {
        const data = {
          repos: ['test'],
          index: 0,
          current: 'main',
          head: 'a',
          refs: [],
          commits: [],
          recent: [],
          conflicts: [],
          branch: '',
          token: 'other',
          ...extra,
        }
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'log', data } }))
      }, extra)
    await state({ head: '' })
    await branchButton.click()
    assert.equal(await log.locator('.branches .muted').innerText(), '暂无分支')
    await log.locator('.branches input').fill('missing')
    assert.equal(await log.locator('.branches .muted').innerText(), '没有匹配的分支')
    await log.keyboard.press('Escape')
    await state({ current: 'HEAD' })
    assert.match(await tree.locator('[data-ref="HEAD"]').innerText(), /^◉\s+HEAD$/)
    const nested = {
      full: 'refs/remotes/team/origin/feature/x',
      name: 'team/origin/feature/x',
      remoteName: 'team/origin',
      oid: 'x',
      remote: true,
    }
    await state({ refs: [nested], op: 'merge' })
    await branchButton.click()
    assert.equal(await log.locator('.branches details details summary').innerText(), 'team/origin')
    const nestedButton = log.locator('.branches [data-ref]')
    assert.match(await nestedButton.innerText(), /↳\s+feature\/x$/)
    await nestedButton.hover()
    const enabled = log.locator('.menu button:enabled')
    const readOnly = ['与 main 比较', '显示与工作树的差异']
    assert.deepEqual(await enabled.allTextContents(), readOnly)
    await log.keyboard.press('Escape')
    const local = { full: 'refs/heads/topic', name: 'topic', oid: 'b', remote: false }
    for (const extra of [{ conflicts: ['file'] }, { op: 'rebase' }, { locked: true }, {}]) {
      await state({ refs: [local], ...extra })
      await topic.click({ button: 'right' })
      if (Object.keys(extra).length) assert.deepEqual(await enabled.allTextContents(), readOnly)
      else assert.ok((await enabled.allTextContents()).includes('签出 topic'))
      await log.keyboard.press('Escape')
    }
    const event = (data) =>
      log.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), data)
    const outputOf = () => log.evaluate(() => window.output)
    const prompt = (data) =>
      event({ type: 'prompt', key: 'one', prompt: { title: '确认操作', root: '/repo/demo', ...data } })
    const answer = (data) => event({ type: 'promptResult', key: 'one', ...data })
    const dismiss = () => event({ type: 'dismiss', key: 'one' })
    // The first right-click may happen before checkout and watcher refreshes settle.
    await state({ refs: [local], current: 'topic', head: 'b' })
    await topic.click({ button: 'right' })
    const deletion = log.locator('.menu').getByText('删除分支…')
    assert.ok(await deletion.isDisabled())
    await state({ refs: [local], current: 'main', token: 'checkout' })
    assert.ok(await deletion.isEnabled())
    assert.equal(await log.locator('.menu .menu-dot').count(), 0)
    assert.equal(await topic.locator('.menu-dot').count(), 1)
    const box = await deletion.boundingBox()
    await log.mouse.move(box.x + 5, box.y + 5)
    await log.mouse.down()
    await state({ refs: [local], token: 'watcher' })
    await log.mouse.up()
    assert.deepEqual(await outputOf(), {
      type: 'branch',
      ref: local.full,
      id: undefined,
      op: 'deleteBranch',
      token: 'watcher',
    })
    await topic.click({ button: 'right' })
    await state({ refs: [local], op: 'rebase' })
    assert.ok(await deletion.isDisabled())
    await log.keyboard.press('Escape')
    assert.equal(await log.locator('.menu').count(), 0)
    await topic.click({ button: 'right' })
    await state({ refs: [local] })
    await tree.locator('input').click()
    assert.equal(await log.locator('.menu').count(), 0)
    await topic.click({ button: 'right' })
    await state({ refs: [{ ...local, oid: 'changed' }] })
    assert.equal(await log.locator('.menu').count(), 0)
    await topic.click({ button: 'right' })
    await state({ refs: [local], repos: ['elsewhere'] })
    assert.equal(await log.locator('.menu').count(), 0)

    await state({ refs: [local], current: 'topic', head: 'b' })
    await tree.locator('input').fill('unmatched')
    const headRow = tree.locator('[data-ref="HEAD"]')
    await headRow.click({ button: 'right' })
    await state({ refs: [local], current: 'topic', head: 'b', op: 'rebase' })
    assert.ok(await deletion.isDisabled())
    await log.locator('.menu').getByText('显示与工作树的差异').click()
    assert.ok(await headRow.evaluate((row) => row === document.activeElement))
    await tree.locator('input').fill('')
    await state({ refs: [local] })
    await topic.click({ button: 'right' })
    await state({ refs: [local], token: 'live-node' })
    await log.locator('.menu').getByText('签出 topic').click()
    assert.ok(await topic.evaluate((row) => row === document.activeElement))

    const clickAcrossRefresh = async (item, data) => {
      const bounds = await item.boundingBox()
      await log.mouse.move(bounds.x + 4, bounds.y + 4)
      await log.mouse.down()
      await state(data)
      await log.mouse.up()
      assert.equal((await outputOf()).token, data.token)
    }
    const first = commit('aa', 'first')
    const second = { ...commit('bb', 'second'), parents: ['aa'] }
    const history = { commits: [first], head: 'aa' }
    await state(history)
    const firstRow = log.locator('[data-id="aa"]')
    await firstRow.click({ button: 'right' })
    await log.keyboard.press('ArrowDown')
    await state({ ...history, token: 'keyboard' })
    assert.equal(await log.locator('.menu :focus').innerText(), '复制修订号')
    await clickAcrossRefresh(log.locator('.menu').getByText('复制修订号'), {
      ...history,
      token: 'commit-refresh',
    })
    assert.equal((await outputOf()).op, 'copy')
    assert.ok(await firstRow.evaluate((row) => row === document.activeElement))
    await firstRow.click({ button: 'right' })
    const child = log.locator('.menu').getByText('转到子提交')
    assert.ok(await child.isDisabled())
    await state({ ...history, commits: [second, first] })
    assert.ok(await child.isEnabled())
    await state({ ...history, commits: [{ ...first, parents: ['cc'] }] })
    assert.ok(await log.locator('.menu').getByText('转到父提交').isEnabled())
    await state({ refs: [local] })
    assert.equal(await log.locator('.menu').count(), 0)
    await branchButton.click()
    await log.locator('.branches [data-ref]').hover()
    await state({ refs: [] })
    assert.equal(await log.locator('.menu').count(), 0)
    assert.ok(await log.locator('.branches input').isVisible())
    await log.keyboard.press('Escape')

    const remoteRef = (remoteName, branch) => {
      const name = remoteName + '/' + branch
      return { ...nested, name, remoteName, full: 'refs/remotes/' + name }
    }
    const masters = ['origin', 'team/origin'].map((name) => remoteRef(name, 'master'))
    const remotes = [remoteRef('aaa', 'dev'), remoteRef('origin', 'aaa'), nested, ...masters]
    await state({ refs: remotes })
    assert.deepEqual(await tree.locator('.branch-name').allTextContents(), [
      'aaa/dev',
      'origin/master',
      'origin/aaa',
      'team/origin/master',
      nested.name,
    ])
    const remoteDelete = log.locator('.menu').getByText('删除远端分支…')
    for (const ref of remotes) {
      await tree.locator('[data-ref="' + ref.full + '"]').click({ button: 'right' })
      assert.equal(await remoteDelete.isDisabled(), masters.includes(ref))
      await log.keyboard.press('Escape')
    }
    await branchButton.click()
    assert.deepEqual(await log.locator('.branches details details summary').allTextContents(), [
      'aaa',
      'origin',
      'team/origin',
    ])
    for (const group of (await log.locator('.branches details details').all()).slice(1))
      assert.match(await group.locator('.branch-name').first().innerText(), /master$/)
    await log.locator('.branches [data-ref="' + nested.full + '"]').hover()
    await clickAcrossRefresh(remoteDelete, { refs: remotes, token: 'picker' })
    assert.equal((await outputOf()).ref, nested.full)
    assert.equal((await outputOf()).token, 'picker')

    const longName = 'feature/' + '超长分支名'.repeat(20)
    const tracked = { ...local, name: longName, full: 'refs/heads/' + longName, upstream: 'origin/中文' }
    await log.setViewportSize({ width: 850, height: 520 })
    for (const [extra, badge, hint] of [
      [{ ahead: 2 }, '↑2', '领先 2'],
      [{ behind: 3 }, '↓3', '落后 3'],
      [{}, '', '已与 origin/中文 同步'],
      [{ upstream: undefined }, '', tracked.full],
      [{ upstreamGone: true }, '⚠', '上游 origin/中文 不可用'],
      [{ ahead: -1, behind: 1.5 }, '', tracked.full],
      [{ ahead: 2, behind: 3 }, '↑2 ↓3', '领先 2、落后 3'],
    ]) {
      await state({ refs: [{ ...tracked, ...extra }], current: longName })
      const row = tree.locator('.branch-row')
      assert.equal((await row.locator('.tracking').allTextContents()).join(''), badge)
      assert.ok((await row.getAttribute('title')).includes(hint))
    }
    await branchButton.click()
    for (const row of await log.locator('.branch-row').all()) {
      assert.ok(
        await row.evaluate((b) => {
          const name = b.querySelector('.branch-name')
          const count = b.querySelector('.tracking').getBoundingClientRect()
          const current = b.querySelector('.current-label').getBoundingClientRect()
          return (
            name.scrollWidth > name.clientWidth &&
            name.clientWidth > 0 &&
            name.getBoundingClientRect().right <= count.left &&
            count.right <= current.left &&
            current.right <= b.getBoundingClientRect().right &&
            b.scrollWidth <= b.clientWidth
          )
        }),
      )
    }
    await log.keyboard.press('Escape')
    await log.setViewportSize({ width: 1280, height: 720 })
    const bell = log.locator('.bell')
    await state({ refs: [local, nested], remotes: ['origin', 'team/origin'], commits: [commit('a', unsafe)] })
    await log.locator('.row').click({ button: 'right' })
    assert.deepEqual(await log.locator('.menu-label').allTextContents(), [
      '读取与导航',
      '应用变更',
      '历史改写',
      '引用与跳转',
    ])
    assert.equal(await log.locator('.menu .danger').count(), 4)
    await log.keyboard.press('ArrowDown')
    assert.equal(await log.locator(':focus').innerText(), '复制修订号')
    await log.keyboard.press('Escape')
    await branchButton.click()
    await log.keyboard.press('ArrowDown')
    assert.equal(await log.locator(':focus').getAttribute('data-ref'), local.full)
    await log.keyboard.press('ArrowRight')
    assert.equal(await log.locator('.menu :focus').innerText(), '签出 topic')
    await log.keyboard.press('ArrowLeft')
    assert.equal(await log.locator(':focus').getAttribute('data-ref'), local.full)
    await log.keyboard.press('Escape')
    await topic.click({ button: 'right' })
    await log.locator('.menu').getByText('推送…', { exact: true }).click()
    assert.equal((await outputOf()).op, 'pushBranch')
    await event({
      type: 'notices',
      notices: [{ title: '推送成功', kind: 'success', detail: unsafe, time: '12:00' }],
    })
    assert.equal(await bell.locator('.badge').innerText(), '1')
    await compare({ event: 'open', refs: [local, nested] })
    await bell.click()
    assert.equal((await outputOf()).op, 'close')
    assert.equal(await panes.count(), 0)
    assert.equal(await log.locator('.notice img').count(), 0)
    await log.getByText('全部清除').click()
    assert.equal((await outputOf()).type, 'clearNotices')
    await event({ type: 'notices', notices: [] })
    assert.equal(await log.getByText('全部清除').isDisabled(), true)
    await bell.click()
    await compare({ event: 'open', refs: [local, nested] })
    await log.keyboard.press('Escape')
    assert.equal(await panes.count(), 0)
    await log.setViewportSize({ width: 550, height: 300 })
    const dialog = log.locator('dialog')
    for (const label of ['删除本地分支', '删除远端分支']) {
      await prompt({ title: label, danger: true, label, to: longName + ' · abcdef012' })
      assert.equal(await log.locator('dialog.danger :focus').innerText(), '取消')
      await log.keyboard.press('Enter')
      assert.equal((await outputOf()).action, 'cancel')
      await dismiss()
    }
    await prompt({ input: 'reset', from: 'main', to: 'abcd · ' + unsafe })
    assert.equal(await dialog.locator(':focus').innerText(), '取消')
    await dialog.getByText('Hard').click()
    assert.equal(await log.locator('dialog.danger').count(), 1)
    await dialog.getByText('确认', { exact: true }).click()
    assert.equal((await outputOf()).value, 'hard')
    await dismiss()
    await prompt({ danger: true, to: 'feature/test', info: unsafe.repeat(25) })
    assert.ok(await dialog.getByText('feature/test').isVisible())
    assert.ok(await dialog.locator('.modal-body').evaluate((n) => n.scrollHeight > n.offsetHeight))
    await log.keyboard.press('Shift+Tab')
    assert.equal(await dialog.locator(':focus').innerText(), '确认')
    await log.keyboard.press('Escape')
    await log.waitForFunction(() => window.output.action === 'cancel')
    await dismiss()
    await prompt({ input: 'worktree' })
    await dialog.getByText('选择目录…').click()
    assert.equal((await outputOf()).action, 'directory')
    await answer({ path: '/tmp/target' })
    assert.equal(await dialog.locator('input').inputValue(), '/tmp/target')
    await dismiss()
    await prompt({
      push: { local: 'topic', remote: 'origin', target: 'topic', remotes: ['origin', 'team/origin'] },
    })
    const initialResult = {
      seq: 1,
      fresh: true,
      commits: [commit('abc', 'feat: update')],
      files: [{ path: 'src/app.js', status: 'A' }],
    }
    await answer(initialResult)
    await dialog.locator('.target').click()
    const target = dialog.getByLabel('目标分支')
    assert.equal(await target.evaluate((n) => n.selectionEnd - n.selectionStart), 5)
    await target.fill('wrong')
    await target.press('Escape')
    assert.equal(await dialog.locator('.target').innerText(), 'topic')
    await answer({ ...initialResult, seq: 2 })
    await dialog.locator('.target').click()
    await target.fill('a..b')
    await target.press('Enter')
    await answer({ seq: 3, error: '分支名无效' })
    assert.equal(await target.getAttribute('aria-invalid'), 'true')
    const submitPush = dialog.getByText('推送', { exact: true })
    assert.ok(await submitPush.isDisabled())
    await target.fill('new/path')
    await target.press('Enter')
    await answer({ ...initialResult, seq: 4 })
    assert.equal(await dialog.locator('.target').innerText(), 'new/path')
    await dialog.locator('select').selectOption('team/origin')
    assert.equal((await outputOf()).target, 'topic')
    await answer({ ...initialResult, seq: 5 })
    await answer({ seq: 4, files: [], commits: [] })
    await dialog.getByText('feat: update').click()
    assert.equal((await outputOf()).id, 'abc')
    await answer({ seq: 6, files: [{ path: 'lib/demo.js', status: 'M' }] })
    await dialog.locator('.file').click()
    assert.equal((await outputOf()).action, 'diff')
    await dialog.getByTitle('更多推送方式').click()
    await dialog.getByText('强制推送').click()
    assert.equal((await outputOf()).action, 'force')
    assert.ok(await dialog.locator('.split').isDisabled())
    await dismiss()
    for (const [input, value] of [
      ['create', 'feat/enter-test'],
      ['tag', 'tag-1'],
      ['reword', '新标题'],
      ['worktree', '/tmp/target'],
      ['minutes', '12'],
    ]) {
      await prompt({ input, initial: input === 'reword' ? '原标题' : '' })
      const field = dialog.locator('input')
      await log.evaluate(() => (window.output = null))
      await field.press('Enter')
      assert.equal(await outputOf(), null)
      await field.fill(value)
      await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
      assert.equal(await outputOf(), null)
      await field.press('Enter')
      assert.equal((await outputOf())?.action, 'submit', input)
      assert.equal((await outputOf()).value, value)
      await dismiss()
    }
    for (const behind of [false, true]) {
      await prompt({ push: { local: 'rollback', remote: 'origin', target: 'rollback', remotes: ['origin'] } })
      await answer({ seq: 1, fresh: false, behind, files: [], commits: [] })
      assert.ok(await submitPush.isDisabled())
      assert.equal(await dialog.locator('.split').isEnabled(), behind)
      if (behind) {
        assert.match(await dialog.innerText(), /落后/)
        await dialog.locator('.split').click()
        await dialog.locator('.force').click()
        assert.equal((await outputOf()).action, 'force')
      }
      await dismiss()
    }
    const conflicts = {
      key: 'conflict-key',
      op: 'merge',
      title: unsafe,
      left: 'test',
      right: 'front-fix-pagelang',
      rows: ['a/index.html', 'b/index.html', unsafe].map((path) => ({
        path,
        code: 'UU',
        left: '已修改',
        right: '已修改',
      })),
    }
    await event({ type: 'conflicts', data: conflicts })
    const files = log.locator('.conflict-file')
    const group = log.locator('.conflict-group').first()
    const menuItems = log.locator('.conflict-menu button')
    assert.equal(await files.count(), 3)
    assert.equal(await log.locator('.conflict-view img').count(), 0)
    assert.ok(await log.locator('.conflict-view .primary').isDisabled())
    await files.first().hover()
    await files.first().locator('.take').last().click()
    assert.deepEqual(await outputOf(), {
      type: 'conflicts',
      op: 'accept',
      key: conflicts.key,
      scope: 'selected',
      side: 'right',
      paths: ['a/index.html'],
    })
    await files.first().dblclick()
    assert.equal((await outputOf()).op, 'open')
    await files.nth(1).click({ modifiers: ['Shift'] })
    await files.first().click({ button: 'right' })
    await menuItems.first().click()
    assert.deepEqual((await outputOf()).paths, ['a/index.html', 'b/index.html'])
    await log.locator('.conflict-view input').fill('b/')
    assert.equal(await files.count(), 1)
    await group.click({ button: 'right' })
    assert.match(await menuItems.last().innerText(), /front-fix-pagelang.*3/)
    await menuItems.last().click()
    assert.deepEqual(await outputOf(), {
      type: 'conflicts',
      op: 'accept',
      key: conflicts.key,
      scope: 'all',
      side: 'right',
    })
    await prompt({ danger: true, info: '删除 1', label: '确认并暂存' })
    await dialog.getByText('取消', { exact: true }).click()
    assert.equal((await outputOf()).action, 'cancel')
    await dismiss()
    await event({
      type: 'conflicts',
      data: { ...conflicts, rows: [{ path: 'b/index.html', code: '', result: '已修改' }] },
    })
    assert.ok(await log.locator('.conflict-view .primary').isEnabled())
    await event({ type: 'conflicts', event: 'close' })
    assert.equal(await log.locator('main').evaluate((node) => node.inert), false)
    assert.equal(await log.locator('.conflict-view').count(), 0)
    await state({ op: 'merge', conflicts: ['index.html'] })
    await log.getByRole('button', { name: '处理冲突（1）', exact: true }).click()
    assert.deepEqual(await outputOf(), { type: 'conflicts', token: 'other' })
    assert.deepEqual(errors, [])
    console.log(
      '浏览器通过：同帧双击、撤销重做、手动编辑、换行、删除与空文件、异常消息恢复、分支树、菜单关闭、双栏比较与路径筛选、冲突菜单、远端分组、空仓库与分离 HEAD、文本转义、回退强推与输入法 Enter 保护',
    )
  } finally {
    await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
