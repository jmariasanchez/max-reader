const rate = 24000
const maxSamples = Math.floor((0xffffffff - 36) / 2) // RIFF size excludes the first 8 bytes.

export function header(samples) {
  if (samples > maxSamples) throw Error('Audio exceeds the standard RIFF WAV size limit (4 GiB).')
  const bytes = new Uint8Array(44), view = new DataView(bytes.buffer)
  const ascii = new TextEncoder()
  bytes.set(ascii.encode('RIFF'), 0)
  view.setUint32(4, 36 + samples * 2, true)
  bytes.set(ascii.encode('WAVEfmt '), 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  bytes.set(ascii.encode('data'), 36)
  view.setUint32(40, samples * 2, true)
  return bytes
}

// Playback and WAV export consume the same original passage boundaries. Buffer
// only joined utterances, whose exact frame count isn't known until synthesis ends.
export function passageStream(engine, signal) {
  let current, remainder
  return async function* ({ text, speech, part }) {
    if (part === 1 && speech && speech === current) {
      yield remainder
      current = remainder = undefined
      return
    }
    if (!speech || part !== 0) return yield* engine.stream(text, { signal })
    const chunks = []
    let frames = 0
    for await (const pcm of engine.stream(speech.text, { signal })) {
      signal.throwIfAborted()
      if (!(pcm instanceof Float32Array) || !pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
      chunks.push(pcm.slice())
      frames += pcm.length
    }
    signal.throwIfAborted()
    if (frames < 2) throw Error('Not enough speech for each passage.')
    const audio = new Float32Array(frames)
    let offset = 0
    for (const chunk of chunks) {
      audio.set(chunk, offset)
      offset += chunk.length
    }
    const cut = Math.max(1, Math.min(frames - 1, Math.round(frames * speech.ratio)))
    current = speech
    remainder = audio.subarray(cut)
    yield audio.slice(0, cut) // Worklet transfers detach the entire buffer.
  }
}

export async function writeWave(writable, engine, passages, signal, report, boundary) {
  const write = async bytes => {
    await writable.write(bytes)
    signal.throwIfAborted()
  }
  try {
    signal.throwIfAborted()
    if (engine.sampleRate !== rate || (engine.channels ?? engine.numberOfChannels ?? 1) !== 1) {
      throw Error('Expected 24 kHz mono audio.')
    }
    await write(header(0))
    const block = new Uint8Array(256 * 1024), view = new DataView(block.buffer)
    let used = 0, samples = 0, reported = 0, nextReport = 0, last
    const stream = passageStream(engine, signal)
    for await (const passage of passages) {
      const { text, position, section, end } = passage
      signal.throwIfAborted()
      if (typeof text !== 'string' || !text.trim()) throw Error('Empty passage to export.')
      const start = samples
      last = { position, section }
      for await (const pcm of stream(passage)) {
        signal.throwIfAborted()
        if (!(pcm instanceof Float32Array)) throw Error('Expected mono Float32 audio samples.')
        if (samples + pcm.length > maxSamples) throw Error('Audio exceeds the standard RIFF WAV size limit (4 GiB).')
        for (let i = 0; i < pcm.length; i++) {
          const value = pcm[i]
          if (!Number.isFinite(value)) throw Error('Invalid audio samples.')
          // Phonon clips and truncates with the same scale on both sides of zero.
          view.setInt16(used, Math.max(-1, Math.min(1, value)) * 32767, true)
          used += 2
          if (used === block.length) {
            await write(block)
            used = 0
          }
        }
        samples += pcm.length
        const now = performance.now()
        if (samples > reported && now >= nextReport) {
          report?.({ samples, position, section })
          signal.throwIfAborted()
          reported = samples
          nextReport = now + 150
        }
      }
      signal.throwIfAborted()
      if (samples === start) throw Error('No speech produced for this passage.')
      boundary?.({ position, end, section, start }, samples)
    }
    signal.throwIfAborted()
    if (!samples) throw Error('No audio to export.')
    if (samples > reported) report?.({ samples, ...last })
    signal.throwIfAborted()
    // WebKit OPFS can write a view's entire backing buffer, including stale audio.
    if (used) await write(block.slice(0, used))
    await writable.seek(0)
    signal.throwIfAborted()
    await write(header(samples))
    await writable.close()
    return { samples, bytes: 44 + samples * 2 }
  } catch (error) {
    try { await writable.abort(error) } catch { /* Preserve the original failure. */ }
    throw error
  }
}
