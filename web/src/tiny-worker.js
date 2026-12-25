// Printed Latin prose only. Indra Tiny and Indra OCR v1.2.0 base graphs.
let ort, detect, read, orient, metadata, alphabet
let fullModel, supplyFull

async function open(files, name, output) {
  if (!files?.[name]?.byteLength) throw Error(`Missing Indra asset: ${name}.`)
  const session = await ort.InferenceSession.create(new Uint8Array(files[name]), { executionProviders: ['wasm'] })
  if (!session.outputNames.includes(output)) {
    await session.release()
    throw Error(`Invalid Indra graph: ${name}.`)
  }
  return session
}

async function initialize(files) {
  const url = URL.createObjectURL(new Blob([files['ort.mjs']], { type: 'text/javascript' }))
  try {
    ort = await import(url)
    ort.env.wasm.numThreads = 1
    ort.env.wasm.wasmBinary = files['ort.wasm']
    detect = await open(files, 'det.onnx', 'out')
    read = await open(files, 'rec.onnx', 'logits')
    orient = await open(files, 'orient.onnx', 'p')
    metadata = JSON.parse(new TextDecoder().decode(files['meta.json']))
    alphabet = JSON.parse(metadata.vocab).chars
  } finally { URL.revokeObjectURL(url) }
}

async function loadFull() {
  if (fullModel) return fullModel
  const files = await new Promise(resolve => {
    supplyFull = resolve
    self.postMessage({ needFull: true })
  })
  const sessions = {}
  try {
    if (!files?.['meta.json']?.byteLength) throw Error('Missing meta.json.')
    const meta = JSON.parse(new TextDecoder().decode(files['meta.json']))
    // The base checkpoint shares Tiny's CTC vocabulary and crop geometry.
    // Never feed Tiny crops to a different recognizer or decode the wrong IDs.
    for (const key of ['vocab', 'rec_height', 'rec_window', 'det_long_side']) {
      if (meta[key] !== metadata[key]) throw Error(`Incompatible meta.json: ${key}.`)
    }
    sessions.read = await open(files, 'rec.onnx', 'logits')
    sessions.detect = await open(files, 'det.onnx', 'out')
    sessions.orient = await open(files, 'orient.onnx', 'p')
    fullModel = sessions
    return fullModel
  } catch (error) {
    for (const session of Object.values(sessions)) await session.release()
    throw Error(`Could not load full Indra OCR: ${error.message}`)
  }
}

function surface(width, height) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, width, height)
  ctx.imageSmoothingQuality = 'medium'
  return ctx
}

function ink(ctx, batch = 1) {
  const { width, height } = ctx.canvas
  const pixels = ctx.getImageData(0, 0, width, height).data
  const values = new Float32Array(width * height)
  for (let i = 0, j = 0; i < values.length; i++, j += 4) {
    values[i] = 1 - (pixels[j] * .299 + pixels[j + 1] * .587 + pixels[j + 2] * .114) / 255
  }
  return new ort.Tensor('float32', values, [batch, 1, height / batch, width])
}

function thumbnail(page, side, square, boost) {
  const scale = side / Math.max(page.width, page.height)
  const w = Math.max(1, Math.round(page.width * scale)), h = Math.max(1, Math.round(page.height * scale))
  const pad = n => square ? side : Math.ceil(n / 32) * 32
  const ctx = surface(pad(w), pad(h))
  ctx.drawImage(page, 0, 0, w, h)
  const x = ink(ctx)
  // Faint print can disappear before Tiny even finds a line. Normalize the
  // full model's thumbnails as well as the individual recognition crops.
  if (boost) enhance(x.data, ctx.canvas.width, ctx.canvas.height, [w], ctx.canvas.height)
  return { x, scale }
}

async function upright(page, orientation = orient) {
  const { x } = thumbnail(page, 768, true, orientation !== orient)
  const { p } = await orientation.run({ x })
  const turns = p.data.findIndex(probability => probability > .95)
  if (turns < 1 || turns > 3) return page
  const { width, height } = page
  const ctx = turns % 2 ? surface(height, width) : surface(width, height)
  ctx.translate(ctx.canvas.width / 2, ctx.canvas.height / 2)
  ctx.rotate(turns * Math.PI / 2)
  ctx.drawImage(page, -width / 2, -height / 2)
  return ctx.canvas
}

// Positive logits form 4-connected text bands at half resolution. Average
// the predicted pixel distances to both ink edges across each component.
function lines({ data, dims }, scale, page) {
  const [, , height, width] = dims
  const area = height * width
  const queue = new Int32Array(area)
  const boxes = []
  let end
  function visit(i) {
    if (data[i] > 0) {
      data[i] = 0
      queue[end++] = i
    }
  }
  for (let seed = 0; seed < area; seed++) {
    if (!(data[seed] > 0)) continue
    let left = width, right = 0, top = 0, bottom = 0
    let sx = 0, sy = 0, sxx = 0, sxy = 0
    end = 0
    visit(seed)
    for (let k = 0; k < end; k++) {
      const i = queue[k], x = i % width, y = Math.floor(i / width) * 2 + 1
      left = Math.min(left, x)
      right = Math.max(right, x + 1)
      top += y - data[area + i]
      bottom += y + data[2 * area + i]
      sx += x
      sy += y
      sxx += x * x
      sxy += x * y
      if (x) visit(i - 1)
      if (x + 1 < width) visit(i + 1)
      if (i >= width) visit(i - width)
      if (i + width < area) visit(i + width)
    }
    if (end < 2) continue
    const y0 = Math.max(0, top / end / scale), y1 = Math.min(page.height, bottom / end / scale)
    const h = Math.max(1, y1 - y0)
    const x0 = Math.max(0, left * 2 / scale - .15 * h), x1 = Math.min(page.width, right * 2 / scale + .15 * h)
    if (x1 <= x0 || y1 <= y0) continue
    if (boxes.length >= 512) throw Error('Too many lines for a single-page book scan.')
    const pad = (metadata.rec_window * 1.4 - 1) / 2
    const x = Math.floor(x0 - .3 * h), y = Math.floor(y0 - pad * h)
    const w = Math.ceil(x1 + .3 * h) - x, cropHeight = Math.ceil(y1 + pad * h) - y
    const pixels = Math.round(w * metadata.rec_height * metadata.rec_window / cropHeight)
    // x is in half-resolution cells, y in input pixels.
    const slope = (end * sxy - sx * sy) / (2 * (end * sxx - sx * sx))
    boxes.push({ x, y, w, h, slope, cropHeight, center: (y0 + y1) / 2, pixels: Math.max(8, Math.min(4096, pixels)) })
  }
  return boxes
}

// Greedy CTC: discard adjacent repeats, but preserve repeats across blanks.
function decode({ ids, lengths, logits }, row, retry) {
  const classes = logits.dims[2]
  let previous = 0, text = '', confidence = 0, count = 0
  for (let t = 0; t < Number(lengths.data[row]); t++) {
    const step = row * ids.dims[1] + t, id = Number(ids.data[step])
    if (id && id !== previous) {
      text += alphabet[id - 1]
      const start = step * classes, peak = logits.data[start + id]
      let sum = 0
      for (let i = start; i < start + classes; i++) sum += Math.exp(logits.data[i] - peak)
      confidence += 1 / sum
      count++
    }
    previous = id
  }
  // Contrast stretching can turn a speck into a confident single glyph.
  // Require stronger evidence for text that failed the original pass.
  if (retry && !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(text)) return ''
  return count && confidence / count >= (retry ? .8 : .5) ? text.trim() : ''
}

async function locate(page, detector = detect) {
  const { x, scale } = thumbnail(page, metadata.det_long_side, false, detector !== detect)
  const { out } = await detector.run({ x })
  return lines(out, scale, page)
}

// A tilted line can drift out of the recognizer's central band. Only
// resample when several long lines agree on a small page-wide skew.
function straighten(page, boxes) {
  const slopes = boxes.filter(b => b.w > page.width / 3 && Number.isFinite(b.slope))
    .map(b => b.slope).sort((a, b) => a - b)
  if (slopes.length < 4) return page
  const angle = -Math.atan(slopes[Math.floor(slopes.length / 2)])
  if (Math.abs(angle) < .007 || Math.abs(angle) > .15) return page
  const { width, height } = page
  const extra = Math.abs(Math.sin(angle))
  const ctx = surface(Math.ceil(width + extra * height), Math.ceil(height + extra * width))
  ctx.translate(ctx.canvas.width / 2, ctx.canvas.height / 2)
  ctx.rotate(angle)
  ctx.drawImage(page, -width / 2, -height / 2)
  return ctx.canvas
}

function prose(boxes, page, result) {
  const paragraphs = []
  let prev
  for (const line of boxes.sort((a, b) => a.center - b.center || a.x - b.x)) {
    if (!line.text) continue
    if (result?.lines) result.lines.push({ text: line.text, left: line.x / page.width,
      right: (line.x + line.w) / page.width, y: line.center / page.height, height: line.h / page.height })
    const gap = prev && (line.center - prev.center) / prev.h
    if (!prev || gap > 2.1 || gap < .6 || line.x > prev.x + prev.h || prev.w < .7 * line.w) {
      paragraphs.push(line.text)
    } else if (/\p{L}-$/u.test(prev.text) && /^\p{Ll}/u.test(line.text)) {
      paragraphs[paragraphs.length - 1] = paragraphs.at(-1).slice(0, -1) + line.text
    } else {
      paragraphs[paragraphs.length - 1] += ' ' + line.text
    }
    prev = line
  }
  return paragraphs.join('\n')
}

// Estimate paper and ink from the central line only, excluding neighbors
// and right padding. Limit amplification so flat paper stays flat.
function enhance(data, stride, height, sizes, band = metadata.rec_height) {
  for (let row = 0; row < sizes.length; row++) {
    const start = row * height * stride, width = Number(sizes[row])
    let low = 1, high = 0, sum = 0
    const first = (height - band) / 2
    for (let y = first; y < first + band; y++) {
      for (let x = 0; x < width; x++) {
        const value = data[start + y * stride + x]
        low = Math.min(low, value)
        high = Math.max(high, value)
        sum += value
      }
    }
    const inverted = sum / (width * band) > (low + high) / 2
    const gain = 1 / Math.max(.08, high - low)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = start + y * stride + x
        const ink = inverted ? high - data[i] : data[i] - low
        data[i] = Math.max(0, Math.min(1, ink * gain))
      }
    }
  }
}

async function readLines(page, boxes, reader, boost) {
  // Group similar widths, capping the largest activation retained by ORT.
  const height = metadata.rec_height * metadata.rec_window
  for (let i = 0; i < boxes.length;) {
    let end = i + 1
    while (end < boxes.length && end - i < 8 && (end - i + 1) * boxes[end].pixels <= 4096 &&
      boxes[end].pixels <= Math.max(64, boxes[i].pixels) * 1.3) end++
    const width = Math.max(32, Math.ceil(boxes[end - 1].pixels / 8) * 8)
    const ctx = surface(width, (end - i) * height)
    const sizes = new BigInt64Array(end - i)
    for (let j = i; j < end; j++) {
      const line = boxes[j]
      sizes[j - i] = BigInt(line.pixels)
      ctx.drawImage(page, line.x, line.y, line.w, line.cropHeight, 0, (j - i) * height, line.pixels, height)
    }
    const x = ink(ctx, end - i)
    if (boost) enhance(x.data, width, height, sizes)
    const result = await reader.run({ x, widths: new ort.Tensor('int64', sizes, [sizes.length]) })
    for (let j = i; j < end; j++) boxes[j].text = decode(result, j - i, boost)
    i = end
  }
}

async function detectLines(original, detector) {
  let boxes = await locate(original, detector)
  const page = straighten(original, boxes)
  if (page !== original) boxes = await locate(page, detector)
  boxes.sort((a, b) => a.pixels - b.pixels)
  return { page, boxes }
}

async function readWithRetry(page, boxes, reader) {
  const full = reader !== read
  await readLines(page, boxes, reader, full)
  // Only rejected lines get a second pass. Stretching horizontally gives
  // condensed glyphs more CTC steps without rerunning page detection.
  const weak = boxes.filter(line => !line.text)
  const stretch = full ? 4 : 2.5
  const stretched = weak.map(line => ({ ...line, pixels: Math.min(4096, Math.round(line.pixels * stretch)) }))
  await readLines(page, stretched, reader, true)
  weak.forEach((line, i) => { line.text = stretched[i].text })
  return weak.filter(line => !line.text)
}

async function recognize(original, fallbackBitmap, result) {
  const { page, boxes } = await detectLines(original, detect)
  const weak = await readWithRetry(page, boxes, read)
  if (!fallbackBitmap || (boxes.length && !weak.length)) return prose(boxes, page, result)

  const model = await loadFull()
  result.fallback = true
  // A completely unreadable page may have the wrong orientation or no Tiny
  // detections at all. Start from the unrotated bitmap, not the Tiny crops.
  if (weak.length === boxes.length) {
    const fresh = await detectLines(await upright(fallbackBitmap, model.orient), model.detect)
    const missed = await readWithRetry(fresh.page, fresh.boxes, model.read)
    result.recovered = fresh.boxes.length - missed.length
    if (result.recovered) return prose(fresh.boxes, fresh.page, result)
  }
  // Keep accepted Tiny lines (including successful retries) in place.
  const missed = await readWithRetry(page, weak, model.read)
  result.recovered = weak.length - missed.length
  return prose(boxes, page, result)
}

self.onmessage = async ({ data }) => {
  if (supplyFull) {
    supplyFull(data.fullFiles)
    supplyFull = undefined
    return
  }
  const { bitmap, files, full } = data
  try {
    if (files) await initialize(files)
    const result = { fallback: false, recovered: 0 }
    if (data.layout) result.lines = []
    const text = await recognize(await upright(bitmap), full === true && bitmap, result)
    self.postMessage({ text, ...result })
  } catch (error) {
    self.postMessage({ error: error.message || 'Indra Tiny could not read this page.' })
  } finally { bitmap.close() }
}
