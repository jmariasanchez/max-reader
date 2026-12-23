import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Drive the built worker with controlled recognizer scores. Real-weight
// browser tests can't guarantee that a particular line falls below 50%.
const calls = []
const worker = readFileSync('dist/ocr/tiny/worker.js', 'utf8')
const recognize = runInNewContext(worker + `
  metadata = { rec_height: 32, rec_window: 3 }
  alphabet = ['A', 'B']
  locate = async () => [3, 1, 4, 2, 5].map(n => ({
    x: 0, y: n * 100, w: 100, h: 10, cropHeight: 42, center: n * 100, pixels: 100 + n
  }))
  surface = (width, height) => ({ width, height, drawImage() {} })
  ink = ctx => ({ data: new Float32Array(ctx.width * ctx.height).fill(.2) })
  ort = { Tensor: class { constructor(type, data) { this.data = data } } }
  read = { run: infer }
  recognize
`, {
  self: {},
  infer({ x, widths }) {
    calls.push(Array.from(widths.data, Number))
    const retry = calls.length === 2
    if (retry) assert.equal(x.data[0], 0, 'flat paper should not be amplified')
    // The middle line recovers. Another stays uncertain, and a blank
    // turns into a high-scoring single glyph, which must not be accepted.
    const rows = retry ? [[2, 1, 5], [1, 2, 1], [2, 0, 5]] :
      [[1, 2, 5], [1, 2, .1], [1, 0, 5], [2, 1, .1], [0, 0, 0]]
    return {
      ids: { dims: [rows.length, 2], data: rows.flatMap(([a, b]) => [a, b]) },
      lengths: { data: rows.map(() => 2) },
      logits: { dims: [rows.length, 2, 3], data: rows.flatMap(([a, b, score]) =>
        [a, b].flatMap(id => [0, 1, 2].map(i => i === id ? score : 0))) }
    }
  }
})
assert.equal(await recognize({ width: 600 }), 'AB\nBA\nA')
assert.deepEqual(calls, [[101, 102, 103, 104, 105], [255, 260, 263]])
console.log('OCR: only rejected lines retried once, recovered in place, weak and noise results omitted')
