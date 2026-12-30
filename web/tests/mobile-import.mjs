// Touch UI, interrupted file providers and limited browser storage. All files are generated here.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const fixture = await browser.newPage()
  await fixture.setContent(`<title>Pocket reading</title><p>Passengers waited by the pier. The ferry arrived.</p>
    <p style="break-before:page">The boat left at dawn.</p>`)
  const buffer = await fixture.pdf()
  await fixture.close()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true,
    hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const errors = []
  // Older WebKit lacks these methods in both the window and the PDF worker.
  const older = 'delete Map.prototype.getOrInsertComputed; delete WeakMap.prototype.getOrInsertComputed;'
  await context.addInitScript(older)
  await context.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (window.fail === this.name) throw new DOMException('Storage full', 'QuotaExceededError')
      if (window.fail === 'clone' && value instanceof File) throw new DOMException('No files', 'DataCloneError')
      return put.call(this, value, key)
    }
    window.reads = 0
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      window.reads++
      if (this.name === 'pending.pdf') await new Promise(resolve => { window.release = resolve })
      return read.call(this)
    }
  })
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.href)
      return route.abort()
    }
    const path = 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname)
    if (url.pathname === '/vendor/pdf/pdf.worker.mjs') {
      return route.fulfill({ contentType: 'text/javascript', body: older + '\n' + await readFile(path, 'utf8') })
    }
    return route.fulfill({ path })
  })
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  const $ = id => page.locator('#' + id)
  const tap = id => $(id).tap()
  const open = async (name, data = buffer) => {
    const picker = page.waitForEvent('filechooser')
    await tap('open')
    await (await picker).setFiles({ name, mimeType: 'application/pdf', buffer: data })
  }
  const ready = async title => {
    await $('title').filter({ hasText: title }).waitFor()
    await page.locator('main:not([inert]) article .active').waitFor({ timeout: 5000 })
  }
  await page.goto(origin)
  await ready('The Night Ferry')
  await page.evaluate(() => document.fonts.ready)
  await tap('options')
  await $('theme').selectOption('dark')
  await $('size').fill('32')
  await tap('close')
  await page.evaluate(() => { document.getElementById('locked').hidden = false })
  for (const [width, height] of [[320, 568], [360, 640], [375, 667], [390, 844], [412, 915],
    [568, 320], [621, 375], [667, 375], [844, 390], [768, 1024], [820, 1180], [1024, 768], [1280, 800]]) {
    await page.setViewportSize({ width, height })
    const issues = await page.evaluate(() => {
      const problems = []
      if (document.documentElement.scrollWidth > innerWidth) problems.push('horizontal overflow')
      for (const el of document.querySelectorAll('header button,#player button,#seek')) {
        const r = el.getBoundingClientRect()
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        if (r.width < 44 || r.height < 44 || r.left < 0 || r.top < 0 || r.right > innerWidth ||
          r.bottom > innerHeight || !el.contains(top)) problems.push([el.id, r.toJSON(), top?.id])
      }
      return problems
    })
    assert.deepEqual(issues, [], 'Unreachable controls at ' + width + '×' + height)
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => { document.getElementById('locked').hidden = true })
  for (const id of ['chapter', 'voice', 'options', 'library', 'speed', 'search']) {
    await tap(id)
    await $('drawer').waitFor()
    assert.equal(await page.locator('.panels').evaluate(el => el.scrollWidth <= el.clientWidth), true, id)
    await tap('close')
  }
  await tap('next')
  const before = await $('seek').inputValue()
  await open('pending.pdf')
  await page.waitForFunction(() => !!window.release)
  await tap('cancelOpen')
  await ready('The Night Ferry')
  assert.equal(await $('seek').inputValue(), before)
  await page.evaluate(() => window.release())
  await open('empty.pdf', Buffer.alloc(0))
  await page.locator('#notice.error').waitFor()
  await ready('The Night Ferry')
  assert.equal(await $('seek').inputValue(), before)

  for (const fail of ['files', 'books', 'settings']) {
    await page.evaluate(f => { window.fail = f }, fail)
    await open('pocket.PDF')
    await ready('Pocket reading')
    assert.ok(await $('temporary').isVisible())
    assert.ok(await $('play').isEnabled())
    await tap('forward')
    assert.match(await $('pages').textContent(), /boat left at dawn/)
    await tap('bookmark')
    assert.equal(await $('bookmark').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await page.evaluate(async () => {
      const { keys, get } = await import('/store.js')
      return [await keys('books'), await keys('files'), await get('settings', 'last')]
    }), [['sample'], [], 'sample'])
  }
  await page.evaluate(() => { window.fail = 'clone'; window.reads = 0 })
  await open('extensionless')
  await ready('Pocket reading')
  assert.ok(await $('temporary').isHidden())
  assert.equal(await page.evaluate(() => window.reads), 1)
  await tap('forward')
  await tap('bookmark')
  await page.reload()
  await ready('Pocket reading')
  assert.match(await $('pages').textContent(), /boat left at dawn/)
  assert.equal(await $('bookmark').getAttribute('aria-pressed'), 'true')
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }))
  await page.reload()
  await ready('The Night Ferry')
  await open('pocket.pdf')
  await ready('Pocket reading')
  assert.ok(await $('temporary').isVisible())
  assert.ok(await $('play').isEnabled())
  await tap('library')
  await $('addBook').waitFor()
  assert.deepEqual(errors, [])
  console.log('Mobile import: 13 viewports, night mode, touch targets, cancel, invalid file, PDF compatibility, quota, private storage and reload OK')
} finally {
  await browser.close()
}
