import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { narration, Output } from '../dist/output.js'

const row = (text, paragraph = 0, section = 0) => ({ text, paragraph, section })
const entries = [row('Dr. '), row('Smith paid $3.50 at 8 p.m. '), row('on Friday.'),
  row('The U.S. '), row('Senate voted.'), row('Mr. '), row('Jones left.'), row('', 0, 1), row('Later.', 0, 2)]
const groups = [...narration(entries, 0, 'en')]
assert.deepEqual(groups, [
  { position: 0, end: 2, text: 'Dr. Smith paid $3.50 at 8 p.m. on Friday.' },
  { position: 3, end: 4, text: 'The U.S. Senate voted.' },
  { position: 5, end: 6, text: 'Mr. Jones left.' }
])
assert.equal([...narration(entries, 0, 'fr')].length, 7)
assert.equal([...narration([row('Dr.'), row('Next.', 1)], 0, 'en')].length, 2)
assert.equal([...narration([row('Dr.'), row('Next.', 0, 1)], 0, 'en')].length, 2)
assert.equal([...narration([row('At 8 p.m.'), row('Next.')], 0, 'en')].length, 2)

// Withhold worklet replies to simulate a paused reader with a fast producer.
let port
const sent = []
globalThis.AudioWorkletNode = class {
  constructor() { this.port = port = { postMessage: m => sent.push(m), close() {} } }
  connect() {}
  disconnect() {}
}
const output = new Output()
output.ctx = {}
const engine = { async *stream(text) { yield Float32Array.of(text.length) } }
for (const cancel of [true, false]) {
  const controller = new AbortController(), started = []
  sent.length = 0
  const play = output.play(engine, groups, controller.signal, (...args) => started.push(args))
  const render = async data => { port.onmessage({ data }); await tick() }
  await tick()
  assert.deepEqual(sent.at(-1), { boundary: 3 })
  assert.equal(started.length, 0)
  await render('start')
  assert.deepEqual(started, [[undefined, 2]])
  assert.deepEqual(sent.at(-1), { boundary: 5 })
  assert.equal(sent.filter(m => m instanceof Float32Array).length, 2)
  if (cancel) {
    controller.abort()
    await assert.rejects(play, { name: 'AbortError' })
    assert.deepEqual(sent.at(-1), { stop: true })
    await render({ boundary: 3 })
    assert.equal(started.length, 1)
  } else {
    await render({ boundary: 3 })
    assert.deepEqual(sent.at(-1), { end: true })
    await render({ boundary: 5 })
    await render('drained')
    await play
    assert.deepEqual(started, [[undefined, 2], [3, 4], [5, 6]])
  }
  assert.equal(output.node, null)
}
console.log('Narration: abbreviation spans, scan stops, one-ahead queue, ordered highlights and cancellation OK')
