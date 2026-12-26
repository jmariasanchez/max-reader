// node tests/offline.mjs. Build a fixture, never the project's dist.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = await mkdtemp(join(process.env.JCODE_SCRATCH_DIR || tmpdir(), 'max-reader-offline-'))
const files = {
  '/index.html': '<title>Reader</title><link rel="icon" href="data:,">',
  '/offline.js': await readFile(new URL('../src/offline.js', import.meta.url)),
  '/ocr.js': 'export default 1',
  '/core.wasm': 'shell',
  '/vendor/pdf/cmaps/test.bcmap': 'pdf',
  '/ocr/worker.js': 'worker', '/ocr/eng.bin': 'english', '/ocr/core.wasm': 'engine',
  '/ocr/LICENSE.txt': 'license', '/.hidden/file.js': 'hidden', '/.foo.js': 'hidden',
  '/vercel.json': '{}', '/notices.txt': 'notices', '/model.q8.gguf': 'model', '/voice.safetensors': 'voice'
}
async function build() {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, 'dist', path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  execFileSync(process.execPath, [fileURLToPath(new URL('../build-sw.mjs', import.meta.url))], { cwd: root })
  return readFile(join(root, 'dist/sw.js'), 'utf8')
}
let script = await build()
assert.equal(await build(), script)

const hits = []
const app = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  hits.push(path)
  if (req.headers.cookie !== 'preview=ok') return res.writeHead(401).end()
  const body = path === '/sw.js' ? script : files[path === '/' ? '/index.html' : path]
  if (!body) return res.writeHead(404).end()
  const type = path.endsWith('.js') ? 'text/javascript' : path === '/' || path.endsWith('.html') ? 'text/html' : 'application/octet-stream'
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', Vary: 'Cookie' }).end(body)
})
const models = createServer((req, res) => {
  hits.push('external' + req.url)
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }).end('weights')
})
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}
const origin = await listen(app)
const model = await listen(models) + '/model.gguf'
const launch = () => chromium.launchPersistentContext(join(root, 'profile'), { channel: 'chrome', headless: true })
let context, page
const setup = () => page.evaluate(async () => (await import('/offline.js')).setupOffline())
const lock = value => page.evaluate(async v => (await import('/offline.js')).setOffline(v), value)
const get = (url, method = 'GET') => page.evaluate(async ([url, method]) => (await fetch(url, { method })).text(), [url, method])
const cached = url => page.evaluate(async url => (await caches.match(url))?.text(), url)
try {
  context = await launch()
  await context.addCookies([{ name: 'preview', value: 'ok', url: origin, expires: Date.now() / 1000 + 600 }])
  page = await context.newPage()
  await page.goto(origin)
  await page.evaluate(async () => (await caches.open('another-app')).put('/other', new Response('unrelated')))
  assert.equal(await setup(), false)
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), origin + '/sw.js')
  assert.deepEqual([...new Set(hits)].sort(), ['/', '/core.wasm', '/index.html', '/ocr.js', '/offline.js', '/sw.js', '/vendor/pdf/cmaps/test.bcmap'])
  assert.equal(await cached('/ocr/eng.bin'), undefined)
  assert.equal(await cached('/other'), 'unrelated')
  hits.length = 0
  assert.equal(await get(model), 'weights')
  assert.equal(await cached(model), undefined)
  assert.equal(await get('/ocr/eng.bin'), 'english')
  assert.equal(await cached('/ocr/eng.bin'), 'english')
  assert.equal(await get('/ocr/eng.bin'), 'english')
  assert.deepEqual(hits, ['external/model.gguf', '/ocr/eng.bin'])

  await assert.rejects(lock('yes'), /true or false/)
  assert.equal(await lock(true), true)
  hits.length = 0
  for (const url of [model, new URL('/core.wasm', model).href, '/ocr/core.wasm', '/not-cached', '/other']) {
    await assert.rejects(get(url), /Failed to fetch/)
  }
  await assert.rejects(get('/core.wasm', 'POST'), /Failed to fetch/)
  assert.equal(await get('/core.wasm?v=1'), 'shell')
  assert.equal(await get('/vendor/pdf/cmaps/test.bcmap'), 'pdf')
  assert.equal(await get('/ocr/eng.bin'), 'english')
  await page.reload()
  assert.equal(await setup(), true)
  assert.deepEqual(hits.filter(path => path !== '/sw.js'), [])
  await context.close()

  context = await launch()
  await context.setOffline(true)
  page = await context.newPage()
  await page.goto(origin + '/books/42')
  assert.equal(await page.title(), 'Reader')
  assert.equal(await setup(), true)
  assert.equal(await get('/ocr/eng.bin'), 'english')
  await context.setOffline(false)
  await assert.rejects(get(model), /Failed to fetch/)
  assert.equal(await lock(false), false)
  assert.equal(await get(model), 'weights')
  assert.equal(await cached(model), undefined)

  files['/core.wasm'] = 'updated'
  const next = await build()
  assert.notEqual(next, script)
  script = next
  // A broken local copy needs a fresh integrity-checked response. Other pinned
  // assets should not hit the server, even when HTTP caching is disabled.
  await page.evaluate(async () => {
    const name = (await caches.keys()).find(key => key.startsWith('max-reader-shell-'))
    await (await caches.open(name)).put('/ocr.js', new Response('broken'))
  })
  const registration = await page.evaluateHandle(() => navigator.serviceWorker.ready)
  hits.length = 0
  await registration.evaluate(reg => reg.update())
  await page.waitForFunction(reg => reg.waiting?.state === 'installed', registration)
  assert.deepEqual(hits.sort(), ['/core.wasm', '/index.html', '/ocr.js', '/sw.js'])
  assert.equal(await get('/core.wasm'), 'shell')
  assert.equal(await lock(true), true)
  await page.close()
  page = await context.newPage()
  await page.goto(origin)
  assert.equal(await setup(), true)
  assert.equal(await get('/core.wasm'), 'updated')
  assert.equal(await get('/ocr.js'), 'export default 1')
  assert.equal(await get('/vendor/pdf/cmaps/test.bcmap'), 'pdf')
  assert.equal(await cached('/ocr/eng.bin'), 'english')
  assert.equal(await cached('/other'), 'unrelated')

  // Chrome can check sw.js on its own, but an update must not fetch a new shell while locked.
  files['/core.wasm'] = 'future'
  script = await build()
  hits.length = 0
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update())
  await page.waitForFunction(async () => !(await navigator.serviceWorker.ready).installing)
  assert.deepEqual(hits, ['/sw.js'])
  assert.equal(await get('/core.wasm'), 'updated')

  // Corrupt only the fixture state and verify a failed read never defaults to unlocked.
  await page.evaluate(async () => {
    const cache = await caches.open('max-reader-offline-v1')
    await cache.put('/.max-reader-lock', Response.json(null))
  })
  await assert.rejects(setup(), /Cannot verify the offline lock/)
  await assert.rejects(get(model), /Failed to fetch/)
  assert.equal(await lock(true), true)
  await page.evaluate(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }))
  await assert.rejects(setup(), /requires service workers/)
  console.log('Chrome offline lock, shell update, restart, OCR and external pass-through verified')
} finally {
  await context?.close()
  app.close()
  models.close()
}
