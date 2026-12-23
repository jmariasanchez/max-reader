import assert from 'node:assert/strict'
import { ReplayBuffer } from '../src/replay.js'

const cache = new ReplayBuffer(16), calls = []
const engine = {
  device: 'cpu', sampleRate: 24000,
  async *stream(text, { signal }) {
    calls.push(text)
    this.signal = signal
    if (text === 'empty') { yield new Float32Array(); return }
    if (text === 'fallback') this.device = 'cpu'
    const pair = Float32Array.of(0.25, -0.5)
    yield pair.subarray(0, 1)
    if (text === 'error') throw Error('Synthesis failed')
    if (text === 'invalid') yield Float32Array.of(NaN)
    if (text === 'integer') yield Int16Array.of(1)
    if (text === 'large') yield new Float32Array(4)
    yield pair.subarray(1).slice()
  }
}
const voice = cache.wrap(engine, 'voice-a')
async function collect(text, source = voice, transfer = false) {
  const result = []
  for await (const pcm of source.stream(text)) {
    const samples = transfer ? structuredClone(pcm, { transfer: [pcm.buffer] }) : pcm
    result.push([...samples])
  }
  return result
}

// Two worklet transfers, then an export with a freshly bound voice.
const expected = [[0.25], [-0.5]]
assert.deepEqual(await collect('A', voice, true), expected)
assert.deepEqual(await collect('A', voice, true), expected)
assert.deepEqual(await collect('A', cache.wrap({ ...engine }, 'voice-a')), expected)
assert.deepEqual(calls, ['A'])
assert.equal(cache.bytes, 8)
for (const text of ['B', 'A', 'C', 'large', 'large', 'A', 'B']) await collect(text)
assert.deepEqual(calls, ['A', 'B', 'C', 'large', 'large', 'B'])
assert.equal(cache.bytes, 16)

await collect('A ')
const second = cache.wrap(engine, 'voice-b')
await collect('A ', second)
engine.device = 'webgpu'
await collect('A ', second)
engine.sampleRate = 48000
await collect('A ', second)
assert.equal(voice.sampleRate, 48000)
assert.equal(voice.device, 'webgpu')
await collect('fallback')
assert.equal(voice.device, 'cpu')
await collect('fallback')
assert.deepEqual(calls.slice(6), ['A ', 'A ', 'A ', 'A ', 'fallback'])

cache.clear()
const abort = { name: 'AbortError' }
for (const hit of [false, true]) {
  if (hit) await collect('abort')
  const controller = new AbortController(), { signal } = controller
  const pending = voice.stream('abort', { signal })
  assert.equal((await pending.next()).done, false)
  if (!hit) assert.equal(engine.signal, signal)
  controller.abort()
  await assert.rejects(pending.next(), abort)
  await assert.rejects(voice.stream('abort', { signal }).next(), abort)
  assert.equal(cache.bytes, hit ? 8 : 0)
}
const stale = voice.stream('stale')
await stale.next()
cache.clear()
await stale.next()
assert.equal((await stale.next()).done, true)
const partial = voice.stream('partial')
await partial.next()
await partial.return()
await collect('empty')
await assert.rejects(collect('error'), /Synthesis failed/)
await assert.rejects(collect('invalid'), /Invalid audio/)
await assert.rejects(collect('integer'), /Invalid audio/)
assert.equal(cache.bytes, 0)

await Promise.all([collect('same'), collect('same')])
assert.equal(cache.bytes, 8)
console.log('Replay: transfer, identity, LRU, overflow, cancellation and complete streams OK')
