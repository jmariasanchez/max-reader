const MiB = 1024 * 1024

function clean(text) {
  return text.toWellFormed().normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

function label(text) {
  if (typeof text !== 'string') return ''
  return clean(text).replace(/\s+/g, ' ').trim().match(/^.{0,512}/u)[0]
}

export async function openDocument(file, manifest) {
  if (!/\.(epub|pdf)$/i.test(file.name)) throw Error('Choose a PDF or EPUB file.')
  if (file.size > 512 * MiB) throw Error('Choose a book smaller than 512 MiB.')
  const data = new Uint8Array(await file.arrayBuffer())
  const title = label(file.name.replace(/\.[^.]+$/, '')) || 'Untitled'
  return /\.pdf$/i.test(file.name) ? openPdf(data, title) : openEpub(data, title, manifest)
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

async function openPdf(data, fallback) {
  const { getDocument, GlobalWorkerOptions } = await import('/vendor/pdf/pdf.mjs')
  const base = '/vendor/pdf/'
  GlobalWorkerOptions.workerSrc = base + 'pdf.worker.mjs'
  const task = getDocument({
    data, cMapUrl: base + 'cmaps/', standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
  })
  try {
    const pdf = await task.promise
    const metadata = await pdf.getMetadata().catch(() => null)
    const title = label(metadata?.info.Title) || label(metadata?.metadata?.get('dc:title')) || fallback
    const sections = []
    for (let n = 1; n <= pdf.numPages; n++) {
      // Keep page numbers and outline targets intact if one page cannot be read.
      let page, text = '', fields = ''
      try {
        page = await pdf.getPage(n)
        const { items } = await page.getTextContent()
        text = items.map(item => item.str + (item.hasEOL ? '\n' : '')).join('')
        if (metadata?.info.IsAcroFormPresent) fields = await pdfFieldText(page, items, text)
      } catch (error) {
        if (error.name !== 'UnknownErrorException' && error.name !== 'FormatError') throw error
      } finally { page?.cleanup() }
      const section = { label: `Page ${n}`, text: clean(text).trim() }
      if (fields) {
        section.originalText = section.text
        section.text = [section.text, fields].filter(Boolean).join('\n')
      }
      sections.push(section)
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
    return { title, sections, outline, render, close: () => task.destroy() }
  } catch (error) {
    await task.destroy()
    if (error.name === 'PasswordException') throw Error('Please unlock this PDF before opening it.')
    throw error
  }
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

async function openEpub(data, fallback, manifest) {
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
  const sections = spine.filter(name => files[name]).map((name, i) => chapter(files[name], labels.get(name), i + 1))
  if (!sections.length) throw Error('No readable HTML chapters in this EPUB.')
  const outline = sections.map(({ label }, index) => ({ label, index }))
  return { title, sections, outline }
}
