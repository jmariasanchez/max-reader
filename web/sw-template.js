// build-sw.mjs prepends the content versions and same-origin asset manifests.
const shellCache = `max-reader-shell-${version}`
const ocrCache = `max-reader-ocr-${ocrVersion}`
const stateCache = 'max-reader-offline-v1'
const lockKey = '/.max-reader-lock'

async function readLock() {
  const response = await caches.match(lockKey, { cacheName: stateCache })
  const value = await response?.json()
  if (typeof value !== 'boolean') throw Error('Cannot verify the offline lock.')
  return value
}

async function writeLock(value) {
  const cache = await caches.open(stateCache)
  await cache.put(lockKey, Response.json(value))
  if (await readLock() !== value) throw Error('Could not save the offline lock.')
  return value
}

async function reuse(cacheName, path) {
  // Preview HTML can be customized by the host. Always fetch a fresh copy.
  if (path.endsWith('.html')) return
  try {
    const response = await caches.match(path, { cacheName })
    if (response?.status !== 200 || response.redirected || response.url !== self.location.origin + path) return
    // A deployment can correct headers without changing the file's digest.
    // Module scripts, streaming WASM and styles need a usable content type.
    const contentType = response.headers.get('content-type')?.trim().toLowerCase()
    const type = contentType?.split(';')[0].trim()
    if (/\.m?js$/.test(path) && type !== 'text/javascript' && type !== 'application/javascript') return
    if (path.endsWith('.wasm') && contentType !== 'application/wasm') return
    if (path.endsWith('.css') && type !== 'text/css') return
    // CacheStorage is writable by the page. Verify against the incoming pin,
    // keeping the original response (including its URL and MIME type) intact.
    const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer())
    if (`sha256-${btoa(String.fromCharCode(...new Uint8Array(hash)))}` === shell[path]) return response
  } catch { /* An unreadable entry is a miss. Fetch with integrity below. */ }
}

async function checkUnlocked() {
  if (await readLock()) throw Error('Unlock before updating the offline app.')
}

async function install() {
  if (!self.registration.active && !await caches.has(stateCache)) await writeLock(false)
  if (self.registration.active) await checkUnlocked()
  const previous = self.registration.active && (await caches.keys()).find(name =>
    name !== shellCache && /^max-reader-shell-[a-f0-9]{64}$/.test(name))
  const cache = await caches.open(shellCache)
  // Match the Phonon worker's CPU choice instead of downloading two 5 MB engines.
  const unused = WebAssembly.validate(new Uint8Array(simdProbe)) ? 'phonon_tts_simd_bg.wasm' : 'phonon_tts_bg.wasm'
  const paths = Object.keys(shell).filter(path => path !== `/vendor/phonon/wasm/${unused}`)
  // Bound both hashing and downloads. Recheck the lock after local reads so
  // an update cannot start a batch of fetches if the user locked meanwhile.
  for (let i = 0; i < paths.length; i += 16) {
    const batch = paths.slice(i, i + 16)
    const saved = previous ? await Promise.all(batch.map(path => reuse(previous, path))) : []
    await checkUnlocked()
    await Promise.all(batch.map(async (path, index) => {
      const response = saved[index] || await fetch(path, {
        credentials: 'same-origin', cache: 'reload', redirect: 'error',
        // Protected previews may inject their toolbar into the HTML document.
        integrity: path.endsWith('.html') ? '' : shell[path]
      })
      if (response.status !== 200) throw Error(`Could not save ${path} offline.`)
      await cache.put(path, response)
    }))
  }
}

async function discardOldCaches() {
  const names = await caches.keys()
  // Check *after* listing. Another tab may have started an update, and its
  // unactivated shell must survive until the last old reader closes.
  const { active, installing, waiting } = self.registration
  if (!active || installing || waiting || !names.includes(shellCache)) return
  if (self.serviceWorker && self.serviceWorker !== active) return
  await Promise.all(names.filter(name => /^max-reader-(shell|ocr)-[a-f0-9]{64}$/.test(name) &&
    name !== shellCache && name !== ocrCache).map(name => caches.delete(name)))
}

self.addEventListener('install', event => event.waitUntil(install()))
self.addEventListener('activate', event => event.waitUntil((async () => {
  await discardOldCaches()
  await self.clients.claim()
})()))

// Serialize changes from every tab. Reads after a restart use persistent state,
// never an in-memory default. Missing or unreadable state never allows fetch.
let changes = Promise.resolve()
self.addEventListener('message', event => {
  if (event.data?.type === 'max-reader:leaving') {
    // Never change the runtime under a book open in another window.
    event.waitUntil((async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (windows.every(client => client.id === event.source?.id)) await self.skipWaiting()
    })())
    return
  }
  const port = event.ports[0]
  if (!port || event.data?.type !== 'max-reader:offline') return
  // Quitting the browser during activation can strand the previous shell.
  // Retry at reader startup without delaying or weakening the offline lock.
  if (event.data.locked === undefined) event.waitUntil(discardOldCaches().catch(() => {}))
  changes = changes.then(async () => {
    const { locked } = event.data
    if (locked !== undefined && typeof locked !== 'boolean') throw Error('Invalid lock value.')
    const value = locked === undefined ? await readLock() : await writeLock(locked)
    port.postMessage({ locked: value })
  }).catch(error => port.postMessage({ error: error.message }))
  event.waitUntil(changes)
})

async function respond(request) {
  const url = new URL(request.url)
  const local = url.origin === self.location.origin && request.method === 'GET'
  const path = url.pathname
  const lazy = local && ocr[path] && !url.search
  if (local) {
    const key = shell[path] || lazy ? path : request.mode === 'navigate' ? '/index.html' : null
    if (key) {
      const hit = await caches.match(key, { cacheName: lazy ? ocrCache : shellCache })
      if (hit) return hit
    }
  }
  await changes
  if (await readLock()) return Response.error()
  if (!lazy) {
    const response = await fetch(request)
    // Firefox stalls when respondWith forwards the Hub's cross-origin redirect
    // chain. Stream only the successful, CORS-approved model response instead.
    if (url.origin === 'https://huggingface.co' && response.redirected && response.ok && response.type === 'cors') {
      return new Response(response.body, { status: response.status, headers: response.headers })
    }
    return response
  }

  const response = await fetch(request, { integrity: ocr[path], redirect: 'error' })
  if (response.status === 200) {
    // Finish the put before the adapter can start an offline scan via caches.match.
    const cache = await caches.open(ocrCache)
    await cache.put(path, response.clone())
  }
  return response
}

self.addEventListener('fetch', event => event.respondWith(respond(event.request)))
