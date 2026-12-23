// From web/ after building: node tests/audiobook.mjs <public 31m directory>
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'

const weights = process.argv[2]
assert(weights, 'Use the same local public files as tests/bench.mjs')
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm' }
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const name = path === '/' ? '/index.html' : path
  try {
    const bytes = await readFile(join('dist', name))
    res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] || 'application/octet-stream' }).end(bytes)
  } catch { res.writeHead(404).end() }
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const ctx = await browser.newContext(), page = await ctx.newPage(), errors = []
  const $ = id => page.locator('#' + id)
  const openExport = async () => {
    await $('options').click()
    await $('exports').locator('summary').click()
    await $('bookCoverage').filter({ hasText: 'have text' }).waitFor()
  }
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await ctx.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Unexpected network request')
    return route.abort()
  })
  await page.setContent(`<title>Listen</title><p>Here comes the train.</p>
    <canvas style="display:block;break-before:page" width="800" height="180"></canvas>
    <p style="break-before:page">This is the last stop.</p>`)
  await page.evaluate(() => {
    const c = document.querySelector('canvas').getContext('2d')
    c.font = '40px Arial'
    c.fillText('The morning train leaves at nine.', 30, 90)
  })
  const pdf = await page.pdf()
  await page.goto(origin)
  await page.waitForFunction(() => !document.querySelector('#lock').disabled)
  // Seed the real reader cache locally. Narrator must verify every asset again.
  const list = await page.evaluate(async () => {
    const { registry } = await (await import('/core.js')).loadCore()
    const { assets } = await import('/speech.js')
    const { PhononTTS } = await import('/vendor/phonon/index.js')
    const stream = PhononTTS.prototype.stream
    window.spoken = []
    PhononTTS.prototype.stream = function(text, opts) {
      window.spoken.push(text)
      return stream.call(this, text, opts)
    }
    return assets(registry, { model: registry.models[0], quant: 'q8', voice: 'Reuben' })
  })
  for (const asset of list) {
    assert(asset.commercial && !asset.gated)
    const bytes = await readFile(join(weights, asset.role === 'voice' ? 'default-voice.safetensors' : asset.path))
    await page.evaluate(async ({ key, data }) => {
      const { put } = await import('/store.js')
      await put('assets', key, { hash: key, blob: new Blob([Uint8Array.fromBase64(data)]) })
    }, { key: asset.key, data: bytes.toString('base64') })
  }
  await $('file').setInputFiles({ name: 'train.pdf', mimeType: 'application/pdf', buffer: pdf })
  await $('sectionNumber').filter({ hasText: '1 of 3' }).waitFor()
  await $('forward').click()
  await openExport()
  assert.match(await $('bookCoverage').innerText(), /2 of 3 pages.*No text: 2/)
  assert(await $('bookWav').isDisabled())
  await $('skipEmpty').check()
  await $('bookWav').click()
  await $('downloadBook').waitFor()
  assert.deepEqual(await page.evaluate(() => spoken), ['Here comes the train.', 'This is the last stop.'])
  assert.equal(await $('sectionNumber').textContent(), '2 of 3')
  await $('close').click()
  await $('scanNow').click()
  await $('scanPage').click()
  await $('pages').filter({ hasText: /morning train/i }).waitFor()
  await openExport()
  assert.match(await $('bookCoverage').innerText(), /3 of 3 pages/)
  assert(await $('skipEmpty').isHidden())
  page.once('dialog', dialog => dialog.accept())
  await $('bookWav').click()
  await $('panelMessage').filter({ hasText: 'Audiobook saved' }).waitFor()
  const speech = await page.evaluate(() => spoken.slice(-3))
  assert.match(speech.join(' '), /^Here comes the train\. The morning train leaves at nine\. This is the last stop\.$/i)
  assert.equal(await $('sectionNumber').textContent(), '2 of 3')
  const download = page.waitForEvent('download')
  await $('downloadBook').click()
  const wav = await readFile(await (await download).path())
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt32LE(40), wav.length - 44)
  assert(wav.subarray(44).some(byte => byte))
  const count = await page.evaluate(() => spoken.length)
  await $('close').click()
  await $('play').click()
  await page.waitForFunction(() => document.querySelector('#play').title.startsWith('Pause'))
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => spoken.length), count, 'reuse the exported passage')
  await $('options').click()
  await $('storage').locator('summary').click()
  await $('lock').check()
  await $('locked').waitFor()
  await $('close').click()
  await ctx.setOffline(true)
  await page.reload()
  await page.waitForFunction(() => !document.querySelector('#lock').disabled)
  await openExport()
  await $('audioFile').evaluate(audio => audio.play())
  await page.waitForFunction(() => document.querySelector('#audioFile').currentTime > .1)
  const seconds = await $('audioFile').evaluate(audio => audio.duration)
  assert(Math.abs(seconds - (wav.length - 44) / 48000) < .01)
  page.once('dialog', dialog => dialog.accept())
  await $('removeBookAudio').click()
  await $('savedAudio').waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log({ seconds, bytes: wav.length, calls: count, errors })
  console.log('PDF, explicit skip, OCR, replacement, WAV download, buffer reuse, offline reload/playback and removal OK')
} finally {
  await browser.close()
  server.close()
}
