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

async function verify(core, file, blob, previous) {
  const invalid = () => Error(`Size or digest mismatch: ${file.path}. Use the pinned revision.`)
  if (file.size !== blob.size) throw invalid()
  const data = await blob.arrayBuffer()
  const hash = await digest(data)
  // Non-LFS gated JSON publishes a Git blob ID, not a SHA-256. Match the
  // upstream pin on import and bind subsequent local reads to SHA-256 too.
  if (file.gitBlob) {
    const git = new Blob([`blob ${blob.size}\0`, data])
    const id = await digest(await git.arrayBuffer(), 'SHA-1')
    if (!core.valid(blob.size, file.size, id, file.gitBlob)) throw invalid()
  }
  if (!core.valid(blob.size, file.size, hash, file.sha256 || previous || hash)) throw invalid()
  return { hash, blob }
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
  return new Blob([bytes.subarray(0, size)])
}

export class Narrator {
  constructor(core) { this.core = core }
  async cacheStatus(selection) {
    const saved = await keys('assets')
    const list = assets(this.core.registry, selection)
    return { list, saved, missing: list.filter(f => !saved.includes(f.key)) }
  }
  dispose() {
    this.engine?.dispose()
    this.engine = null
  }
  async prepare(selection, report, signal) {
    const { model, quant, lang, voice, offline, consent, local } = selection
    const key = [model.revision, quant, lang, voice].join(':')
    const supported = model.speakers[lang]?.voices.includes(voice) && !!model.weights[quant]
    const route = ({ gated, commercial }, cached) => this.core.source({ gated, commercial, consent, cached, offline, supported })
    const files = assets(this.core.registry, selection)
    if (!route(files[0], true)) throw Error('Confirm noncommercial use and choose a supported language and voice.')
    if (this.engine && this.key === key) return this.engine
    this.dispose()
    const blobs = {}
    const { missing } = await this.cacheStatus(selection)
    const total = missing.reduce((n, f) => n + f.size, 0)
    let done = 0
    for (const file of files) {
      signal.throwIfAborted()
      const saved = await get('assets', file.key)
      const upload = local?.find(f => f.name === file.path)
      const source = route(file, !!saved && !upload)
      if (!source) throw Error(`Offline lock: ${file.path} is not saved.`)
      if (source === 2 && !upload) throw Error(`Choose your local ${file.path} from the pinned checkpoint.`)
      const progress = bytes => report(`Downloading ${file.path} · ${Math.floor(100 * (done + bytes) / total)}%`)
      const blob = source === 1 ? saved.blob : source === 2 ? upload : await download(file, progress, signal)
      signal.throwIfAborted()
      report(`Verifying ${file.path.split('/').at(-1)}…`)
      const entry = await verify(this.core, file, blob, saved?.hash)
      signal.throwIfAborted()
      if (source !== 1) {
        await put('assets', file.key, entry)
        if (missing.some(item => item.key === file.key)) done += file.size
      }
      blobs[file.role] = blob
    }
    signal.throwIfAborted()
    report('Starting voice…')
    const { PhononTTS } = await import('/vendor/phonon/index.js')
    const { runtime } = model
    const urls = Object.fromEntries(Object.entries(blobs).map(([k, v]) => [k, URL.createObjectURL(v)]))
    try {
      let conditions
      if (model.conditions) {
        const config = await blobs.config.text()
        conditions = Object.fromEntries(Object.entries(model.conditions).map(([field, table]) =>
          [field, config.includes(`"${table[voice]}"`) ? table[voice] : voice]))
      }
      signal.throwIfAborted()
      const engine = await PhononTTS.load({ lang: model.speakers[lang].lang, conditions,
        threads: runtime.threads, device: runtime.device, quant: runtime.quant, cache: false,
        model: { config: urls.config, tokenizer: urls.tokenizer, weights: { [runtime.quant]: urls.weights },
          voices: urls.voice ? { [voice]: urls.voice } : {} } })
      if (signal.aborted || engine.sampleRate !== runtime.rate) {
        engine.dispose()
        signal.throwIfAborted()
        throw Error('Unexpected speech sample rate.')
      }
      this.key = key
      this.engine = engine
      return engine
    } finally { Object.values(urls).forEach(url => URL.revokeObjectURL(url)) }
  }
}
