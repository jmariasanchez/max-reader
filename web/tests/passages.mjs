// Source-only: node tests/passages.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Passages</title>')
  if (!['/passages.js', '/replay.js', '/wave.js'].includes(url)) return res.writeHead(404).end()
  const body = await readFile(new URL('../src' + url, import.meta.url)).catch(() => null)
  res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/javascript' }).end(body)
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const page = await browser.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const setup = () => page.evaluate(async () => {
    const { PassageStore } = await import('/passages.js')
    const { ReplayBuffer } = await import('/replay.js')
    const store = new PassageStore(), calls = [], key = 'private-book:voice-v1'
    const engine = {
      device: 'cpu', sampleRate: 24000,
      async *stream(text, { signal }) {
        calls.push(text)
        this.signal = signal
        if (text === 'fallback') this.device = 'cpu'
        const pair = Float32Array.of(0.25, -0.5)
        yield pair.subarray(0, 1)
        if (text === 'error') throw Error('Speech failed')
        if (text === 'invalid') yield Float32Array.of(NaN)
        yield pair.subarray(1)
      }
    }
    const voice = store.wrap(engine, key)
    const play = async (text, source = voice) => {
      const samples = []
      for await (const pcm of source.stream(text)) {
        samples.push(...structuredClone(pcm, { transfer: [pcm.buffer] }))
      }
      if (samples.join() !== '0.25,-0.5') throw Error('Unexpected samples: ' + samples)
    }
    Object.assign(window, { PassageStore, ReplayBuffer, store, calls, key, engine, voice, play })
  })
  const empty = { bytes: 0, count: 0 }, one = { bytes: 8, count: 1 }, two = { bytes: 16, count: 2 }
  await setup()
  assert.deepEqual(await page.evaluate(async () => {
    await play('Private sentence.', new ReplayBuffer().wrap(voice, key))
    await play('Private sentence.')
    return [calls, await store.stats()]
  }), [['Private sentence.'], one])
  await page.reload()
  await setup()
  assert.deepEqual(await page.evaluate(async () => {
    const { writeWave } = await import('/wave.js')
    let audio
    const sink = { write(bytes) { if (bytes.length === 4) audio = [...bytes] }, seek() {}, close() {}, abort() {} }
    await writeWave(sink, new ReplayBuffer().wrap(voice, key), [{ text: 'Private sentence.' }], new AbortController().signal)
    await play('Private sentence.')
    return [calls, audio, await store.stats()]
  }), [[], [255, 31, 1, 192], one])

  const records = await page.evaluate(async () => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('max-reader-passages'))
    const tx = db.transaction(db.objectStoreNames)
    const data = await Promise.all([...db.objectStoreNames].flatMap(name => [
      read(tx.objectStore(name).getAllKeys()), read(tx.objectStore(name).getAll())
    ]))
    db.close()
    return JSON.stringify(data)
  })
  assert.match(records, /"[0-9a-f]{64}"/)
  assert.doesNotMatch(records, /private|voice-v1|sentence/i)
  assert.deepEqual(await page.evaluate(async () => {
    await play('Private sentence.', store.wrap(engine, key + '2'))
    await play('Private sentence. ')
    engine.device = 'webgpu'
    await play('Private sentence.')
    await play('fallback')
    await play('fallback')
    engine.sampleRate = 48000
    await play('fallback')
    engine.sampleRate = 24000
    return calls.splice(0)
  }), ['Private sentence.', 'Private sentence. ', 'Private sentence.', 'fallback', 'fallback'])

  assert.deepEqual(await page.evaluate(async () => {
    await store.clear()
    const small = new PassageStore(16), source = small.wrap(engine, key)
    for (const text of ['A', 'B', 'A', 'C', 'A', 'B']) {
      await play(text, source)
      await small.stats()
    }
    return [calls.splice(0), await small.stats()]
  }), [['A', 'B', 'C', 'B'], two])

  assert.deepEqual(await page.evaluate(async () => {
    await store.clear()
    const sizes = []
    for (const [quota, usage] of [[160, 0], [160, 8], [160, 16], [160, 144], [0, 0]]) {
      navigator.storage.estimate = async () => ({ quota, usage })
      await play('quota-' + usage)
      sizes.push(await store.stats())
    }
    delete navigator.storage.estimate
    return sizes
  }), [one, two, two, one, empty])

  assert.deepEqual(await page.evaluate(async () => {
    const failures = []
    for (const cached of [false, true]) {
      if (cached) await play('abort')
      const controller = new AbortController(), { signal } = controller
      const stream = voice.stream('abort', { signal })
      await stream.next()
      if (!cached && engine.signal !== signal) throw Error('Signal not forwarded')
      controller.abort()
      try { await stream.next() } catch (error) { failures.push(error.name) }
      try { await voice.stream('abort', { signal }).next() } catch (error) { failures.push(error.name) }
      failures.push(await store.stats())
    }
    const partial = voice.stream('partial')
    await partial.next()
    await partial.return()
    const stale = voice.stream('stale')
    await stale.next()
    await store.clear()
    await stale.next()
    await stale.next()
    for (const text of ['error', 'invalid']) {
      try { await play(text) } catch (error) { failures.push(error.message) }
    }
    return [...failures, await store.stats()]
  }), ['AbortError', 'AbortError', empty, 'AbortError', 'AbortError', one, 'Speech failed', 'Invalid audio samples.', empty])

  assert.deepEqual(await page.evaluate(async () => {
    // Block a background write before opening its transaction, then clear it.
    let release
    navigator.storage.estimate = () => new Promise(resolve => { release = resolve })
    await play('pending')
    await store.clear()
    release({ quota: 1000, usage: 0 })
    delete navigator.storage.estimate
    await store.stats()
    return new PassageStore().stats()
  }), empty)

  assert.deepEqual(await page.evaluate(async () => {
    // A lagging disk should retain the newest lookahead, including a recently reused entry.
    let release
    navigator.storage.estimate = () => new Promise(resolve => { release = resolve })
    for (const text of ['A', 'B', 'C', 'D', 'A', 'E']) await play(text)
    delete navigator.storage.estimate
    release({ quota: 1000, usage: 0 })
    const stored = await store.stats()
    calls.length = 0
    for (const text of ['A', 'C', 'D', 'E', 'B']) await play(text)
    await store.clear()
    return [stored, calls]
  }), [{ bytes: 32, count: 4 }, ['B']])

  assert.deepEqual(await page.evaluate(async () => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = () => { throw new DOMException('Full', 'QuotaExceededError') }
    await play('full')
    const afterFailure = await store.stats()
    IDBObjectStore.prototype.put = put
    await play('full')
    return [afterFailure, await store.stats()]
  }), [empty, one])

  assert.deepEqual(await page.evaluate(async () => {
    calls.length = 0
    indexedDB.open = () => { throw new DOMException('Denied', 'SecurityError') }
    await play('denied', new PassageStore().wrap(engine, key))
    indexedDB.open = () => ({})
    const timeout = new Promise((_, reject) => setTimeout(() => reject(Error('Playback stalled')), 1000))
    await Promise.race([play('blocked', new PassageStore().wrap(engine, key)), timeout])
    return calls
  }), ['denied', 'blocked'])
  assert.deepEqual(errors, [])
  console.log('Passages: reload, playback, WAV, privacy, identity, LRU, quota, cancellation, clear and storage failures OK')
} finally {
  server.close()
  await browser.close()
}
