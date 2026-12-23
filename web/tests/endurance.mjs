// After building: node web/tests/endurance.mjs --sample|--full [--cpu] [--weights DIR] [--book FILE]
// Local inputs only: public 31m files as in bench.mjs and Gutenberg #11 plain text
// from https://www.gutenberg.org/cache/epub/11/pg11.txt. No downloads or persistent profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const { values } = parseArgs({ options: {
  sample: { type: 'boolean' }, full: { type: 'boolean' }, cpu: { type: 'boolean' },
  weights: { type: 'string' }, book: { type: 'string' }
} })
assert(!!values.sample !== !!values.full, 'Choose --sample (8 passages) or --full (all 12 chapters)')
const scratch = process.env.JCODE_SCRATCH_DIR
const weights = values.weights || (scratch && join(scratch, 'mr-weights'))
const book = values.book || (scratch && join(scratch, 'mr-endurance/pg11.txt'))
assert(weights && book, 'Supply --weights DIR and --book FILE or set JCODE_SCRATCH_DIR')
const raw = (await readFile(book, 'utf8')).replaceAll('\r', '')
const body = raw.slice(raw.search(/^CHAPTER I\.$/m), raw.search(/^\*\*\* END OF THE PROJECT GUTENBERG/m)).trim()
assert.equal(createHash('sha256').update(body).digest('hex'),
  'f42aadbe869d3372cd203ad92eca8b5e68042b6352dee2a311b4fedb91717245', 'Expected complete Gutenberg #11 chapter text')
// Undo plain-text line wrapping and omit only decorative rows of asterisks.
const chapters = body.split(/(?=^CHAPTER [IVX]+\.$)/m).map(section => section.trim().split(/\n{2,}/)
  .filter(p => !/^[*\s]+$/.test(p)).map(p => p.replace(/\s+/g, ' ').trim()))
assert.equal(chapters.length, 12)

const fixtures = new Map()
for (const name of ['config.json', 'tokenizer.json', 'model.q8.gguf', 'default-voice.safetensors']) {
  fixtures.set('/' + name, await readFile(join(weights, name)))
}
const server = createServer(async ({ url }, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self' blob: 'wasm-unsafe-eval'")
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Endurance</title>')
  if (fixtures.has(url)) return res.end(fixtures.get(url))
  if (!/^\/[\w/-]+\.(?:wasm|js)$/.test(url)) return res.writeHead(404).end()
  const file = await readFile(new URL('../dist' + url, import.meta.url)).catch(() => null)
  if (!file) return res.writeHead(404).end()
  res.setHeader('Content-Type', url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
  res.end(file)
})

// RSS is a sampled sum for this isolated Chrome instance, not unique physical memory.
async function profile(browser) {
  const cdp = await browser.newBrowserCDPSession()
  const rssKiB = { count: 0 }, thermalState = {}
  async function sample() {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    const ids = processInfo.map(p => p.id).filter(id => id > 0)
    const output = execFileSync('ps', ['-o', 'rss=', '-p', ids.join(',')], { encoding: 'utf8' })
    const rss = output.trim().split(/\s+/).reduce((total, size) => total + Number(size), 0)
    assert(rss > 0, 'Missing browser process RSS')
    rssKiB.count++
    rssKiB.initial ??= rss
    rssKiB.last = rss
    rssKiB.peak = Math.max(rssKiB.peak || 0, rss)
    if (process.platform === 'darwin') {
      let state = 'unavailable'
      try {
        const script = 'ObjC.import("Foundation"); $.NSProcessInfo.processInfo.thermalState'
        const code = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script],
          { encoding: 'utf8', timeout: 2000 }).trim()
        state = ['nominal', 'fair', 'serious', 'critical'][code] || state
      } catch { /* No privileged fallback. */ }
      thermalState[state] = (thermalState[state] || 0) + 1
    }
  }
  await sample()
  let pending, missed = 0
  const timer = setInterval(() => {
    if (!pending) pending = sample().catch(() => { missed++ }).finally(() => { pending = null })
  }, 2000)
  return async () => {
    clearInterval(timer)
    await pending
    await sample()
    return { rssKiB, thermalState, missed }
  }
}

async function run({ chapters, sample, cpu }) {
  const { loadCore } = await import('/core.js')
  const { assets, Narrator } = await import('/speech.js')
  const { put, draft, timeline } = await import('/store.js')
  const { PassageStore } = await import('/passages.js')
  const { ReplayBuffer } = await import('/replay.js')
  const { bookPassages, saveAudio, savedAudio } = await import('/audiobook.js')
  const core = await loadCore(), rows = []
  chapters.forEach((lines, section) => lines.forEach((line, paragraph) => {
    for (const text of core.segment(line)) rows.push({ text, section, paragraph })
  }))
  const all = [...bookPassages(rows, 'en', false)]
  const passages = sample ? all.slice(0, 8) : all
  const count = list => new Set(list.map(p => p.section)).size
  if (count(all) !== chapters.length) throw Error('Missing chapters')
  const compact = text => text.replace(/\s/g, '')
  if (compact(all.map(p => p.text).join('')) !== compact(chapters.flat().join(''))) throw Error('Lost book text')
  const model = core.registry.models.find(m => m.repo === 'gradium/phonon-31m-en' && !m.gated)
  if (cpu) model.runtime.device = 'cpu'
  const selection = { model, lang: 'en', quant: 'q8', voice: 'Reuben', offline: true }
  const narrator = new Narrator(core), replay = new ReplayBuffer(), signal = new AbortController().signal
  const start = performance.now()
  // Populate a fresh offline cache. Narrator.prepare verifies every blob against the dist registry.
  await Promise.all(assets(core.registry, selection).map(async file => {
    if (file.gated || !file.commercial) throw Error('Expected public Apache-2.0 assets')
    const response = await fetch('/' + (file.role === 'voice' ? 'default-voice.safetensors' : file.path))
    if (!response.ok) throw Error(`Missing ${file.role}`)
    await put('assets', file.key, { blob: await response.blob() })
  }))
  const voice = await narrator.prepare(selection, () => {}, signal)
  try {
    const recent = new PassageStore(), revision = 'layout1:original'
    const key = JSON.stringify(['pg11', revision, model.repo, model.revision, model.runtime.version,
      selection.quant, selection.lang, selection.voice])
    const engine = replay.wrap(recent.wrap(voice, key), key)
    const initialDevice = engine.device, rate = engine.sampleRate
    if (rate !== 24000 || !(cpu ? ['cpu'] : ['cpu', 'webgpu']).includes(initialDevice)) throw Error('Unexpected runtime')
    let samples = 0, chunks = 0, energy = 0, peak = 0, clipped = 0, silentChunks = 0, silentPassages = 0
    let completed = 0, firstMs, reported = 0, nextLog = 0
    const devices = {}, starts = []
    const measured = {
      sampleRate: rate,
      async *stream(text, options) {
        starts.push(samples)
        let passageEnergy = 0
        for await (const pcm of engine.stream(text, options)) {
          firstMs ??= performance.now() - ready
          let sum = 0
          for (let i = 0; i < pcm.length; i++) {
            const x = pcm[i]
            sum += x * x
            peak = Math.max(peak, Math.abs(x))
            if (Math.abs(x) > 1) clipped++
          }
          if (!pcm.length || !Number.isFinite(sum)) throw Error(`Bad chunk at passage ${completed + 1}`)
          if (!sum) silentChunks++
          chunks++
          passageEnergy += sum
          samples += pcm.length
          devices[engine.device] = (devices[engine.device] || 0) + pcm.length
          yield pcm
        }
        if (!passageEnergy) silentPassages++
        energy += passageEnergy
        completed++
      }
    }
    const ready = performance.now()
    const file = await saveAudio('pg11', null, measured, passages, signal, progress => {
      reported = progress.samples
      const elapsed = (performance.now() - ready) / 1000
      if (elapsed >= nextLog) {
        window.progress({ chapter: progress.section + 1, completed, total: passages.length, elapsed, seconds: reported / rate })
        nextLog = elapsed + 15
      }
    }, { key, revision, label: 'Reuben / phonon-31m-en / Q8 / en' })
    const end = performance.now(), seconds = samples / rate, exportSeconds = (end - ready) / 1000
    const saved = await savedAudio('pg11')
    const track = await timeline('pg11'), cache = await recent.stats()
    if (await draft('pg11') || track?.revision !== revision || track.size !== saved?.size ||
        track.modified !== saved.lastModified || track.cues.length !== passages.length ||
        track.cues.some(({ position, end, section, start }, i) => start !== starts[i] ||
          position !== passages[i].position || end !== passages[i].end || section !== passages[i].section)) {
      throw Error('Invalid audiobook timeline or unfinished draft')
    }
    if (reported !== samples || completed !== passages.length || saved?.size !== file.size || file.size !== 44 + samples * 2) {
      throw Error('Incomplete audiobook')
    }
    const header = new DataView(await saved.slice(0, 44).arrayBuffer())
    const ascii = (i, n) => new TextDecoder().decode(new Uint8Array(header.buffer, i, n))
    if (ascii(0, 4) !== 'RIFF' || header.getUint32(4, true) !== file.size - 8 || ascii(8, 8) !== 'WAVEfmt ' ||
        header.getUint16(20, true) !== 1 || header.getUint16(22, true) !== 1 || header.getUint32(24, true) !== rate ||
        header.getUint16(34, true) !== 16 || ascii(36, 4) !== 'data' || header.getUint32(40, true) !== samples * 2) {
      throw Error('Invalid saved PCM WAV')
    }
    return { mode: sample ? 'sample' : 'full', chapters: count(passages), passages: completed,
      bookChapters: chapters.length, bookPassages: all.length, symbolsOnly: all.filter(p => !/[\p{L}\p{N}]/u.test(p.text)).length,
      initialDevice, samplesByDevice: devices, cache, cues: track.cues.length,
      loadMs: ready - start, firstMs, elapsedSeconds: (end - start) / 1000, exportSeconds, seconds,
      realtime: seconds / exportSeconds, bytes: file.size, replayBytes: replay.bytes, chunks,
      rms: Math.sqrt(energy / samples), peak, clipped, silentChunks, silentPassages }
  } finally { narrator.dispose() }
}

// Use a fresh disk-backed profile so OPFS and IndexedDB do not consume a private window's memory quota.
const context = await chromium.launchPersistentContext('', { channel: 'chrome' })
const browser = context.browser()
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const page = context.pages()[0]
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  await page.exposeFunction('progress', data => console.error(JSON.stringify(data)))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const finish = await profile(browser)
  let result, metrics
  try { result = await page.evaluate(run, { chapters, sample: values.sample, cpu: values.cpu }) }
  finally { metrics = await finish() }
  console.log(JSON.stringify({ chrome: browser.version(), ...result, ...metrics }))
  assert.deepEqual(errors, [])
  assert(result.rms > 0.0001 && result.chunks >= result.passages, 'Missing speech signal')
  assert.equal(result.silentPassages, 0, 'Silent passages')
} finally {
  server.close()
  await context.close()
}
