// Hold the first load before any application handlers can accept a tap.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { strToU8, zipSync } from 'fflate'
import { chromium, firefox, webkit } from 'playwright'

const name = process.argv[2] || 'chrome'
const engine = { chrome: chromium, webkit, firefox }[name]
// Chrome requests AudioWorklet modules outside Playwright's page routing.
const player = await readFile('dist/player.js')
const server = createServer(({ url }, res) => {
  if (url === '/player.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(player)
  else res.writeHead(404).end()
})
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const context = await browser.newContext({ hasTouch: true, isMobile: engine !== firefox,
    viewport: { width: 320, height: 568 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  let failure = '/core.wasm', slow = Promise.withResolvers()
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.origin)
      return route.abort()
    }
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

  // A read transaction in a second tab can block the entire library write.
  // Check manual and timed recovery, then let the blocked requests run. A
  // late commit would change the next launch or leave a partial book behind.
  const other = await context.newPage()
  await other.route(origin + '/hold', route => route.fulfill({ contentType: 'text/html', body: '<title>Other tab</title>' }))
  await other.goto(origin + '/hold')
  const hold = (mode = 'readonly', store = 'settings') => other.evaluate(({ mode, store }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('max-reader')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const tx = request.result.transaction(store, mode)
      const data = tx.objectStore(store)
      window.release = () => { window.release = null }
      const wait = () => { if (window.release) data.get('last').onsuccess = wait }
      tx.oncomplete = () => request.result.close()
      wait()
      resolve()
    }
  }), { mode, store })
  await page.bringToFront()
  await hold()
  await page.locator('#library').tap()
  await page.locator('#books button').filter({ hasText: 'The Night Ferry' }).tap()
  await page.locator('#readNow').tap({ timeout: 3000 })
  await page.locator('#title').filter({ hasText: 'The Night Ferry' }).waitFor({ timeout: 2000 })
  assert(await page.locator('#temporary').isVisible())
  await other.evaluate(() => window.release())
  assert.equal(await last(), id)

  await hold()
  const copy = Buffer.from(epub)
  // Same valid book with a distinct ID via a ZIP comment.
  copy.writeUInt16LE(1, copy.length - 2)
  await page.locator('#file').setInputFiles({ name: 'copy.epub', mimeType: 'application/epub+zip',
    buffer: Buffer.concat([copy, Buffer.from('2')]) })
  await page.locator('#readNow').waitFor({ timeout: 3000 })
  await saved.waitFor({ timeout: 15000 })
  assert(await page.locator('#temporary').isVisible())
  assert(await page.locator('#play').isEnabled())
  await other.evaluate(() => window.release())
  assert.equal(await last(), id)
  assert.deepEqual(await page.evaluate(async () => (await import('/store.js')).keys('files')), [id])

  // A blocked settings read on cold launch must also leave a usable reader.
  await hold('readwrite')
  await page.reload()
  await page.locator('#title').filter({ hasText: 'The Night Ferry' }).waitFor({ timeout: 10000 })
  assert(await page.locator('#temporary').isVisible())
  assert(await page.locator('#open').isVisible())
  await other.evaluate(() => window.release())
  assert.equal(await last(), id)
  await page.reload()
  await saved.waitFor()
  assert.equal(await page.locator('#bookmark').getAttribute('aria-pressed'), 'true')
  // A blocked voice lookup must not start a new model download or leave
  // the listener waiting indefinitely for playback.
  await hold('readwrite', 'assets')
  await page.locator('#play').tap()
  await page.locator('#notice').filter({ hasText: 'Voice storage is busy' }).waitFor({ timeout: 10000 })
  assert.equal(await page.locator('#player').getAttribute('data-state'), 'stopped')
  assert(await page.locator('#retry').isVisible())
  await other.evaluate(() => window.release())

  // A timeout before the database even opens must not be mistaken for an
  // empty voice cache. Retry the connection in this tab after the stall.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name) {
      if (name === 'max-reader' && !window.allowStorage) return new EventTarget()
      return open.apply(this, arguments)
    }
  })
  await page.reload()
  await page.locator('#temporary').waitFor({ timeout: 10000 })
  await page.locator('#play').tap()
  await page.locator('#notice').filter({ hasText: 'Browser storage is busy' }).waitFor({ timeout: 10000 })
  assert(await page.locator('#retry').isVisible())
  await page.evaluate(() => { window.allowStorage = true })
  assert.equal(await last(), id)
  await page.locator('#library').tap()
  await page.locator('#books button').filter({ hasText: 'Homeward' }).tap()
  await saved.waitFor()
  assert.equal(await page.locator('#bookmark').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
  console.log(name, 'slow startup, failed downloads, first taps, cancelled restore, busy storage and saved place OK')
} finally {
  server.close()
  await browser.close()
}
