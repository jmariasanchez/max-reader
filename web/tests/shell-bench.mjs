// Run after building: node tests/shell-bench.mjs. Serve dist unchanged on update.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const worker = await readFile('dist/sw.js', 'utf8')
const css = await readFile('dist/style.css', 'utf8')
const previous = css + '\n/* previous release */\n'
const hash = (text, format) => createHash('sha256').update(text).digest(format)
// Give the first install different CSS and a distinct cache name, leaving all
// other content pins (including the SIMD choice) exactly as built.
const first = worker.replace(hash(css, 'base64'), hash(previous, 'base64'))
  .replace(/"version":"[a-f0-9]{64}"/, `"version":"${hash(previous, 'hex')}"`)
assert(first.includes(hash(previous, 'base64')) && first.includes(hash(previous, 'hex')))

let updating = false
const requests = []
const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.end('<link rel="icon" href="data:,">')
  const path = decodeURIComponent(url)
  if (path.includes('..')) return res.writeHead(400).end()
  const data = path === '/sw.js' ? (updating ? worker : first) :
    path === '/style.css' && !updating ? previous : await readFile('dist' + path).catch(() => null)
  if (!data) return res.writeHead(404).end()
  requests.push({ path, bytes: Buffer.byteLength(data) })
  const type = path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream'
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data)
})
function report(label) {
  const shell = requests.filter(r => r.path !== '/sw.js')
  const bytes = list => list.reduce((total, r) => total + r.bytes, 0)
  console.log(label, { requests: requests.length, bytes: bytes(requests),
    shellRequests: shell.length, shellBytes: bytes(shell) })
  requests.length = 0
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const registration = await page.evaluateHandle(() => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }))
  await page.waitForFunction(reg => reg.active?.state === 'activated' && navigator.serviceWorker.controller, registration)
  report('Install')
  updating = true
  await registration.evaluate(reg => reg.update())
  await page.waitForFunction(reg => reg.waiting?.state === 'installed', registration)
  assert(requests.some(r => r.path === '/style.css'))
  report('CSS update')
} finally {
  await browser.close()
  server.close()
}
