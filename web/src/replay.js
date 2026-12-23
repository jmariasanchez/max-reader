export class ReplayBuffer {
  #entries = new Map()
  #bytes = 0
  #limit
  #generation = 0

  constructor(maxBytes = 16 * 1024 * 1024) {
    this.#limit = Number.isFinite(maxBytes) ? maxBytes : 0
  }
  get bytes() { return this.#bytes }
  clear() {
    this.#entries.clear()
    this.#bytes = 0
    this.#generation++
  }
  wrap(engine, key) {
    return {
      get device() { return engine.device },
      get sampleRate() { return engine.sampleRate },
      stream: (text, { signal } = {}) => this.#stream(engine, key, text, signal, this.#generation)
    }
  }
  async *#stream(engine, key, text, signal, generation) {
    signal?.throwIfAborted()
    const identity = () => JSON.stringify([key, engine.device, engine.sampleRate, text])
    const entries = this.#entries, id = identity(), hit = entries.get(id)
    if (hit && generation === this.#generation) {
      entries.delete(id)
      entries.set(id, hit)
      for (const pcm of hit.chunks) {
        yield pcm.slice()
        signal?.throwIfAborted()
      }
      return
    }

    let chunks = [], bytes = 0, backend
    for await (const pcm of engine.stream(text, { signal })) {
      signal?.throwIfAborted()
      if (!(pcm instanceof Float32Array) || !pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
      if (!pcm.length) continue
      // The engine can fall back to CPU before producing its first samples.
      backend ??= identity()
      bytes += pcm.byteLength
      if (bytes > this.#limit || generation !== this.#generation) chunks = null
      chunks?.push(pcm.slice())
      // A worklet transfer detaches the entire buffer, including sibling views.
      yield pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice()
      signal?.throwIfAborted()
    }
    signal?.throwIfAborted()
    if (!chunks?.length || generation !== this.#generation || backend !== identity() || entries.has(backend)) return
    while (this.#bytes + bytes > this.#limit) {
      const oldest = entries.keys().next().value
      this.#bytes -= entries.get(oldest).bytes
      entries.delete(oldest)
    }
    entries.set(backend, { chunks, bytes })
    this.#bytes += bytes
  }
}
