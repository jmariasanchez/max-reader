// From web/ after building: node tests/book-flow.mjs <public 31m directory> [origin]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'

const [, , weights, target] = process.argv
assert(weights, 'Supply the local public 31m files used by tests/bench.mjs')
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  wasm: 'application/wasm', svg: 'image/svg+xml', woff2: 'font/woff2' }
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const name = path === '/' ? '/index.html' : path
  try {
    const bytes = await readFile(new URL('../dist' + name, import.meta.url))
    res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] || 'application/octet-stream' }).end(bytes)
  } catch { res.writeHead(404).end() }
})

async function observeSpeech(interrupt) {
  const { PhononTTS } = await import('/vendor/phonon/index.js')
  const stream = PhononTTS.prototype.stream
  window.calls = []
  PhononTTS.prototype.stream = async function* (text, options) {
    const call = { text, voice: options.voice, samples: 0 }
    window.calls.push(call)
    for await (const pcm of stream.call(this, text, options)) {
      call.samples += pcm.length
      yield pcm
      // Leave passage nine in flight, never complete enough for a replay cache hit.
      if (interrupt && window.calls.length === 9 && call.samples) {
        window.interrupted = true
        await new Promise(() => {})
      }
    }
  }
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  if (!target) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = target ? new URL(target).origin : 'http://127.0.0.1:' + server.address().port
  const ctx = await browser.newContext(), page = await ctx.newPage(), errors = []
  const $ = id => page.locator('#' + id)
  const ready = () => page.waitForFunction(() => !document.querySelector('#lock').disabled, undefined, { timeout: 95000 })
  const openExport = async () => {
    await $('options').click()
    await $('exports').locator('summary').click()
    await $('bookCoverage').filter({ hasText: '3 of 3 sections have text' }).waitFor()
  }
  const download = async id => {
    const link = page.locator(`a#${id}[download][href^="blob:"]`)
    await link.waitFor({ timeout: 120000 })
    const [file] = await Promise.all([page.waitForEvent('download'), link.click()])
    assert.equal(file.suggestedFilename(), await link.getAttribute('download'))
    return readFile(await file.path())
  }
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await ctx.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.fallback()
    errors.push('Unexpected cross-origin request')
    return route.abort()
  })
  assert.equal((await page.goto(origin)).status(), 200)
  await ready()
  assert.equal(await $('title').innerText(), 'The Night Ferry')
  const assets = await page.evaluate(async () => {
    const { registry } = await (await import('/core.js')).loadCore()
    const { assets } = await import('/speech.js')
    return assets(registry, { model: registry.models[0], quant: 'q8', voice: 'Reuben' })
  })
  for (const asset of assets) {
    assert(asset.commercial && !asset.gated)
    const name = asset.role === 'voice' ? 'default-voice.safetensors' : asset.path
    assert(['config.json', 'tokenizer.json', 'model.q8.gguf', 'default-voice.safetensors'].includes(name))
    const bytes = await readFile(join(weights, name))
    await page.evaluate(async ({ key, data }) => {
      const { put } = await import('/store.js')
      await put('assets', key, { hash: key, blob: new Blob([Uint8Array.fromBase64(data)]) })
    }, { key: asset.key, data: bytes.toString('base64') })
  }

  const lines = []
  for (let section = 0; section < 3; section++) {
    if (section) await $('forward').click()
    const texts = await $('pages').locator('span[data-index]').allTextContents()
    for (const text of texts) lines.push({ text: text.trim(), section })
  }
  await $('back').click()
  assert.equal(await $('seek').inputValue(), '8')
  await page.evaluate(observeSpeech, true)
  await openExport()
  assert.equal(await $('speaker').inputValue(), 'Reuben')
  await $('bookWav').click()
  await page.waitForFunction(() => window.interrupted, undefined, { timeout: 120000 })
  const first = await page.evaluate(() => window.calls)
  assert.equal(first.pop().text, lines[8].text)
  assert.equal(first.length, 8)
  await page.reload()
  await ready()
  await page.evaluate(observeSpeech, false)
  await openExport()
  await $('draftInfo').filter({ hasText: /Reuben.*\b8 passages saved/ }).waitFor()
  assert.equal(await $('bookWav').innerText(), 'Resume audiobook')
  assert(await $('savedAudio').isHidden())
  const draft = await page.evaluate(async () => {
    const { draft, chunk, digest } = await import('/store.js')
    const { count, samples } = await draft('sample')
    const { blocks } = await chunk('sample', 0)
    return { count, samples, hash: await digest(await new Blob(blocks).arrayBuffer()) }
  })
  assert.equal(draft.count, 8)
  assert.equal(draft.samples, first.reduce((total, call) => total + call.samples, 0))
  await $('bookWav').click()
  await $('downloadBook').waitFor({ timeout: 180000 })
  assert(await $('draftInfo').isHidden())
  const calls = first.concat(await page.evaluate(() => window.calls))
  assert.deepEqual(calls.map(call => call.text), lines.map(line => line.text))
  assert(calls.every(call => call.samples > 0 && call.voice === 'Reuben'))
  const wav = await download('downloadBook')
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.equal(wav.readUInt32LE(40), wav.length - 44)
  assert.equal(createHash('sha256').update(wav.subarray(44, 44 + draft.samples * 2)).digest('hex'), draft.hash)
  let samples = 0
  const cues = calls.map(({ samples: length }, position) => {
    const start = samples
    samples += length
    assert(wav.subarray(44 + start * 2, 44 + samples * 2).some(byte => byte), `Silent passage ${position}`)
    return { position, end: position, section: lines[position].section, start }
  })
  assert.equal(wav.length, 44 + samples * 2)
  console.log({ resumedAt: draft.count, passages: calls.length, seconds: samples / 24000, wavBytes: wav.length })

  await $('storage').locator('summary').click()
  await $('lock').check()
  await $('locked').waitFor()
  await $('close').click()
  await ctx.setOffline(true)
  await page.reload()
  await ready()
  assert(await $('lock').isChecked())
  assert.equal(await page.evaluate(() => navigator.onLine), false)
  await page.evaluate(observeSpeech, false)
  const saved = await page.evaluate(async () => {
    const { draft, chunk, timeline } = await import('/store.js')
    return { draft: await draft('sample'), chunk: await chunk('sample', 0), cues: (await timeline('sample')).cues }
  })
  assert.deepEqual(saved, { draft: undefined, chunk: undefined, cues })
  assert.equal(await $('seek').inputValue(), '8')
  await openExport()
  await $('followBook').click()
  await $('drawer').waitFor({ state: 'hidden' })
  const playing = async position => {
    await page.locator(`#line${position}.active[aria-current="true"]`).waitFor()
    await page.locator('#play[title^="Pause"] svg.pause').waitFor()
    assert.equal(await $('voiceName').innerText(), 'Audiobook')
    assert.equal(await $('seek').inputValue(), String(position))
    const time = await $('audioFile').evaluate(audio => audio.paused ? -1 : audio.currentTime)
    assert(time >= cues[position].start / 24000 - .05 && time < cues[position + 1].start / 24000, `Passage ${position} at ${time}s`)
  }
  await playing(8)
  await $('next').click()
  await playing(9)
  await $('play').click()
  assert.match(await $('play').getAttribute('title'), /^Resume/)
  assert(await $('audioFile').evaluate(audio => audio.paused))
  await $('play').click()
  await playing(9)
  await playing(10) // Automatic highlight change, without another seek.
  await page.keyboard.press('Escape')
  await page.locator('#play[title^="Play"]').waitFor()
  assert(await $('audioFile').evaluate(audio => audio.paused))
  assert.equal(await $('voiceName').innerText(), 'Reuben')

  await openExport()
  await $('compressBook').click()
  const opus = await download('downloadOpus')
  assert.equal(opus.toString('ascii', 0, 4), 'OggS')
  assert(opus.includes('OpusHead') && opus.length < wav.length)
  for (let section = 0; section < 3; section++) {
    const { start } = cues.find(cue => cue.section === section)
    const stamp = new Date(Math.round(start / 24)).toISOString().slice(11, 23)
    assert(opus.includes(`CHAPTER00${section + 1}=${stamp}`), `Missing chapter at ${stamp}`)
  }
  const duration = await page.evaluate(async data => {
    const context = new OfflineAudioContext(1, 1, 48000)
    const audio = await context.decodeAudioData(Uint8Array.fromBase64(data).buffer)
    if (!audio.getChannelData(0).some(x => Math.abs(x) > .001)) throw Error('Silent Opus download')
    return audio.duration
  }, opus.toString('base64'))
  assert(Math.abs(duration - samples / 24000) < .1, `Unexpected Opus duration ${duration}`)
  assert.deepEqual(await page.evaluate(() => window.calls), [], 'Saved playback and compression must not synthesize')
  assert.deepEqual(errors, [])
  console.log({ opusBytes: opus.length, duration, errors })
  console.log('Checkpoint reload, resume, offline saved playback, seek, pause, sync, stop and Opus download OK')
} finally {
  await browser.close()
  if (server.listening) server.close()
}
