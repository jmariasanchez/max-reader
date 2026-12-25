async function asset(name, offline) {
  const url = new URL(`/ocr/${name}`, location.href)
  if (offline) {
    const cached = await globalThis.caches?.match(url)
    if (!cached?.ok) throw new Error('OCR is not saved offline. Scan a page online first.')
    return cached.arrayBuffer()
  }

  const response = await fetch(url, { mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(90000) })
  if (!response.ok) throw new Error(`Could not load OCR ${name} (HTTP ${response.status}).`)
  return response.arrayBuffer()
}

export async function recognize(canvas, progress = () => {}, offline = false, layout) {
  const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!image) throw new Error('Could not read the page for OCR.')

  progress('Loading English OCR...')
  const [script, wasm, model] = await Promise.all([
    asset('worker.js', offline), asset('core.wasm', offline), asset('eng.bin', offline)
  ])

  // Use only the bytes above. Even constructing a worker by URL could fetch while locked.
  const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }))
  let worker, timer
  try {
    worker = new Worker(url)
    progress('Recognizing text...')
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('OCR timed out on this page.')), 120000)
      worker.onerror = () => reject(new Error('The OCR worker could not run.'))
      worker.onmessage = ({ data }) => {
        if (data.error) reject(new Error(`OCR failed: ${data.error}`))
        else if (data.percent != null) progress(`Recognizing text: ${data.percent}%`)
        else resolve(data)
      }
      worker.postMessage({ image, wasm, model, width: layout && canvas.width, height: canvas.height }, [wasm, model])
    }).then(data => layout ? layout(data.text, data.lines) : data.text)
  } finally {
    clearTimeout(timer)
    worker?.terminate()
    URL.revokeObjectURL(url)
  }
}
