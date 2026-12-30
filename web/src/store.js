export class StorageBusyError extends Error {}

let connection
function database() {
  return connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('max-reader', 1)
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      connection = null
      reject(new StorageBusyError('Browser storage is busy. Try again in a moment.'))
    }, 6000)
    request.onupgradeneeded = () => {
      for (const name of ['books', 'files', 'assets', 'settings']) request.result.createObjectStore(name)
    }
    request.onerror = () => {
      clearTimeout(timer)
      if (!expired) connection = null
      reject(request.error)
    }
    request.onsuccess = () => {
      clearTimeout(timer)
      const db = request.result
      if (expired) { db.close(); return }
      db.onclose = db.onversionchange = () => { db.close(); connection = null }
      resolve(db)
    }
  })
}
async function run(name, write, fn, stores = name, signal) {
  const db = await database()
  if (name === 'assets') signal = AbortSignal.timeout(write ? 10000 : 6000)
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, write ? 'readwrite' : 'readonly')
    let req
    try { req = fn(tx.objectStore(name), tx) }
    catch (error) { tx.abort(); reject(error); return }
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error || Error('Unable to save on this device.'))
    if (signal) {
      // A different tab can block a queued transaction. Cancelling the wait
      // alone would let a late write replace the next book's launch pointer.
      const cancel = () => {
        try { tx.abort() } catch { /* Already committed or aborted. */ }
        reject(name === 'assets' ? new StorageBusyError('Voice storage is busy. Try again in a moment.')
          : signal.reason)
      }
      const done = () => signal.removeEventListener('abort', cancel)
      signal.addEventListener('abort', cancel, { once: true })
      tx.addEventListener('complete', done, { once: true })
      tx.addEventListener('abort', done, { once: true })
    }
    // Commit standalone bookmarks and positions before a possible navigation.
    // WebKit can report completion despite a failed File/Blob request if commit()
    // is called early. Let imports and multi-store writes abort normally.
    if (write && stores === 'books') tx.commit?.()
  })
}
export async function get(name, key) {
  const value = await run(name, false, s => s.get(key))
  if (name === 'files' && value?.bytes instanceof ArrayBuffer) {
    return new File([value.bytes], value.name, { type: value.type, lastModified: value.lastModified })
  }
  if (name === 'assets' && value?.bytes instanceof ArrayBuffer) {
    return { hash: value.hash, blob: new Blob([value.bytes]) }
  }
  return value
}
// Never leave a library entry or a launch pointer to a file we couldn't save.
export async function rememberBook(record, file, readBytes, signal) {
  const stores = file ? ['books', 'settings', 'files'] : ['books', 'settings']
  const save = source => run('books', true, (books, tx) => {
    if (source) tx.objectStore('files').put(source, record.id)
    books.put(record, record.id)
    return tx.objectStore('settings').put(record.id, 'last')
  }, stores, signal)
  try { await save(file) }
  catch (error) {
    signal?.throwIfAborted()
    // Ephemeral WebKit stores may only accept ArrayBuffers. Use the bytes we
    // already read, even when PDF.js now owns them in a worker.
    if (!file || !['UnknownError', 'DataCloneError'].includes(error.name)) throw error
    const { name, type, lastModified } = file
    await save({ name, type, lastModified, bytes: await readBytes() })
  }
}
export async function put(name, key, value) {
  const save = record => run(name, true, s => s.put(record, key))
  try {
    return await save(value)
  } catch (error) {
    // WebKit's ephemeral stores can clone buffers but reject Blob and File.
    if (!['UnknownError', 'DataCloneError'].includes(error.name)) throw error
    if (name === 'assets') return save({ hash: value.hash, bytes: await value.blob.arrayBuffer() })
    throw error
  }
}
export const keys = name => run(name, false, s => s.getAllKeys())
export const clearVoices = () => run('assets', true, s => s.clear())
export const all = name => run(name, false, s => s.getAll())

// Draft audio and the cursor that makes it resumable must commit together.
export const draft = id => get('settings', ['draft', id])
export const chunk = (id, index) => get('settings', ['pcm', id, index])
export const timeline = id => get('settings', ['timeline', id])
export const checkpoint = (id, state, block) => run('settings', true, s => {
  s.put(block, ['pcm', id, state.parts - 1])
  return s.put(state, ['draft', id])
})
export const finishDraft = (id, timing) => run('settings', true, s => {
  s.delete(IDBKeyRange.bound(['pcm', id, 0], ['pcm', id, Infinity]))
  if (timing) s.put(timing, ['timeline', id])
  return s.delete(['draft', id])
})
export const forgetTimeline = id => run('settings', true, s => s.delete(['timeline', id]))
export async function digest(buffer, algorithm = 'SHA-256') {
  const hash = await crypto.subtle.digest(algorithm, buffer)
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
}
