const MiB = 1024 * 1024

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('max-reader-passages', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('audio')
      request.result.createObjectStore('meta').createIndex('used', 'used')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function update(db, change) {
  const tx = db.transaction(['audio', 'meta'], 'readwrite')
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  try {
    await change(tx.objectStore('audio'), tx.objectStore('meta'))
  } catch (error) {
    try { tx.abort() } catch { /* Already aborted. */ }
    await done.catch(() => {})
    throw error
  }
  await done
}

async function digest(identity) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
}

async function bounded(task, ms) {
  let timer
  try {
    return await Promise.race([task, new Promise(resolve => { timer = setTimeout(resolve, ms) })])
  } catch {
    // Storage and WebCrypto may be disabled or unavailable in private windows.
  } finally {
    clearTimeout(timer)
  }
}

function budget(limit, bytes, estimate) {
  const { quota, usage = 0 } = estimate || {}
  if (!Number.isFinite(quota) || !Number.isFinite(usage)) return Math.min(limit, 32 * MiB)
  return Math.max(0, Math.min(limit, quota / 10, (quota - usage + bytes) / 4))
}

export class PassageStore {
  #db
  #limit
  #generation = 0
  #pending = new Map()
  #writer

  constructor(maxBytes = 256 * MiB) {
    this.#limit = Number.isFinite(maxBytes) ? Math.max(0, maxBytes) : 0
  }
  #database() {
    return this.#db ??= open().then(db => {
      db.onclose = db.onversionchange = () => { db.close(); this.#db = null }
      return db
    })
  }
  async clear() {
    this.#generation++
    this.#pending.clear()
    await update(await this.#database(), (audio, meta) => {
      audio.clear()
      meta.clear()
    })
  }
  async stats() {
    await this.#writer
    const db = await this.#database()
    const totals = await result(db.transaction('meta').objectStore('meta').get('totals'))
    return { bytes: totals?.bytes ?? 0, count: totals?.count ?? 0 }
  }
  async #lookup(identity) {
    const id = await digest(identity)
    const pending = this.#pending.get(id)
    if (pending) {
      // A replay can move an in-flight save to the back of the eviction order.
      if (this.#pending.size > 1) {
        this.#pending.delete(id)
        this.#pending.set(id, { ...pending })
      }
      return { id, chunks: pending.chunks.map(pcm => pcm.slice()) }
    }
    const db = await this.#database()
    const chunks = await result(db.transaction('audio').objectStore('audio').get(id))
    // Older builds cached silent generations as successful passages.
    if (Array.isArray(chunks) && chunks.length && chunks.every(pcm =>
      pcm instanceof Float32Array && pcm.length && pcm.every(Number.isFinite)) &&
      chunks.some(pcm => pcm.some(x => Math.abs(x) > 0.0001))) {
      return { id, chunks, db }
    }
    return { id }
  }
  async #touch(db, id) {
    await update(db, async (_, meta) => {
      const entry = await result(meta.get(id))
      if (!entry) return
      const totals = await result(meta.get('totals'))
      entry.used = ++totals.clock
      meta.put(entry, id)
      meta.put(totals, 'totals')
    })
  }
  async #save(id, entry) {
    const db = await this.#database()
    const estimate = await bounded(navigator.storage?.estimate?.(), 250)
    if (this.#pending.get(id) !== entry) return
    await update(db, async (audio, meta) => {
      const totals = await result(meta.get('totals')) || { bytes: 0, count: 0, clock: 0 }
      const limit = budget(this.#limit, totals.bytes, estimate)
      const save = entry.bytes <= limit
      const old = await result(meta.get(id))
      if (old && save) {
        totals.bytes -= old.bytes
        totals.count--
        meta.delete(id)
      }
      // The index excludes the totals record. Never load audio to decide what to evict.
      while (totals.bytes + (save ? entry.bytes : 0) > limit) {
        const oldest = await result(meta.index('used').openCursor())
        totals.bytes -= oldest.value.bytes
        totals.count--
        audio.delete(oldest.primaryKey)
        oldest.delete()
      }
      if (save) {
        totals.bytes += entry.bytes
        totals.count++
        audio.put(entry.chunks, id)
        meta.put({ bytes: entry.bytes, used: ++totals.clock }, id)
      }
      meta.put(totals, 'totals')
    })
  }
  async #drain() {
    while (this.#pending.size) {
      const [id, entry] = this.#pending.entries().next().value
      try { await this.#save(id, entry) } catch { /* Cache writes are best effort. */ }
      if (this.#pending.get(id) === entry) this.#pending.delete(id)
    }
    this.#writer = null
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
    const initial = identity()
    const hit = this.#limit && await bounded(this.#lookup(initial), 50)
    signal?.throwIfAborted()
    if (hit?.chunks && generation === this.#generation && identity() === initial) {
      if (hit.db) this.#touch(hit.db, hit.id).catch(() => {})
      for (const pcm of hit.chunks) {
        yield pcm
        signal?.throwIfAborted()
      }
      return
    }

    let chunks = hit?.id ? [] : null, bytes = 0, backend
    for await (const pcm of engine.stream(text, { signal })) {
      signal?.throwIfAborted()
      if (!(pcm instanceof Float32Array) || !pcm.every(Number.isFinite)) throw Error('Invalid audio samples.')
      if (!pcm.length) continue
      backend ??= identity()
      bytes += pcm.byteLength
      if (bytes > Math.min(this.#limit, 16 * MiB) || generation !== this.#generation) chunks = null
      chunks?.push(pcm.slice())
      yield pcm.byteLength === pcm.buffer.byteLength ? pcm : pcm.slice()
      signal?.throwIfAborted()
    }
    signal?.throwIfAborted()
    if (!chunks?.length || backend !== identity()) return
    // A GPU voice can switch to CPU before emitting its first sample.
    const id = backend === initial ? hit.id : await bounded(digest(backend), 50)
    signal?.throwIfAborted()
    if (!id || generation !== this.#generation) return
    // Keep the newest lookahead even when disk cannot keep up with synthesis.
    this.#pending.set(id, { chunks, bytes })
    if (this.#pending.size > 4) this.#pending.delete(this.#pending.keys().next().value)
    this.#writer ??= this.#drain()
  }
}
