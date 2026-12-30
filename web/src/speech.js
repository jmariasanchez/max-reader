import { get, put, keys, digest, StorageBusyError } from './store.js'
import { checkedSpeech, speechDevice, within } from './voice-stream.js'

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
  const invalid = () => new DOMException(`Size or digest mismatch: ${file.path}. Use the pinned revision.`, 'DataError')
  const size = bytes ? bytes.byteLength : blob instanceof Blob ? blob.size : 0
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
  const stalled = 'Voice download stalled. Check your connection and try again.'
  const response = await within(fetch(file.url, {
    credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal
  }), signal, 30000, stalled)
  if (!response.ok) throw Error(`Voice download failed (HTTP ${response.status}). Try again later.`)
  const reader = response.body.getReader(), bytes = new Uint8Array(file.size)
  let size = 0
  while (true) {
    const { done, value } = await within(reader.read(), signal, 30000, stalled)
    if (done) break
    if (size + value.length > file.size) {
      // A stalled source may never settle its cancellation promise.
      reader.cancel().catch(() => {})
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
  const { PhononTTS } = await within(import('/vendor/phonon/index.js'), signal, 30000,
    'The speech engine took too long to load. Check your connection and reload the reader.')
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
    const start = async device => {
      const loading = PhononTTS.load({ lang, conditions, model, device, cache: false,
        threads: runtime.threads, quant: runtime.quant, voices: [...voices.keys()] })
      try {
        return await within(loading, signal, device === 'auto' ? 15000 : 30000,
          'The voice took too long to start. Tap Play to try again.')
      } catch (error) {
        // Phonon has no abortable load. A late worker must never replace a newer one.
        loading.then(engine => engine.dispose(), () => {})
        throw error
      }
    }
    // Auto handles missing/software adapters and GPU initialization failures.
    // A worker can also fail later, while preloading its first voice.
    let engine
    try { engine = await start(device) }
    catch (error) {
      signal.throwIfAborted()
      if (device !== 'auto') throw error
      engine = await start('cpu')
    }
    if (signal.aborted || engine.sampleRate !== runtime.rate || device === 'cpu' && engine.device === 'webgpu') {
      engine.dispose()
      signal.throwIfAborted()
      throw Error('The speech engine could not start with the requested audio settings.')
    }
    return engine
  } finally { urls.forEach(value => URL.revokeObjectURL(value)) }
}

function runtimeFor({ model, quant, lang, voice }) {
  const shared = !model.gated && model.license === 'apache-2.0' && !model.conditions
  const device = speechDevice(model, quant)
  const key = [model.repo, model.revision, quant, lang, shared ? '' : voice, device].join(':')
  return { shared, device, key }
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
    let storageError
    const saved = await keys('assets').catch(error => { storageError = error; return [] })
    const list = assets(this.core.registry, selection)
    const inMemory = this.session?.temporary && this.session.key === runtimeFor(selection).key &&
      this.session.voices.has(selection.voice)
    return { list, saved, available: !storageError, inMemory, missing: list.filter(f => !saved.includes(f.key)),
      busy: storageError instanceof StorageBusyError ? storageError : null }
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
      get temporary() { return session.temporary },
      async *stream(text, { signal } = {}) {
        if (session !== narrator.session) throw new DOMException('Voice disposed', 'AbortError')
        signal = signal ? AbortSignal.any([signal, narrator.pending.signal]) : narrator.pending.signal
        signal.throwIfAborted()
        const options = { signal, voice: session.conditions ? undefined : voice }
        const { engine } = session
        let emitted = false
        try {
          for await (const pcm of checkedSpeech(engine, text, options)) {
            signal.throwIfAborted()
            emitted = true
            yield pcm
          }
          signal.throwIfAborted()
        } catch (error) {
          signal.throwIfAborted()
          if (emitted || engine.device !== 'webgpu' || error.name === 'AbortError') {
            if (error.name === 'TimeoutError' || !emitted && engine.device === 'cpu') narrator.dispose()
            throw error
          }
          await fallback(session, engine, signal)
          signal.throwIfAborted()
          yield* this.stream(text, { signal })
        }
      }
    })
  }
  async prepare(selection, report, signal, requireStorage = false) {
    signal.throwIfAborted()
    const { model, quant, lang, voice, offline, consent, local } = selection
    const supported = model.speakers[lang]?.voices.includes(voice) && !!model.weights[quant]
    const route = ({ gated, commercial }, cached) => this.core.source({ gated, commercial, consent, cached, offline, supported })
    const files = assets(this.core.registry, selection)
    if (!route(files[0], true)) throw Error('Confirm noncommercial use and choose a supported language and voice.')
    const { shared, device, key } = runtimeFor(selection)
    if (this.session?.key !== key || requireStorage && (!shared || this.session.temporary)) this.dispose()
    else this.pending.abort()
    const pending = this.pending = new AbortController()
    signal = AbortSignal.any([signal, pending.signal])
    const warm = this.session
    // A tab can keep playing after storage eviction or another tab's Clear.
    // An explicit Save must still read, verify and repair each persistent file.
    const ready = warm && (!shared || warm.voices.has(voice))
    if (ready && !requireStorage) return this.#bind(warm, voice)
    const finish = async session => {
      if (requireStorage) {
        // Each file commits separately. Clear in another tab or storage
        // eviction can remove an earlier file while the engine is starting.
        const saved = await keys('assets')
        signal.throwIfAborted()
        if (files.some(file => !saved.includes(file.key))) {
          session.temporary = true
          throw Error('Voice files were removed while saving. Try saving the voice again.')
        }
      }
      return this.#bind(session, voice)
    }
    let temporary = warm?.temporary || false
    const blobs = {}
    const { missing, busy } = await this.cacheStatus(selection)
    // A blocked lookup cannot tell us whether a large voice is missing.
    if (busy) throw busy
    let total = missing.reduce((n, f) => n + f.size, 0)
    const received = new Map()
    let lastPercent = -1
    const prepareFile = async file => {
      if (warm && !requireStorage && file.role !== 'voice') return
      signal.throwIfAborted()
      const saved = await get('assets', file.key).catch(error => {
        if (requireStorage || offline || !shared || error instanceof StorageBusyError) throw error
        temporary = true
      })
      signal.throwIfAborted()
      const upload = local?.find(f => f.name === file.path)
      let source = route(file, !!saved && !upload)
      if (!source) throw Error(`Offline lock: ${file.path} is not saved.`)
      if (source === 2 && !upload) throw Error(`Choose your local ${file.path} from the pinned checkpoint.`)
      const progress = bytes => {
        if (signal.aborted) return
        received.set(file.key, bytes)
        const done = [...received.values()].reduce((n, size) => n + size, 0)
        const percent = Math.min(100, Math.floor(100 * done / (total || file.size)))
        const size = total >= 1e6 ? `${(total / 1e6).toFixed(1)} MB` : `${Math.ceil(total / 1000)} KB`
        if (percent !== lastPercent) report(`Downloading voice · ${percent}% of ${size}`, percent)
        lastPercent = percent
      }
      let entry
      if (source === 1) {
        if (file.role === 'weights') report('Checking voice…')
        try { entry = await verify(this.core, file, { blob: saved.blob }, saved.hash) }
        catch (error) {
          // Repair a corrupt public cache entry only when the source policy
          // permits a fresh download. Never substitute a gated or offline file.
          if (error.name !== 'DataError' || !shared || route(file, false) !== 3) throw error
          signal.throwIfAborted()
          source = 3
          total += file.size
        }
      }
      signal.throwIfAborted()
      if (source !== 1) {
        const input = source === 2 ? { blob: upload } : { bytes: await download(file, progress, signal) }
        signal.throwIfAborted()
        if (!total || file.role === 'weights') report('Checking voice…')
        entry = await verify(this.core, file, input)
        signal.throwIfAborted()
        // Playback can use verified public bytes in memory even if quota is
        // exhausted. An explicit Save must still report any storage failure.
        try { await put('assets', file.key, entry) }
        catch (error) {
          if (requireStorage || !shared) throw error
          temporary = true
        }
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
    if (ready) return finish(warm)
    report('Starting voice…')
    if (warm) {
      const { engine } = warm
      const add = engine => within(engine.addVoice(voice, blobs.voice), signal, 15000, 'Voice setup stalled. Try again.')
      try { await add(engine) }
      catch (error) {
        signal.throwIfAborted()
        if (engine.device !== 'webgpu' || error.name === 'AbortError') throw error
        await fallback(warm, engine, signal)
        signal.throwIfAborted()
        await add(warm.engine)
      }
      signal.throwIfAborted()
      warm.voices.set(voice, blobs.voice)
      warm.temporary = temporary
      return finish(warm)
    }
    let conditions
    if (model.conditions) {
      const config = await blobs.config.text()
      conditions = Object.fromEntries(Object.entries(model.conditions).map(([field, table]) =>
        [field, config.includes(`"${table[voice]}"`) ? table[voice] : voice]))
    }
    const voices = new Map(blobs.voice ? [[voice, blobs.voice]] : [])
    const session = { key, runtime: model.runtime, lang: model.speakers[lang].lang, conditions, blobs, voices, temporary }
    session.engine = await load(session, device, signal)
    if (signal.aborted) {
      session.engine.dispose()
      signal.throwIfAborted()
    }
    if (session.engine.device !== 'webgpu') session.blobs = null
    this.session = session
    return finish(session)
  }
}
