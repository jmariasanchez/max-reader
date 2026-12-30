import { loadCore } from './core.js'
import { get, put, all, digest, rememberBook, clearVoices, draft, timeline, StorageBusyError } from './store.js'
import { Narrator } from './speech.js'
import { Output, exportWave, narration, playbackSession } from './output.js'
import { DeviceSpeaker, localVoice } from './device-voice.js'
import { within } from './voice-stream.js'
import { ReplayBuffer } from './replay.js'
import { PassageStore } from './passages.js'
import { bookPassages, discardDraft, removeAudio, savedAudio, saveAudio } from './audiobook.js'
import { setupOffline, setOffline, onUpdateReady } from './offline.js'
import sample from './sample.js'

const $ = id => document.getElementById(id)
const on = (id, fn, event = 'click') => $(id).addEventListener(event, e => run(() => fn(e)))
// Start protected browser actions (file picker and audio) on the original tap.
async function run(fn) {
  try { return await fn() }
  catch (error) { message(error.message, true) }
}
const drawer = $('drawer')
let messageTimer
function message(text = '', error = false, duration = 0) {
  clearTimeout(messageTimer)
  $('retry').hidden = $('retryOpen').hidden = $('localRetry').hidden = $('loadProgress').hidden = true
  for (const el of [$('notice'), $('panelMessage')]) {
    el.hidden = !text
    el.textContent = text
    el.classList.toggle('error', error)
  }
  if (duration) messageTimer = setTimeout(() => message(), duration)
}
function progress(text, percent) {
  message(text)
  if (percent == null) return
  $('loadProgress').hidden = false
  $('loadProgress').value = percent
}
function icon(button, name, label) {
  button.querySelector('use').setAttribute('href', '#i-' + name)
  button.querySelector('svg').setAttribute('class', `icon ${name}`)
  button.title = label
  button.setAttribute('aria-label', label)
}
function panel(id, title) {
  for (const section of drawer.querySelectorAll('section')) section.hidden = section.id !== id + 'Panel'
  if (id === 'export') $('exportProgress').after($('panelMessage'))
  else drawer.append($('panelMessage'))
  $('panelTitle').textContent = title
  if (!drawer.open) drawer.showModal()
  drawer.querySelector('.panels').scrollTop = 0
  if (id === 'search') $('query').focus()
  else $('close').focus({ preventScroll: true })
}
function row(target, title, hint, action, current = false) {
  const button = document.createElement('button')
  button.className = 'row'
  button.textContent = title
  if (hint) {
    const small = document.createElement('small')
    small.textContent = hint
    button.append(small)
  }
  button.setAttribute('aria-current', String(current))
  button.onclick = () => run(action)
  target.append(button)
}
function choices(id, list, value) {
  $(id).replaceChildren(...list.map(([v, label]) => new Option(label, v)))
  $(id).value = value
  if (!$(id).value) $(id).selectedIndex = 0
}
const core = await loadCore()
const narrator = new Narrator(core), output = new Output(), replay = new ReplayBuffer()
const device = new DeviceSpeaker()
const recent = new PassageStore()
const { models, voices } = core.registry
const assetSizes = new Map([...Object.values(voices), ...models.flatMap(model =>
  [model.config, model.tokenizer, ...Object.values(model.weights)])]
  .map(file => [file.sha256 || file.gitBlob, file.size]))
// A queued read can stall even after the database connection has opened.
function libraryRead(operation, signal = new AbortController().signal) {
  return within(operation, signal, 6000, 'The library did not respond. Try reopening the reader.')
}
const startup = await libraryRead(Promise.all([get('settings', 'prefs'), get('settings', 'last')])).catch(() => null)
const [prefs, lastBook] = startup || []
const settings = { size: 21, font: 'serif', theme: 'light', rate: 1, ...prefs }
let book, meta, entries, starts, index, view, pageImage, skippedPage, seekPreview
let state = 0, job, mode, offline = false, cachedShell = false, loading, temporary = false
let scanning = false, savingScans = false
const stopped = 0, buffering = 1, playing = 2, paused = 3, exporting = 4
const event = { play: 0, audio: 1, pause: 2, stop: 3, seek: 4, end: 5, export: 6, resume: 7 }
const here = () => entries[meta.position]
const section = () => book.sections[here().section]
const media = navigator.mediaSession
function setTemporary(value) {
  temporary = value
  $('temporary').hidden = !value
}
async function saveOpening(record, { file, readBytes }) {
  const controller = new AbortController()
  const button = $('readNow')
  const slow = setTimeout(() => {
    message('Saving to your library…')
    button.hidden = false
    button.onclick = () => controller.abort()
  }, 400)
  try {
    await within(rememberBook(record, file, readBytes, controller.signal), controller.signal,
      10000, 'Browser storage did not respond.')
  } finally {
    controller.abort()
    clearTimeout(slow)
    if (!button.hidden) message()
    button.hidden = true
    button.onclick = null
  }
}
function save(opening) {
  meta.updated = Date.now()
  meta.location = `${book.render ? 'Page' : 'Chapter'} ${here().section + 1} of ${starts.length}`
  if (temporary) return
  const record = meta
  const write = opening ? saveOpening(record, opening) : put('books', record.id, record)
  return write.catch(() => {
    if (meta !== record) return
    setTemporary(true)
    if (!opening) message('Storage unavailable. Your place is only saved in this tab.', true, 5000)
  })
}
function preferences() {
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && matchMedia('(prefers-color-scheme:dark)').matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.style.setProperty('--size', settings.size + 'px')
  root.style.setProperty('--book', settings.font === 'serif' ? 'Source, Georgia, serif' : 'Inter, system-ui, sans-serif')
  for (const id of ['size','theme','font','rate']) $(id).value = settings[id]
  $('pixels').textContent = settings.size + ' px'
  $('multiple').textContent = $('speed').textContent = settings.rate + '×'
  $('speed').setAttribute('aria-label', `Playback speed, ${settings.rate}×`)
  output.speed(settings.rate)
  if (mode === 'follow') $('audioFile').playbackRate = settings.rate
}
preferences()
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', preferences)
for (const id of ['size','theme','font','rate']) on(id, () => {
  settings[id] = $(id).type === 'range' ? Number($(id).value) : $(id).value
  preferences()
  return put('settings', 'prefs', settings)
}, 'input')
on('normal', () => { $('rate').value = 1; $('rate').dispatchEvent(new Event('input')) })
on('speed', () => panel('speed', 'Playback speed'))
on('close', () => drawer.close())
drawer.addEventListener('click', e => {
  const rect = drawer.getBoundingClientRect()
  if (e.target === drawer && (e.clientX < rect.left || e.clientY < rect.top)) drawer.close()
})

// A single passage coordinate space drives seeking, speech, search and history.
// Yield between batches so a large book doesn't trap the reader on Cancel.
async function layout(doc, scans, signal, legacy) {
  const rows = [], offsets = []
  let last = performance.now()
  for (const [section, source] of doc.sections.entries()) {
    let { text, originalText, previousText } = source
    offsets.push(rows.length)
    if (legacy) text = (!legacy.includesFields ? originalText : null) ?? previousText ?? text
    const paragraphs = (scans[section] || text).split(/\n+/)
    for (const [paragraph, line] of paragraphs.entries()) {
      if (signal && paragraph % 64 === 0 && performance.now() - last >= 40) {
        message(`Preparing text · ${section + 1} of ${doc.sections.length}`)
        await new Promise(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
        last = performance.now()
      }
      if (!line.trim()) continue
      for (const text of core.segment(line.trim())) rows.push({ text, section, paragraph })
    }
    if (rows.length === offsets[section]) rows.push({ text: '', section, paragraph: 0 })
  }
  if (!rows.length) throw Error('No readable sections.')
  return { rows, offsets }
}
function remapPositions(record, rows, offsets, built) {
  const remap = id => {
    const s = rows[id].section
    return Math.min(built.offsets[s] + id - offsets[s], (built.offsets[s + 1] ?? built.rows.length) - 1)
  }
  return { ...record, position: remap(record.position), bookmarks: [...new Set(record.bookmarks.map(remap))],
    history: [...new Set(record.history.map(remap))] }
}
async function openBook(file, id, { remember = true, transient = false } = {}) {
  if (loading || savingScans) return
  stop()
  loading = new AbortController()
  const { signal } = loading
  drawer.close()
  // Lock the previous book during import. At startup the only visible action
  // in main is the reload link, which must work even if storage hangs.
  const controls = book ? document.querySelectorAll('header, main, #player') : []
  for (const el of controls) el.inert = true
  const oldNumber = $('sectionNumber').textContent
  $('sectionNumber').textContent = ''
  const imported = file && !id
  let doc, bytes
  try {
    if (!file && id && id !== 'sample') {
      $('cancelOpen').hidden = false
      message('Opening saved book…')
      file = await libraryRead(get('files', id), signal)
    }
    if (file) {
      $('cancelOpen').hidden = false
      message(`Opening ${file.name}…`)
      const { openDocument } = await within(import('./documents.js'), signal, 30000,
        'The document reader did not load. Check your connection and reload.')
      doc = await openDocument(file, core.manifest, {
        signal,
        identify: async data => {
          bytes = data.buffer
          id ||= await digest(bytes)
        },
        progress: (where, fraction) => progress(`Opening ${file.name} · ${where}`, fraction * 100)
      })
      signal.throwIfAborted()
      message('Preparing text…')
    } else {
      if (id && id !== 'sample') throw Error('Book file unavailable. Open the original file again.')
      doc = sample
      id = 'sample'
    }
    const previous = !transient && await libraryRead(get('books', id), signal).catch(() => { transient = true })
    signal.throwIfAborted()
    let record = previous || { id, title: doc.title, bookmarks: [], history: [], position: 0, scans: {} }
    const built = await layout(doc, record.scans, signal)
    // Old passage numbers and audio cues may predate fields or PDF layout.
    const fields = doc.sections.some(s => s.originalText != null)
    const reordered = doc.sections.some(s => s.previousText != null)
    if ((!record.includesFields && fields) || (!record.pdfLayout && reordered)) {
      if (previous) {
        const old = await layout(doc, record.scans, signal, previous)
        record = remapPositions(record, old.rows, old.offsets, built)
      }
      record.includesFields = fields
      record.pdfLayout = reordered
    }
    signal.throwIfAborted()
    $('cancelOpen').hidden = true
    stop()
    if (book?.close) await book.close()
    book = doc
    meta = record
    setTemporary(transient)
    replay.clear()
    resetBookAudio()
    entries = built.rows
    starts = built.offsets
    index = seekPreview = null
    view = -1
    const saved = core.position(meta.position, entries.length)
    meta.position = readable(saved, 1) ?? readable(saved, -1) ?? saved
    if (remember) await save({ file: imported ? file : null, readBytes: () => bytes.byteLength ? bytes : doc.bytes() })
    // Reveal controls only after the last asynchronous step. The first tap
    // must reach the picker or audio API while the browser still allows it.
    $('startup').hidden = true
    document.querySelector('header').hidden = $('player').hidden = false
    $('title').textContent = book.title
    document.title = `${book.title} · Max Reader`
    $('ferry').toggleAttribute('hidden', book !== sample)
    $('query').value = ''
    $('scans').hidden = $('scanTools').hidden = $('fallback').hidden = !book.render
    $('original').disabled = !book.render
    $('batchScan').hidden = !book.render || starts.length < 2
    show(meta.position, false)
    if (view > entries[saved].section) skipped(entries[saved].section)
  } catch (error) {
    if (doc && doc !== book) await doc.close?.()
    if (signal.aborted) return message('Opening canceled.', false, 1800)
    throw error
  } finally {
    if (!$('sectionNumber').textContent) $('sectionNumber').textContent = oldNumber
    for (const el of controls) el.inert = false
    $('cancelOpen').hidden = true
    loading = null
  }
}
on('cancelOpen', () => loading?.abort())
on('retryOpen', () => location.reload())
async function renderPage() {
  if (!pageImage) {
    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-label', section().label)
    pageImage = { canvas, ready: book.render(view, canvas) }
  }
  const capture = pageImage
  try { await capture.ready } catch (error) {
    if (capture !== pageImage) return
    pageImage = null
    throw error
  }
  if (capture === pageImage) return capture.canvas
}
function renderSection() {
  view = here().section
  pageImage = null
  $('facsimile').replaceChildren()
  $('label').textContent = (book === sample ? `Sample · Chapter ${view + 1} · ` : '') + section().label
  const unit = book.render ? 'Page' : 'Chapter'
  $('unit').textContent = unit
  $('back').title = `Previous ${unit.toLowerCase()} (Shift + Left)`
  $('forward').title = `Next ${unit.toLowerCase()} (Shift + Right)`
  $('back').setAttribute('aria-label', `Previous ${unit.toLowerCase()}`)
  $('forward').setAttribute('aria-label', `Next ${unit.toLowerCase()}`)
  $('back').disabled = adjacent(-1) == null
  $('forward').disabled = adjacent(1) == null
  $('pages').replaceChildren()
  const end = starts[view + 1] ?? entries.length
  let p, last
  for (let i = starts[view]; i < end; i++) {
    const { text, paragraph } = entries[i]
    if (paragraph !== last) {
      p = document.createElement('p')
      $('pages').append(p)
      last = paragraph
    }
    const span = document.createElement('span')
    span.textContent = text
    span.id = 'line' + i
    span.dataset.index = i
    p.append(span)
  }
  skippedPage = null
  $('scan').hidden = !!here().text
  $('scanNote').textContent = `No text to read on this ${unit.toLowerCase()}.`
  $('scanActions').hidden = !book.render
  $('quickScan').textContent = 'Scan page'
  if (!$('batchScan').hidden) {
    const first = Math.min(view + 1, starts.length - 1)
    $('batchFrom').max = starts.length - 1
    $('batchTo').max = starts.length
    $('batchTotal').textContent = `of ${starts.length}`
    $('batchFrom').value = first
    $('batchTo').value = first + 1
  }
  resetConsent()
  $('original').textContent = 'View original'
  window.scrollTo(0, 0)
}
function showPosition(pos) {
  const slider = $('seek')
  slider.max = entries.length - 1
  slider.value = pos
  slider.style.setProperty('--at', `${100 * pos / Math.max(1, entries.length - 1)}%`)
  slider.setAttribute('aria-valuetext', `Passage ${pos + 1} of ${entries.length}`)
  const chapter = `${entries[pos].section + 1} of ${starts.length}`
  if ($('sectionNumber').textContent !== chapter) $('sectionNumber').textContent = chapter
}
function show(request, remember = true) {
  clearSpoken()
  const pos = core.position(request, entries.length)
  if (remember && meta.position !== pos) meta.history = core.record(meta.history, meta.position, true)
  meta.position = pos
  if (view !== here().section) renderSection()
  const old = $('pages').querySelector('.active')
  if (old) {
    old.classList.remove('active')
    old.removeAttribute('aria-current')
    old.parentNode.classList.remove('current')
  }
  const active = $('line' + pos)
  active.classList.add('active')
  active.parentNode.classList.add('current')
  active.setAttribute('aria-current', 'true')
  const rect = active.getBoundingClientRect()
  const top = document.querySelector('header').getBoundingClientRect().bottom + 12
  const bottom = document.querySelector('footer').getBoundingClientRect().top - 16
  if (here().text && (rect.top < top || rect.bottom > bottom)) {
    window.scrollBy(0, rect.top - top - Math.max(0, (bottom - top - rect.height) / 2))
  }
  $('bookmark').setAttribute('aria-pressed', String(meta.bookmarks.includes(pos)))
  if (seekPreview == null) showPosition(pos)
  $('prev').disabled = readable(pos - 1, -1) == null
  $('next').disabled = readable(pos + 1, 1) == null
  $('play').disabled = !here().text && $('next').disabled
  $('wav').disabled = $('chapterWav').disabled = !here().text
  if (media && window.MediaMetadata) media.metadata = new MediaMetadata({ title: book.title, artist: section().label })
}
function seek(pos) {
  if (loading || savingScans) return
  if (mode === 'follow') {
    const i = cueIndex('position', pos)
    if (i >= 0 && timing.cues[i].end >= pos) {
      drawer.close()
      $('audioFile').currentTime = timing.cues[i].start / 24000
      return showCue(i, true)
    }
  }
  const resume = (mode === 'read' || mode === 'device') && core.transition(state, event.seek) === buffering && mode
  stop()
  drawer.close()
  show(pos)
  save()
  if (resume && here().text) return start(resume)
}
// Leave blank rows in the coordinate space for bookmarks, scans and explicit jumps.
function readable(pos, direction) {
  while (entries[pos]) {
    if (entries[pos].text) return pos
    pos += direction
  }
}
function adjacent(direction) {
  const pos = readable(direction > 0 ? starts[view + 1] : starts[view] - 1, direction)
  if (pos != null) return entries[pos].section
  // A scan-only document still needs a way to select a page to scan.
  if (!here().text && starts[view + direction] != null) return view + direction
}
function skipped(page) {
  if (!book.render) return
  skippedPage = page
  $('scan').hidden = false
  const count = Math.abs(view - page)
  $('scanNote').textContent = count === 1 ? 'Skipped one page.' : `Skipped ${count} pages.`
  $('quickScan').textContent = `Scan page ${page + 1}`
}
function turn(direction) {
  const target = adjacent(direction)
  if (target == null || loading || savingScans) return
  const first = view + direction
  const result = seek(starts[target])
  if (target !== first) skipped(first)
  return result
}
function step(forward) {
  if (mode === 'follow') {
    const i = cueIndex('position', meta.position)
    return seek(timing.cues[core.step(i, timing.cues.length, forward)].position)
  }
  const direction = forward ? 1 : -1
  const pos = readable(meta.position + direction, direction)
  if (pos != null) return seek(pos)
}
on('prev', () => step(false))
on('next', () => step(true))
on('back', () => turn(-1))
on('forward', () => turn(1))
on('seek', () => {
  seekPreview = $('seek').valueAsNumber
  showPosition(seekPreview)
}, 'input')
// A drag can cross hundreds of passages. Restart speech once, on release.
on('seek', () => {
  const pos = $('seek').valueAsNumber
  const direction = pos >= meta.position ? 1 : -1
  seekPreview = null
  return seek(readable(pos, direction) ?? readable(pos, -direction) ?? pos)
}, 'change')
for (const type of ['pointercancel', 'blur']) on('seek', () => {
  if (seekPreview == null) return
  seekPreview = null
  showPosition(meta.position)
}, type)
on('pages', e => {
  if (e.target.dataset.index && getSelection().isCollapsed) return seek(Number(e.target.dataset.index))
})
on('bookmark', () => {
  if (savingScans) return
  meta.bookmarks = core.record(meta.bookmarks, meta.position)
  show(meta.position, false)
  save()
  message(meta.bookmarks.includes(meta.position) ? 'Passage bookmarked' : 'Bookmark removed', false, 1500)
})
function contents(tab) {
  const list = $('chapters')
  list.replaceChildren()
  $('jump').hidden = tab !== 'toc' || starts.length < 2
  $('jump').querySelector('label').textContent = book.render ? 'Go to page' : 'Go to chapter'
  $('destination').max = starts.length
  $('destination').value = view + 1
  for (const id of ['toc', 'saved', 'recent']) $(id).setAttribute('aria-pressed', String(tab === id))
  if (tab === 'toc') {
    if (book.outline?.length) {
      for (const item of book.outline) row(list, item.label, book.render ? `Page ${item.index + 1}` : '', () => seek(starts[item.index]), item.index === view)
    }
    if (book.render || !book.outline?.length) {
      for (const [i, page] of book.sections.entries()) row(list, page.label, entries[starts[i]].text ? '' : 'No text', () => seek(starts[i]), i === view)
    }
  } else {
    for (const id of tab === 'saved' ? meta.bookmarks : meta.history) passageRow(list, id)
    if (!list.children.length) list.textContent = tab === 'saved' ? 'Tap the bookmark above the text to save a passage.' : 'No previous passages yet.'
  }
}
function passageRow(list, id) {
  const entry = entries[id]
  if (entry) row(list, entry.text.slice(0, 140) || 'Scan', book.sections[entry.section].label, () => seek(id), id === meta.position)
}
on('chapter', () => { contents('toc'); panel('contents', 'In this book') })
$('jump').addEventListener('submit', e => {
  e.preventDefault()
  run(() => seek(starts[$('destination').valueAsNumber - 1]))
})
for (const tab of ['toc','saved','recent']) on(tab, () => contents(tab))
function search() {
  const list = $('results')
  list.replaceChildren()
  const query = $('query').value.trim().normalize('NFC')
  if (!query) return
  // Avoid another book-sized allocation until the reader actually searches.
  index ??= core.index(entries.map(row => row.text))
  const ids = core.search(index, query)
  list.textContent = !ids.length ? 'No matching passages.' : ids.length === 100 ? 'First 100 matches' : ''
  for (const id of ids) passageRow(list, id)
}
on('query', search, 'input')
on('search', () => { search(); panel('search', 'Search') })
on('library', async () => {
  $('books').textContent = 'Opening your library…'
  panel('library', 'Library')
  const books = await libraryRead(all('books')).catch(() => [])
  $('books').replaceChildren()
  if (!books.some(item => item.id === 'sample')) {
    row($('books'), sample.title, 'Sample book', () => openBook(), book === sample)
  }
  for (const item of books.sort((a, b) => b.updated - a.updated)) {
    row($('books'), item.title, item.location, () => openBook(null, item.id), meta.id === item.id)
  }
})
for (const id of ['open', 'addBook']) on(id, () => $('file').click())
window.addEventListener('dragover', e => {
  if (e.dataTransfer.types.includes('Files')) e.preventDefault()
})
window.addEventListener('drop', e => {
  const file = e.dataTransfer.files[0]
  if (!file) return
  e.preventDefault()
  if (!drawer.open) run(() => openBook(file))
})
on('file', () => {
  const file = $('file').files[0]
  $('file').value = ''
  if (file) return openBook(file)
}, 'change')

const names = new Intl.DisplayNames('en', { type: 'language' })
const number = n => n.toLocaleString('en-US')
const selected = () => models[Number($('model').value)]
function selection() {
  return { model: selected(), lang: $('language').value, quant: $('quant').value,
    voice: $('speaker').value, consent: $('consent').checked, local: [...$('weights').files], offline }
}
const textRevision = () => (meta.pdfLayout ? 'pdf2:' : meta.includesFields ? 'fields:' : 'layout1:') + (meta.scanRevision || 'original')
function voiceKey({ model, quant, lang, voice }) {
  return JSON.stringify([meta.id, textRevision(), model.repo, model.revision, model.runtime.version, quant, lang, voice])
}
function chooseModel() {
  const model = selected()
  $('consent').checked = false
  $('weights').disabled = true
  $('weights').value = ''
  $('gated').hidden = !model.gated && model.license === 'apache-2.0'
  $('license').textContent = $('gated').hidden ? 'Apache-2.0 · Public' : 'CC BY-NC 4.0 · Noncommercial only'
  $('repo').textContent = `${model.repo} @ ${model.revision}`
  choices('language', model.languages.map(v => [v, names.of(v)]), $('language').value)
  choices('quant', Object.entries(model.weights).map(([v, f]) => [v, `${v.toUpperCase()} · ${(f.size / 1e6).toFixed(1)} MB`]), $('quant').value)
  chooseLanguage()
}
function chooseLanguage() {
  const model = selected()
  const speakers = model.speakers[$('language').value].voices
  choices('speaker', speakers.map(v => [v, model.conditions ? v : `${v} · ${voices[v].locale.toUpperCase()}`]), $('speaker').value)
}
let refreshId = 0, voiceHint = '', downloadSize = false
function voiceStatus() {
  const voice = mode === 'follow' ? 'Audiobook' : mode === 'device' ? 'Device' : $('speaker').value
  const status = [voiceHint, 'Starting…', 'Playing', 'Paused', 'Exporting'][state]
  $('voiceName').textContent = voice
  $('voiceState').textContent = status
  const download = state === stopped && downloadSize
  $('voiceDownload').hidden = !download
  $('voiceAction').textContent = mode === 'follow' ? 'Exit' : 'Narrator'
  if (download) $('voice').setAttribute('aria-describedby', 'voiceInfo')
  else $('voice').removeAttribute('aria-describedby')
}
function deviceOption() {
  const voice = localVoice($('language').value)
  $('deviceOption').hidden = !voice
  $('device').disabled = !entries || !here().text && $('next').disabled
  if (voice) $('deviceInfo').textContent = `${voice.name} reads from here using your device. Exports still use the selected reader voice.`
}
async function refreshCache(storageError) {
  const id = ++refreshId
  const config = selection()
  if (pendingBook) audioControls()
  voiceStatus()
  const restricted = !$('gated').hidden
  const denied = restricted && !config.consent
  $('save').disabled = $('preview').disabled = denied
  // Reopening a stalled database here would block the user's next retry.
  const { list, missing, saved, available, inMemory, busy } = storageError
    ? { busy: storageError } : await narrator.cacheStatus(config)
  if (id !== refreshId) return
  if (busy) {
    voiceHint = inMemory ? 'In this tab' : 'Storage busy'
    downloadSize = false
    $('save').disabled = $('clearVoices').disabled = true
    $('files').replaceChildren()
    for (const target of ['voiceStorage', 'voiceInfo', 'cacheStatus']) $(target).textContent = busy.message
    return voiceStatus()
  }
  const stored = saved.reduce((sum, key) => sum + (assetSizes.get(key) || 0), 0)
  $('voiceStorage').textContent = saved.length ? `${number(stored)} bytes in saved speech assets${saved.some(k => !assetSizes.has(k)) ? ' plus older files' : ''}.` : 'No voice files saved.'
  $('clearVoices').disabled = !saved.length
  $('files').replaceChildren()
  for (const file of list) {
    const line = document.createElement('div')
    const status = !missing.includes(file) ? 'Saved' : file.gated ? 'Local file required' : 'Public'
    line.textContent = `${file.path.split('/').pop()} · ${number(file.size)} B · ${status}`
    $('files').append(line)
  }
  const bytes = missing.filter(f => !f.gated && f.commercial).reduce((s, f) => s + f.size, 0)
  const local = missing.some(f => f.gated || !f.commercial)
  const size = bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`
  voiceHint = inMemory ? 'In this tab' : local ? 'Set up' : bytes ? offline ? 'Offline' : size : 'Ready'
  downloadSize = voiceHint === size
  voiceStatus()
  $('voiceInfo').textContent = inMemory ? 'Ready in this tab. Free some storage to save the voice for later.' :
    local ? 'Choose local files under Reading settings → Developer mode.' :
    !bytes ? 'Ready to listen offline.' : offline ? 'This voice isn’t saved. Turn off the offline lock or choose a saved voice.' :
      `First play downloads ${size}. Your book stays on this device.`
  if (available === false) {
    $('voiceStorage').textContent = 'Browser storage unavailable. Downloaded voices will only last for this tab.'
    $('save').disabled = true
  }
  $('cacheStatus').textContent = [config.model.repo.split('/')[1], config.quant.toUpperCase(),
    restricted ? 'CC BY-NC 4.0 · Gated' : 'Apache-2.0', local ? 'Local files required' : '',
    bytes ? `${number(bytes)} bytes to download` : !missing.length ? 'Voice files saved' : '',
    offline ? 'Offline lock on' : ''].filter(Boolean).join(' · ')
}
choices('model', models.map((m, i) => [i, `${m.parameters / 1e6}M · ${m.languages.length > 1 ? 'Multilingual' : 'English'}${m.gated ? ' · Gated, noncommercial' : ' · Public'}`]), 0)
chooseModel()
if (settings.voice && selected().weights[settings.quant] && selected().speakers.en.voices.includes(settings.voice)) {
  $('quant').value = settings.quant
  $('speaker').value = settings.voice
}
for (const id of ['model','speaker','language','quant','consent','weights']) on(id, async () => {
  stop()
  replay.clear()
  if (id !== 'speaker') narrator.dispose()
  $('backend').textContent = ''
  if (id === 'model') chooseModel()
  if (id === 'language') chooseLanguage()
  if (id === 'consent') {
    $('weights').disabled = !$('consent').checked
    if ($('weights').disabled) $('weights').value = ''
  }
  if ($('gated').hidden) {
    settings.voice = $('speaker').value
    settings.quant = $('quant').value
    await put('settings', 'prefs', settings).catch(() => message('Voice choice applies to this tab only.', false, 3000))
  }
  await refreshCache()
}, 'change')
function settingsPanel(section) {
  resetConsent()
  $('privacy').before($('scans'))
  $('scanEngine').hidden = true
  for (const details of $('settingsPanel').querySelectorAll('details')) details.open = details.id === section
  $('developer').open = section === 'models'
  panel('settings', 'Reading settings')
  if (section) $(section).scrollIntoView({ block: 'start' })
  return refreshCache()
}
on('voice', () => {
  if (mode === 'follow') return stop()
  deviceOption()
  panel('voice', 'Narrator')
  return refreshCache()
})
window.speechSynthesis?.addEventListener?.('voiceschanged', () => {
  if (drawer.open && !$('voicePanel').hidden) deviceOption()
})
on('manageVoice', () => settingsPanel('storage'))
on('locked', () => settingsPanel('storage'))
on('options', () => settingsPanel())
function selectScanPage() {
  if (skippedPage != null) {
    stop()
    seek(starts[skippedPage])
  }
}
function scanTools() {
  resetConsent()
  $('scanDeveloperPanel').prepend($('scans'))
  $('scans').open = true
  $('scanEngine').hidden = false
  $('fallback').open = false
  panel('scanDeveloper', 'Developer mode: scans')
}
on('quickScan', () => { selectScanPage(); return scan('quick') })
on('scanNow', () => { selectScanPage(); scanTools() })
on('scanTools', scanTools)
async function recentUsage() {
  try {
    const { bytes, count } = await recent.stats()
    $('passageStorage').textContent = `Recent speech · ${number(count)} passages · ${number(bytes)} bytes. Older audio is evicted automatically.`
    $('clearPassages').disabled = !count && !replay.bytes
  } catch (error) { $('passageStorage').textContent = `Speech cache unavailable: ${error.message}` }
}
on('storage', () => { if ($('storage').open) return recentUsage() }, 'toggle')
on('clearPassages', async () => {
  if (!confirm('Clear recent speech? Drafts, saved audiobooks and voices will stay.')) return
  stop()
  replay.clear()
  await recent.clear()
  await recentUsage()
})
on('clearVoices', async () => {
  if (!confirm('Remove all cached models and voices from this browser? Books and bookmarks will stay. You will need to download or import voices again.')) return
  stop()
  narrator.dispose()
  replay.clear()
  $('backend').textContent = ''
  $('weights').value = ''
  await clearVoices()
  await refreshCache()
  message('Saved voices cleared.', false, 2500)
})
function lockDisplay(value) {
  offline = value
  $('lock').checked = value
  $('locked').hidden = !value
  $('lock').disabled = !cachedShell
  refreshCache().catch(e => message(e.message, true))
}
on('lock', async () => {
  stop()
  $('lock').disabled = true
  try {
    const next = $('lock').checked
    await setOffline(next)
    offline = next
  } finally { lockDisplay(offline) }
}, 'change')

function transition(action) {
  state = core.transition(state, action)
  if (entries) $('play').disabled = state === stopped && !here().text && $('next').disabled
  audioControls()
  const [glyph, label] = [['play','Play (Space)'],['square','Stop loading'],['pause','Pause (Space)'],
    ['play','Resume (Space)'],['square','Cancel export']][state]
  icon($('play'), glyph, label)
  $('player').dataset.state = ['stopped', 'loading', 'playing', 'paused', 'exporting'][state]
  $('cancelLoad').hidden = state !== buffering
  $('save').hidden = mode === 'save'
  $('cancelSave').hidden = mode !== 'save'
  if (state !== playing) $('meter').style.removeProperty('--level')
  voiceStatus()
  if (media) media.playbackState = state === playing ? 'playing' : state === paused ? 'paused' : 'none'
}
function clearSpoken() {
  for (const line of $('pages').querySelectorAll('.spoken')) line.classList.remove('spoken')
}
function stop() {
  clearSpoken()
  if (mode === 'follow') {
    $('audioFile').pause()
    $('voiceName').textContent = selection().voice
    $('voice').title = 'Narrator'
  }
  job?.abort()
  if (mode) output.idle()
  job = mode = null
  $('cancelBatch').hidden = true
  transition(event.stop)
  message()
}

let audioCopy, audioReady = false, audioRevision = 0
let pendingBook, timing, compression
function resetCompression() {
  compression?.abort()
  compression = null
  const link = $('downloadOpus')
  if (link.href) URL.revokeObjectURL(link.href)
  link.removeAttribute('href')
  link.hidden = true
  $('compressBook').textContent = 'Prepare Opus'
}
function chapterMarks() {
  const labels = new Map(book.outline?.map(item => [item.index, item.label]))
  const chapters = []
  let previous = -1
  for (const { section, start } of timing.cues) {
    if (section === previous) continue
    previous = section
    if (book.render && labels.size && start && !labels.has(section)) continue
    chapters.push({ time: start / 24000, title: labels.get(section) || book.sections[section].label })
  }
  return chapters
}
on('compressBook', async () => {
  if (compression) {
    resetCompression()
    $('opusInfo').textContent = 'Compression canceled.'
    return
  }
  if (!timing || !audioCopy) return
  const controller = compression = new AbortController()
  const { signal } = controller
  const link = $('downloadOpus')
  $('compressBook').textContent = 'Cancel compression'
  try {
    const { compress } = await import('./opus.js')
    signal.throwIfAborted()
    const file = await compress(audioCopy, chapterMarks(), signal, fraction => {
      if (!signal.aborted) $('opusInfo').textContent = `Encoding Opus · ${Math.round(fraction * 100)}%`
    })
    signal.throwIfAborted()
    link.download = $('downloadBook').download.replace(/\.wav$/, '.opus')
    link.href = URL.createObjectURL(file)
    link.hidden = false
    $('compressBook').hidden = true
    $('opusInfo').textContent = `${number(file.size)} bytes · Ogg Opus with chapter markers.`
  } catch (error) {
    if (!signal.aborted) $('opusInfo').textContent = `Opus unavailable: ${error.message}`
  } finally {
    if (controller === compression) {
      compression = null
      $('compressBook').textContent = 'Prepare Opus'
    }
  }
})
function audioControls() {
  const busy = mode === 'book'
  const conflict = pendingBook && (pendingBook.revision !== textRevision() || pendingBook.key !== voiceKey(selection()))
  $('draftInfo').hidden = $('discardDraft').hidden = busy || !pendingBook
  if (pendingBook) $('draftInfo').textContent = `${pendingBook.label.split(' · ')[0]} · ${number(pendingBook.count)} passages saved.` +
    (conflict ? pendingBook.revision !== textRevision() ? ' Text changed. Discard to start over.' : ' Choose the original voice settings to resume.' : '')
  $('cancelBook').hidden = !busy
  $('exportProgress').hidden = !busy
  $('bookWav').hidden = busy || (!pendingBook && !!timing && timing.key === voiceKey(selection()))
  $('bookWav').textContent = pendingBook ? 'Resume audiobook' : audioCopy ? 'Replace audiobook' : 'Create audiobook'
  $('bookWav').disabled = !audioReady || !!conflict
  $('savedAudio').hidden = busy || !audioCopy
}
function displayAudio(file, track) {
  const audio = $('audioFile'), link = $('downloadBook')
  resetCompression()
  if (audio.src) {
    audio.pause()
    URL.revokeObjectURL(audio.src)
    audio.removeAttribute('src')
    audio.load()
    link.removeAttribute('href')
  }
  audioCopy = file
  timing = file && track?.modified === file.lastModified && track.size === file.size ? track : null
  $('followBook').hidden = !timing || timing.revision !== textRevision()
  $('compressBook').hidden = !timing || !window.AudioEncoder
  if (file) {
    link.download = `${book.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)}.wav`
    audio.src = link.href = URL.createObjectURL(file)
    $('audioInfo').textContent = `Saved ${new Date(file.lastModified).toLocaleDateString()}.` +
      (timing ? ` Narrated by ${timing.label.split(' · ')[0]}.` : '') + ($('followBook').hidden ? ' Export again to synchronize with this text.' : '')
    $('opusInfo').textContent = !timing ? '' : window.AudioEncoder ? 'Opus includes chapter markers.' : 'Opus encoding unavailable in this browser.'
  }
  audioControls()
}
function resetBookAudio() {
  audioRevision++
  pendingBook = null
  audioReady = false
  $('bookCoverage').textContent = ''
  $('savedAudio').querySelector('details').open = false
  displayAudio(null)
}
async function refreshAudio() {
  if (mode === 'book' || !book) return
  if (mode === 'follow') stop()
  resetBookAudio()
  const revision = audioRevision
  const blank = starts.flatMap((start, i) => entries[start].text ? [] : [i + 1])
  const unit = book.render ? 'pages' : 'chapters'
  const readable = starts.length - blank.length
  const coverage = $('bookCoverage')
  coverage.textContent = 'Checking local storage…'
  try {
    const [file, track, checkpoint] = await Promise.all([savedAudio(meta.id), timeline(meta.id), draft(meta.id)])
    if (revision !== audioRevision) return
    pendingBook = checkpoint
    audioReady = readable > 0
    coverage.textContent = !readable ? 'No readable text.' + (book.render ? ' Try Scanned pages in Reading settings.' : '')
      : blank.length ? `${readable} of ${starts.length} ${unit} have text. Skipping ${unit} without text: ${blank.slice(0, 10).join(', ')}${blank.length > 10 ? '…' : ''}.`
      : 'Entire book · ' + selection().voice
    displayAudio(file, track)
    return true
  } catch (error) {
    if (revision === audioRevision) coverage.textContent = `Local audiobook unavailable: ${error.message}`
  }
}
on('export', async () => {
  if (loading || savingScans || !book) return
  $('exportTitle').textContent = book.title
  panel('export', 'Export audiobook')
  if (!await refreshAudio() || !drawer.open || $('exportPanel').hidden || !audioReady) return
  // A different recording stays available until the reader explicitly replaces it.
  if (audioCopy) {
    if (!pendingBook && timing?.key === voiceKey(selection())) $('downloadBook').click()
    else $('bookCoverage').textContent += ' A previous recording is saved below.'
  } else if (!$('bookWav').disabled) await start('book')
})
drawer.addEventListener('close', () => {
  if (mode !== 'follow') $('audioFile').pause()
  if (compression) resetCompression()
})
on('audioFile', () => { if (job && mode !== 'follow') stop() }, 'play')
// Both sample offsets and passage positions increase monotonically. Look up
// the cue from the media clock rather than advancing a timer while paused.
function cueIndex(field, value) {
  let lo = 0, hi = timing.cues.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (timing.cues[mid][field] <= value) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
function showCue(index, remember = false) {
  const { position, end } = timing.cues[index]
  show(position, remember)
  for (let i = position + 1; i <= end; i++) $('line' + i).classList.add('spoken')
  save()
}
async function playSaved() {
  const audio = $('audioFile'), current = job
  try {
    if (audio.muted || audio.volume === 0) throw Error('Unmute the saved audio below, then tap Read along.')
    playbackSession(true)
    const playing = audio.play()
    drawer.close()
    await within(playing, current.signal, 8000, 'Saved audio did not start. Try Read along again.')
    if (current !== job) return
    if (audio.paused) throw Error('Saved audio was interrupted. Tap Read along to continue.')
    transition(state === paused ? event.resume : event.audio)
  } catch (error) {
    if (current !== job) return
    stop()
    panel('export', 'Export audiobook')
    message(error.message, true)
    audio.scrollIntoView({ block: 'nearest' })
  }
}
on('followBook', () => {
  if (!timing || timing.revision !== textRevision()) return
  stop()
  const audio = $('audioFile')
  let index = cueIndex('position', meta.position)
  if (index < 0 || timing.cues[index].end < meta.position) index++
  if (index === timing.cues.length) index = 0
  mode = 'follow'
  job = new AbortController()
  transition(event.play)
  $('voice').title = 'Exit audiobook (Escape)'
  audio.currentTime = timing.cues[index].start / 24000
  audio.playbackRate = settings.rate
  showCue(index)
  return playSaved()
})
on('audioFile', () => {
  if (mode === 'follow' && $('audioFile').paused && !$('audioFile').ended) {
    playbackSession(false)
    transition(event.pause)
  }
}, 'pause')
on('audioFile', () => {
  if (mode === 'follow' && !$('audioFile').paused) transition(event.resume)
}, 'playing')
on('audioFile', () => {
  if (mode !== 'follow') return
  const index = cueIndex('start', Math.round($('audioFile').currentTime * 24000))
  if (index >= 0 && timing.cues[index].position !== meta.position) showCue(index)
}, 'timeupdate')
on('audioFile', () => { if (mode === 'follow') stop() }, 'ended')
on('audioFile', () => {
  if (mode === 'follow') stop()
  if (audioCopy) message('Saved audio could not be read. Reopen Export or create it again.', true)
}, 'error')
on('discardDraft', async () => {
  if (!pendingBook || !confirm('Discard this unfinished export? The saved audiobook and original book will stay.')) return
  await discardDraft(meta.id, audioCopy, pendingBook.token)
  await refreshAudio()
})
on('removeBookAudio', async () => {
  if (!audioCopy || !confirm('Remove this saved audiobook from the browser? Your book and downloaded copies will stay.')) return
  const revision = audioRevision
  await removeAudio(meta.id, audioCopy)
  if (revision === audioRevision) displayAudio(null)
})
function cancelBook() {
  if (mode !== 'book') return
  stop()
  message('Export stopped. Completed batches are kept under Export.', false, 3500)
}
on('cancelBook', cancelBook)
const examples = { en: 'The ferry was already turning back toward the islands.', fr: 'Le bateau retournait déjà vers les îles.',
  de: 'Die Fähre fuhr schon zurück zu den Inseln.', es: 'El barco ya volvía hacia las islas.', pt: 'O barco já voltava para as ilhas.' }
// A short, softly gated test signal through the actual output graph. No voice,
// network, microphone or change to the book position is involved.
const tone = {
  async *stream() {
    yield Float32Array.from({ length: 12000 }, (_, i) =>
      0.13 * Math.sin(2 * Math.PI * 440 * i / 24000) * Math.min(1, i / 500, (11999 - i) / 1000))
  }
}
function level(peak, waiting) {
  if (state !== playing) return
  $('meter').style.setProperty('--level', Math.min(1, Math.sqrt(peak * 3)))
  const status = waiting ? 'Buffering…' : 'Playing'
  if ($('voiceState').textContent !== status) $('voiceState').textContent = status
}
function playbackError(kind, error) {
  const text = error.name === 'NotAllowedError' ? 'Audio was blocked. Tap Play to allow sound.' :
    error.message?.startsWith('Offline lock') ? 'Offline lock is on. Choose a saved voice or turn off Go offline in Reading settings.' :
    /failed to fetch|load failed|networkerror/i.test(error.message) ? 'Voice download failed. Check your connection and try again.' :
      error.message || 'Could not play this passage.'
  message(text, true)
  $('retry').hidden = kind === 'test'
  $('retry').dataset.kind = kind
  $('localRetry').hidden = kind !== 'read' || !localVoice($('language').value)
}
on('retry', () => start($('retry').dataset.kind))
on('cancelLoad', stop)
on('cancelSave', stop)
on('device', () => start('device'))
on('localRetry', () => start('device'))
on('testSound', () => start('test'))
async function start(kind) {
  if (savingScans || loading) return
  if (kind === 'book' && ($('bookWav').disabled || (audioCopy &&
    !confirm('Replace the saved audiobook for this book? Downloaded copies will not change.')))) return
  if (kind === 'book' && compression) resetCompression()
  $('audioFile').pause()
  stop()
  const config = selection()
  if (kind !== 'device' && kind !== 'test' && !$('gated').hidden && !config.consent) {
    await settingsPanel('models')
    throw Error('This gated checkpoint requires access, local files and noncommercial consent.')
  }
  const isExport = kind === 'passage' || kind === 'section' || kind === 'book'
  const play = kind === 'read' || kind === 'preview' || kind === 'test'
  if ((kind === 'read' || kind === 'device') && !here().text) {
    const next = readable(meta.position + 1, 1)
    if (next == null) return
    show(next)
    save()
  }
  if (kind === 'book') $('exportProgress').removeAttribute('value')
  if (kind !== 'save' && kind !== 'book' && kind !== 'test') drawer.close()
  const controller = job = new AbortController()
  const { signal } = controller
  let installed, storageError
  const report = (text, percent) => {
    if (signal.aborted) return
    progress(text, percent)
    if (kind === 'read' && percent != null) {
      installed ??= !!localVoice(config.lang)
      $('localRetry').hidden = !installed
    }
  }
  mode = kind
  transition(isExport ? event.export : event.play)
  const reading = () => bookPassages(entries, config.lang, true, meta.position, !!book.render)
  const started = (position, last) => {
    if (signal.aborted) return
    if (state === buffering) {
      transition(event.audio)
      message()
      if (kind === 'read' || kind === 'device') show(meta.position, false)
    }
    if (position !== undefined && position !== meta.position) {
      show(position)
      save()
    }
    for (let i = meta.position + 1; i <= last; i++) $('line' + i).classList.add('spoken')
  }
  try {
    if (kind === 'device') {
      report('Starting device voice…')
      playbackSession(true)
      return await device.play(localVoice(config.lang), reading(), signal, () => settings.rate, started)
    }
    if (play) {
      report('Starting audio…')
      await output.unlock(signal)
    }
    signal.throwIfAborted()
    if (kind === 'test') {
      await output.play(tone, [{ text: 'Test' }], signal, started, level)
      if (!signal.aborted) message('If you heard the tone, try Preview voice.', false, 5000)
      return
    }
    report('Preparing voice…')
    const voice = await narrator.prepare(config, report, signal, kind === 'save')
    signal.throwIfAborted()
    const key = voiceKey(config)
    const engine = replay.wrap(recent.wrap(voice, key), key)
    const backend = () => { $('backend').textContent = `Speech on this device · ${engine.device === 'webgpu' ? 'WebGPU' : 'CPU (WASM)'}` }
    backend()
    if (kind === 'save') {
      message('Selected voice verified and saved.', false, 2500)
    } else if (kind === 'book') {
      const passages = bookPassages(entries, config.lang, true, 0, !!book.render)
      const label = config.voice
      const file = await saveAudio(meta.id, audioCopy, engine, passages, signal, ({ section, position, assembled }) => {
        if (signal.aborted) return
        $('exportProgress').value = assembled || (position + 1) / entries.length
        report(assembled ? `Saving audiobook · ${Math.round(assembled * 100)}%` :
          `Creating audiobook · ${book.render ? 'Page' : 'Chapter'} ${section + 1} of ${starts.length}`)
      }, { key, revision: textRevision(), label })
      const track = await timeline(meta.id)
      signal.throwIfAborted()
      pendingBook = null
      displayAudio(file, track)
      $('downloadBook').click()
      message('Audiobook saved. Download started.', false, 5000)
    } else if (isExport) {
      const passages = kind === 'section' ? narration(entries.slice(starts[view], starts[view + 1]), 0, config.lang)
        : [narration(entries, meta.position, config.lang).next().value]
      await exportWave(engine, passages, signal, `${book.title} - ${section().label}`, report)
      if (!signal.aborted) message('WAV ready.', false, 2000)
    } else {
      const passages = kind === 'preview' ? [{ text: examples[config.lang] }] : reading()
      report('Preparing speech…')
      await output.play(engine, passages, signal, (position, last) => {
        if (signal.aborted) return
        backend()
        started(position, last)
        if (position === undefined && voice.temporary) message('Voice available in this tab. Storage is full or unavailable.', false, 3500)
      }, level)
    }
  } catch (error) {
    if (!signal.aborted) {
      controller.abort()
      if (error instanceof StorageBusyError) storageError = error
      if (play) output.reset()
      if (play || kind === 'device') playbackError(kind, error)
      else message(kind === 'book' && error.name === 'QuotaExceededError' ?
        'Not enough browser storage. Free space or export a shorter section.' : error.message, true)
    }
  } finally {
    if (controller === job) {
      clearSpoken()
      if (play || kind === 'device') output.idle()
      job = mode = null
      transition(event.end)
      await refreshCache(storageError)
    }
    if (kind === 'book' && signal.aborted && !mode && drawer.open && !$('exportPanel').hidden && !loading) await refreshAudio()
  }
}
async function toggle() {
  if (state === stopped) return start('read')
  if (state === buffering || state === exporting) return stop()
  const pause = state === playing
  if (mode === 'follow') {
    if (!pause) return playSaved()
    $('audioFile').pause()
    transition(event.pause)
    return
  }
  const current = job, kind = mode
  try {
    if (kind === 'device') {
      playbackSession(!pause)
      // A paused device voice was cancelled. Its replacement may start later
      // or fail entirely, so wait for onstart just as we do on the first tap.
      transition(pause ? event.pause : event.play)
      device.pause?.(pause)
      return
    }
    await output.pause(pause, current.signal)
    if (current === job) transition(pause ? event.pause : event.resume)
  } catch (error) {
    if (current !== job) return
    stop()
    output.reset()
    playbackError(kind, error)
  }
}
on('play', toggle)
for (const [id, kind] of [['preview','preview'],['save','save'],['wav','passage'],['chapterWav','section'],['bookWav','book']]) on(id, () => start(kind))
on('original', async () => {
  drawer.close()
  const preview = $('facsimile')
  if (preview.childElementCount) {
    preview.replaceChildren()
    $('original').textContent = 'View original'
    return
  }
  const canvas = await renderPage()
  if (!canvas) return
  preview.replaceChildren(canvas)
  $('original').textContent = 'Hide original'
  preview.scrollIntoView({ block: 'start' })
})
let fullFiles, fullRevision = 0
async function selectFallback(reset) {
  const revision = ++fullRevision
  const enabled = $('fullConsent').checked
  $('fullFiles').disabled = !enabled
  if (reset) $('fullFiles').value = ''
  const release = !!fullFiles
  fullFiles = undefined
  if (release) (await import('./tiny.js')).releaseTiny()
  if (revision !== fullRevision) return
  const files = [...$('fullFiles').files]
  const status = $('fullStatus')
  status.classList.remove('error')
  status.textContent = enabled ? 'Choose the four files to enable fallback.' : ''
  if (!enabled || !files.length) return
  status.textContent = 'Verifying Indra OCR…'
  try {
    const { verifyIndra } = await import('./indra.js')
    const verified = await verifyIndra(files)
    if (revision !== fullRevision) return
    fullFiles = verified
    status.textContent = 'Indra OCR fallback enabled · Files verified for this tab.'
  } catch (error) {
    if (revision !== fullRevision) return
    status.classList.add('error')
    status.textContent = error.message
  }
}
on('fullConsent', () => selectFallback(true), 'change')
on('fullFiles', () => selectFallback(false), 'change')
function resetConsent() {
  $('fullConsent').disabled = scanning
  $('fullFiles').disabled = scanning || !$('fullConsent').checked
  $('batchConsent').checked = false
  $('batchConsent').disabled = scanning
  $('recognizeBatch').disabled = true
  $('quickScan').disabled = $('scanPage').disabled = $('recognize').disabled = scanning || !book?.render
}
for (const id of ['batchFrom', 'batchTo']) on(id, resetConsent, 'input')
on('batchConsent', () => { $('recognizeBatch').disabled = !$('batchConsent').checked }, 'change')
on('cancelBatch', () => {
  if ($('cancelBatch').hidden) return
  stop()
  message('Scan canceled. No changes saved.', false, 2500)
})
on('scanPage', () => scan('page'))
on('recognize', () => scan('tesseract'))
on('recognizeBatch', () => scan('range'))

async function scan(kind) {
  if (loading || scanning || !book.render) return
  if (!['tesseract', 'quick'].includes(kind) && $('fullConsent').checked && !fullFiles) {
    throw Error('Verify the four Indra OCR files or turn off local recovery first.')
  }
  const doc = book, batch = kind === 'range'
  const from = batch ? $('batchFrom').valueAsNumber : view + 1
  const to = batch ? $('batchTo').valueAsNumber : from
  if (batch) {
    if (!$('batchConsent').checked) return
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > starts.length || from >= to) {
      throw Error(`Choose at least two pages in order, from 1 to ${starts.length}.`)
    }
  }
  stop()
  drawer.close()
  scanning = true
  resetConsent()
  const controller = job = new AbortController()
  const { signal } = controller
  const report = text => { if (!signal.aborted && job === controller) message(kind === 'quick' ? 'Reading this page…' : text) }
  const changes = {}
  const scanMargins = { ...meta.scanMargins }
  const scanLayout = index => (text, lines) => doc.scanText(index, text, lines, scanMargins)
  let fallbackPages = 0, recovered = 0
  const fallback = count => { fallbackPages++; recovered += count }
  const note = () => fallbackPages ? ` Indra OCR fallback · ${fallbackPages} ${fallbackPages === 1 ? 'page' : 'pages'} · ${recovered} ${recovered === 1 ? 'line' : 'lines'} recovered.` : ''
  let page
  try {
    $('cancelBatch').hidden = kind === 'tesseract'
    if (kind === 'quick') report()
    const canvas = batch ? document.createElement('canvas') : await renderPage()
    signal.throwIfAborted()
    if (!canvas) return
    if (kind !== 'tesseract') {
      const { recognizeTiny, releaseTiny } = await import('./tiny.js')
      signal.throwIfAborted()
      let complete = false
      try {
        for (let n = from; n <= to; n++) {
          signal.throwIfAborted()
          page = n
          const progress = batch ? text => report(`Page ${n} (${n - from + 1} of ${to - from + 1}) · ${text}`) : report
          if (batch) {
            progress('Rendering…')
            await doc.render(n - 1, canvas)
            signal.throwIfAborted()
          }
          const text = await recognizeTiny(canvas, progress, offline, signal, fullFiles, fallback, scanLayout(n - 1))
          if (text.trim()) changes[n - 1] = text
        }
        complete = !signal.aborted
      } finally {
        if (batch) canvas.width = canvas.height = 0
        releaseTiny({ keepWarm: complete })
      }
    } else {
      const { recognize } = await import('./ocr.js')
      signal.throwIfAborted()
      const text = await recognize(canvas, report, offline, scanLayout(view))
      if (!text.trim()) throw Error('No readable English text detected.')
      changes[view] = text
    }
    if (signal.aborted || doc !== book) return
    const count = Object.keys(changes).length
    if (!count) return message((batch ? 'No text detected. All pages unchanged.' : 'No text detected. Page unchanged.') + note(), false, 4500)
    // Commit once, only after the entire range succeeded. Hold passage edits until the write settles.
    $('cancelBatch').hidden = true
    job = null
    savingScans = true
    message('Saving text…')
    const scans = { ...meta.scans, ...changes }
    doc.suppressScanEdges(scans, scanMargins, changes)
    await saveScans(scans, scanMargins)
    const total = to - from + 1
    const summary = `OCR saved for ${count} of ${total} pages.` + (count < total ? ' Blank results left unchanged.' : '')
    if (temporary) message('Scan ready in this tab only. Storage unavailable.', false, 4000)
    else if (kind === 'quick') message('Page ready to read.', false, 1800)
    else message((batch ? summary : 'OCR text saved on this device.') + note(), false, 4500)
  } catch (error) {
    if (signal.aborted || doc !== book) return
    const detail = error?.message || 'Could not scan this PDF.'
    message(page && !savingScans ? `Page ${page}: ${detail} No changes saved.` : detail, true)
  } finally {
    if (job === controller) job = null
    $('cancelBatch').hidden = true
    scanning = savingScans = false
    resetConsent()
  }
}

async function saveScans(scans, scanMargins) {
  const built = await layout(book, scans)
  const record = { ...remapPositions(meta, entries, starts, built), scans, scanMargins, scanRevision: crypto.randomUUID(), updated: Date.now() }
  if (!temporary) await put('books', record.id, record)
  replay.clear()
  resetBookAudio()
  meta = record
  entries = built.rows
  starts = built.offsets
  index = seekPreview = null
  view = -1
  show(meta.position, false)
  if (drawer.open && !$('searchPanel').hidden) search()
  if (drawer.open && !$('contentsPanel').hidden) contents($('contentsPanel').querySelector('[aria-pressed=true]').id)
}
if (media?.setActionHandler) {
  for (const [action, fn] of Object.entries({ play: () => state === paused || state === stopped ? toggle() : undefined,
    pause: () => state === playing ? toggle() : state === buffering ? stop() : undefined,
    stop, previoustrack: () => step(false), nexttrack: () => step(true) })) {
    try { media.setActionHandler(action, () => run(fn)) } catch (e) { if (e.name !== 'NotSupportedError') throw e }
  }
}
window.addEventListener('keydown', e => {
  if (loading && e.key === 'Escape' && !$('cancelOpen').hidden) loading.abort()
  if (drawer.open || loading || !meta || e.altKey) return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('open').click(); return }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('search').click(); return }
  if (e.metaKey || e.ctrlKey || e.target.matches('input,select,textarea')) return
  const id = { ArrowLeft:e.shiftKey ? 'back' : 'prev', ArrowRight:e.shiftKey ? 'forward' : 'next', b:'bookmark', B:'bookmark', ' ':'play' }[e.key]
  if (e.key === 'Escape') stop()
  if (!id || (e.key === ' ' && e.target.closest('button'))) return
  e.preventDefault()
  if (!e.repeat || e.key.startsWith('Arrow')) $(id).click()
})
const restoring = lastBook && lastBook !== 'sample'
let restoreFailed = false
if (restoring) {
  try { await openBook(null, lastBook) }
  catch { restoreFailed = true }
}
if (!book) {
  // A cancellation or missing module must not select the sample on the
  // user's behalf. Reload should still open their book at the saved passage.
  await openBook(null, 'sample', { remember: !restoring, transient: !startup })
  if (restoreFailed) {
    message('Could not reopen your last book. Reload to try again or choose another book.', true)
    $('retryOpen').hidden = false
  }
}
run(refreshCache)
setupOffline().then(value => {
  cachedShell = true
  const saved = 'Reader and speech runtime saved in this browser.'
  $('shell').textContent = saved
  lockDisplay(value)
  onUpdateReady(() => {
    $('shell').textContent = saved + ' An update is ready. Close all Max Reader tabs and reopen to apply it.'
  })
}).catch(e => { $('shell').textContent = `Offline reader unavailable: ${e.message}` })
