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
    await log.locator('.branch').click()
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
    assert.equal(await log.locator('.menu button').count(), 2)
    await log.keyboard.press('Escape')
    assert.equal(await log.locator('.menu').count(), 0)
    assert.deepEqual(errors, [])
    console.log('浏览器通过：同帧双击、撤销重做、手动编辑、换行、删除与空文件、异常消息恢复、菜单与文本转义')
  } finally {
    await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
