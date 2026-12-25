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

// One node per playback session. A seek detaches both current and prefetched audio.
export class Output {
  async unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 24000 })
      this.module = this.ctx.audioWorklet.addModule('/player.js')
    }
    await Promise.all([this.ctx.resume(), this.module])
  }
  pause(paused) { return paused ? this.ctx.suspend() : this.ctx.resume() }
  speed(rate) {
    this.rate = rate
    this.node?.port.postMessage({ rate })
  }
  async play(engine, passages, signal, started) {
    signal.throwIfAborted()
    const node = this.node = new AudioWorkletNode(this.ctx, 'reader-output', { outputChannelCount: [1] })
    node.connect(this.ctx.destination)
    node.port.postMessage({ rate: this.rate || 1 })
    const ends = []
    let rendered = -1, wake, failure, drained = false
    const cancel = () => {
      node.port.postMessage({ stop: true })
      node.disconnect()
      wake?.()
    }
    node.onprocessorerror = () => { failure = Error('Audio playback failed.'); wake?.() }
    node.port.onmessage = ({ data }) => {
      if (signal.aborted) return
      if (data === 'drained') drained = true
      else if (data === 'start' || Number.isInteger(data.boundary)) {
        rendered++
        try { started(data === 'start' ? undefined : data.boundary, ends.shift()) }
        catch (error) { failure = error }
      }
      wake?.()
    }
    signal.addEventListener('abort', cancel, { once: true })
    const check = () => {
      signal.throwIfAborted()
      if (failure) throw failure
    }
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
