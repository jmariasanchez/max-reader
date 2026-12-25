import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from 'playwright'

const server = createServer(async ({ url }, res) => {
  if (url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Checkpoints</title>')
  if (!/^\/[\w-]+\.js$/.test(url)) return res.writeHead(404).end()
  const file = await readFile(new URL('../dist' + url, import.meta.url)).catch(() => null)
  res.writeHead(file ? 200 : 404, { 'Content-Type': 'text/javascript' }).end(file)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chrome']) {
    const runner = { chrome: chromium, firefox, webkit }[name]
    const ctx = await runner.launchPersistentContext('', name === 'chrome' ? { channel: name } : {})
    try {
      const page = await ctx.newPage()
      await page.goto('http://127.0.0.1:' + server.address().port)
      const result = await page.evaluate(async () => {
        const { savedAudio, saveAudio, discardDraft, bookPassages } = await import('/audiobook.js')
        const { draft, timeline, chunk } = await import('/store.js')
        const rows = Array.from({ length: 19 }, (_, position) => ({ text: String(position), position, end: position, section: position >> 2 }))
        const config = { key: 'a', label: 'Test', revision: '1' }
        let calls = 0, controller
        const voice = { sampleRate: 24000, async *stream() { calls++; yield new Float32Array(17000).fill(.25) } }
        const render = async (items, options = config, report) => {
          controller = new AbortController()
          return saveAudio('book', await savedAudio('book'), voice, items, controller.signal, report, options)
        }
        async function reject(action, message) {
          try { await action() } catch (error) { if (message.test(String(error))) return; throw error }
          throw Error(`Expected ${message}`)
        }
        const first = await render(rows.slice(0, 1))
        await reject(() => render(rows, config, ({ position }) => { if (position === 10) controller.abort() }), /AbortError/)
        const partial = await draft('book')
        await reject(() => render(rows, { ...config, key: 'b' }), /different voice/)
        await reject(() => render(rows, { ...config, revision: '2' }), /different voice/)
        await reject(() => discardDraft('book', first, 'wrong'), /changed/)
        calls = 0
        await reject(() => render(rows, config, ({ assembled }) => { if (assembled) controller.abort() }), /AbortError/)
        const before = await timeline('book'), pending = await draft('book'), old = await savedAudio('book')
        const resumed = calls
        calls = 0
        const final = await render(rows)
        const track = await timeline('book'), repeats = calls
        await reject(() => render(rows, config, ({ position }) => { if (position === 10) controller.abort() }), /AbortError/)
        await discardDraft('book', final, (await draft('book')).token)
        const pdf = rows.slice(0, 10).map((row, i) => ({ ...row, text: i === 7 ? 'inter-' : i === 8 ? 'national.' : row.text }))
        calls = 0
        await saveAudio('pdf', null, voice, bookPassages(pdf, 'en', true, 0, true), new AbortController().signal, null, config)
        const joined = await timeline('pdf')
        return { joined: [calls, joined.cues.length, joined.cues[8].start], checkpoint: partial.count, pending: pending.count, resumed, repeats,
          preserved: old.size === first.size && before.cues.length === 1, final: final.size,
          last: track.cues.at(-1).start, cleared: !await draft('book') && !await chunk('book', 0),
          saved: (await timeline('book')).modified === final.lastModified }
      })
      assert.deepEqual(result, { joined: [9, 10, 7 * 17000 + 17000 * 6 / 15], checkpoint: 8, pending: 19, resumed: 11, repeats: 0, preserved: true,
        final: 646044, last: 306000, cleared: true, saved: true })
      console.log(name, 'checkpoint, conflicts, atomic replacement, finalization retry and discard OK')
    } finally { await ctx.close() }
  }
} finally { server.close() }
