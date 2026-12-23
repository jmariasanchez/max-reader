// Run from web after building: node tests/default-ocr.mjs [local app directory]
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const root = process.argv[2] || 'dist'
const origin = 'http://127.0.0.1'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = [], ocr = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.href)
      return route.abort()
    }
    const path = url.pathname
    if (path.startsWith('/ocr/') || ['/tiny.js', '/tiny-assets.js', '/ocr.js'].includes(path)) ocr.push(path)
    return route.fulfill({ path: root + (path === '/' ? '/index.html' : path) })
  })

  await page.setContent('<canvas width="800" height="180"></canvas>')
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    ctx.font = '40px Arial'
    ctx.fillText('The morning train leaves at nine.', 30, 90)
  })
  const pdf = await page.pdf()
  await page.goto(origin)
  await page.locator('article .active').waitFor()
  await page.locator('#file').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.click('#scanNow')
  assert.equal(await page.innerText('#sectionNumber'), '1 of 1')
  const buttons = page.locator('#scans button:is(#scanPage, #recognize):visible')
  assert.deepEqual(await buttons.evaluateAll(nodes => nodes.map(n => n.id)), ['scanPage', 'recognize'])
  assert.equal(await page.innerText('#scanPage'), 'Scan this PDF page')
  assert.match(await page.innerText('#recognize'), /Tesseract.*English|English.*Tesseract/i)
  assert.deepEqual(ocr, [])

  const words = page.locator('article').filter({ hasText: /morning train leaves at nine/i })
  const scan = async () => {
    await page.click('#scanPage')
    await page.locator('#notice').filter({ hasText: 'OCR text saved' }).waitFor()
    await words.waitFor()
  }
  await scan()
  assert.ok(ocr.includes('/ocr/tiny/rec.onnx'))
  assert.ok(ocr.every(path => path.startsWith('/ocr/tiny/') || path === '/tiny.js' || path === '/tiny-assets.js'))
  const cold = [...ocr]
  await page.click('#options')
  await page.click('#scans summary')
  await scan()
  assert.deepEqual(ocr, cold)
  await page.reload()
  await words.waitFor()
  assert.deepEqual(ocr, cold)
  assert.deepEqual(errors, [])
  console.log('Default OCR: lazy Indra Tiny, warm rescan and saved text after reload OK')
} finally { await browser.close() }
