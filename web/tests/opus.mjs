// Run directly against src: node tests/opus.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<audio></audio>')
  if (!['/opus.js', '/wave.js'].includes(url)) return res.writeHead(404).end()
  const js = await readFile(new URL('../src' + url, import.meta.url))
  res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js)
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('Unexpected network request')
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(async () => { await import('/opus.js') })
  await page.context().setOffline(true)
  const result = await page.evaluate(async () => {
    const { compress } = await import('/opus.js')
    const { header } = await import('/wave.js')
    // A silent source WAV with two PCM sentinels, spanning many encoder blocks
    // and ending off a packet boundary. Only the saved source is encoded.
    const rate = 24000, samples = rate * 65 + 437
    const pcm = new Int16Array(samples)
    pcm[rate] = 30000
    pcm[samples - 100] = -30000
    const root = await navigator.storage.getDirectory()
    const source = await root.getFileHandle('book.wav', { create: true })
    const sink = await source.createWritable()
    await sink.write(header(samples))
    await sink.write(pcm)
    await sink.close()
    const file = await source.getFile(), steps = []
    const dir = await root.getDirectoryHandle('max-reader-opus-tmp', { create: true })
    await dir.getFileHandle('unrelated.opus', { create: true })
    const chapters = [{ time: 0, title: 'Intro' }, { time: 61.2346, title: 'Caf\u00e9 = \u661f' }]
    const signal = new AbortController().signal
    let maxRead = 0
    file.slice = (start, end) => {
      maxRead = Math.max(maxRead, end - start)
      return Blob.prototype.slice.call(file, start, end)
    }
    file.arrayBuffer = () => { throw Error('Read the entire source WAV') }
    const out = await compress(file, chapters, signal, fraction => steps.push(fraction))
    const audio = document.querySelector('audio')
    await new Promise((resolve, reject) => {
      audio.onloadedmetadata = resolve
      audio.onerror = () => reject(Error(audio.error.message))
      setTimeout(() => reject(Error('Opus metadata timeout')), 10000)
      audio.src = URL.createObjectURL(out)
    })
    const duration = audio.duration
    URL.revokeObjectURL(audio.src)
    const context = new OfflineAudioContext(1, 1, 48000)
    const decoded = await context.decodeAudioData(await out.arrayBuffer())
    const data = decoded.getChannelData(0)
    const peak = i => Math.max(...data.slice(i - 48, i + 48).map(Math.abs))

    const failure = async fn => {
      try { await fn() } catch (error) { return { name: error.name, message: error.message } }
      throw Error('Unexpected conversion success')
    }
    const abort = new AbortController()
    const mid = await failure(() => compress(file, chapters, abort.signal, n => { if (n > 0.5) abort.abort() }))
    const before = await failure(() => compress(file, chapters, abort.signal))
    const truncated = new File([header(2), new Int16Array(1)], 'bad.wav')
    const invalid = await failure(() => compress(truncated, chapters, signal))
    const encoder = window.AudioEncoder
    window.AudioEncoder = undefined
    const unsupported = await failure(() => compress(file, chapters, signal))
    window.AudioEncoder = { async isConfigSupported() { return { supported: false } } }
    const unavailable = await failure(() => compress(file, chapters, signal))
    window.AudioEncoder = { async isConfigSupported() { throw Error('unsupported configuration') } }
    const rejected = await failure(() => compress(file, chapters, signal))
    window.AudioEncoder = encoder
    const remaining = []
    for await (const key of dir.keys()) remaining.push(key)
    const after = await source.getFile()
    return { steps, maxRead, mid, before, invalid, unsupported, unavailable, rejected, remaining, duration, samples,
      sourceBytes: file.size, unchanged: after.size === file.size && after.lastModified === file.lastModified,
      isFile: out instanceof File, name: out.name, type: out.type, bytes: out.size,
      decoded: decoded.duration, peaks: [peak(rate * 2), peak((samples - 100) * 2)],
      prefix: Array.from(new Uint8Array(await out.slice(0, 512).arrayBuffer())),
      tail: Array.from(new Uint8Array(await out.slice(-4096).arrayBuffer())) }
  })
  const { samples, steps, peaks } = result
  const seconds = samples / 24000
  console.log('Chrome', browser.version(), { seconds, duration: result.duration, decoded: result.decoded,
    peaks, sourceBytes: result.sourceBytes, bytes: result.bytes, reports: steps.length })
  assert.deepEqual(errors, [])
  assert(result.isFile && result.unchanged)
  assert.equal(result.name, 'book.opus')
  assert.equal(result.type, 'audio/ogg')
  assert(result.bytes < result.sourceBytes / 4)
  assert(result.maxRead > 0 && result.maxRead <= 256 * 1024)
  assert(steps.length > 1 && steps.every((n, i) => n > (steps[i - 1] ?? -1) && n <= 1))
  assert.equal(steps.at(-1), 1)
  assert(Math.abs(result.duration - seconds) < 0.02)
  assert(Math.abs(result.decoded - seconds) < 0.02)
  assert(peaks.every(value => value > 0.01))
  assert.equal(result.mid.name, 'AbortError')
  assert.equal(result.before.name, 'AbortError')
  assert.match(result.invalid.message, /WAV/)
  assert.match(result.unsupported.message, /Opus.*WAV/)
  assert.match(result.unavailable.message, /Opus.*WAV/)
  assert.match(result.rejected.message, /Opus.*WAV/)
  assert.deepEqual(result.remaining, ['unrelated.opus'])

  const prefix = Buffer.from(result.prefix), tail = Buffer.from(result.tail)
  assert.equal(prefix.toString('ascii', 0, 4), 'OggS')
  const head = prefix.indexOf('OpusHead'), tags = prefix.indexOf('OpusTags')
  assert(head > 0 && tags > head)
  let pos = tags + 8
  const field = () => {
    const length = prefix.readUInt32LE(pos)
    pos += 4 + length
    return prefix.toString('utf8', pos - length, pos)
  }
  field() // vendor
  assert.equal(prefix.readUInt32LE(pos), 4)
  pos += 4
  assert.deepEqual(Array.from({ length: 4 }, field), [
    'CHAPTER001=00:00:00.000', 'CHAPTER001NAME=Intro',
    'CHAPTER002=00:01:01.235', 'CHAPTER002NAME=Caf\u00e9 = \u661f'
  ])
  const eos = tail.lastIndexOf('OggS')
  assert(eos >= 0 && tail[eos + 5] === 4)
  assert.equal(Number(tail.readBigUInt64LE(eos + 6)) - prefix.readUInt16LE(head + 10), samples * 2)
  console.log('Offline Ogg Opus playback, chapter tags, PCM, bounded reads, cancellation and cleanup OK')
} finally {
  await browser.close()
  server.close()
}
