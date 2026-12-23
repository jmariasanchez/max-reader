import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { encodeWav } from 'phonon-tts'
import { writeWave } from '../src/wave.js'

const rate = 24000, block = 256 * 1024
const signal = new AbortController().signal
const passage = { text: 'One', position: 4, section: 2 }
const voice = (...chunks) => ({ sampleRate: rate, async *stream() { yield* chunks } })

// Keep just the header for the long export. Consume writes asynchronously so
// that overlapping writes or reuse of an in-flight block are observable.
class Sink {
  constructor(keep = 44) { this.prefix = Buffer.alloc(keep) }
  cursor = 0
  size = 0
  writes = 0
  seeks = 0
  closes = 0
  aborts = 0
  pending = false
  async write(bytes) {
    assert.equal(this.pending, false)
    assert.ok(bytes.byteLength > 0 && bytes.byteLength <= block)
    this.pending = true
    await tick()
    this.pending = false
    this.writes++
    this.onWrite?.()
    if (this.cursor < this.prefix.length) {
      this.prefix.set(bytes.subarray(0, this.prefix.length - this.cursor), this.cursor)
    }
    this.cursor += bytes.byteLength
    this.size = Math.max(this.size, this.cursor)
  }
  async seek(offset) {
    assert.equal(this.pending, false)
    assert.equal(offset, 0)
    this.seeks++
    this.cursor = offset
    this.onSeek?.()
  }
  async close() {
    assert.equal(this.pending, false)
    this.closes++
    await tick()
    this.closed = true
  }
  async abort(reason) {
    this.aborts++
    await tick()
    this.reason = reason
  }
}

// Match Phonon's complete header and asymmetric inputs across block boundaries.
const edges = Float32Array.of(-2, -1, -0.75, -0.5, -0.00001, 0, 0.00001, 0.5, 0.75, 1, 2)
const ramp = Float32Array.from({ length: block + 3 }, (_, i) => (i % 127 - 63) / 63)
const expected = Buffer.from(await encodeWav(Float32Array.of(...edges, ...edges), rate).arrayBuffer())
const small = new Sink(expected.length)
await writeWave(small, voice(edges.subarray(0, 3), edges.subarray(3), edges), [passage], signal)
assert.deepEqual(small.prefix, expected)
const split = new Sink(44 + ramp.length * 2)
await writeWave(split, voice(ramp), [passage], signal)
assert.deepEqual(split.prefix, Buffer.from(await encodeWav(ramp, rate).arrayBuffer()))

const sink = new Sink(), hop = new Float32Array(1920).fill(0.5)
const minutes = 31, samples = rate * 60 * minutes, bytes = 44 + samples * 2
let generated = 0, calls = 0, reports = 0, progress
function* passages() {
  for (let i = 0; i < minutes; i++) yield { text: `Minute ${i}`, position: i, section: i >> 1 }
}
const engine = {
  sampleRate: rate,
  async *stream(text, options) {
    assert.equal(options.signal, signal)
    assert.equal(text, `Minute ${calls++}`)
    for (let i = 0; i < 750; i++) {
      assert.equal(sink.pending, false)
      assert.ok(generated * 2 - (sink.size - 44) < block, 'producer ran ahead of disk')
      generated += hop.length
      yield hop
    }
  }
}
const start = performance.now()
const result = await writeWave(sink, engine, passages(), signal, update => {
  assert.ok(update.samples > (progress?.samples ?? 0))
  assert.equal(update.samples, generated)
  assert.equal(update.position, calls - 1)
  assert.equal(update.section, update.position >> 1)
  progress = update
  reports++
})
assert.ok(reports >= 2 && reports <= 2 + (performance.now() - start) / 150)
assert.equal(progress.samples, samples)
assert.deepEqual(result, { samples, bytes })
assert.equal(sink.size, bytes)
assert.equal(sink.prefix.readUInt32LE(4), bytes - 8)
assert.equal(sink.prefix.readUInt32LE(40), bytes - 44)
assert.equal(sink.writes, 2 + Math.ceil(samples * 2 / block))
assert.equal(sink.seeks, 1)
assert.equal(sink.closes, 1)
assert.equal(sink.closed, true)
assert.equal(sink.aborts, 0)

async function fails(error, source = voice(edges), rows = [passage], target = new Sink(), token = signal) {
  await assert.rejects(writeWave(target, source, rows, token), error)
  assert.equal(target.aborts, 1)
  assert.equal(target.closes, 0)
  assert.ok(target.reason)
}
await fails(/No audio/, voice(edges), [])
await fails(/Empty passage/, voice(edges), [{ ...passage, text: ' ' }])
await fails(/No speech/, voice(new Float32Array()))
await fails(/No speech/, { sampleRate: rate, async *stream(text) { if (text === 'One') yield edges } },
  [passage, { ...passage, text: 'Two' }])
await fails(/24 kHz/, { ...voice(edges), sampleRate: 44100 })
await fails(/mono/, { ...voice(edges), channels: 2 })
await fails(/Float32/, voice(new Int16Array(10)))
for (const invalid of [NaN, Infinity, -Infinity]) {
  await fails(/Invalid audio/, voice(ramp, Float32Array.of(0, invalid)))
}
// Simulate a chunk that would overflow the RIFF size by one sample without
// allocating gigabytes. The writer must reject it before inspecting samples.
const oversized = Object.defineProperty(new Float32Array(), 'length', { value: 0x7fffffee })
await fails(/RIFF/, voice(oversized))
await fails(/synthesis failed/, { sampleRate: rate, async *stream() { yield ramp; throw Error('synthesis failed') } })

const full = new Sink()
full.onWrite = () => { if (full.writes === 2) throw Error('Disk full') }
await fails(/Disk full/, voice(ramp), [passage], full)
assert.equal(full.writes, 2)
assert.equal(full.seeks, 0)
const broken = new Sink()
broken.close = async () => { throw Error('Cannot commit file') }
broken.abort = async () => { throw Error('Already closed') }
await assert.rejects(writeWave(broken, voice(edges), [passage], signal), /Cannot commit file/)

for (const when of ['before', 'block', 'seek', 'header']) {
  const controller = new AbortController(), target = new Sink()
  if (when === 'before') controller.abort()
  target.onWrite = () => {
    if (when === 'block' && target.writes === 2 || when === 'header' && target.seeks) controller.abort()
  }
  target.onSeek = () => { if (when === 'seek') controller.abort() }
  await fails({ name: 'AbortError' }, voice(ramp), [passage], target, controller.signal)
  assert.equal(target.writes, { before: 0, block: 2, seek: 4, header: 5 }[when])
}
console.log(`WAV: ${minutes} min, ${samples} samples, ${bytes} bytes, ${sink.writes} serialized writes, ${reports} reports`)
console.log('Phonon parity, bounded producer, RIFF guard, invalid PCM, cancellation and sink failures OK')
