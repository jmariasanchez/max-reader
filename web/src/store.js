const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('max-reader', 1)
  request.onupgradeneeded = () => {
    for (const name of ['books', 'files', 'assets', 'settings']) request.result.createObjectStore(name)
  }
  request.onerror = () => reject(request.error)
  request.onsuccess = () => resolve(request.result)
})
async function run(name, write, fn) {
  const db = await database
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, write ? 'readwrite' : 'readonly')
    const req = fn(tx.objectStore(name))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error || Error('Unable to save on this device.'))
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
export async function put(name, key, value) {
  const save = record => run(name, true, s => s.put(record, key))
  try {
    return await save(value)
  } catch (error) {
    // WebKit's ephemeral stores can clone buffers but reject Blob and File.
    if (!['UnknownError', 'DataCloneError'].includes(error.name)) throw error
    if (name === 'files') {
      const { name, type, lastModified } = value
      return save({ name, type, lastModified, bytes: await value.arrayBuffer() })
    }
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
