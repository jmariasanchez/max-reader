import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { chromium } from 'playwright'

const source = await readFile(new URL('../src/player.js', import.meta.url), 'utf8')
let Player
runInNewContext(source, {
  AudioWorkletProcessor: class { port = {} }, sampleRate: 24000,
  registerProcessor(name, processor) { assert.equal(name, 'reader-output'); Player = processor }
})

function reader(rate) {
  const node = new Player(), events = []
  node.port.postMessage = data => events.push(data)
  const send = data => node.port.onmessage({ data })
  send({ rate })
  function render(length = 128, running = true) {
    const samples = new Float32Array(length)
    let live = true
    for (let i = 0; live && i < length; i += 128) live = node.process([], [[samples.subarray(i, i + 128)]])
    assert.equal(live, running)
    return samples
  }
  return { send, render, events }
}

function checkPitch(samples) {
  const crossings = []
  for (let i = 1; i < samples.length; i++) {
    assert.ok(Math.abs(samples[i] - samples[i - 1]) < 0.08, `discontinuity at ${i}`)
    if (samples[i - 1] < 0 && samples[i] >= 0) crossings.push(i)
  }
  const hz = 24000 * (crossings.length - 1) / (crossings.at(-1) - crossings[0])
  assert.ok(Math.abs(hz - 220) < 2, `${hz} Hz`)
}

const tone = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 2 * Math.PI * 220 / 24000))
for (let step = 5; step <= 25; step++) {
  const { send, render, events } = reader(step / 10)
  const n = Math.ceil(tone.length * 10 / step)
  for (let i = 0; i < 16000; i += 25) send(tone.slice(i, i + 25))
  const pcm = new Float32Array(n)
  pcm.set(render(4096)) // playback must start before the rest is synthesized
  assert.deepEqual(events, ['start'])
  send(tone.slice(16000))
  send({ boundary: 0 })
  send(new Float32Array(101).fill(-0.25))
  send({ boundary: 2 })
  send(Float32Array.of(0.75))
  send({ end: true })
  const rest = render(n - 4096 + 384, false)
  pcm.set(rest.subarray(0, n - 4096), 4096)
  if (step === 10) assert.deepEqual(pcm, tone)
  checkPitch(pcm)
  const next = rest.subarray(n - 4096), second = Math.ceil(1010 / step), third = Math.ceil(10 / step)
  assert.ok(next.subarray(0, second).every(x => x === -0.25))
  assert.ok(next.subarray(second, second + third).every(x => x === 0.75))
  assert.ok(next.subarray(second + third).every(x => x === 0))
  assert.deepEqual(events, ['start', { boundary: 0 }, { boundary: 2 }, 'drained'])
}

for (const [length, rate] of [[1921, 0.5], [3027, 0.6]]) {
  const { send, render } = reader(rate)
  send(tone.slice(0, length))
  send({ end: true })
  const n = Math.ceil(length / rate)
  checkPitch(render(n + 128, false).subarray(0, n))
}

const live = reader(1)
live.send(tone)
live.send({ end: true })
for (const rate of [1, 2.5, 0.5, 1]) {
  live.send({ rate })
  checkPitch(live.render(9600))
}
assert.ok(live.render(128, false).every(x => x === 0))
assert.deepEqual(live.events, ['start', 'drained'])

for (const rate of [0.5, 1, 2.5]) {
  const { send, render, events } = reader(rate)
  send(new Float32Array(0))
  send({ end: true })
  assert.ok(render(128, false).every(x => x === 0))
  assert.deepEqual(events, ['drained'])

  const quiet = reader(rate)
  quiet.send(new Float32Array(2400))
  quiet.send({ end: true })
  assert.ok(quiet.render(4801, false).every(x => x === 0))
  assert.deepEqual(quiet.events, ['start', 'drained'])

  const stream = reader(rate)
  stream.send(new Float32Array(128 * rate).fill(0.25))
  if (rate !== 1) stream.send({ boundary: 3 })
  assert.ok(stream.render().every(x => x === 0.25))
  if (rate === 1) stream.send({ boundary: 3 }) // unity needs no lookahead
  stream.send(new Float32Array(0))
  assert.ok(stream.render().every(x => x === 0))
  assert.deepEqual(stream.events, ['start'])
  stream.send(tone)
  assert.deepEqual(stream.render(), tone.slice(0, 128))
  assert.deepEqual(stream.events, ['start', { boundary: 3 }])
  stream.send({ boundary: 4 })
  stream.send(tone)
  stream.send({ end: true })
  stream.send({ stop: true })
  assert.ok(stream.render(128, false).every(x => x === 0))
  assert.deepEqual(stream.events, ['start', { boundary: 3 }])
}

// A secure loopback origin, with no server, distribution build or audio device.
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('http://127.0.0.1/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('http://127.0.0.1/')
  const results = await page.evaluate(async source => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    const runs = []
    for (const change of [{ rate: 0.5 }, { rate: 2.5 }, { stop: true }, { end: true }]) {
      const ctx = new OfflineAudioContext(1, 96000, 24000), events = []
      await ctx.audioWorklet.addModule(url)
      const node = new AudioWorkletNode(ctx, 'reader-output', { outputChannelCount: [1] })
      node.connect(ctx.destination)
      node.port.onmessage = e => events.push(e.data)
      node.onprocessorerror = () => events.push('error')
      if (change.end) {
        node.port.postMessage(new Float32Array(0))
        node.port.postMessage(change)
        await ctx.audioWorklet.addModule(url)
        const pcm = (await ctx.startRendering()).getChannelData(0)
        runs.push({ events, silence: pcm.findIndex(x => x !== 0), blank: true })
        continue
      }
      const tone = Float32Array.from({ length: 48000 }, (_, i) => 0.5 + 0.4 * Math.sin(i * 2 * Math.PI * 220 / 24000))
      node.port.postMessage(tone, [tone.buffer])
      node.port.postMessage({ boundary: 1 })
      node.port.postMessage(Float32Array.of(-1))
      node.port.postMessage({ end: true })
      // Round-trip through the worklet before fast offline rendering can outrun the port.
      await ctx.audioWorklet.addModule(url)
      const paused = ctx.suspend(12288 / 24000), rendered = ctx.startRendering()
      await paused
      node.port.postMessage(change)
      await ctx.audioWorklet.addModule(url)
      await ctx.resume()
      const pcm = (await rendered).getChannelData(0)
      const end = pcm.indexOf(-1), silence = pcm.indexOf(0)
      let cycles = 0
      for (let i = 12289; i < end; i++) if (pcm[i - 1] < 0.5 && pcm[i] >= 0.5) cycles++
      runs.push({ events, end, silence, cycles, rate: change.rate })
    }
    return runs
  }, source)
  for (const { events, end, silence, cycles, rate, blank } of results) {
    if (blank) {
      assert.deepEqual(events, ['drained'])
      assert.equal(silence, -1)
    } else if (rate) {
      assert.deepEqual(events, ['start', { boundary: 1 }, 'drained'])
      assert.equal(end, 12288 + Math.ceil((48000 - 12288) / rate))
      assert.equal(silence, end + Math.ceil(1 / rate))
      assert.ok(Math.abs(cycles * 24000 / (end - 12288) - 220) < 2)
    } else {
      assert.deepEqual(events, ['start'])
      assert.equal(silence, 12288)
    }
  }
  console.log('Speech tempo: pitch, duration, streaming, passage markers, rate changes and stop verified in Node and Chrome')
} finally { await browser.close() }
