// Run from web after building: node tests/ocr.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1'
const assets = ['/ocr/core.wasm', '/ocr/eng.bin', '/ocr/worker.js']
const expected = 'The morning train leaves at nine.'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  const requests = []
  let failModel = false
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      requests.push(url.href)
      return route.abort()
    }
    const path = url.pathname
    if (path === '/') return route.fulfill({
      contentType: 'text/html', body: '<canvas width="1200" height="300"></canvas>',
      headers: { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:" }
    })
    if (path === '/ocr.js') return route.fulfill({ path: 'src/ocr.js' })
    requests.push(path)
    if (failModel && path === '/ocr/eng.bin') return route.fulfill({ status: 503 })
    if (!assets.includes(path)) return route.abort()
    return route.fulfill({ path: `dist${path}` })
  })
  await page.goto(origin)
  await page.evaluate(async text => {
    const { recognize } = await import('/ocr.js')
    const canvas = document.querySelector('canvas')
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    ctx.font = '54px Arial'
    ctx.fillText(text, 60, 165)
    window.scan = async offline => {
      const messages = []
      const result = await recognize(canvas, message => messages.push(message), offline)
      return { result, messages }
    }
  }, expected)
  assert.deepEqual(requests, [])
  await assert.rejects(page.evaluate(() => window.scan(true)), /not saved offline/)
  assert.deepEqual(requests, [])

  const { result, messages } = await page.evaluate(() => window.scan(false))
  assert.equal(result, expected)
  assert.ok(messages.length >= 2 && messages.every(m => typeof m === 'string'))
  assert.deepEqual(requests.sort(), assets)

  failModel = true
  await assert.rejects(page.evaluate(() => window.scan(false)), /HTTP 503/)
  failModel = false
  // Seed the CacheStorage entries normally saved by the app's service worker.
  await page.evaluate(async paths => (await caches.open('ocr-test')).addAll(paths), assets)
  requests.length = 0
  await page.context().setOffline(true)
  assert.equal((await page.evaluate(() => window.scan(true))).result, expected)
  const blank = await page.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    return window.scan(true)
  })
  assert.equal(blank.result, '')
  assert.deepEqual(requests, [])
  const sizes = await Promise.all(assets.map(async path => [path, (await readFile(`dist${path}`)).length]))
  console.log({ chrome: browser.version(), result, sizes })
} finally {
  await browser.close()
}
