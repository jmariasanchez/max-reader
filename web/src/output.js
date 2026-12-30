import { passageStream, writeWave } from './wave.js'

// Keep bookmark and search IDs stable. Only speech groups abbreviation
// fragments, and never across paragraph or page boundaries.
export function* narration(entries, start, lang) {
  for (let i = start; i < entries.length && entries[i].text; i++) {
    const position = i, row = entries[i]
    let text = row.text.trim()
    while (lang === 'en' && /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Rev|Sr|Jr|St|[A-Z]|(?:[A-Za-z]\.)+[A-Za-z])\.$/.test(text)) {
      const next = entries[i + 1]
      if (!next?.text || next.section !== row.section || next.paragraph !== row.paragraph ||
        text.length + next.text.length > 600 || /[ap]\.m\.$/i.test(text) && /^\p{Lu}/u.test(next.text.trim())) break
      text += ' ' + next.text.trim()
      i++
    }
    yield { position, text, end: i }
  }
}

// WebKit can route Web Audio as ambient sound, subject to the ringer switch.
// Only request a media session in response to an explicit playback action.
export function playbackSession(active) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = active ? 'playback' : 'auto'
  } catch { /* Older browsers can expose a read-only or partial API. */ }
}

const interrupted = 'Audio was interrupted. Tap Play to continue from here.'

// One node per playback session. A seek detaches both current and prefetched audio.
export class Output {
  reset() {
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {})
    this.ctx = this.module = this.changing = null
  }
  idle() {
    if (this.changing) this.reset()
    else if (this.ctx?.state === 'running') this.ctx.suspend().catch(() => {})
    playbackSession(false)
  }
  async #change(operation, signal, expected) {
    let timer
    this.changing = operation
    try {
      await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(interrupted)), 6000)
      })])
      signal?.throwIfAborted()
      if (this.ctx?.state !== expected) throw Error(interrupted)
    } finally {
      clearTimeout(timer)
      if (this.changing === operation) this.changing = null
    }
  }
  async unlock(signal) {
    signal?.throwIfAborted()
    playbackSession(true)
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        // The worklet resamples from 24 kHz. Let the device choose its output rate.
        this.ctx = new AudioContext()
        if (!this.ctx.audioWorklet) throw Error('Audio playback requires a browser with AudioWorklet on HTTPS.')
        this.module = this.ctx.audioWorklet.addModule('/player.js')
      }
      // resume() must run in the tap handler, before any async voice setup.
      await this.#change(Promise.all([this.ctx.resume(), this.module]), signal, 'running')
      this.paused = false
    } catch (error) {
      signal?.throwIfAborted()
      this.reset()
      if (error.name === 'InvalidStateError' || /AudioDestinationNode/i.test(error.message)) throw Error(interrupted)
      throw error
    }
  }
  async pause(paused, signal) {
    if (this.changing) return this.changing
    if (!paused) return this.unlock(signal)
    this.paused = true
    await this.#change(this.ctx.suspend(), signal, 'suspended')
    playbackSession(false)
  }
  speed(rate) {
    this.rate = rate
    this.node?.port.postMessage({ rate })
  }
  async play(engine, passages, parent, started, level) {
    const controller = new AbortController()
    const signal = AbortSignal.any([parent, controller.signal])
    signal.throwIfAborted()
    // A phone may suspend an idle context while the first voice downloads.
    if (this.ctx.state && this.ctx.state !== 'running') await this.unlock(signal)
    signal.throwIfAborted()
    const ctx = this.ctx
    const node = this.node = new AudioWorkletNode(ctx, 'reader-output', { outputChannelCount: [1] })
    node.connect(ctx.destination)
    node.port.postMessage({ rate: this.rate || 1, meter: true })
    const ends = []
    let rendered = -1, wake, lastRender = performance.now(), drained = false
    const cancel = () => {
      node.port.postMessage({ stop: true })
      node.disconnect()
      wake?.()
    }
    const fail = error => controller.abort(error)
    const checkState = () => {
      if (!this.paused && ctx.state !== 'running') fail(Error(interrupted))
    }
    ctx.addEventListener?.('statechange', checkState)
    globalThis.addEventListener?.('pageshow', checkState)
    // A worklet can stop rendering even though the browser reports "running".
    const watchdog = setInterval(() => {
      if (this.paused) lastRender = performance.now()
      else if (performance.now() - lastRender > 6000) fail(Error(interrupted))
    }, 1000)
    node.onprocessorerror = () => fail(Error('Audio playback failed. Tap Play to try again.'))
    node.port.onmessage = ({ data }) => {
      if (signal.aborted) return
      lastRender = performance.now()
      if (data.level != null) { level?.(data.level, data.waiting); return }
      if (data === 'drained') drained = true
      else if (data === 'start' || Number.isInteger(data.boundary)) {
        rendered++
        try { started(data === 'start' ? undefined : data.boundary, ends.shift()) }
        catch (error) { fail(error) }
      }
      wake?.()
    }
    signal.addEventListener('abort', cancel, { once: true })
    const check = () => signal.throwIfAborted()
    const wait = async condition => {
      check()
      while (!condition()) {
        await new Promise(resolve => { wake = resolve })
        wake = undefined
        check()
      }
    }
    try {
      let queued = 0
      const stream = passageStream(engine, signal)
      for (const passage of passages) {
        const { position, end } = passage
        // Flush the previous tempo window even when shorter than its lookahead.
        if (queued) node.port.postMessage({ boundary: position })
        // Don't generate an entire book while the audio context is paused.
        await wait(() => queued <= rendered + 1)
        ends.push(end)
        let frames = 0
        for await (const pcm of stream(passage)) {
          check()
          if (!pcm.every(Number.isFinite)) throw Error('Voice returned invalid samples.')
          if (!pcm.length) continue
          frames += pcm.length
          node.port.postMessage(pcm, [pcm.buffer])
        }
        check()
        if (!frames) throw Error('No speech produced for this passage.')
        queued++
      }
      node.port.postMessage({ end: true })
      await wait(() => drained)
    } finally {
      clearInterval(watchdog)
      ctx.removeEventListener?.('statechange', checkState)
      globalThis.removeEventListener?.('pageshow', checkState)
      signal.removeEventListener('abort', cancel)
      if (!drained && !signal.aborted) cancel()
      node.disconnect()
      node.port.close()
      if (this.node === node) this.node = null
    }
  }
}

export async function exportWave(engine, input, signal, title, report) {
  const passages = typeof input === 'string' ? [{ text: input }] : input
  // Quick downloads also work without file storage. Keep only encoded blocks.
  const parts = []
  let bytes = 0, index = 0
  await writeWave({
    write(block) {
      if (index) bytes += block.length
      if (bytes > 48000 * 1200) throw Error('Section exceeds 20 minutes. Export a passage or create an audiobook instead.')
      parts[index++] = new Blob([block])
    },
    seek() { index = 0 }, // rewrite header
    close() {},
    abort() { parts.length = 0 }
  }, engine, passages, signal, ({ samples }) => report(`Exporting · ${(samples / 24000).toFixed(1)} s of audio`))
  signal.throwIfAborted()
  const link = document.createElement('a')
  link.download = `${title}.wav`
  link.href = URL.createObjectURL(new Blob(parts, { type: 'audio/wav' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
