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
    assert.deepEqual(errors, [])
    console.log(
      '浏览器通过：同帧双击、撤销重做、手动编辑、换行、删除与空文件、异常消息恢复、分支树、菜单关闭、双栏比较与路径筛选、冲突菜单、远端分组、空仓库与分离 HEAD、文本转义',
    )
  } finally {
    await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
