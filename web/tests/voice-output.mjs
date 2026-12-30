// The speaker hardware can still be muted. These checks cover the signal we send to it.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { checkedSpeech, within } from '../src/voice-stream.js'
import { DeviceSpeaker } from '../src/device-voice.js'

const controller = new AbortController()
const signal = controller.signal
const silence = new Float32Array(1920)
const tone = Float32Array.from({ length: 24000 }, (_, i) => .4 * Math.sin(2 * Math.PI * i * 220 / 24000))
const stream = (...chunks) => checkedSpeech({
  sampleRate: 24000, stream: async function* () { yield* chunks }
}, 'Test', { signal })
const collect = async source => {
  const chunks = []
  for await (const pcm of source) chunks.push(pcm)
  return chunks
}

assert.deepEqual(await collect(stream(silence, tone, silence)), [silence, tone, silence])
for (const chunks of [[], [silence], [Float32Array.of(.000001)], [new Float32Array(48000), tone]]) {
  await assert.rejects(stream(...chunks).next(), /no sound/)
}
await assert.rejects(collect(stream(tone, Float32Array.of(NaN))), /Invalid audio/)
await assert.rejects(collect(stream(new Int16Array(80))), /Invalid audio/)
const pending = new Promise(() => {})
await assert.rejects(within(pending, signal, 10, 'No progress'), { name: 'TimeoutError' })
const stalled = checkedSpeech({ async *stream() { await pending } }, 'Test', { signal })
const abort = stalled.next()
controller.abort()
await assert.rejects(abort, { name: 'AbortError' })

// iOS 18 can send end without start for a new utterance immediately after
// cancel. A rapid second seek must also discard the pending replacement.
const spoken = [], local = { localService: true, lang: 'en-GB' }
const device = new DeviceSpeaker()
let stoppedAt = -Infinity
globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
globalThis.speechSynthesis = {
  speaking: false,
  speak(line) {
    if (performance.now() - stoppedAt < 80) return line.onend()
    this.speaking = true
    spoken.push(line.text)
    line.onstart()
    if (line.text === 'Third') line.onend()
  },
  cancel() { this.speaking = false; stoppedAt = performance.now() }
}
const read = (text, controller) => device.play(local, [{ text }], controller.signal, () => 1, () => {})
for (const text of ['First', 'Second']) {
  const job = new AbortController()
  const reading = read(text, job)
  job.abort()
  await assert.rejects(reading, { name: 'AbortError' })
}
await read('Third', new AbortController())
assert.deepEqual(spoken, ['First', 'Third'])

// Exercise fractional positions and output blocks that straddle a passage marker.
const source = await readFile(new URL('../src/player.js', import.meta.url), 'utf8')
for (const sampleRate of [44100, 48000]) {
  let Player
  runInNewContext(source, {
    AudioWorkletProcessor: class { port = {} }, sampleRate,
    registerProcessor(_, processor) { Player = processor }
  })
  for (const rate of [.5, 1, 1.5, 2.5]) {
    const node = new Player(), events = [], levels = [], audio = []
    node.port.postMessage = data => data.level == null ? events.push(data) : levels.push(data.level)
    const send = data => node.port.onmessage({ data })
    send({ rate, meter: true })
    for (let i = 0; i < tone.length; i += 257) send(tone.slice(i, i + 257))
    send({ boundary: 7 })
    send(new Float32Array(1000).fill(-.75))
    send({ end: true })
    let live = true
    while (live && audio.length < sampleRate * 3) {
      const block = new Float32Array(128)
      live = node.process([], [[block]])
      audio.push(...block)
    }
    assert.equal(live, false)
    const end = audio.indexOf(-.75)
    assert.ok(Math.abs(end - sampleRate / rate) <= 1, `${rate}× duration at ${sampleRate} Hz: ${end}`)
    const data = audio.slice(0, end)
    const crossings = data.filter((x, i) => data[i - 1] < 0 && x >= 0).length
    assert.ok(Math.abs(crossings * sampleRate / end - 220) < 3)
    assert.ok(data.every(Number.isFinite) && levels.some(peak => peak > .39))
    assert.deepEqual(events, ['start', { boundary: 7 }, 'drained'])
  }
}
console.log('Voice output: silent/invalid samples, initial quiet, cancellation, timeouts, 44.1/48 kHz duration, pitch and levels OK')
