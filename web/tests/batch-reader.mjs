// Run from web after building: node tests/batch-reader.mjs [local app directory]
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const root = process.argv[2] || 'dist'
const origin = 'http://127.0.0.1'
// Control page boundaries, including a final result that arrives after an abort.
const adapter = `
  export async function recognizeTiny(canvas, progress, offline, signal) {
    if (!canvas.width || !canvas.height || offline !== false || !signal) throw Error('Bad adapter arguments')
    const next = window.resultsForScan.shift()
    progress('Reading…')
    if (next === 'hold') {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      progress('Late progress')
      return 'Late result'
    }
    if (next === 'fail') throw Error('Page failed')
    return next
  }
  export function releaseTiny() { window.released++ }
`
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = [], requests = []
  let realTiny = false
  page.on('pageerror', e => errors.push(e.message))
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.href)
      return route.abort()
    }
    const path = url.pathname
    requests.push(path)
    if (!realTiny && path === '/tiny.js') return route.fulfill({ contentType: 'text/javascript', body: adapter })
    return route.fulfill({ path: root + (path === '/' ? '/index.html' : path) })
  })
  const $ = id => page.locator('#' + id)
  const click = id => $(id).click()
  const status = text => $('notice').filter({ hasText: text }).waitFor()
  const record = () => page.evaluate(async () => {
    const { all } = await import('/store.js')
    return (await all('books')).find(book => book.title === 'Range fixture')
  })
  const settings = async () => {
    await click('options')
    await $('scans').locator('summary').click()
  }
  const range = async (from, to) => {
    await $('batchFrom').fill(String(from))
    await $('batchTo').fill(String(to))
    assert.ok(await $('recognizeBatch').isDisabled())
    await $('batchConsent').check()
    await click('recognizeBatch')
  }
  const scan = async results => {
    await settings()
    await page.evaluate(values => { window.resultsForScan = values }, results)
    await range(2, results.length + 1)
  }

  const fixture = await browser.newPage()
  await fixture.setContent(`<title>Range fixture</title><style>section,canvas{display:block;break-before:page}</style>
    <p>Opening.</p><canvas width="800" height="180"></canvas><section>Keep this text.</section>
    <section><p>Old first.</p><p>Old second.</p></section><section><p>Last page.</p><p>Tail focus.</p></section>`)
  await fixture.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    ctx.font = '40px Arial'
    ctx.fillText('The morning train leaves at nine.', 30, 90)
  })
  const pdf = await fixture.pdf()
  await fixture.close()
  await page.goto(origin)
  await page.locator('article .active').waitFor()
  assert.ok(await $('batchScan').isHidden())
  await $('file').setInputFiles({ name: 'range.pdf', mimeType: 'application/pdf', buffer: pdf })
  await $('sectionNumber').filter({ hasText: '1 of 5' }).waitFor()
  await click('forward')
  await click('scanNow')
  assert.ok(await $('batchScan').isVisible())
  assert.match(await $('batchScan').innerText(), /printed Latin script only/)
  for (const [from, to] of [[0, 3], [2.5, 4], [2, 2], [4, 3], [4, 6]]) {
    await range(from, to)
    await $('panelMessage').filter({ hasText: 'at least two' }).waitFor()
  }
  assert.ok(!requests.some(p => p.startsWith('/ocr/') || p === '/tiny.js'))
  await click('recognize')
  await $('pages').filter({ hasText: 'morning train' }).waitFor()
  assert.ok(requests.includes('/ocr/eng.bin') && !requests.includes('/tiny.js'))
  for (const id of ['bookmark', 'forward', 'forward', 'bookmark', 'next', 'bookmark', 'forward', 'next', 'bookmark']) await click(id)
  const before = await record()
  assert.equal(before.position, 6)
  assert.deepEqual(before.bookmarks, [1, 3, 4, 6])

  await page.evaluate(() => { window.released = 0 })
  await scan(['Discard', 'hold'])
  await status('Page 3 (2 of 2) · Reading…')
  await click('cancelBatch')
  await status('Scan canceled')
  assert.deepEqual(await record(), before)
  await scan(['Discard', 'fail'])
  await status('Page failed')
  assert.deepEqual(await record(), before)
  await scan(['', ' '])
  await status('All pages unchanged')
  assert.deepEqual(await record(), before)

  // A quota failure must not install the new search index or save it on a later navigation.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'books') return put.apply(this, args)
      IDBObjectStore.prototype.put = put
      throw new DOMException('Storage full', 'QuotaExceededError')
    }
  })
  await scan(['Discard', 'Discard'])
  await status('Storage full')
  assert.deepEqual(await record(), before)
  await click('search')
  await $('query').fill('Discard')
  await $('results').filter({ hasText: 'No matching passages' }).waitFor()
  await click('close')

  const replacement = 'New opening.\nHarbor.\nLighthouse.\nSunrise.'
  await scan([replacement, '', 'Final line.'])
  await status('OCR saved for 2 of 3 pages')
  const after = await record()
  assert.equal(after.id, before.id)
  assert.equal(after.position, 8)
  assert.deepEqual(after.scans, { 1: replacement, 3: 'Final line.' })
  assert.deepEqual(after.bookmarks, [1, 6, 8])
  assert.deepEqual(after.history, [7, 6, 5, 1, 0])
  assert.equal(await page.locator('article .active').innerText(), 'Tail focus.')
  assert.equal(await page.evaluate(() => window.released), 5)

  await scan(['Discard', 'hold'])
  await status('Page 3 (2 of 2) · Reading…')
  await click('library')
  await $('books').getByText('The Night Ferry').click()
  await $('title').filter({ hasText: 'The Night Ferry' }).waitFor()
  assert.deepEqual(await record(), after)
  await click('library')
  await $('books').getByText('Range fixture').click()
  await page.locator('article .active').filter({ hasText: 'Tail focus.' }).waitFor()
  realTiny = true
  await page.reload()
  await page.locator('article .active').filter({ hasText: 'Tail focus.' }).waitFor()
  await click('search')
  await $('query').fill('Lighthouse')
  await $('results').getByText('Lighthouse.').click()
  assert.equal(await $('label').textContent(), 'Page 2')
  await click('forward')
  assert.equal(await $('pages').textContent(), 'Keep this text.')
  await settings()
  assert.ok(!requests.some(p => p.startsWith('/ocr/tiny/')))
  await range(1, 2)
  await status('OCR saved for 2 of 2 pages')
  const real = await record()
  assert.match(real.scans[1], /morning train leaves at nine/i)
  assert.equal(real.scans[3], 'Final line.')
  assert.equal(real.position, 2)
  assert.equal(requests.filter(p => p === '/ocr/tiny/rec.onnx').length, 1)
  assert.deepEqual(errors, [])
  console.log('Batch reader: Tesseract, Indra Tiny, consent, lazy loading, cancel, failures, remap, reload and book switch OK')
} finally { await browser.close() }
