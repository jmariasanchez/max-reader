// After building, run node tests/long-wave.mjs [chrome|firefox|webkit ...].
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium, firefox, webkit } from 'playwright'

const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<audio controls></audio>')
  if (!/^\/[\w-]+\.js$/.test(url)) return res.writeHead(404).end()
  const body = await readFile('dist' + url).catch(() => null)
  res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/javascript' }).end(body)
})
const browsers = { chrome: chromium, firefox, webkit }
const targets = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(browsers)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  for (const name of targets) {
    // WebKit private contexts may deny file access. Empty path = new temporary profile.
    const ctx = await browsers[name].launchPersistentContext('', name === 'chrome' ? { channel: name } : {})
    try {
      const page = await ctx.newPage()
      await page.goto('http://127.0.0.1:' + server.address().port)
      const result = await page.evaluate(async () => {
        const { saveAudio, savedAudio, bookPassages } = await import('/audiobook.js')
        const { ReplayBuffer } = await import('/replay.js')
        const replay = new ReplayBuffer()
        const pcm = new Float32Array(24000).fill(0.25)
        const engine = replay.wrap({ sampleRate: 24000, async *stream() { yield pcm } }, 'test')
        const rows = Array.from({ length: 1860 }, (_, section) => ({ text: `Sentence ${section}.`, section, paragraph: 0 }))
        const file = await saveAudio('test', null, engine, bookPassages(rows, 'en', false), new AbortController().signal)
        const audio = document.querySelector('audio')
        await new Promise((resolve, reject) => {
          audio.onloadedmetadata = resolve
          audio.onerror = () => reject(Error(audio.error.message))
          setTimeout(() => reject(Error('Metadata timeout')), 10000)
          audio.src = URL.createObjectURL(file)
        })
        const abort = new AbortController()
        let canceled = false
        pcm.fill(-0.5)
        try {
          await saveAudio('test', file, engine, bookPassages(rows, 'en', false), abort.signal, ({ samples }) => {
            if (samples > 240000) abort.abort()
          })
        } catch (error) {
          if (error.name !== 'AbortError') throw error
          canceled = true
        }
        const after = await savedAudio('test')
        const header = new DataView(await after.slice(0, 46).arrayBuffer())
        return { canceled, seconds: audio.duration, size: after.size, replay: replay.bytes,
          data: header.getUint32(40, true), first: header.getInt16(44, true),
          unchanged: after.lastModified === file.lastModified && file.size === after.size }
      })
      console.log(name, ctx.browser().version(), result)
      assert(result.canceled && result.unchanged)
      assert(result.replay > 0 && result.replay <= 16 * 1024 * 1024)
      assert(Math.abs(result.seconds - 1860) < 0.1)
      assert.equal(result.first, 8191)
      assert.equal(result.data, 1860 * 48000)
      assert.equal(result.size, result.data + 44) // includes any stray bytes beyond the RIFF payload
    } finally { await ctx.close() }
  }
} finally { server.close() }
