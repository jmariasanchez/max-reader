// Run after npm run build. Serve only the static distribution, not user files.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from 'playwright'
import { assets } from '../dist/tiny-assets.js'

const paths = Object.keys(assets).map(name => '/ocr/tiny/' + name).sort()
assert.deepEqual(Object.keys(assets).sort(), ['det.onnx', 'meta.json', 'orient.onnx', 'ort.mjs', 'ort.wasm', 'rec.onnx', 'worker.js'])
const hits = [], errors = []
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  hits.push(path)
  if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' })
    .end('<link rel="icon" href="data:,"><canvas width="1000" height="1200"></canvas>')
  try {
    const data = await readFile('dist' + path)
    const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data)
  } catch { res.writeHead(404).end() }
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const page = await browser.newPage()
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.evaluate(async () => {
    const { setupOffline, setOffline } = await import('/offline.js')
    await setupOffline()
    const { recognizeTiny, releaseTiny } = await import('/tiny.js')
    const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d')
    window.draw = (blank = false) => {
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      if (blank) return
      ctx.fillStyle = 'black'
      ctx.font = '32px Georgia'
      ctx.fillText('The morning train leaves at nine.', 80, 160)
      ctx.fillText('Coffee and apples for the little ferry.', 80, 210)
    }
    window.draw()
    window.scan = (offline, signal) => recognizeTiny(canvas, undefined, offline, signal)
    window.release = releaseTiny
    window.lock = setOffline
  })
  assert.ok(!hits.some(url => url.startsWith('/ocr/')))
  hits.length = 0
  await assert.rejects(page.evaluate(() => window.scan(true)), /not saved offline/)
  assert.deepEqual(hits, [])
  const scan = () => page.evaluate(() => window.scan(false))
  const text = await scan()
  assert.match(text, /The morning train leaves at nine\.\s+Coffee and apples for the little ferry\./)
  assert.deepEqual(hits.sort(), paths)
  hits.length = 0
  assert.equal(await scan(), text)
  assert.equal(page.workers().length, 1)
  await page.evaluate(() => window.draw(true))
  assert.equal(await scan(), '')
  await page.evaluate(async () => {
    window.draw()
    const controller = new AbortController()
    const result = window.scan(false, controller.signal)
    setTimeout(() => controller.abort(), 5)
    await result.then(() => { throw Error('Expected cancellation') }, e => { if (e.name !== 'AbortError') throw e })
    await window.lock(true)
  })
  await page.context().setOffline(true)
  assert.equal(await page.evaluate(() => window.scan(true)), text)
  await page.evaluate(async () => {
    window.release()
    const name = (await caches.keys()).find(n => n.startsWith('max-reader-ocr-'))
    await (await caches.open(name)).put('/ocr/tiny/rec.onnx', new Response('corrupt'))
  })
  await assert.rejects(page.evaluate(() => window.scan(true)), /Invalid Indra Tiny asset: rec.onnx/)
  assert.deepEqual(hits, [])
  assert.deepEqual(errors, [])
  console.log('Indra Tiny: cold + warm OCR, blank, abort, offline restart and corrupt cache verified')
} finally {
  await browser.close()
  server.close()
}
