const MiB = 1024 * 1024

function clean(text) {
  return text.toWellFormed().normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

function label(text) {
  if (typeof text !== 'string') return ''
  return clean(text).replace(/\s+/g, ' ').trim().match(/^.{0,512}/u)[0]
}

export async function openDocument(file, manifest, { identify, signal, progress } = {}) {
  const ext = file.name.match(/\.(epub|pdf)$/i)?.[1].toLowerCase()
  const kind = ext || ({ 'application/pdf': 'pdf', 'application/epub+zip': 'epub' })[file.type]
  if (!kind) throw Error('Choose a PDF or EPUB file.')
  if (file.size > 512 * MiB) throw Error('Choose a book smaller than 512 MiB.')
  signal?.throwIfAborted()
  // A cloud file provider can keep arrayBuffer pending after the reader
  // cancels. Release the UI immediately and ignore a late result.
  let cancel
  const canceled = new Promise((_, reject) => {
    cancel = () => reject(signal.reason)
    signal?.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([read(), canceled])
  } finally { signal?.removeEventListener('abort', cancel) }

  async function read() {
    const data = new Uint8Array(await file.arrayBuffer())
    signal?.throwIfAborted()
    return parseDocument(data, kind, file.name, manifest, identify, signal, progress)
  }
}

async function parseDocument(data, kind, name, manifest, identify, signal, progress) {
  // PDF.js transfers this buffer to its worker. Hash it first so phone file
  // providers only have to supply the book once.
  await identify?.(data)
  signal?.throwIfAborted()
  const title = label(name.replace(/\.[^.]+$/, '')) || 'Untitled'
  let last = 0
  const advance = async (n, total) => {
    signal?.throwIfAborted()
    if (!progress || (n !== 1 && n !== total && performance.now() - last < 100)) return
    progress(`${kind === 'pdf' ? 'Page' : 'Chapter'} ${n} of ${total}`, n / total)
    await new Promise(resolve => setTimeout(resolve, 0))
    signal?.throwIfAborted()
    last = performance.now()
  }
  return kind === 'pdf' ? openPdf(data, title, advance, signal) : openEpub(data, title, manifest, advance)
}

async function pdfOutline(pdf) {
  const entries = []
  let budget = 4096
  async function visit(nodes, depth) {
    if (depth > 32) return
    for (const node of nodes) {
      if (--budget < 0) return
      const title = label(node.title)
      if (title && node.dest) {
        try {
          const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
          const page = dest?.[0]
          const index = Number.isInteger(page) ? page : await pdf.getPageIndex(page)
          if (index >= 0 && index < pdf.numPages) entries.push({ label: title, index })
        } catch { /* Ignore broken destinations, but keep their children. */ }
      }
      if (node.items?.length) await visit(node.items, depth + 1)
    }
  }
  await visit(await pdf.getOutline().catch(() => null) || [], 1)
  return entries
}

async function pdfFieldText(page, items, text) {
  const annotations = await page.getAnnotations({ intent: 'display' }).catch(() => [])
  if (!annotations.length) return ''
  const [left, bottom, right, top] = page.view
  const seen = new Set(text.split('\n').map(line => clean(line).trim()))
  for (const item of items) seen.add(clean(item.str).trim())
  const lines = []
  for (const field of annotations) {
    if (field.subtype !== 'Widget' || field.hidden || field.password || (field.annotationFlags & 1)) continue
    if (field.fieldType !== 'Tx' && field.fieldType !== 'Ch') continue
    const [x, y, x2, y2] = field.rect
    if (Math.max(x, left) >= Math.min(x2, right) || Math.max(y, bottom) >= Math.min(y2, top)) continue

    // Choice fields store export codes rather than the labels shown to readers.
    const options = new Map(field.options?.map(option => [option.exportValue, option.displayValue]))
    const values = Array.isArray(field.fieldValue) ? field.fieldValue : [field.fieldValue]
    for (const value of values) {
      const display = options.get(value) ?? value
      if (typeof display !== 'string') continue
      const line = clean(display.replace(/\r\n?/g, '\n')).trim()
      if (!line || seen.has(line)) continue
      seen.add(line)
      lines.push(line)
    }
  }
  return lines.join('\n')
}

// Coordinates are fractions of the displayed page, y down to the line center.
function pdfLines(page, items) {
  const viewport = page.getViewport({ scale: 1 })
  const { width, height } = viewport
  const lines = []
  let last, space = false
  for (const item of items) {
    const text = clean(item.str)
    if (!text.trim()) {
      space ||= !!text
      continue
    }
    const [a, b, , , x, y] = item.transform
    const [start, baseline] = viewport.convertToViewportPoint(x, y)
    const [dx, dy] = viewport.convertToViewportPoint(x + a, y + b)
    // Keep the original stream for vertical or otherwise unusable text layers.
    if (!(dx > start && Math.abs(dy - baseline) < .1 * (dx - start) && item.height > 0)) return []
    const h = item.height * viewport.userUnit
    const left = start / width, right = (start + item.width * viewport.userUnit) / width
    const gap = last && (left - last.right) * width
    // Ignore the width of synthetic spaces: PDF.js may put one across a gutter.
    if (last && Math.abs(last.baseline - baseline) < h * .35 && gap >= -h * .5 && gap < Math.max(width * .02, h)) {
      last.text += (space || gap > h * .15 ? ' ' : '') + text
      last.right = Math.max(last.right, right)
    } else {
      last = { text, left, right, baseline, y: (baseline - .35 * h) / height, height: h / height }
      lines.push(last)
    }
    space = false
  }
  return lines
}

function side(line, gutter) {
  if (line.y < .06 || line.y > .94) return 0
  return line.right <= gutter - .01 ? -1 : line.left >= gutter + .01 ? 1 : 0
}

// A spanning title, abstract or caption separates independently ordered bands.
// Score only bands with at least two overlapping rows on each side.
function columnBands(sorted, gutter, output) {
  let score = 0, start = 0
  for (let i = 0; i <= sorted.length; i++) {
    if (i < sorted.length && side(sorted[i], gutter)) continue
    const left = [], right = []
    for (let j = start; j < i; j++) {
      const line = sorted[j], stack = line.left > gutter ? right : left
      if (!stack.length || line.y - stack.at(-1).y > line.height * .5) stack.push(line)
    }
    const band = output && sorted.slice(start, i)
    if (left.length >= 2 && right.length >= 2 &&
      Math.max(left[0].y, right[0].y) < Math.min(left.at(-1).y, right.at(-1).y)) {
      score += Math.min(left.length, right.length)
      band?.sort((a, b) => side(a, gutter) - side(b, gutter))
    }
    if (output) {
      for (const line of band) output.push(line)
      if (i < sorted.length) output.push(sorted[i])
    }
    start = i + 1
  }
  return score
}

function marginKey(line) {
  if ((line.y > .1 && line.y < .9) || line.text.length > 512) return
  const text = line.text.trim().replace(/\s+/g, ' ').toLowerCase()
  if (/^[-–—]? *(?:\d{1,6}|page \d{1,6}(?: of \d{1,6})?) *[-–—]?$/.test(text)) return 'folio'
  // Allow changing folios, but keep short headings like 'Chapter 2' distinct.
  const title = text.replace(/^[\d |–—-]+|[\d |–—-]+$/g, '')
  const key = title.includes(' ') || text.includes('|') ? title : text
  if (key) return (line.y < .5 ? 't:' : 'b:') + key
}

function repeated(key, index, margins, scanMargins) {
  for (let i = index - 2; i <= index + 2; i++) {
    if (i !== index && (margins[i]?.has(key) || scanMargins?.[i]?.has(key))) return true
  }
  return false
}

// A later scan can establish that a previously retained edge line repeats.
// Check only lines known to have been in the corresponding physical margin.
function suppressScanEdges(scans, scanMargins, changed) {
  const affected = new Set()
  for (const page of Object.keys(changed)) {
    for (let i = +page - 2; i <= +page + 2; i++) affected.add(i)
  }
  for (const i of affected) {
    if (!scans[i] || !scanMargins[i]?.size) continue
    const lines = scans[i].split('\n')
    const keys = new Set(scanMargins[i])
    const drop = (text, y) => {
      if (!text) return false
      const key = marginKey({ text, y })
      return keys.has('pending:' + key) && repeated(key, i, scanMargins) && keys.delete('pending:' + key)
    }
    if (i) while (drop(lines[0], 0)) lines.shift()
    while (drop(lines.at(-1), 1)) lines.pop()
    scanMargins[i] = keys
    scans[i] = lines.join('\n')
  }
}

function pdfNarration(raw, lines, index, margins, scanMargins) {
  const kept = lines.filter(line => {
    const key = marginKey(line)
    if (key === 'folio') return false
    if (!key || (!index && line.y < .5)) return true
    return !repeated(key, index, margins, scanMargins)
  })
  let ordered = kept
  if (kept.length >= 4) {
    const sorted = kept.slice().sort((a, b) => a.y - b.y || a.left - b.left)
    let best = 0, split
    for (const step of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
      const gutter = .5 + step * .025
      const score = columnBands(sorted, gutter)
      if (score > best) { best = score; split = gutter }
    }
    if (best) {
      ordered = []
      columnBands(sorted, split, ordered)
    }
  }
  if (ordered === kept && kept.length === lines.length) return raw
  return ordered.map(line => line.text.trim()).join('\n')
}

async function openPdf(data, fallback, advance, signal) {
  const { getDocument, GlobalWorkerOptions } = await import('/vendor/pdf/pdf.mjs')
  signal?.throwIfAborted()
  const base = '/vendor/pdf/'
  GlobalWorkerOptions.workerSrc = base + 'pdf.worker.mjs'
  const task = getDocument({
    data, cMapUrl: base + 'cmaps/', standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
  })
  const cancel = () => task.destroy().catch(() => {})
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const pdf = await task.promise
    const metadata = await pdf.getMetadata().catch(() => null)
    const title = label(metadata?.info.Title) || label(metadata?.metadata?.get('dc:title')) || fallback
    const sections = [], margins = [], pending = []
    function finishPage() {
      const { text, fields, lines } = pending.shift()
      const index = sections.length
      const body = pdfNarration(text, lines, index, margins)
      const section = { label: `Page ${index + 1}`, text: [body, fields].filter(Boolean).join('\n') }
      if (fields) section.originalText = text
      if (body !== text) section.previousText = [text, fields].filter(Boolean).join('\n')
      sections.push(section)
    }
    for (let n = 1; n <= pdf.numPages; n++) {
      await advance(n, pdf.numPages)
      // Keep page numbers and outline targets intact if one page cannot be read.
      let page, text = '', fields = '', lines = []
      try {
        page = await pdf.getPage(n)
        const { items } = await page.getTextContent()
        text = items.map(item => item.str + (item.hasEOL ? '\n' : '')).join('')
        if (metadata?.info.IsAcroFormPresent) fields = await pdfFieldText(page, items, text)
        lines = pdfLines(page, items)
      } catch (error) {
        if (error.name !== 'UnknownErrorException' && error.name !== 'FormatError') throw error
      } finally { page?.cleanup() }
      // Two pages of lookahead cover alternating odd/even headers without
      // retaining a whole book's worth of line boxes.
      margins.push(new Set(lines.map(marginKey).filter(Boolean)))
      pending.push({ text: clean(text).trim(), fields, lines })
      if (pending.length > 2) finishPage()
    }
    while (pending.length) finishPage()
    function scanText(index, text, lines, scanMargins) {
      if (!lines?.length) return text
      const body = pdfNarration(text, lines, index, margins, scanMargins)
      if (body) {
        const keys = new Set(lines.map(marginKey).filter(Boolean))
        scanMargins[index] = new Set(keys)
        for (const key of keys) {
          if (key !== 'folio' && !repeated(key, index, margins, scanMargins)) scanMargins[index].add('pending:' + key)
        }
      }
      return body
    }
    const outline = await pdfOutline(pdf)
    async function render(index, canvas) {
      const page = await pdf.getPage(index + 1)
      const { width, height } = page.getViewport({ scale: 1 })
      const scale = Math.min(2, 3072 / Math.max(width, height))
      const viewport = page.getViewport({ scale })
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      try {
        await page.render({ canvas, viewport }).promise
      } finally {
        page.cleanup()
      }
    }
    return { title, sections, outline, render, scanText, suppressScanEdges,
      bytes: async () => (await pdf.getData()).buffer, close: () => task.destroy() }
  } catch (error) {
    if (!signal?.aborted) await task.destroy()
    if (error.name === 'PasswordException') throw Error('Please unlock this PDF before opening it.')
    throw error
  } finally { signal?.removeEventListener('abort', cancel) }
}

// EPUB references are ZIP keys only. Decode before checking for directory escapes.
function resolve(base, href) {
  if (!href) return
  let path
  try { path = decodeURIComponent(href.split(/[?#]/, 1)[0]) } catch { return }
  if (!path || path.startsWith('/') || /[:\\\0]/.test(path)) return
  const parts = base.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

function markup(bytes) {
  const source = utf8.decode(bytes)
  let tags = 0
  for (let i = source.indexOf('<'); i >= 0; i = source.indexOf('<', i + 1)) {
    if (++tags > 500_000) throw Error('EPUB markup too complex.')
  }
  return source
}

function xml(bytes) {
  if (!bytes) throw Error('Missing EPUB metadata.')
  const source = markup(bytes)
  if (/<!ENTITY/i.test(source)) throw Error('Unsupported EPUB entity declaration.')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error('Invalid EPUB metadata.')
  return doc
}

function chapterLabels(paths, files) {
  const labels = new Map()
  for (const path of paths) {
    let doc
    try { doc = xml(files[path]) } catch { continue } // Navigation is optional.
    const toc = [...doc.querySelectorAll('nav')].find(nav =>
      nav.getAttribute('epub:type')?.split(/\s+/).includes('toc')) ?? doc
    for (const node of toc.querySelectorAll('a, navPoint')) {
      const ncx = node.localName === 'navPoint'
      const href = ncx ? node.querySelector(':scope > content')?.getAttribute('src') : node.getAttribute('href')
      const text = label(ncx ? node.querySelector(':scope > navLabel')?.textContent : node.textContent)
      const key = resolve(path, href)
      if (key && text && !labels.has(key)) labels.set(key, text)
    }
  }
  return labels
}

function chapter(bytes, name, number) {
  // Template contents are inert, including images, scripts and frames. Only text leaves here.
  const template = document.createElement('template')
  template.innerHTML = markup(bytes).replace(/[\r\n]/g, ' ')
  const root = template.content
  const title = label(root.querySelector('title')?.textContent)
  for (const el of root.querySelectorAll('head,title,script,style,noscript,template,nav,iframe,object,svg,canvas,form,audio,video,[hidden],[aria-hidden="true"]')) {
    el.remove()
  }
  for (const el of root.querySelectorAll('[style]')) {
    if (el.style.display === 'none' || el.style.visibility === 'hidden') el.remove()
  }
  const heading = label(root.querySelector('h1, h2, h3')?.textContent)
  for (const el of root.querySelectorAll('br,hr,p,div,section,article,aside,blockquote,pre,li,dt,dd,h1,h2,h3,h4,h5,h6,tr,td,th,figure,figcaption')) {
    el.before('\n')
    el.after('\n')
  }
  const text = clean(root.textContent).split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
  return { label: name || heading || title || `Chapter ${number}`, text }
}

async function openEpub(data, fallback, manifest, advance) {
  const { unzipSync } = await import('/vendor/fflate.js')
  // Filter before inflation. Media and other unrelated entries never need decoding.
  let remaining = 128 * MiB
  function read(paths, limit) {
    const wanted = new Map()
    for (const path of paths) wanted.set(path, (wanted.get(path) || 0) + 1)
    return unzipSync(data, { filter({ name, size, originalSize }) {
      if (!wanted.has(name)) return false
      const bytes = Math.max(size, originalSize)
      remaining -= bytes * wanted.get(name)
      if (bytes > limit || remaining < 0) throw Error('EPUB content too large.')
      return true
    } })
  }
  // Avoid retaining a second copy of media-heavy ZIPs in linear memory.
  function browserManifest() {
    const key = 'META-INF/container.xml'
    const container = xml(read([key], MiB)[key])
    const path = container.querySelector('rootfile')?.getAttribute('full-path')
    return { path, content: read([path], 16 * MiB)[path] }
  }
  const { path, content } = manifest && data.length <= 32 * MiB ? manifest(data) : browserManifest()
  const book = xml(content)
  const title = label(book.querySelector('metadata > title')?.textContent) || fallback
  const items = new Map()
  const nav = []
  const ncx = []
  const toc = book.querySelector('spine')?.getAttribute('toc')
  for (const item of book.querySelectorAll('manifest > item')) {
    const id = item.getAttribute('id')
    const name = resolve(path, item.getAttribute('href'))
    if (!id || !name) continue
    const type = item.getAttribute('media-type')
    if (item.getAttribute('properties')?.split(/\s+/).includes('nav')) nav.push(name)
    else if (id === toc || type === 'application/x-dtbncx+xml') ncx.push(name)
    else if (!type || type === 'application/xhtml+xml' || type === 'text/html') {
      if (items.has(id)) throw Error('Duplicate EPUB manifest item.')
      items.set(id, name)
    }
  }
  const spine = [...book.querySelectorAll('spine > itemref:not([linear="no"])')]
    .map(ref => items.get(ref.getAttribute('idref'))).filter(Boolean)
  const files = read([...nav, ...ncx, ...spine], 32 * MiB)
  const labels = chapterLabels([...nav, ...ncx], files)
  const sections = []
  for (const [i, name] of spine.entries()) {
    await advance(i + 1, spine.length)
    if (files[name]) sections.push(chapter(files[name], labels.get(name), sections.length + 1))
  }
  if (!sections.length) throw Error('No readable HTML chapters in this EPUB.')
  const outline = sections.map(({ label }, index) => ({ label, index }))
  return { title, sections, outline }
}
