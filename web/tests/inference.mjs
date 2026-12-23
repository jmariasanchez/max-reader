// Usage from web/: node tests/inference.mjs <verified public 31m directory>
// Only this loopback benchmark enables shared memory for the threaded comparison.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright'

const dir = process.argv[2], files = new Map()
assert(dir, 'Provide the local Apache-2.0 files used by tests/bench.mjs')
const server = createServer(({ url }, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  if (url === '/') return res.end('<title>Speech inference</title>')
  if (files.has(url)) return res.end(files.get(url))
  if (/^\/(?:core\.(?:wasm|js)|sample\.js|vendor\/phonon\/[\w/-]+\.(?:js|wasm))$/.test(url)) {
    res.setHeader('Content-Type', url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
    return res.end(readFileSync('dist' + url))
  }
  res.writeHead(404).end()
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const setup = await browser.newPage()
  await setup.goto(origin)
  const { model, voice, passages } = await setup.evaluate(async () => {
    const { loadCore } = await import('/core.js')
    const { default: sample } = await import('/sample.js')
    const { registry, segment } = await loadCore()
    const passages = sample.sections[0].text.split(/\n+/).flatMap(line => segment(line).map(s => s.trim()))
    return { passages, model: registry.models.find(m => m.repo === 'gradium/phonon-31m-en'), voice: registry.voices.Reuben }
  })
  await setup.close()
  assert(!model.gated && model.license === 'apache-2.0')
  for (const file of [model.config, model.tokenizer, model.weights.q8, model.weights.q4k, voice]) {
    const name = file === voice ? 'default-voice.safetensors' : file.path
    const data = readFileSync(join(dir, name))
    assert.equal(createHash('sha256').update(data).digest('hex'), file.sha256, name)
    files.set('/' + name, data)
  }
  console.log(browser.version(), passages.length, 'passages')
  for (const [quant, threads, device] of [['q8',1,'cpu'], ['q8',2,'cpu'], ['q8',3,'cpu'], ['q4k',1,'cpu'], ['q8',1,'webgpu']]) {
    const page = await browser.newPage()
    await page.goto(origin)
    const result = await page.evaluate(async ({ quant, threads, device, passages }) => {
      const { PhononTTS } = await import('/vendor/phonon/index.js')
      if (device === 'webgpu') {
        const adapter = await navigator.gpu?.requestAdapter()
        if (!adapter || adapter.info?.isFallbackAdapter || /swiftshader/i.test(adapter.info?.description)) {
          return { skipped: 'No hardware WebGPU adapter' }
        }
      }
      const start = performance.now()
      const engine = await PhononTTS.load({ device, threads, cache: false, lang: 'en', model: {
        config: '/config.json', tokenizer: '/tokenizer.json', weights: { q8: `/model.${quant}.gguf` },
        voices: { Reuben: '/default-voice.safetensors' }
      } })
      const loadMs = performance.now() - start
      if (engine.device !== device || engine.threads !== threads) throw Error('Unexpected runtime fallback')
      async function run(text) {
        let first, samples = 0, energy = 0
        const begin = performance.now()
        for await (const pcm of engine.stream(text)) {
          first ??= performance.now() - begin
          samples += pcm.length
          for (const value of pcm) energy += value * value
        }
        const ms = performance.now() - begin
        if (!(Number.isFinite(energy) && energy > 0 && engine.sampleRate === 24000)) throw Error('Invalid audio')
        return { first, ms, seconds: samples / engine.sampleRate }
      }
      const cold = await run(passages[0]), runs = []
      for (const text of passages) runs.push(await run(text))
      engine.dispose()
      const sum = field => runs.reduce((n, row) => n + row[field], 0)
      const times = runs.map(r => r.first).sort((a,b) => a - b)
      const warmMs = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2
      const ms = sum('ms'), seconds = sum('seconds'), rtf = ms / (1000 * seconds)
      return { loadMs, coldMs: cold.first, warmMs, ms, seconds, rtf, realtime: 1 / rtf }
    }, { quant, threads, device, passages })
    console.log(JSON.stringify({ quant, threads, device, ...result }))
    await page.close()
  }
} finally {
  await browser.close()
  server.close()
}
