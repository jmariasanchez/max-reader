// Run after building. --stale-headers also simulates an earlier misconfigured host.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium, firefox, webkit } from 'playwright'

const worker = await readFile('dist/sw.js', 'utf8')
const cacheName = 'max-reader-shell-' + JSON.parse(worker.split('\n')[0].split(' = ')[1]).version
const css = await readFile('dist/style.css', 'utf8')
const previous = css + '\n/* previous release */\n'
const hash = (text, format) => createHash('sha256').update(text).digest(format)
// Give the first install different CSS and a distinct cache name, leaving all
// other content pins (including the SIMD choice) exactly as built.
const first = worker.replace(hash(css, 'base64'), hash(previous, 'base64'))
  .replace(/"version":"[a-f0-9]{64}"/, `"version":"${hash(previous, 'hex')}"`)
assert(first.includes(hash(previous, 'base64')) && first.includes(hash(previous, 'hex')))

let updating = false, interrupted = false
const third = worker.replace(/"version":"[a-f0-9]{64}"/, `"version":"${hash('third', 'hex')}"`)
const failure = Promise.withResolvers()
const stale = process.argv.includes('--stale-headers') ? ['/app.js', '/core.wasm', '/vendor/pdf/pdf.mjs'] : []
const requests = []
const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.end('<link rel="icon" href="data:,">')
  const path = decodeURIComponent(url)
  if (path.includes('..')) return res.writeHead(400).end()
  if (interrupted && path === '/index.html') {
    await failure.promise
    return res.writeHead(503).end()
  }
  const script = interrupted ? third : updating ? worker : first
  const data = path === '/sw.js' ? script :
    path === '/style.css' && !updating ? previous : await readFile('dist' + path).catch(() => null)
  if (!data) return res.writeHead(404).end()
  requests.push({ path, bytes: Buffer.byteLength(data) })
  const type = !updating && stale.includes(path) ? (path.endsWith('.wasm') ? 'application/wasm; charset=utf-8' : 'text/plain') :
    /\.m?js$/.test(path) ? 'text/javascript; charset=utf-8' :
    path.endsWith('.wasm') ? 'application/wasm' : path.endsWith('.css') ? 'text/css' :
    path.endsWith('.html') ? 'text/html' : 'application/octet-stream'
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data)
})
function report(label) {
  const shell = requests.filter(r => r.path !== '/sw.js')
  const bytes = list => list.reduce((total, r) => total + r.bytes, 0)
  console.log(label, { requests: requests.length, bytes: bytes(requests),
    shellRequests: shell.length, shellBytes: bytes(shell) })
  requests.length = 0
}

const engine = process.argv.includes('--webkit') ? webkit : process.argv.includes('--firefox') ? firefox : chromium
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}/`
  const context = await browser.newContext()
  const page = await context.newPage(), other = await context.newPage()
  await Promise.all([page.goto(origin), other.goto(origin)])
  const registration = await page.evaluateHandle(() => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }))
  await page.waitForFunction(reg => reg.active?.state === 'activated' && navigator.serviceWorker.controller, registration)
  report('Install')
  // A browser exit during activation can leave the previous shell behind.
  const orphan = 'max-reader-shell-' + hash('interrupted activation', 'hex')
  await page.evaluate(async name => {
    await (await caches.open(name)).put('/index.html', new Response('obsolete'))
  }, orphan)
  for (const tab of [page, other]) {
    await tab.waitForFunction(() => navigator.serviceWorker.controller)
    await tab.evaluate(async () => {
      const offline = await import('/offline.js')
      await offline.setupOffline()
      offline.onUpdateReady(() => { window.updateReady = true })
    })
  }
  assert.equal(await page.evaluate(() => window.updateReady), undefined)
  await page.evaluate(async name => {
    const deadline = performance.now() + 5000
    while (await caches.has(name)) {
      if (performance.now() > deadline) throw Error('Obsolete reader cache survived startup')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }, orphan)
  // A reader with an old cached Content-Type must start even before the update.
  assert(await page.evaluate(async () => (await (await import('/core.js')).loadCore()).registry.models.length > 0))
  updating = true
  await registration.evaluate(reg => reg.update())
  await page.waitForFunction(reg => reg.waiting?.state === 'installed', registration)
  await page.waitForFunction(() => window.updateReady)
  const readyNow = () => other.evaluate(async () => {
    let reported = false
    const offline = await import('/offline.js')
    offline.onUpdateReady(() => { reported = true })
    return reported
  })
  assert(await readyNow())
  // An existing tab can recheck storage while a new version is waiting.
  assert.equal(await other.evaluate(async () => (await import('/offline.js')).setupOffline()), false)
  assert(await page.evaluate(name => caches.has(name), cacheName))
  assert(requests.some(r => r.path === '/style.css'))
  assert.deepEqual(requests.map(r => r.path).sort(), ['/sw.js', '/index.html', '/style.css', ...stale].sort())
  for (const path of stale) {
    const type = await page.evaluate(async ({ path, cacheName }) =>
      (await caches.match(path, { cacheName })).headers.get('content-type'), { path, cacheName })
    assert.match(type, path.endsWith('.wasm') ? /^application\/wasm/ : /^text\/javascript/)
    if (path.endsWith('.wasm')) assert.equal(type, 'application/wasm')
  }
  report('CSS update')
  // The ready version is still usable if a newer update stalls and fails.
  interrupted = true
  const attempt = registration.evaluate(reg => reg.update())
  await page.waitForFunction(reg => reg.installing && reg.waiting, registration)
  assert(await readyNow())
  failure.resolve()
  await attempt
  await page.waitForFunction(reg => !reg.installing && reg.waiting?.state === 'installed', registration)
  interrupted = false
  assert(await readyNow())
  assert(await page.evaluate(name => caches.has(name), cacheName))
  // Closing a second tab must not change a running reader's files. Reopen
  // immediately after the last tab exits, with no network to hide cache misses.
  await other.close()
  const getStyle = tab => tab.evaluate(async () => (await fetch('/style.css')).text())
  assert.equal(hash(await getStyle(page), 'hex'), hash(previous, 'hex'))
  await context.setOffline(true)
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto(origin)
  assert.equal(hash(await getStyle(reopened), 'hex'), hash(css, 'hex'))
  await reopened.locator('article .active').waitFor()
  console.log('Multiple tabs and offline reopen OK')
} finally {
  failure.resolve()
  await browser.close()
  server.close()
}
