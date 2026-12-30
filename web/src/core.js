// Synchronous ABI. Views never survive a call that can grow linear memory.
export async function loadCore() {
  const response = await fetch('/core.wasm', { signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw Error(`Could not load the reader (HTTP ${response.status}).`)
  // Streaming rejects even a charset parameter. A previously cached response
  // can still contain the correct module while a header fix is being installed.
  const stream = response.headers.get('content-type')?.trim().toLowerCase() === 'application/wasm'
  const { instance } = stream && WebAssembly.instantiateStreaming
    ? await WebAssembly.instantiateStreaming(response)
    : await WebAssembly.instantiate(await response.arrayBuffer())
  const w = instance.exports
  w.__wasm_call_ctors()
  const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true })
  function scope(action) {
    const allocations = []
    function alloc(size, data) {
      const address = w.blood_alloc(Math.max(1, size), 16) >>> 0
      if (!address) throw Error('Not enough memory for this book.')
      allocations.push([address, Math.max(1, size)])
      if (data) new Uint8Array(w.memory.buffer, address, size).set(data)
      return address
    }
    const bytes = data => [alloc(data.length, data), data.length]
    const text = value => bytes(encoder.encode(value))
    try { return action({ alloc, bytes, text }) }
    finally { for (const pair of allocations.reverse()) w.blood_free(...pair) }
  }
  const words = (ptr, n) => new Uint32Array(w.memory.buffer, ptr, n)
  const output = (ptr, n) => new Uint8Array(w.memory.buffer, ptr, n)
  const registry = scope(({ alloc }) => {
    const size = w.mr_catalog(0, 0), ptr = alloc(size)
    return JSON.parse(decoder.decode(output(ptr, w.mr_catalog(ptr, size))))
  })
  function segment(paragraph) {
    return scope(({ alloc, bytes }) => {
      const utf = encoder.encode(paragraph), out = alloc(utf.length * 4)
      const count = w.mr_segment(...bytes(utf), out, utf.length)
      let start = 0
      const spans = []
      for (const end of words(out, count)) {
        const span = decoder.decode(utf.subarray(start, end))
        if (span.trim()) spans.push(span)
        start = end
      }
      return spans
    })
  }
  function index(rows) {
    return scope(({ alloc, text }) => {
      const input = text(rows.join('\n')), capacity = input[1] * 3
      const ptr = alloc(capacity), n = w.mr_index(...input, ptr, capacity)
      if (n > capacity) throw Error('Search index exceeds capacity.')
      return output(ptr, n).slice()
    })
  }
  return {
    registry, segment, index, position: w.mr_position, step: w.mr_step,
    transition: w.mr_transport,
    source({ gated, commercial, consent, cached, offline, supported }) {
      return w.mr_source((gated ? 1 : 0) | (commercial ? 2 : 0) | (consent ? 4 : 0) |
        (cached ? 8 : 0) | (offline ? 16 : 0) | (supported ? 32 : 0))
    },
    manifest(data) {
      return scope(({ alloc, bytes }) => {
        const input = bytes(data), capacity = 65536
        let ptr = alloc(capacity)
        const size = w.mr_opf(...input, ptr, capacity)
        if (!size) throw Error('Cannot verify the EPUB container and manifest. Check the archive and its size.')
        if (size > capacity) {
          ptr = alloc(size)
          if (w.mr_opf(...input, ptr, size) !== size) throw Error('Inconsistent EPUB manifest.')
        }
        const result = output(ptr, size), split = result.indexOf(0)
        return { path: decoder.decode(result.subarray(0, split)), content: result.slice(split + 1) }
      })
    },
    search(index, needle, limit = 100) {
      return scope(({ alloc, bytes, text }) => {
        const ptr = alloc(limit * 4)
        const n = w.mr_search(...bytes(index), ...text(needle), ptr, limit)
        return [...words(ptr, n)]
      })
    },
    record(ids, id, recent = false) {
      return scope(({ alloc }) => {
        const capacity = recent ? 20 : ids.length + 1, ptr = alloc(capacity * 4)
        words(ptr, capacity).set(ids.slice(0, capacity))
        return [...words(ptr, w.mr_record(ptr, capacity, ids.length, id, recent))]
      })
    },
    valid(size, expected, hash, pin) {
      return scope(({ text }) => !!w.mr_validate(size, expected, ...text(hash), ...text(pin)))
    }
  }
}
