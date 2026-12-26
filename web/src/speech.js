import { get, put, keys, digest } from './store.js'

export function assets(registry, { model, quant, voice }) {
  const make = (repo, file, role) => ({
    ...file, role, gated: !!repo.gated, commercial: repo.license === 'apache-2.0',
    key: file.sha256 || file.gitBlob,
    url: `https://huggingface.co/${repo.repo}/resolve/${repo.revision}/${file.path}`
  })
  const items = [make(model, model.config, 'config'), make(model, model.tokenizer, 'tokenizer'),
    make(model, model.weights[quant], 'weights')]
  if (!model.conditions) items.push(make(registry.voiceRepo, registry.voices[voice], 'voice'))
  return items
}

async function verify(core, file, { blob, bytes }, previous) {
  const invalid = () => Error(`Size or digest mismatch: ${file.path}. Use the pinned revision.`)
  const size = bytes ? bytes.byteLength : blob.size
  if (file.size !== size) throw invalid()
  const data = bytes ?? await blob.arrayBuffer()
  const hash = await digest(data)
  // Non-LFS gated JSON publishes a Git blob ID, not a SHA-256. Match the
  // upstream pin on import and bind subsequent local reads to SHA-256 too.
  if (file.gitBlob) {
    const git = new Blob([`blob ${size}\0`, data])
    const id = await digest(await git.arrayBuffer(), 'SHA-1')
    if (!core.valid(size, file.size, id, file.gitBlob)) throw invalid()
  }
  if (!core.valid(size, file.size, hash, file.sha256 || previous || hash)) throw invalid()
  return { hash, blob: blob ?? new Blob([data]) }
}

async function download(file, report, signal) {
  if (file.gated || !file.commercial) throw Error('This file requires local import.')
  const response = await fetch(file.url, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal })
  if (!response.ok) throw Error(`${file.path}: HTTP ${response.status}`)
  const reader = response.body.getReader(), bytes = new Uint8Array(file.size)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > file.size) {
      await reader.cancel()
      throw Error(`Unexpected download size: ${file.path}`)
    }
    bytes.set(value, size)
    size += value.length
    report(size)
  }
  return bytes.subarray(0, size)
}

async function load(session, device, signal) {
  const { runtime, lang, conditions, blobs, voices } = session
  const { PhononTTS } = await import('/vendor/phonon/index.js')
  signal.throwIfAborted()
  const urls = []
  const url = blob => {
    const value = URL.createObjectURL(blob)
    urls.push(value)
    return value
  }
  try {
    const model = { config: url(blobs.config), tokenizer: url(blobs.tokenizer),
      weights: { [runtime.quant]: url(blobs.weights) },
      voices: Object.fromEntries(Array.from(voices, ([name, blob]) => [name, url(blob)])) }
    const start = device => PhononTTS.load({ lang, conditions, model, device, cache: false,
      threads: runtime.threads, quant: runtime.quant, voices: [...voices.keys()] })
    // Auto handles missing/software adapters and GPU initialization failures.
    // A worker can also fail later, while preloading its first voice.
    let engine
    try { engine = await start(device) }
    catch (error) {
      signal.throwIfAborted()
      if (device !== 'auto') throw error
      engine = await start('cpu')
    }
    if (signal.aborted || engine.sampleRate !== runtime.rate) {
      engine.dispose()
      signal.throwIfAborted()
      throw Error('Unexpected speech sample rate.')
    }
    return engine
  } finally { urls.forEach(value => URL.revokeObjectURL(value)) }
}

// Recover only from already verified bytes. Never replay audio that reached a consumer.
async function fallback(session, failed, signal) {
  if (session.engine !== failed) return
  const cpu = await load(session, 'cpu', signal)
  if (signal.aborted || session.engine !== failed) {
    cpu.dispose()
    signal.throwIfAborted()
    return
  }
  session.engine = cpu
  session.blobs = null
  failed.dispose()
}

export class Narrator {
  constructor(core) { this.core = core }
  async cacheStatus(selection) {
    const saved = await keys('assets')
    const list = assets(this.core.registry, selection)
    return { list, saved, missing: list.filter(f => !saved.includes(f.key)) }
  }
  dispose() {
    this.pending?.abort()
    if (!this.session) return
    this.session.engine.dispose()
    this.session.blobs = null
    this.session.voices.clear()
    this.session = null
  }
  #bind(session, voice) {
    const narrator = this
    return Object.freeze({
      voice,
      get sampleRate() { return session.engine.sampleRate },
      get device() { return session.engine.device },
      get threads() { return session.engine.threads },
      async *stream(text, { signal } = {}) {
        if (session !== narrator.session) throw new DOMException('Voice disposed', 'AbortError')
        signal = signal ? AbortSignal.any([signal, narrator.pending.signal]) : narrator.pending.signal
        signal.throwIfAborted()
        const options = { signal, voice: session.conditions ? undefined : voice }
        const { engine } = session
        let emitted = false
        try {
          for await (const pcm of engine.stream(text, options)) {
            signal.throwIfAborted()
            if (!pcm.length) continue
            if (!emitted && !pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
            emitted = true
            yield pcm
          }
          signal.throwIfAborted()
          if (!emitted) throw Error('No speech produced for this passage.')
        } catch (error) {
          signal.throwIfAborted()
          if (emitted || engine.device !== 'webgpu' || error.name === 'AbortError') throw error
          await fallback(session, engine, signal)
          signal.throwIfAborted()
          yield* session.engine.stream(text, options)
          signal.throwIfAborted()
        }
      }
    })
  }
  async prepare(selection, report, signal) {
    signal.throwIfAborted()
    const { model, quant, lang, voice, offline, consent, local } = selection
    const supported = model.speakers[lang]?.voices.includes(voice) && !!model.weights[quant]
    const route = ({ gated, commercial }, cached) => this.core.source({ gated, commercial, consent, cached, offline, supported })
    const files = assets(this.core.registry, selection)
    if (!route(files[0], true)) throw Error('Confirm noncommercial use and choose a supported language and voice.')
    const shared = !model.gated && files[0].commercial && !model.conditions
    const key = [model.repo, model.revision, quant, lang, shared ? '' : voice].join(':')
    if (this.session?.key !== key) this.dispose()
    else this.pending.abort()
    const pending = this.pending = new AbortController()
    signal = AbortSignal.any([signal, pending.signal])
    const warm = this.session
    if (warm && (!shared || warm.voices.has(voice))) return this.#bind(warm, voice)
    const blobs = {}
    const { missing } = await this.cacheStatus(selection)
    const total = missing.reduce((n, f) => n + f.size, 0)
    const received = new Map()
    let lastPercent = -1
    const prepareFile = async file => {
      if (warm && file.role !== 'voice') return
      signal.throwIfAborted()
      const saved = await get('assets', file.key)
      signal.throwIfAborted()
      const upload = local?.find(f => f.name === file.path)
      const source = route(file, !!saved && !upload)
      if (!source) throw Error(`Offline lock: ${file.path} is not saved.`)
      if (source === 2 && !upload) throw Error(`Choose your local ${file.path} from the pinned checkpoint.`)
      const progress = bytes => {
        if (signal.aborted) return
        received.set(file.key, bytes)
        const done = [...received.values()].reduce((n, size) => n + size, 0)
        const percent = Math.min(100, Math.floor(100 * done / (total || file.size)))
        if (percent !== lastPercent) report(`Downloading voice · ${percent}%`)
        lastPercent = percent
      }
      const input = source === 1 ? { blob: saved.blob } : source === 2 ? { blob: upload }
        : { bytes: await download(file, progress, signal) }
      signal.throwIfAborted()
      report('Checking voice…')
      const entry = await verify(this.core, file, input, saved?.hash)
      signal.throwIfAborted()
      if (source !== 1) {
        await put('assets', file.key, entry)
        if (missing.some(item => item.key === file.key)) received.set(file.key, file.size)
      }
      blobs[file.role] = entry.blob
    }
    // Validate all restricted inputs before ever requesting a public voice.
    if (shared) {
      try { await Promise.all(files.map(prepareFile)) }
      catch (error) { pending.abort(); throw error }
    } else for (const file of files) await prepareFile(file)
    signal.throwIfAborted()
    report('Starting voice…')
    if (warm) {
      const { engine } = warm
      try { await engine.addVoice(voice, blobs.voice) }
      catch (error) {
        signal.throwIfAborted()
        if (engine.device !== 'webgpu' || error.name === 'AbortError') throw error
        await fallback(warm, engine, signal)
        signal.throwIfAborted()
        await warm.engine.addVoice(voice, blobs.voice)
      }
      signal.throwIfAborted()
      warm.voices.set(voice, blobs.voice)
      return this.#bind(warm, voice)
    }
    let conditions
    if (model.conditions) {
      const config = await blobs.config.text()
      conditions = Object.fromEntries(Object.entries(model.conditions).map(([field, table]) =>
        [field, config.includes(`"${table[voice]}"`) ? table[voice] : voice]))
    }
    // The runtime's q8 slot also carries Q4K GGUF. Only actual public Q8 is GPU-tested.
    const device = shared && quant === 'q8' ? model.runtime.device : 'cpu'
    const voices = new Map(blobs.voice ? [[voice, blobs.voice]] : [])
    const session = { key, runtime: model.runtime, lang: model.speakers[lang].lang, conditions, blobs, voices }
    session.engine = await load(session, device, signal)
    if (signal.aborted) {
      session.engine.dispose()
      signal.throwIfAborted()
    }
    if (session.engine.device !== 'webgpu') session.blobs = null
    this.session = session
    return this.#bind(session, voice)
  }
}
