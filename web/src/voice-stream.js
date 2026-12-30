// A mobile GPU can advertise an adapter and still fail under load. Decide
// before starting the worker so it never even probes an adapter on a phone.
export function speechDevice(model, quant) {
  if (model.gated || model.conditions || model.license !== 'apache-2.0' || quant !== 'q8') return 'cpu'
  if (navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse), (max-width: 620px)').matches) return 'cpu'
  return model.runtime.device
}

// Some browser and worker promises never reject when the device disappears.
// Bound each period of inactivity, not the duration of a book or a download.
export function within(promise, signal, ms, message) {
  signal.throwIfAborted()
  let timer, abort
  const limit = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => reject(new DOMException(message, 'TimeoutError')), ms)
  })
  return Promise.race([promise, limit]).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  })
}

// Hold the initial quiet frames until there is speech. This keeps the original
// timing but lets a silent GPU generation fail over before any PCM escapes.
export async function* checkedSpeech(engine, text, options) {
  const { signal } = options
  const iterator = engine.stream(text, options)[Symbol.asyncIterator]()
  let lead = [], frames = 0, empty = 0, done = false
  try {
    while (true) {
      signal.throwIfAborted()
      const result = await within(iterator.next(), signal, engine.device === 'webgpu' ? 12000 : 30000,
        'The voice stopped responding. Try playing this passage again.')
      signal.throwIfAborted()
      if (result.done) { done = true; break }
      const pcm = result.value
      if (!(pcm instanceof Float32Array) || !pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
      if (!pcm.length) {
        if (++empty > 32) throw Error('The voice returned empty audio.')
        continue
      }
      empty = 0
      if (lead) {
        if (!pcm.some(x => Math.abs(x) > 0.0001)) {
          frames += pcm.length
          if (frames >= engine.sampleRate * 2) break
          lead.push(pcm)
          continue
        }
        yield* lead
        lead = null
      }
      yield pcm
    }
    if (lead) throw Error('The voice produced no sound. Try another voice or skip this passage.')
  } finally {
    // A stuck next() also blocks return() on an async generator.
    if (!done) iterator.return?.().catch(() => {})
  }
}
