// Run after building. --full-size uses the catalog byte counts, not real weights.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('**/*', route => {
    const { origin, pathname } = new URL(route.request().url())
    if (origin !== 'http://127.0.0.1') return route.abort()
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Voices</title>' })
    if (pathname === '/vendor/phonon/index.js') return route.fulfill({ contentType: 'text/javascript',
      body: 'export const PhononTTS = { load: () => ({ sampleRate: 24000, dispose() {} }) }' })
    return route.fulfill({ path: 'dist' + pathname })
  })
  await page.goto('http://127.0.0.1/')
  const result = await page.evaluate(async full => {
    const { loadCore } = await import('/core.js')
    const { Narrator } = await import('/speech.js')
    const { digest, keys, clearVoices, put } = await import('/store.js')
    const core = await loadCore(), { models: [model], voices } = core.registry
    const bodies = new Map()
    for (const file of [model.config, model.tokenizer, model.weights.q8, voices.Reuben, voices.Zoey]) {
      const data = new Uint8Array(full ? file.size : 4096)
      data[0] = bodies.size + 1
      file.size = data.length
      file.sha256 = await digest(data)
      bodies.set(file.path, data)
    }
    let reads = 0, requests = 0
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = function () { reads += this.size; return read.call(this) }
    window.fetch = async url => {
      requests++
      const path = [...bodies.keys()].find(path => url.endsWith('/' + path))
      if (!path) throw Error(`Unexpected request: ${url}`)
      return new Response(bodies.get(path))
    }
    const narrator = new Narrator(core)
    const prepare = (voice, offline = false, save = false) => narrator.prepare({ model, lang: 'en', quant: 'q8', voice, offline },
      () => {}, new AbortController().signal, save)
    await prepare('Reuben')
    const fresh = { requests, reads }
    narrator.dispose()
    requests = reads = 0
    await prepare('Reuben', true)
    const cached = { requests, reads }

    // A second tab can clear storage while the first still has a loaded engine.
    await clearVoices()
    const offlineError = await prepare('Reuben', true, true).then(() => '', e => e.message)
    const lockedRequests = requests
    await prepare('Reuben', false, true)
    const restored = { requests, saved: (await keys('assets')).length }
    const { sha256: key, size: configSize } = model.config
    await put('assets', key, { hash: key, blob: new Blob([new Uint8Array(configSize)]) })
    await prepare('Reuben', false, true)
    const repaired = requests - restored.requests

    // Hold back the last download until a competing Clear removes all three
    // completed writes. Exercise the loaded engine and a cold start separately.
    const races = [], normal = window.fetch
    for (const cold of [false, true]) {
      if (cold) narrator.dispose()
      await clearVoices()
      window.fetch = async url => {
        if (url.endsWith('/' + voices.Reuben.path)) {
          const end = performance.now() + 10000
          while ((await keys('assets')).length < 3) {
            if (performance.now() >= end) throw Error('Missing earlier voice writes')
            await new Promise(resolve => setTimeout(resolve, 10))
          }
          await clearVoices()
        }
        return normal(url)
      }
      races.push(await prepare('Reuben', false, true).then(() => '', e => e.message))
      window.fetch = normal
      await prepare('Reuben', false, true)
    }

    // Missing the final zero must not verify against the zero-filled allocation.
    const { path, size, sha256 } = voices.Zoey
    const errors = []
    for (const data of [bodies.get(path).subarray(0, size - 1), new Uint8Array(size), new Uint8Array(size + 1)]) {
      bodies.set(path, data)
      try { await prepare('Zoey') } catch (error) { errors.push(error.message) }
    }
    window.fetch = async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(size + 1)) },
      cancel() { return new Promise(() => {}) }
    }))
    const stalled = await Promise.race([
      prepare('Zoey').then(() => '', error => error.message),
      new Promise(resolve => setTimeout(() => resolve('Timed out'), 3000))
    ])
    narrator.dispose()
    return { fresh, cached, errors, offlineError, lockedRequests, restored, repaired, races, stalled,
      savedInvalid: (await keys('assets')).includes(sha256),
      total: model.config.size + model.tokenizer.size + model.weights.q8.size + voices.Reuben.size }
  }, process.argv.includes('--full-size'))
  console.log('Voice verification', result.fresh, 'offline', result.cached)
  assert.deepEqual(result.fresh, { requests: 4, reads: 0 })
  assert.deepEqual(result.cached, { requests: 0, reads: result.total })
  assert.match(result.offlineError, /Offline lock/)
  assert.equal(result.lockedRequests, 0)
  assert.deepEqual(result.restored, { requests: 4, saved: 4 })
  assert.equal(result.repaired, 1)
  for (const failure of result.races) assert.match(failure, /removed while saving/)
  assert.match(result.stalled, /Unexpected download size/)
  assert.deepEqual(result.errors.map(e => e.split(':')[0]),
    ['Size or digest mismatch', 'Size or digest mismatch', 'Unexpected download size'])
  assert.equal(result.savedInvalid, false)
} finally { await browser.close() }
