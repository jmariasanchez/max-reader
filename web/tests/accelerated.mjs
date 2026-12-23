// node tests/accelerated.mjs <public 31m directory> [build directory] [Zoey.safetensors]
// Only the pinned public Zoey embedding is fetched when not supplied locally.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'

const [, , weights, build = 'dist', zoey] = process.argv
assert.ok(weights, 'Supply the public 31m directory used by tests/bench.mjs')
const files = new Map(), requests = [], errors = []
let hideGpu = false
const server = createServer(async ({ url }, response) => {
  if (url === '/') return response.end('<title>Speech test</title>')
  if (!/^\/[\w/-]+\.(js|wasm)$/.test(url)) return response.writeHead(404).end()
  const body = await readFile(join(build, url)).catch(() => null)
  if (!body) return response.writeHead(404).end()
  response.setHeader('Content-Type', url.endsWith('.wasm') ? 'application/wasm' : 'application/javascript')
  response.setHeader('Cache-Control', 'no-store')
  if (hideGpu && url === '/vendor/phonon/worker.js') {
    response.write(`Object.defineProperty(navigator, 'gpu', {value: undefined});\n`)
  }
  response.end(body)
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.context().route('**/*', async route => {
    const url = route.request().url()
    if (new URL(url).origin === origin) return route.continue()
    if (!files.has(url)) {
      errors.push(url)
      return route.abort()
    }
    requests.push(files.get(url))
    const path = files.get(url)
    const headers = { 'Access-Control-Allow-Origin': origin }
    if (path) return route.fulfill({ path, headers })
    return route.fulfill({ response: await route.fetch(), headers })
  })
  await page.goto(origin)
  const pins = await page.evaluate(async () => {
    const { loadCore } = await import('/core.js')
    const { assets, Narrator } = await import('/speech.js')
    const core = await loadCore()
    const model = core.registry.models.find(m => m.repo === 'gradium/phonon-31m-en' && !m.gated)
    const defaults = { model, lang: 'en', voice: 'Reuben', quant: 'q8' }
    const narrator = new Narrator(core)
    window.prepare = (options = {}, signal = new AbortController().signal) =>
      narrator.prepare({ ...defaults, ...options }, () => {}, signal)
    window.narrator = narrator
    window.core = core
    return [...assets(core.registry, defaults), ...assets(core.registry, { ...defaults, quant: 'q4k', voice: 'Zoey' })]
  })
  for (const file of pins) {
    assert.ok(!file.gated && file.commercial)
    if (file.role === 'voice') {
      files.set(file.url, file.path.endsWith('/CF0NgaMwHMMrHZn0.safetensors') ? join(weights, 'default-voice.safetensors') : zoey)
    } else files.set(file.url, join(weights, file.path))
  }
  const [download, result] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.evaluate(async () => {
    const { PhononTTS } = await import('/vendor/phonon/index.js')
    const { get, put } = await import('/store.js')
    const { Output, exportWave } = await import('/output.js')
    const { load } = PhononTTS
    const loads = [], added = [], spoken = []
    let fault, disposed = 0
    PhononTTS.load = async options => {
      if (options.cache !== false) throw Error('Unexpected runtime cache')
      loads.push(options.device)
      if (fault === 'init' && options.device === 'auto') throw Error('Worker failed to start')
      const engine = await load(options)
      const { addVoice, stream, dispose } = engine
      engine.dispose = () => { disposed++; dispose.call(engine) }
      engine.addVoice = (name, blob) => {
        if (!(blob instanceof Blob)) throw Error('Expected verified voice bytes')
        added.push(name)
        return addVoice.call(engine, name, blob)
      }
      engine.stream = async function* (text, options) {
        spoken.push(options.voice)
        if (fault === 'early' && engine.device === 'webgpu') throw Error('GPU unavailable')
        for await (const pcm of stream.call(engine, text, options)) {
          yield pcm
          if (fault === 'late') throw Error('Late failure')
        }
      }
      if (fault === 'stale') narrator.dispose()
      return engine
    }
    const speak = async (engine, controller = new AbortController()) => {
      const start = performance.now()
      let samples = 0, energy = 0, first
      for await (const pcm of engine.stream('The ferry was turning back.', { signal: controller.signal })) {
        first ??= performance.now() - start
        samples += pcm.length
        for (const x of pcm) energy += x * x
        if (fault === 'cancel') controller.abort()
      }
      const rms = Math.sqrt(energy / samples)
      if (!(rms > 0.0001 && Number.isFinite(rms)) || engine.sampleRate !== 24000) throw Error('Bad audio')
      return { device: engine.device, threads: engine.threads, first, samples, rms }
    }
    window.speak = speak
    async function rejects(action, pattern) {
      try { await action() }
      catch (error) { if (pattern.test(String(error))) return; throw error }
      throw Error(`Expected rejection: ${pattern}`)
    }
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    const hardware = !!adapter && !adapter.info.isFallbackAdapter
    await rejects(() => prepare({ model: core.registry.models.find(m => m.gated) }), /noncommercial/)
    const a = await prepare()
    const q8 = await speak(a)
    await rejects(() => prepare({ voice: 'Zoey', offline: true }), /Offline lock/)
    const { Reuben, Freya } = core.registry.voices
    await put('assets', Freya.sha256, await get('assets', Reuben.sha256))
    await rejects(() => prepare({ voice: 'Freya', offline: true }), /digest mismatch/)
    const b = await prepare({ voice: 'Zoey' })
    const second = await speak(b)
    await speak(a)
    await prepare({ voice: 'Zoey', offline: true })
    const warm = { frozen: Object.isFrozen(a) && Object.isFrozen(b), loads: loads.slice(), added, spoken: spoken.slice() }
    const output = new Output(), starts = []
    const { signal } = new AbortController()
    await output.unlock()
    await output.play(b, [{ position: 0, text: 'One.' }, { position: 1, text: 'Two.' }], signal, pos => starts.push(pos))
    await output.ctx.close()
    await exportWave(a, 'Three.', signal, 'Speech', () => {})
    fault = 'cancel'
    await rejects(() => speak(a), /AbortError/)
    fault = 'late'
    await rejects(() => speak(b), /Late failure/)
    if (loads.length !== 1) throw Error('Retried interrupted audio')
    fault = 'early'
    const retry = await speak(b)
    fault = null
    if (a.device !== 'cpu') throw Error('Stale wrapper telemetry')
    await speak(a)
    const small = await prepare({ quant: 'q4k' })
    await rejects(() => speak(a), /AbortError/)
    const q4k = await speak(small)
    narrator.dispose()
    fault = 'stale'
    await rejects(() => prepare({ offline: true }), /AbortError/)
    fault = 'init'
    const recovered = await prepare({ offline: true })
    if (recovered.device !== 'cpu') throw Error('No CPU retry after initialization failed')
    narrator.dispose()
    fault = null
    return { hardware, q8, second, warm, starts, retry, q4k, loads, disposed }
  })])
  const wav = await readFile(await download.path())
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(24), 24000)
  assert.ok(wav.subarray(44).some(byte => byte))
  console.log('Chrome', browser.version(), result)
  assert.deepEqual(result.starts, [undefined, 1])
  assert.equal(result.q8.device, result.hardware ? 'webgpu' : 'cpu')
  assert.equal(result.second.device, result.q8.device)
  assert.deepEqual(result.warm, { frozen: true, loads: ['auto'], added: ['Zoey'], spoken: ['Reuben', 'Zoey', 'Reuben'] })
  assert.equal(result.retry.device, 'cpu')
  assert.equal(result.q4k.device, 'cpu')
  assert.deepEqual(result.loads, ['auto', ...result.hardware ? ['cpu'] : [], 'cpu', 'auto', 'auto', 'cpu'])
  assert.equal(result.disposed, result.loads.length - 1) // One injected load never created a worker.
  hideGpu = true
  const cpu = await page.evaluate(async () => {
    const audio = await speak(await prepare({ offline: true }))
    narrator.dispose()
    return audio
  })
  assert.equal(cpu.device, 'cpu')
  assert.equal(cpu.threads, 1)
  assert.equal(requests.length, 6)
  assert.deepEqual(errors, [])
  console.log('Q8 without adapter, verified offline replay:', cpu)
} finally {
  server.close()
  await browser.close()
}
