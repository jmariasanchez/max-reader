// Run from web after building: node tests/reader-controls.mjs [local app directory]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const root = process.argv[2] || 'dist'
// Chrome loads AudioWorklet modules outside Playwright's request routing.
const player = await readFile(root + '/player.js')
const server = createServer(({ url }, res) => {
  if (url === '/player.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(player)
  else res.writeHead(404).end()
})
const speech = `
  window.sessions = []
  export class Narrator {
    sampleRate = 24000
    cacheStatus() { return { list: [], missing: [], saved: [] } }
    prepare() { window.sessions.push([]); return this }
    async *stream(text) {
      window.sessions.at(-1).push(text)
      yield new Float32Array(12000)
    }
  }
`
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', dialog => { errors.push(dialog.message()); return dialog.dismiss() })
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      errors.push(url.href)
      return route.abort()
    }
    const path = url.pathname
    if (path === '/speech.js') return route.fulfill({ contentType: 'text/javascript', body: speech })
    return route.fulfill({ path: root + (path === '/' ? '/index.html' : path) })
  })
  const $ = id => page.locator('#' + id)
  const turn = async (id, number) => {
    await $(id).click()
    assert.equal(await $('sectionNumber').textContent(), `${number} of 4`)
  }
  const download = async () => {
    const file = page.waitForEvent('download')
    await $('export').click()
    const wav = await file
    assert.equal(wav.suggestedFilename(), 'Reader controls.wav')
    return readFile(await wav.path())
  }

  await page.setContent(`<title>Reader controls</title><style>section,canvas{display:block;break-before:page}</style>
    <p>Opening line.</p><section>Middle line.</section><canvas></canvas><section>Last line.</section>`)
  const pdf = await page.pdf()
  await page.goto(origin)
  await page.locator('article .active').waitFor()
  await $('file').evaluate(input => {
    window.bookReads = 0
    input.addEventListener('change', () => {
      const file = input.files[0]
      file.arrayBuffer = () => {
        window.bookReads++
        return File.prototype.arrayBuffer.call(file)
      }
    }, { capture: true, once: true })
  })
  await $('file').setInputFiles({ name: 'controls.pdf', mimeType: 'application/pdf', buffer: pdf })
  await $('sectionNumber').filter({ hasText: '1 of 4' }).waitFor()
  assert.equal(await page.evaluate(() => window.bookReads), 1)
  assert.deepEqual(await page.evaluate(async () => (await import('/store.js')).keys('files')),
    [createHash('sha256').update(pdf).digest('hex')])
  await turn('forward', 2)
  await turn('forward', 4)
  await turn('back', 2)
  await $('chapter').click()
  await $('chapters').getByRole('button', { name: /Page 3/ }).click()
  assert.equal(await $('sectionNumber').textContent(), '3 of 4')
  await $('scanNow').filter({ hasText: 'Read scan' }).waitFor()
  await turn('back', 2)

  await $('play').click()
  await page.locator('body:has(#play[title^="Pause"]) article .active').filter({ hasText: 'Last line.' }).waitFor()
  await page.locator('#play[title^="Play"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.sessions), [['Middle line.', 'Last line.']])

  // Start on the last page. The WAV must include all three readable passages.
  const wav = await download()
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt32LE(40), 3 * 12000 * 2)
  assert.equal(wav.length, 44 + wav.readUInt32LE(40))
  assert.equal(await page.evaluate(() => window.sessions.at(-1)[0]), 'Opening line.')

  // A new page cannot rely on the in-memory replay buffer.
  await page.reload()
  await $('sectionNumber').filter({ hasText: '4 of 4' }).waitFor()
  assert.deepEqual(await download(), wav)
  assert.deepEqual(await page.evaluate(() => window.sessions), [])
  assert.deepEqual(errors, [])
  console.log('Reader controls: blank page navigation, continuous playback and one-click saved WAV reuse OK')
} finally {
  server.close()
  await browser.close()
}
