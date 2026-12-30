// Hold the first load before any application handlers can accept a tap.
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chromium, firefox, webkit } from 'playwright'

const name = process.argv[2] || 'chrome'
const engine = { chrome: chromium, webkit, firefox }[name]
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
try {
  const origin = 'http://127.0.0.1'
  const page = await browser.newPage({ hasTouch: true, isMobile: engine !== firefox,
    viewport: { width: 320, height: 568 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  let failure = '/core.wasm', slow = Promise.withResolvers()
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.protocol === 'blob:') return route.continue()
    if (url.pathname === failure) {
      await slow.promise
      const contentType = url.pathname.endsWith('.js') ? 'text/javascript' : 'application/wasm'
      return route.fulfill({ status: 503, contentType, body: 'Unavailable' })
    }
    return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) })
  })
  const startup = page.locator('#startup')
  const reload = startup.getByRole('link', { name: 'Reload reader' })
  const controls = page.locator('#open:visible, #voice:visible, #play:visible')
  await page.goto(origin, { waitUntil: 'commit' })
  await reload.waitFor()
  assert.match(await startup.textContent(), /Opening your library/)
  assert.equal(await controls.count(), 0)
  slow.resolve()
  const unavailable = startup.getByText('Could not start', { exact: false })
  await unavailable.waitFor()
  assert.equal(await controls.count(), 0)

  // A failed module download prevents the app itself from displaying errors.
  failure = '/store.js'
  await Promise.all([page.waitForResponse(r => r.url().endsWith(failure) && r.status() === 503), reload.tap()])
  await unavailable.waitFor()
  assert.equal(await controls.count(), 0)

  // Keep the first real IndexedDB write transaction open. The buttons must
  // only appear when they can accept the very first tap, even on slow storage.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.apply(this, arguments)
      if (this.name === 'settings' && key === 'last' && !sessionStorage.held) {
        sessionStorage.held = 'yes'
        const wait = () => { if (window.releaseWrite) this.get('last').onsuccess = wait }
        window.releaseWrite = () => { window.releaseWrite = null }
        wait()
      }
      return request
    }
  })
  failure = null
  await reload.tap()
  await page.waitForFunction(() => !!window.releaseWrite)
  assert.equal(await controls.count(), 0)
  await reload.tap({ trial: true, timeout: 2000 })
  await page.evaluate(() => window.releaseWrite())
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open').tap()])
  await page.locator('main:not([inert]) article .active').waitFor()
  assert.equal(await startup.isVisible(), false)
  assert.equal(await controls.count(), 3)
  await picker.setFiles([])
  await page.locator('#voice').tap()
  await page.locator('#voicePanel').waitFor()
  await page.locator('#close').tap()

  const epub = zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="book.opf"/></container>'),
    'book.opf': strToU8('<package><metadata><title>Homeward</title></metadata><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>'),
    'a.xhtml': strToU8('<p>We left the pier.</p><p>A gull followed us.</p>')
  })
  await page.locator('#file').setInputFiles({ name: 'trip.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(epub) })
  const saved = page.locator('#title').filter({ hasText: 'Homeward' })
  await saved.waitFor()
  await page.locator('#next').tap()
  await page.locator('#bookmark').tap()
  const last = () => page.evaluate(async () => (await import('/store.js')).get('settings', 'last'))
  const id = await last()
  assert.match(id, /^[a-f0-9]{64}$/)

  failure = '/documents.js'
  await page.reload()
  await page.locator('#title').filter({ hasText: 'The Night Ferry' }).waitFor()
  assert.equal(await last(), id)
  slow = Promise.withResolvers()
  await page.locator('#retryOpen').tap()
  await page.locator('#cancelOpen').waitFor()
  await reload.tap({ trial: true, timeout: 2000 })
  await page.locator('#cancelOpen').tap()
  await page.locator('#title').filter({ hasText: 'The Night Ferry' }).waitFor({ timeout: 2000 })
  assert.equal(await last(), id)
  slow.resolve()
  failure = null
  await page.reload()
  await saved.waitFor()
  assert.match(await page.locator('article .active').textContent(), /gull/)
  assert.equal(await page.locator('#bookmark').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
  console.log(name, 'slow startup, failed downloads, first taps, cancelled restore and saved place OK')
} finally { await browser.close() }
