// From web/ after build: node tests/full-worker.mjs [private-model-directory]
// Pass weights straight into an offline Chrome page, never through a server.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

const tiny = 'dist/ocr/tiny', full = process.argv[2]
const graphs = ['rec.onnx', 'orient.onnx', 'det.onnx', 'meta.json']
const load = (dir, names) => Object.fromEntries(names.map(name => [name, readFileSync(join(dir, name), 'base64')]))
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ offline: true })
  // Module workers need a non-opaque origin. Fulfill the page entirely in memory.
  await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('http://localhost/')
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.evaluate(({ source, tiny, full }) => {
    const unpack = entries => Object.fromEntries(Object.entries(entries).map(([name, bytes]) =>
      [name, Uint8Array.fromBase64(bytes).buffer]))
    let files = unpack(tiny)
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' })
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.canvas.width = 1000
    ctx.canvas.height = 1200
    window.scan = async ({ fixture, enabled, broken }) => {
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 1000, 1200)
      ctx.font = '32px Georgia'
      ctx.fillStyle = fixture === 'faint' || fixture === 'turned' ? '#f5f5f5' : 'black'
      if (fixture === 'turned') ctx.setTransform(-1, 0, 0, -1, 1000, 1200)
      if (fixture !== 'blank') ctx.fillText('The morning train leaves at nine.', 80, 160)
      ctx.resetTransform()
      if (fixture === 'mixed') {
        ctx.save()
        ctx.translate(80, 218)
        ctx.scale(.18, 1)
        ctx.fillText('Coffee and apples for the little ferry.', 0, 0)
        ctx.restore()
      }
      const bitmap = await createImageBitmap(ctx.canvas)
      let requests = 0
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Worker timed out')), 30000)
        worker.onerror = event => reject(Error(event.message))
        worker.onmessage = ({ data }) => {
          if (data.needFull) {
            if (++requests > 1) return reject(Error('Repeated full request'))
            const fullFiles = unpack(full)
            if (broken) fullFiles[broken] = new Uint8Array([1, 2, 3]).buffer
            worker.postMessage({ fullFiles }, Object.values(fullFiles))
            return
          }
          clearTimeout(timer)
          resolve({ ...data, requests })
        }
        worker.postMessage({ bitmap, full: enabled, files }, [bitmap, ...Object.values(files || {})])
        files = undefined
      })
    }
  }, {
    source: readFileSync(join(tiny, 'worker.js'), 'utf8'),
    tiny: load(tiny, [...graphs, 'ort.mjs', 'ort.wasm']),
    // Negative tests need only a compatible vocabulary and malformed graph.
    full: full ? load(full, graphs) : load(tiny, ['meta.json'])
  })

  const scan = (fixture, enabled, broken) => page.evaluate(options => window.scan(options), { fixture, enabled, broken })
  const first = 'The morning train leaves at nine.'
  const plain = text => ({ text, fallback: false, recovered: 0, requests: 0 })
  assert.deepEqual(await scan('clean', true), plain(first))
  assert.deepEqual(await scan('blank'), plain(''))
  for (const name of ['meta.json', 'rec.onnx']) {
    const failed = await scan('blank', true, name)
    assert.equal(failed.requests, 1)
    assert.match(failed.error, /Could not load full Indra OCR/)
    assert.ok(!('text' in failed), 'Never report success when the requested fallback broke')
  }
  console.log('Indra worker: Tiny default, lazy full request and bad metadata/graph errors verified')

  if (full) {
    assert.deepEqual(await scan('mixed', false), plain(first))
    for (const name of ['det.onnx', 'orient.onnx']) {
      const failed = await scan('mixed', true, name)
      assert.equal(failed.requests, 1)
      assert.match(failed.error, /Could not load full Indra OCR/)
      assert.ok(!('text' in failed), 'A partial Tiny result must not hide a failed fallback')
    }
    const rescued = { text: first + ' Coffee and apples for the little ferry.', fallback: true, recovered: 1 }
    assert.deepEqual(await scan('mixed', true), { ...rescued, requests: 1 })
    assert.deepEqual(await scan('mixed', true), { ...rescued, requests: 0 })
    assert.deepEqual(await scan('mixed', false), plain(first))
    assert.deepEqual(await scan('faint'), plain(''))
    assert.deepEqual(await scan('faint', true), { text: first, fallback: true, recovered: 1, requests: 0 })
    assert.deepEqual(await scan('turned'), plain(''))
    assert.deepEqual(await scan('turned', true), { text: first, fallback: true, recovered: 1, requests: 0 })
    assert.deepEqual(await scan('blank', true), { text: '', fallback: true, recovered: 0, requests: 0 })
    console.log('Indra worker: private full WASM line rescue, session reuse, opt-out and faint-page detection verified')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
