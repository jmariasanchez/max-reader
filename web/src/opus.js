import { header } from './wave.js'

const rate = 24000
const config = { codec: 'opus', sampleRate: rate, numberOfChannels: 1, bitrate: 32000, opus: { frameDuration: 20000 } }
// Ogg Opus always counts at 48 kHz, including the normal encoder's 6.5 ms lookahead.
const preSkip = 312, frame = 960
const utf8 = new TextEncoder()

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0)
  return crc
})

function ogg() {
  const serial = crypto.getRandomValues(new Uint32Array(1))[0]
  let sequence = 0
  return (packets, granule, flags = 0) => {
    const segments = []
    let size = 0
    for (const packet of packets) {
      size += packet.length
      for (let n = packet.length; n >= 255; n -= 255) segments.push(255)
      // A multiple of 255 needs a zero terminator unless the packet continues.
      if (granule !== -1) segments.push(packet.length % 255)
    }
    if (segments.length > 255) throw Error('Opus packets exceed the Ogg page limit.')
    const page = new Uint8Array(27 + segments.length + size), view = new DataView(page.buffer)
    page.set(utf8.encode('OggS'))
    page[5] = flags
    view.setBigInt64(6, BigInt(granule), true)
    view.setUint32(14, serial, true)
    view.setUint32(18, sequence++, true)
    page[26] = segments.length
    page.set(segments, 27)
    let offset = 27 + segments.length
    for (const packet of packets) {
      page.set(packet, offset)
      offset += packet.length
    }
    let crc = 0
    for (const byte of page) crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte]
    view.setUint32(22, crc, true)
    return page
  }
}

function headers(page, chapters, duration) {
  const head = new Uint8Array(19), view = new DataView(head.buffer)
  head.set(utf8.encode('OpusHead'))
  head[8] = head[9] = 1 // version 1, mono
  view.setUint16(10, preSkip, true)
  view.setUint32(12, rate, true)
  const pages = [page([head], 0, 2)]

  const vendor = utf8.encode('Max Reader'), fields = []
  for (const [i, { time, title }] of chapters.entries()) {
    if (!Number.isFinite(time) || time < 0 || time >= duration || typeof title !== 'string') {
      throw Error('Invalid audiobook chapter.')
    }
    const key = 'CHAPTER' + String(i + 1).padStart(3, '0')
    const ms = Math.round(time * 1000)
    const stamp = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map(n => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0')
    fields.push(utf8.encode(`${key}=${stamp}`), utf8.encode(`${key}NAME=${title}`))
  }
  const tags = new Uint8Array(fields.reduce((size, field) => size + 4 + field.length, 16 + vendor.length))
  const lengths = new DataView(tags.buffer)
  tags.set(utf8.encode('OpusTags'))
  lengths.setUint32(8, vendor.length, true)
  tags.set(vendor, 12)
  lengths.setUint32(12 + vendor.length, fields.length, true)
  let pos = 16 + vendor.length
  for (const field of fields) {
    lengths.setUint32(pos, field.length, true)
    tags.set(field, pos + 4)
    pos += field.length + 4
  }
  // A large chapter list is one packet spanning multiple Ogg pages.
  const limit = 255 * 255
  for (let i = 0; i <= tags.length; i += limit) {
    pages.push(page([tags.subarray(i, i + limit)], i + limit <= tags.length ? -1 : 0, i ? 1 : 0))
  }
  return new Blob(pages)
}

async function encode(file, samples, sink, page, signal, progress) {
  const end = samples * 2 + preSkip, chunks = [], packets = []
  let position = 0, failure, wake
  const encoder = new AudioEncoder({
    output: chunk => chunks.push(chunk),
    error(error) { failure = error; wake?.() }
  })
  const resume = () => wake?.()
  encoder.ondequeue = resume
  signal.addEventListener('abort', resume)
  try {
    encoder.configure(config)
    const block = 2 * rate
    for (let start = 0; start < samples; start += block) {
      const stop = Math.min(start + block, samples)
      const pcm = await file.slice(44 + start * 2, 44 + stop * 2).arrayBuffer()
      signal.throwIfAborted()
      if (failure) throw failure
      // Pad only the last block to drain lookahead. The EOS granule trims padding.
      const data = stop === samples ? new Uint8Array(Math.ceil(end / frame) * frame - start * 2) : new Uint8Array(pcm)
      if (stop === samples) data.set(new Uint8Array(pcm))
      const audio = new AudioData({ format: 's16', sampleRate: rate, numberOfChannels: 1,
        numberOfFrames: data.length / 2, timestamp: start / rate * 1e6, data })
      try { encoder.encode(audio) } finally { audio.close() }
      // Flushing between blocks inserts extra priming packets. Throttle instead.
      if (stop === samples) await encoder.flush()
      else if (encoder.encodeQueueSize > 1) await new Promise(resolve => { wake = resolve })
      signal.throwIfAborted()
      if (failure) throw failure
      const pages = []
      for (const chunk of chunks) {
        if (position >= end) break
        if (chunk.duration != null && chunk.duration !== 20000) throw Error('Unexpected Opus packet duration.')
        const bytes = new Uint8Array(chunk.byteLength)
        chunk.copyTo(bytes)
        packets.push(bytes)
        position += frame
        if (packets.length === 25 || position >= end) {
          pages.push(page(packets, Math.min(position, end), position >= end ? 4 : 0))
          packets.length = 0
        }
      }
      chunks.length = 0
      if (pages.length) await sink.write(new Blob(pages))
      if (stop !== samples && !signal.aborted) progress?.(stop / samples)
      signal.throwIfAborted()
    }
    if (position < end) throw Error('Incomplete Opus audio from this browser.')
  } finally {
    signal.removeEventListener('abort', resume)
    if (encoder.state !== 'closed') encoder.close()
  }
}

export async function compress(file, chapters, signal, progress) {
  signal.throwIfAborted()
  const support = await globalThis.AudioEncoder?.isConfigSupported?.(config).catch(() => null)
  if (!globalThis.AudioData || !support?.supported) {
    throw Error('This browser cannot encode Opus. Download the WAV instead.')
  }
  if (!navigator.storage?.getDirectory) throw Error('This browser does not support local audiobook storage.')
  const wav = new Uint8Array(await file.slice(0, 44).arrayBuffer())
  const samples = (file.size - 44) / 2
  if (samples <= 0 || !Number.isInteger(samples) || !header(samples).every((byte, i) => wav[i] === byte)) {
    throw Error('Expected a saved 24 kHz mono PCM WAV audiobook.')
  }
  const page = ogg(), prefix = headers(page, chapters, samples / rate)
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle('max-reader-opus-tmp', { create: true })
  const name = crypto.randomUUID() + '.opus'
  signal.throwIfAborted()
  const handle = await dir.getFileHandle(name, { create: true })
  let sink
  try {
    sink = await handle.createWritable()
    await sink.write(prefix)
    await encode(file, samples, sink, page, signal, progress)
    await sink.close()
    sink = null
    signal.throwIfAborted()
    // OPFS snapshots become unreadable on removal. Stream into a detached blob
    // so the caller can keep playing or downloading after temporary cleanup.
    const stream = (await handle.getFile()).stream().pipeThrough(new TransformStream(), { signal })
    const blob = await new Response(stream).blob()
    signal.throwIfAborted()
    progress?.(1)
    signal.throwIfAborted()
    return new File([blob], file.name.replace(/\.wav$/i, '') + '.opus', { type: 'audio/ogg' })
  } finally {
    if (sink) await sink.abort().catch(() => {})
    await dir.removeEntry(name)
  }
}
