import { loadCore } from './core.js'
import { get, put, all, digest, clearVoices, draft, timeline } from './store.js'
import { Narrator } from './speech.js'
import { Output, exportWave, narration } from './output.js'
import { ReplayBuffer } from './replay.js'
import { PassageStore } from './passages.js'
import { bookPassages, discardDraft, removeAudio, savedAudio, saveAudio } from './audiobook.js'
import { setupOffline, setOffline } from './offline.js'
import sample from './sample.js'

const $ = id => document.getElementById(id)
const on = (id, fn, event = 'click') => $(id).addEventListener(event, e => run(() => fn(e)))
const run = fn => Promise.resolve().then(fn).catch(error => message(error.message, true))
const drawer = $('drawer')
let messageTimer
function message(text = '', error = false, duration = 0) {
  clearTimeout(messageTimer)
  for (const el of [$('notice'), $('panelMessage')]) {
    el.hidden = !text
    el.textContent = text
    el.classList.toggle('error', error)
  }
  if (duration) messageTimer = setTimeout(() => message(), duration)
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
const core = await loadCore().catch(e => { message(`Reader failed to start: ${e.message}`, true); throw e })
const narrator = new Narrator(core), output = new Output(), replay = new ReplayBuffer()
const recent = new PassageStore()
const { models, voices } = core.registry
const assetSizes = new Map([...Object.values(voices), ...models.flatMap(model =>
  [model.config, model.tokenizer, ...Object.values(model.weights)])]
  .map(file => [file.sha256 || file.gitBlob, file.size]))
const settings = { size: 21, font: 'serif', theme: 'light', rate: 1,
  ...(await get('settings', 'prefs').catch(e => { message(e.message, true) })) }
let book, meta, entries, starts, index, view, pageImage, skippedPage
let state = 0, job, mode, offline = false, cachedShell = false, loading = false
let scanning = false, savingScans = false
const stopped = 0, buffering = 1, playing = 2, paused = 3, exporting = 4
const event = { play: 0, audio: 1, pause: 2, stop: 3, seek: 4, end: 5, export: 6, resume: 7 }
const here = () => entries[meta.position]
const section = () => book.sections[here().section]
const media = navigator.mediaSession
function save() {
  meta.updated = Date.now()
  meta.location = `${book.render ? 'Page' : 'Chapter'} ${view + 1} of ${starts.length}`
  run(() => put('books', meta.id, meta))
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
drawer.addEventListener('click', e => { if (e.clientX < drawer.getBoundingClientRect().left) drawer.close() })

// A single passage coordinate space drives seeking, speech, search and history.
function layout(doc, scans, legacy = false) {
  const rows = [], offsets = []
  doc.sections.forEach(({ text, originalText, previousText }, section) => {
    offsets.push(rows.length)
    if (legacy) text = (!legacy.includesFields ? originalText : null) ?? previousText ?? text
    const paragraphs = (scans[section] || text).split(/\n+/)
    paragraphs.forEach((line, paragraph) => {
      if (!line.trim()) return
      for (const text of core.segment(line.trim())) rows.push({ text, section, paragraph })
    })
    if (rows.length === offsets[section]) rows.push({ text: '', section, paragraph: 0 })
  })
  if (!rows.length) throw Error('No readable sections.')
  return { rows, offsets, search: legacy ? null : core.index(rows.map(row => row.text)) }
}
function remapPositions(record, rows, offsets, built) {
  const remap = id => {
    const s = rows[id].section
    return Math.min(built.offsets[s] + id - offsets[s], (built.offsets[s + 1] ?? built.rows.length) - 1)
  }
  return { ...record, position: remap(record.position), bookmarks: [...new Set(record.bookmarks.map(remap))],
    history: [...new Set(record.history.map(remap))] }
}
async function openBook(file, id) {
  if (loading || savingScans) return
  stop()
  loading = true
  drawer.close()
  // Do not navigate or start a new export against the previous book during import.
  const controls = document.querySelectorAll('header, main, #player')
  for (const el of controls) el.inert = true
  const oldNumber = $('sectionNumber').textContent
  $('sectionNumber').textContent = ''
  let doc
  try {
    if (file) {
      message('Opening book…')
      const { openDocument } = await import('./documents.js')
      doc = await openDocument(file, core.manifest, async data => {
        id ||= await digest(data)
      })
    } else {
      if (id && id !== 'sample') throw Error('Book file unavailable. Open the original file again.')
      doc = sample
      id = 'sample'
    }
    const previous = await get('books', id).catch(e => { message(e.message, true) })
    let record = previous || { id, title: doc.title, bookmarks: [], history: [], position: 0, scans: {} }
    const built = layout(doc, record.scans)
    // Old passage numbers and audio cues may predate fields or PDF layout.
    const fields = doc.sections.some(s => s.originalText != null)
    const reordered = doc.sections.some(s => s.previousText != null)
    if ((!record.includesFields && fields) || (!record.pdfLayout && reordered)) {
      if (previous) {
        const old = layout(doc, record.scans, previous)
        record = remapPositions(record, old.rows, old.offsets, built)
      }
      record.includesFields = fields
      record.pdfLayout = reordered
    }
    if (file && !previous) await put('files', id, file)
    stop()
    if (book?.close) await book.close()
    book = doc
    meta = record
    replay.clear()
    resetBookAudio()
    entries = built.rows
    starts = built.offsets
    index = built.search
    view = -1
    $('title').textContent = book.title
    document.title = `${book.title} · Max Reader`
    $('ferry').hidden = book !== sample
    $('ferry').style.display = book === sample ? '' : 'none'
    $('query').value = ''
    $('scans').hidden = $('scanTools').hidden = $('fallback').hidden = !book.render
    $('original').disabled = !book.render
    $('batchScan').hidden = !book.render || starts.length < 2
    const saved = core.position(meta.position, entries.length)
    const initial = readable(saved, 1) ?? readable(saved, -1) ?? saved
    show(initial, false)
    if (view > entries[saved].section) skipped(entries[saved].section)
    save()
    await put('settings', 'last', id)
  } catch (error) {
    if (doc && doc !== book) await doc.close?.()
    throw error
  } finally {
    if (!$('sectionNumber').textContent) $('sectionNumber').textContent = oldNumber
    for (const el of controls) el.inert = false
    loading = false
  }
}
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
  $('label').textContent = (book === sample ? `Chapter ${view + 1} · ` : '') + section().label
  $('sectionNumber').textContent = `${view + 1} of ${starts.length}`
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
  const bottom = $('player').getBoundingClientRect().top - 16
  if (here().text && (rect.top < top || rect.bottom > bottom)) {
    window.scrollBy(0, rect.top - top - Math.max(0, (bottom - top - rect.height) / 2))
  }
  $('bookmark').setAttribute('aria-pressed', String(meta.bookmarks.includes(pos)))
  $('seek').max = entries.length - 1
  $('seek').value = pos
  $('seek').style.setProperty('--at', `${100 * pos / Math.max(1, entries.length - 1)}%`)
  $('seek').setAttribute('aria-valuetext', `Passage ${pos + 1} of ${entries.length}`)
  $('prev').disabled = readable(pos - 1, -1) == null
  $('next').disabled = readable(pos + 1, 1) == null
  $('play').disabled = !here().text && $('next').disabled
  $('wav').disabled = $('chapterWav').disabled = !here().text
  if (media) media.metadata = new MediaMetadata({ title: book.title, artist: section().label })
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
  const resume = mode === 'read' && core.transition(state, event.seek) === buffering
  stop()
  drawer.close()
  show(pos)
  save()
  if (resume && here().text) return start('read')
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
  const pos = $('seek').valueAsNumber
  const direction = pos >= meta.position ? 1 : -1
  return seek(readable(pos, direction) ?? readable(pos, -direction) ?? pos)
}, 'input')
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
    if (!list.children.length) list.textContent = tab === 'saved' ? 'Bookmark a passage with B.' : 'No previous passages yet.'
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
  const ids = core.search(index, query)
  list.textContent = !ids.length ? 'No matching passages.' : ids.length === 100 ? 'First 100 matches' : ''
  for (const id of ids) passageRow(list, id)
}
on('query', search, 'input')
on('search', () => { search(); panel('search', 'Search') })
on('library', async () => {
  const books = await all('books')
  $('books').replaceChildren()
  for (const item of books.sort((a, b) => b.updated - a.updated)) {
    row($('books'), item.title, item.location, async () => openBook(await get('files', item.id), item.id), meta.id === item.id)
  }
  panel('library', 'Library')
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
let refreshId = 0
async function refreshCache() {
  const id = ++refreshId
  const config = selection()
  if (pendingBook) audioControls()
  $('voiceName').textContent = mode === 'follow' ? 'Audiobook' : config.voice
  const restricted = !$('gated').hidden
  const denied = restricted && !config.consent
  $('save').disabled = $('preview').disabled = denied
  const { list, missing, saved } = await narrator.cacheStatus(config)
  if (id !== refreshId) return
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
  $('cacheStatus').textContent = [config.model.repo.split('/')[1], config.quant.toUpperCase(),
    restricted ? 'CC BY-NC 4.0 · Gated' : 'Apache-2.0', local ? 'Local files required' : '',
    bytes ? `${number(bytes)} bytes to download` : !missing.length ? 'Voice files saved' : '',
    offline ? 'Offline lock on' : ''].filter(Boolean).join(' · ')
}
choices('model', models.map((m, i) => [i, `${m.parameters / 1e6}M · ${m.languages.length > 1 ? 'Multilingual' : 'English'}${m.gated ? ' · Gated, noncommercial' : ' · Public'}`]), 0)
chooseModel()
if (settings.voice) {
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
    await put('settings', 'prefs', settings)
  }
  await refreshCache()
}, 'change')
function settingsPanel(section) {
  resetConsent()
  $('privacy').before($('scans'))
  $('scanEngine').hidden = true
  for (const details of $('settingsPanel').querySelectorAll('details')) details.open = details.id === section
  $('developer').open = section === 'models' || section === 'storage'
  panel('settings', 'Reading settings')
  if (section) $(section).scrollIntoView({ block: 'start' })
  return refreshCache()
}
on('voice', () => mode === 'follow' ? stop() : panel('voice', 'Narrator'))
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
on('audioFile', () => { if (job) stop() }, 'play')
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
on('followBook', async () => {
  if (!timing || timing.revision !== textRevision()) return
  stop()
  const audio = $('audioFile')
  let index = cueIndex('position', meta.position)
  if (index < 0 || timing.cues[index].end < meta.position) index++
  if (index === timing.cues.length) index = 0
  mode = 'follow'
  transition(event.play)
  drawer.close()
  $('voiceName').textContent = 'Audiobook'
  $('voice').title = 'Exit audiobook (Escape)'
  try {
    audio.currentTime = timing.cues[index].start / 24000
    audio.playbackRate = settings.rate
    showCue(index)
    await audio.play()
    if (mode === 'follow') transition(event.audio)
  } catch (error) {
    if (mode !== 'follow') return
    stop()
    throw error
  }
})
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
async function start(kind) {
  if (savingScans || loading) return
  if (kind === 'book' && ($('bookWav').disabled || (audioCopy &&
    !confirm('Replace the saved audiobook for this book? Downloaded copies will not change.')))) return
  if (kind === 'book' && compression) resetCompression()
  $('audioFile').pause()
  stop()
  const config = selection()
  if (!$('gated').hidden && !config.consent) {
    await settingsPanel('models')
    throw Error('This gated checkpoint requires access, local files and noncommercial consent.')
  }
  const isExport = kind === 'passage' || kind === 'section' || kind === 'book'
  const play = kind === 'read' || kind === 'preview'
  if (kind === 'read' && !here().text) {
    const next = readable(meta.position + 1, 1)
    if (next == null) return
    show(next)
    save()
  }
  if (kind === 'book') $('exportProgress').removeAttribute('value')
  if (kind !== 'save' && kind !== 'book') drawer.close()
  const controller = job = new AbortController()
  const { signal } = controller
  const report = text => { if (!signal.aborted) message(text) }
  mode = kind
  transition(isExport ? event.export : event.play)
  try {
    if (play) await output.unlock()
    signal.throwIfAborted()
    const voice = await narrator.prepare(config, report, signal)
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
      const preview = kind === 'preview'
      const passages = preview ? [{ text: examples[config.lang] }] : bookPassages(entries, config.lang, true, meta.position, !!book.render)
      await output.play(engine, passages, signal, (position, last) => {
        if (signal.aborted) return
        backend()
        if (position === undefined) {
          transition(event.audio)
          message()
        } else {
          show(position)
          save()
        }
        if (!preview) {
          for (let i = meta.position + 1; i <= last; i++) $('line' + i).classList.add('spoken')
        }
      })
    }
  } catch (error) {
    if (!signal.aborted) {
      controller.abort()
      message(kind === 'book' && error.name === 'QuotaExceededError' ?
        'Not enough browser storage. Free space or export a shorter section.' : error.message, true)
    }
  } finally {
    if (controller === job) {
      clearSpoken()
      job = mode = null
      transition(event.end)
      await refreshCache()
    }
    if (kind === 'book' && signal.aborted && !mode && drawer.open && !$('exportPanel').hidden && !loading) await refreshAudio()
  }
}
async function toggle() {
  if (state === stopped) return start('read')
  if (state === buffering || state === exporting) return stop()
  const pause = state === playing
  if (mode === 'follow') {
    if (pause) $('audioFile').pause()
    else await $('audioFile').play()
    if (mode === 'follow') transition(pause ? event.pause : event.resume)
    return
  }
  transition(pause ? event.pause : event.resume)
  await output.pause(pause)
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
    if (kind === 'quick') message('Page ready to read.', false, 1800)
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
  const built = layout(book, scans)
  const record = { ...remapPositions(meta, entries, starts, built), scans, scanMargins, scanRevision: crypto.randomUUID(), updated: Date.now() }
  await put('books', record.id, record)
  replay.clear()
  resetBookAudio()
  meta = record
  entries = built.rows
  starts = built.offsets
  index = built.search
  view = -1
  show(meta.position, false)
  if (drawer.open && !$('searchPanel').hidden) search()
  if (drawer.open && !$('contentsPanel').hidden) contents($('contentsPanel').querySelector('[aria-pressed=true]').id)
}
if (media) {
  for (const [action, fn] of Object.entries({ play: () => state === paused || state === stopped ? toggle() : undefined,
    pause: () => state === playing ? toggle() : stop(), stop, previoustrack: () => step(false), nexttrack: () => step(true) })) {
    try { media.setActionHandler(action, () => run(fn)) } catch (e) { if (e.name !== 'NotSupportedError') throw e }
  }
}
window.addEventListener('keydown', e => {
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
await run(async () => {
  const last = await get('settings', 'last')
  if (last && last !== 'sample') await openBook(await get('files', last), last)
  else await openBook()
})
if (!book) await run(() => openBook())
run(refreshCache)
setupOffline().then(value => {
  cachedShell = true
  $('shell').textContent = 'Reader and speech runtime saved in this browser.'
  lockDisplay(value)
}).catch(e => { $('shell').textContent = `Offline reader unavailable: ${e.message}` })
