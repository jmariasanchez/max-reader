// From web after build. No external requests. Optionally supply the pinned public
// 31M folder to use Phonon instead of the deterministic fault-injection worker.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium, devices, firefox, webkit } from 'playwright'
import { strToU8, zipSync } from 'fflate'

const [, , name = 'chrome', weights] = process.argv
const types = { css: 'text/css', html: 'text/html', js: 'text/javascript', mjs: 'text/javascript',
  svg: 'image/svg+xml', wasm: 'application/wasm', woff2: 'font/woff2' }
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  if (path === '/stall.js') {
    return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(
      "registerProcessor('reader-output', class extends AudioWorkletProcessor { process() { return true } })")
  }
  const file = path === '/' ? '/index.html' : path
  try {
    const data = await readFile('dist' + file)
    res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] || 'application/octet-stream' }).end(data)
  } catch { res.writeHead(404).end() }
})

const epub = zipSync(Object.fromEntries(Object.entries({
  'META-INF/container.xml': '<container><rootfile full-path="book.opf"/></container>',
  'book.opf': '<package><metadata><title>Across the sound</title></metadata><manifest><item id="one" href="one.xhtml"/></manifest><spine><itemref idref="one"/></spine></package>',
  'one.xhtml': '<p>The islands appeared one by one in the first light of morning. A ferry came into view and turned slowly toward the harbour. The passengers watched from the deck.</p>'
}).map(([key, value]) => [key, strToU8(value)])))

const fakeWorker = `
  export class PhononTTS {
    static async load({ device }) {
      window.loads.push(device)
      if (window.fault === 'idle') await window.audio.suspend()
      return {
        device: device === 'auto' ? 'webgpu' : device, sampleRate: 24000, dispose() {},
        async *stream(text) {
          window.calls.push([this.device, text])
          if (window.fault === 'stall') await new Promise(() => {})
          yield new Float32Array(1920)
          if (this.device === 'webgpu' || window.fault === 'silent') return
          for (let i = 0; i < 40; i++) {
            yield Float32Array.from({ length: 1920 }, (_, j) => .1 * Math.sin(.05 * (i * 1920 + j)))
          }
        }
      }
    }
  }`

function observeAudio(inject) {
  window.loads = []
  window.calls = []
  window.outputs = []
  window.fileReads = 0
  const read = File.prototype.arrayBuffer
  File.prototype.arrayBuffer = function () {
    if (this.name === 'crossing.epub') window.fileReads++
    return read.call(this)
  }
  if (inject) {
    Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } })
    const voices = [{ name: 'Remote', lang: 'en-US', localService: false, default: true },
      { name: 'Installed', lang: 'en-GB', localService: true }]
    window.spoken = []
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => voices, addEventListener() {},
      speak(line) {
        window.spoken.push([line.voice.name, line.text])
        if (window.fault === 'no-start') line.onend()
        else if (window.fault === 'delayed-start') window.pendingSpeech = line
        else line.onstart()
      },
      cancel() {}
    } })
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  }
  const Base = window.AudioContext
  window.AudioContext = class extends Base {
    constructor(options) {
      super(options)
      window.audio = this
      window.requestedRate = options?.sampleRate
      if (window.fault === 'module') this.audioWorklet.addModule = () => Promise.reject(Error('Worklet failed'))
      if (window.fault === 'no-render') {
        const add = this.audioWorklet.addModule.bind(this.audioWorklet)
        this.audioWorklet.addModule = () => add('/stall.js')
      }
    }
    resume() {
      if (window.fault === 'blocked') return Promise.reject(new DOMException('Blocked', 'NotAllowedError'))
      return super.resume()
    }
  }
  // Measure the live worklet's output, independently of the app's state label.
  const connect = AudioNode.prototype.connect
  AudioNode.prototype.connect = function (destination, ...args) {
    if (this instanceof AudioWorkletNode && destination === this.context.destination) {
      const analyser = this.context.createAnalyser()
      connect.call(this, analyser)
      const meter = { rms: 0, rate: this.context.sampleRate }
      window.outputs.push(meter)
      const data = new Float32Array(analyser.fftSize)
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(data)
        meter.rms = Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length)
        if (meter.rms > .01 || this.context.state === 'closed') clearInterval(timer)
      }, 25)
    }
    return connect.call(this, destination, ...args)
  }
}

const browser = await ({ chrome: chromium, firefox, webkit })[name].launch(name === 'chrome' ? { channel: 'chrome' } : {})
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const errors = []
  const bytes = Buffer.from('local voice fixture')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const profile = { chrome: devices['Pixel 7'], webkit: devices['iPhone 14'] }[name]
  const context = await browser.newContext({ ...profile, viewport: { width: 390, height: 844 }, hasTouch: true,
    isMobile: name !== 'firefox', serviceWorkers: 'block' })
  await context.addInitScript(observeAudio, !weights)
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  const $ = id => page.locator('#' + id)
  const tap = id => $(id).tap()
  const state = value => page.locator('#player[data-state="' + value + '"]').waitFor({ timeout: 20000 })
  const audible = async () => {
    await state('playing')
    await page.waitForFunction(() => window.outputs.at(-1)?.rms > .01)
    assert.match(await $('backend').textContent(), /CPU/)
  }
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'blob:') return route.continue()
    if (url.origin === origin) {
      if (!weights && url.pathname === '/core.js') {
        const body = `import { loadCore as load } from '/real.js'
          export async function loadCore() {
            const core = await load()
            const { models: [m], voices } = core.registry
            for (const file of [m.config, m.tokenizer, m.weights.q8, voices.Reuben])
              Object.assign(file, { size: ${bytes.length}, sha256: '${hash}' })
            return core
          }`
        return route.fulfill({ contentType: 'text/javascript', body })
      }
      if (!weights && url.pathname === '/real.js') return route.fulfill({ path: 'dist/core.js' })
      if (!weights && url.pathname === '/vendor/phonon/index.js') {
        return route.fulfill({ contentType: 'text/javascript', body: fakeWorker })
      }
      return route.continue()
    }
    const file = url.pathname.split('/').pop()
    const path = file === 'CF0NgaMwHMMrHZn0.safetensors' ? 'default-voice.safetensors' : file
    if (url.origin !== 'https://huggingface.co' ||
      !['config.json', 'tokenizer.json', 'model.q8.gguf', 'default-voice.safetensors'].includes(path)) {
      errors.push(url.origin + url.pathname)
      return route.abort()
    }
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin },
      body: weights ? await readFile(join(weights, path)) : bytes })
  })
  await page.goto(origin)
  await page.locator('article .active').waitFor()
  const chooser = page.waitForEvent('filechooser')
  await tap('open')
  await (await chooser).setFiles({ name: 'crossing.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(epub) })
  await $('title').filter({ hasText: 'Across the sound' }).waitFor()
  assert.equal(await page.evaluate(() => window.fileReads), 1)
  if (!weights) {
    for (const [fault, text] of [['blocked', 'blocked'], ['module', 'Worklet failed'], ['silent', 'no sound']]) {
      await page.evaluate(f => { window.fault = f }, fault)
      await tap('play')
      await $('notice').filter({ hasText: text }).waitFor()
      await state('stopped')
      assert.equal(await $('retry').isVisible(), true)
    }
    assert.equal(await page.evaluate(() => window.spoken.length), 0)
    await page.evaluate(() => { window.fault = 'stall' })
    await tap('retry')
    await page.waitForFunction(() => window.calls.length === 2)
    await tap('cancelLoad')
    await state('stopped')
    await page.evaluate(() => { window.fault = 'no-render'; return window.audio.close() })
    await tap('play')
    await $('notice').filter({ hasText: 'interrupted' }).waitFor({ timeout: 12000 })
    await state('stopped')
    await page.reload()
    await $('title').filter({ hasText: 'Across the sound' }).waitFor()
    await page.evaluate(() => { window.fault = 'idle' })
  }
  await tap('play')
  await audible()
  assert.equal(await page.evaluate(() => window.requestedRate), undefined)
  if (!weights) {
    assert.deepEqual(await page.evaluate(() => window.loads), ['cpu'])
    assert.equal(await page.evaluate(() => navigator.audioSession.type), 'playback')
  }
  await tap('play')
  await state('paused')
  assert.equal(await page.evaluate(() => window.audio.state), 'suspended')
  await tap('play')
  await state('playing')
  await tap('next')
  await page.locator('#line1.active').waitFor()
  await audible()
  assert.ok(await page.evaluate(() => window.outputs.length >= 2))
  console.log(name, browser.version(), weights ? 'Phonon' : 'fixture', 'after import and seek', await page.evaluate(() => window.outputs))
  // Simulate the OS suspending the active audio graph, then recover on a tap.
  await page.evaluate(() => window.audio.suspend())
  await $('notice').filter({ hasText: 'interrupted' }).waitFor()
  await state('stopped')
  await tap('retry')
  await audible()
  assert.equal(await $('seek').inputValue(), '1')
  await page.keyboard.press('Escape')
  await state('stopped')
  if (name === 'chrome') {
    // Verify that the alternate, saved-audiobook transport is audible too.
    const download = page.waitForEvent('download')
    await tap('export')
    const wav = await readFile(await (await download).path())
    assert.equal(wav.readUInt32LE(24), 24000)
    assert.ok(wav.subarray(44).some(value => value !== 0))
    await page.locator('#savedAudio summary').tap()
    await $('audioFile').evaluate(audio => { audio.muted = true })
    await tap('followBook')
    await $('panelMessage').filter({ hasText: 'Unmute' }).waitFor()
    await state('stopped')
    await $('audioFile').evaluate(audio => { audio.muted = false })
    await tap('followBook')
    await state('playing')
    assert.equal(await $('voiceName').textContent(), 'Audiobook')
    await $('audioFile').evaluate(audio => audio.pause())
    await state('paused')
    await tap('play')
    await state('playing')
    await tap('prev')
    assert.equal(await $('seek').inputValue(), '0')
    await tap('voice')
    await state('stopped')
    assert.ok(await $('audioFile').evaluate(audio => audio.paused))
    console.log('Saved WAV signal, muted controls, interruption, resume and synchronized seek OK')
  }
  if (!weights) {
    const position = await $('seek').inputValue()
    const graphs = await page.evaluate(() => window.outputs.length)
    await tap('voice')
    await tap('testSound')
    await page.waitForFunction(n => window.outputs.length > n && window.outputs.at(-1).rms > .01, graphs)
    await $('panelMessage').filter({ hasText: 'tone' }).waitFor()
    assert.equal(await $('seek').inputValue(), position)
    await tap('close')
    await tap('voice')
    await tap('device')
    await state('playing')
    await tap('play')
    await state('paused')
    await tap('play')
    await state('playing')
    assert.deepEqual(await page.evaluate(() => window.spoken.map(([voice]) => voice)), ['Installed', 'Installed'])
    // The device restarts a cancelled utterance when resuming. It may take
    // time to start, or never start at all. Only onstart confirms playback.
    await tap('play')
    await state('paused')
    await page.evaluate(() => { window.fault = 'delayed-start' })
    await tap('play')
    await page.waitForFunction(() => !!window.pendingSpeech)
    assert.equal(await $('player').getAttribute('data-state'), 'loading')
    assert.equal(await $('voiceState').textContent(), 'Starting…')
    await page.evaluate(() => window.pendingSpeech.onstart())
    await state('playing')
    await page.keyboard.press('Escape')
    await state('stopped')
    await page.evaluate(() => { window.fault = 'no-start' })
    await tap('voice')
    await tap('device')
    await $('notice').filter({ hasText: 'stopped responding' }).waitFor()
    await state('stopped')
    assert.equal(await $('seek').inputValue(), position)
    await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }))
    await page.reload()
    await page.locator('article .active').waitFor()
    await $('file').setInputFiles({ name: 'temporary.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(epub) })
    await $('title').filter({ hasText: 'Across the sound' }).waitFor()
    await $('temporary').waitFor()
    await tap('play')
    await audible()
    await page.keyboard.press('Escape')
    await tap('voice')
    await $('voiceInfo').filter({ hasText: 'Ready in this tab' }).waitFor()
    assert.ok(await $('save').isDisabled())
    // A desktop GPU can return a complete stream of zeroes without throwing.
    const desktop = await browser.newPage({ serviceWorkers: 'block' })
    await desktop.route('**/*', route => {
      const url = new URL(route.request().url()), path = url.pathname
      if (path === '/vendor/phonon/index.js') return route.fulfill({ contentType: 'text/javascript', body: fakeWorker })
      if (url.origin === 'https://huggingface.co' && path.startsWith('/gradium/')) {
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin }, body: bytes })
      }
      if (url.origin === origin) return route.continue()
      errors.push(url.origin)
      return route.abort()
    })
    await desktop.goto(origin)
    const retry = await desktop.evaluate(async ({ hash, size }) => {
      const core = await (await import('/core.js')).loadCore()
      const { Narrator } = await import('/speech.js')
      const { models: [model], voices } = core.registry
      for (const file of [model.config, model.tokenizer, model.weights.q8, voices.Reuben]) Object.assign(file, { size, sha256: hash })
      window.loads = []
      window.calls = []
      const narrator = new Narrator(core)
      const voice = await narrator.prepare({ model, quant: 'q8', lang: 'en', voice: 'Reuben' }, () => {}, new AbortController().signal)
      let frames = 0
      for await (const pcm of voice.stream('Crossing')) frames += pcm.length
      narrator.dispose()
      return { loads: window.loads, frames }
    }, { hash, size: bytes.length })
    assert.deepEqual(retry, { loads: ['auto', 'cpu'], frames: 41 * 1920 })
    const repair = await desktop.evaluate(async ({ hash, size }) => {
      const core = await (await import('/core.js')).loadCore()
      const { Narrator } = await import('/speech.js')
      const { get, put } = await import('/store.js')
      const { models: [model], voices } = core.registry
      for (const file of [model.config, model.tokenizer, model.weights.q8, voices.Reuben]) Object.assign(file, { size, sha256: hash })
      await put('assets', hash, { blob: new Blob(['corrupt']) })
      const narrator = new Narrator(core)
      const prepare = offline => narrator.prepare({ model, quant: 'q8', lang: 'en', voice: 'Reuben', offline },
        () => {}, new AbortController().signal)
      const blocked = await prepare(true).then(() => false, e => e.name === 'DataError')
      await prepare(false)
      narrator.dispose()
      return { blocked, saved: (await get('assets', hash)).hash }
    }, { hash, size: bytes.length })
    assert.deepEqual(repair, { blocked: true, saved: hash })
    // Earlier builds could persist silent samples. A hit here must regenerate.
    const regenerated = await desktop.evaluate(async () => {
      const { PassageStore } = await import('/passages.js')
      const { digest } = await import('/store.js')
      const store = new PassageStore()
      await store.stats()
      const id = await digest(new TextEncoder().encode(JSON.stringify(['old', 'cpu', 24000, 'Hello'])))
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('max-reader-passages')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const tx = request.result.transaction('audio', 'readwrite')
          tx.objectStore('audio').put([new Float32Array(1920)], id)
          tx.oncomplete = () => { request.result.close(); resolve() }
          tx.onabort = () => reject(tx.error)
        }
      })
      const engine = { device: 'cpu', sampleRate: 24000, async *stream() { yield Float32Array.of(.25, -.25) } }
      const audio = []
      for await (const pcm of store.wrap(engine, 'old').stream('Hello')) audio.push(...pcm)
      return audio
    })
    assert.deepEqual(regenerated, [.25, -.25])
  }
  assert.deepEqual(errors, [])
  console.log(name, 'touch open, audible CPU playback, pause, resume, seek and interruption recovery OK')
} finally {
  server.close()
  await browser.close()
}
