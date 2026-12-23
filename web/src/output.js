// One node per passage, so seeking can synchronously detach all queued PCM.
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
  async play(engine, text, signal, started) {
    signal.throwIfAborted()
    const node = this.node = new AudioWorkletNode(this.ctx, 'reader-output', { outputChannelCount: [1] })
    node.connect(this.ctx.destination)
    node.port.postMessage({ rate: this.rate || 1 })
    const detach = () => { node.disconnect(); node.port.close() }
    let cancel
    const drained = new Promise(resolve => {
      node.port.onmessage = e => e.data === 'start' ? started() : resolve()
      cancel = () => { node.port.postMessage({ stop: true }); detach(); resolve() }
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      let frames = 0
      for await (const pcm of engine.stream(text, { signal })) {
        signal.throwIfAborted()
        if (!pcm.every(Number.isFinite)) throw Error('Voice returned invalid samples.')
        frames += pcm.length
        node.port.postMessage(pcm, [pcm.buffer])
      }
      signal.throwIfAborted()
      if (!frames) throw Error('No speech produced for this passage.')
      node.port.postMessage({ end: true })
      await drained
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!signal.aborted) detach()
      if (this.node === node) this.node = null
    }
  }
}

export async function exportWave(engine, text, signal, title, report) {
  const { encodeWav, concatPcm } = await import('/vendor/phonon/index.js')
  const chunks = []
  let samples = 0
  for await (const pcm of engine.stream(text, { signal })) {
    signal.throwIfAborted()
    samples += pcm.length
    if (samples > 24000 * 1200) throw Error('Section exceeds the 20 minute WAV limit. Export a single passage instead.')
    if (!pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
    chunks.push(pcm)
    if (chunks.length % 10 === 1) report(`Exporting · ${(samples / 24000).toFixed(1)} s of audio`)
  }
  signal.throwIfAborted()
  if (!samples) throw Error('No audio to export.')
  const link = document.createElement('a')
  link.download = `${title}.wav`
  link.href = URL.createObjectURL(encodeWav(concatPcm(chunks), 24000))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
