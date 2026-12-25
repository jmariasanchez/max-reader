import { assets } from './tiny-assets.js'

let worker, active, idle

async function load(name, offline, signal) {
  const url = new URL(`/ocr/tiny/${name}`, location.href)
  const response = offline ? await globalThis.caches?.match(url) : await fetch(url, {
    mode: 'same-origin', redirect: 'error', signal
  })
  if (!response?.ok) throw Error(offline ? 'Indra Tiny is not saved offline. Scan a page online first.' :
    `Cannot load Indra Tiny ${name} (HTTP ${response?.status}).`)
  const bytes = await response.arrayBuffer()
  // Also check CacheStorage reads and first loads without a controlling service worker.
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (`sha256-${btoa(String.fromCharCode(...hash))}` !== assets[name]) throw Error(`Invalid Indra Tiny asset: ${name}.`)
  return [name, bytes]
}

export function releaseTiny({ keepWarm = false } = {}) {
  clearTimeout(idle)
  if (keepWarm && worker && !active) {
    idle = setTimeout(releaseTiny, 60000)
    return
  }
  worker?.terminate()
  worker = undefined
  active?.abort()
}

// One PDF page at a time. Termination cancels even a synchronous WASM kernel.
export async function recognizeTiny(canvas, progress = () => {}, offline = false, signal, fullFiles, onFallback, layout) {
  signal?.throwIfAborted()
  if (active) throw Error('A scan is already running.')
  clearTimeout(idle)
  const controller = active = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(Error('Indra Tiny scan timed out.')), 120000)
  let url, bitmap
  try {
    let files
    if (!worker) {
      progress('Loading Indra Tiny…')
      files = Object.fromEntries(await Promise.all(Object.keys(assets).map(name => load(name, offline, controller.signal))))
      controller.signal.throwIfAborted()
      url = URL.createObjectURL(new Blob([files['worker.js']], { type: 'text/javascript' }))
      delete files['worker.js']
    }
    progress('Reading printed text…')
    bitmap = await createImageBitmap(canvas)
    controller.signal.throwIfAborted()
    const result = await new Promise((resolve, reject) => {
      controller.signal.onabort = () => reject(controller.signal.reason)
      worker ??= new Worker(url, { type: 'module' })
      worker.onerror = e => reject(Error(e.message || 'Indra Tiny worker failed.'))
      worker.onmessage = ({ data }) => {
        if (controller.signal.aborted) return
        if (data.error) return reject(Error(data.error))
        if (data.needFull) {
          if (!fullFiles) return reject(Error('Indra OCR fallback requires verified local files.'))
          progress('Retrying with Indra OCR…')
          // Retain the verified originals for this tab if the idle worker expires.
          worker.postMessage({ fullFiles })
        } else resolve(data)
      }
      worker.postMessage({ bitmap, files, full: !!fullFiles, layout: !!layout }, [bitmap, ...Object.values(files || {})])
    })
    worker.onmessage = worker.onerror = null
    if (result.fallback) onFallback?.(result.recovered)
    return layout ? layout(result.text, result.lines) : result.text
  } catch (error) {
    releaseTiny()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    controller.signal.onabort = null
    active = undefined
    bitmap?.close()
    if (url) URL.revokeObjectURL(url)
  }
}
