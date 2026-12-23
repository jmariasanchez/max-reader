import { loadCore } from './core.js'
import { get, put, all, digest, clearVoices } from './store.js'
import { Narrator } from './speech.js'
import { Output, exportWave } from './output.js'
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
const narrator = new Narrator(core), output = new Output()
const { models, voices } = core.registry
const assetSizes = new Map([...Object.values(voices), ...models.flatMap(model =>
  [model.config, model.tokenizer, ...Object.values(model.weights)])]
  .map(file => [file.sha256 || file.gitBlob, file.size]))
const settings = { size: 21, font: 'serif', theme: 'light', rate: 1,
  ...(await get('settings', 'prefs').catch(e => { message(e.message, true) })) }
let book, meta, entries, starts, index, view, pageImage
let state = 0, job, mode, offline = false, cachedShell = false, loading = false
const stopped = 0, buffering = 1, playing = 2, paused = 3, exporting = 4
const event = { play: 0, audio: 1, pause: 2, stop: 3, seek: 4, end: 5, export: 6, resume: 7 }
const here = () => entries[meta.position]
const section = () => book.sections[here().section]
const media = navigator.mediaSession
function save() {
  meta.updated = Date.now()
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
}
preferences()
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', preferences)
for (const id of ['size','theme','font','rate']) on(id, () => {
  settings[id] = $(id).type === 'range' ? Number($(id).value) : $(id).value
  preferences()
  return put('settings', 'prefs', settings)
}, 'input')
on('normal', () => { $('rate').value = 1; $('rate').dispatchEvent(new Event('input')) })
on('appearance', () => panel('appearance', 'Reading appearance'))
on('speed', () => panel('speed', 'Playback speed'))
on('close', () => drawer.close())
drawer.addEventListener('click', e => { if (e.clientX < drawer.getBoundingClientRect().left) drawer.close() })

// A single passage coordinate space drives seeking, speech, search and history.
function layout(doc, scans) {
  const rows = [], offsets = []
  doc.sections.forEach(({ text }, section) => {
    offsets.push(rows.length)
    const paragraphs = (scans[section] || text).split(/\n+/)
    paragraphs.forEach((line, paragraph) => {
      if (!line.trim()) return
      for (const text of core.segment(line.trim())) rows.push({ text, section, paragraph })
    })
    if (rows.length === offsets[section]) rows.push({ text: '', section, paragraph: 0 })
  })
  if (!rows.length) throw Error('No readable sections.')
  return { rows, offsets, search: core.index(rows.map(row => row.text)) }
}
async function openBook(file, id) {
  if (loading) return
  stop()
  loading = true
  drawer.close()
  let doc
  try {
    if (file) {
      message('Opening book…')
      const { openDocument } = await import('./documents.js')
      doc = await openDocument(file, core.manifest)
      id ||= await digest(await file.arrayBuffer())
    } else {
      if (id && id !== 'sample') throw Error('Book file unavailable. Open the original file again.')
      doc = sample
      id = 'sample'
    }
    const previous = await get('books', id).catch(e => { message(e.message, true) })
    const record = previous || { id, title: doc.title, bookmarks: [], history: [], position: 0, scans: {} }
    const built = layout(doc, record.scans)
    if (file && !previous) await put('files', id, file)
    stop()
    if (book?.close) await book.close()
    book = doc
    meta = record
    entries = built.rows
    starts = built.offsets
    index = built.search
    view = -1
    $('title').textContent = book.title
    document.title = `${book.title} · Max Reader`
    $('ferry').hidden = book !== sample
    $('ferry').style.display = book === sample ? '' : 'none'
    $('query').value = ''
    $('original').disabled = $('recognize').disabled = !book.render
    show(meta.position, false)
    save()
    await put('settings', 'last', id)
  } catch (error) {
    if (doc && doc !== book) await doc.close?.()
    throw error
  } finally { loading = false }
}
async function renderPage() {
  if (!book.render) return
  const canvas = document.createElement('canvas')
  const capture = pageImage = { canvas, ready: book.render(view, canvas) }
  canvas.setAttribute('aria-label', section().label)
  await capture.ready
  if (capture === pageImage) $('facsimile').replaceChildren(canvas)
}
function renderSection() {
  view = here().section
  pageImage = null
  $('facsimile').replaceChildren()
  $('label').textContent = (book === sample ? `Chapter ${view + 1} · ` : '') + section().label
  $('sectionNumber').textContent = `${view + 1} of ${starts.length}`
  $('back').disabled = view === 0
  $('forward').disabled = view === starts.length - 1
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
  $('scan').hidden = !!here().text || !book.render
  $('original').textContent = 'Show PDF page'
  if (!$('scan').hidden) run(renderPage)
  window.scrollTo(0, 0)
}
function show(request, remember = true) {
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
  if (rect.top < 85 || rect.bottom > innerHeight - 135) active.scrollIntoView({ block: 'center' })
  $('bookmark').setAttribute('aria-pressed', String(meta.bookmarks.includes(pos)))
  $('position').textContent = `${pos + 1} / ${entries.length}`
  $('seek').max = entries.length - 1
  $('seek').value = pos
  $('seek').style.setProperty('--at', `${100 * pos / Math.max(1, entries.length - 1)}%`)
  $('seek').setAttribute('aria-valuetext', `Passage ${pos + 1} of ${entries.length}`)
  $('prev').disabled = pos === 0
  $('next').disabled = pos === entries.length - 1
  $('play').disabled = $('wav').disabled = $('chapterWav').disabled = !here().text
  if (media) media.metadata = new MediaMetadata({ title: book.title, artist: section().label })
}
function seek(pos) {
  const resume = mode === 'read' && core.transition(state, event.seek) === buffering
  stop()
  drawer.close()
  show(pos)
  save()
  if (resume && here().text) return start('read')
}
function step(forward) { return seek(core.step(meta.position, entries.length, forward)) }
on('prev', () => step(false))
on('next', () => step(true))
on('back', () => seek(starts[view - 1]))
on('forward', () => seek(starts[view + 1]))
on('seek', () => seek(Number($('seek').value)), 'input')
on('pages', e => {
  if (e.target.dataset.index && getSelection().isCollapsed) return seek(Number(e.target.dataset.index))
})
on('bookmark', () => {
  meta.bookmarks = core.record(meta.bookmarks, meta.position)
  show(meta.position, false)
  save()
  message(meta.bookmarks.includes(meta.position) ? 'Passage bookmarked' : 'Bookmark removed', false, 1500)
})
function contents(tab) {
  const list = $('chapters')
  list.replaceChildren()
  for (const id of ['toc', 'saved', 'recent']) $(id).setAttribute('aria-pressed', String(tab === id))
  if (tab === 'toc') {
    const outline = book.outline?.length ? book.outline : book.sections.map(({ label }, index) => ({ label, index }))
    for (const item of outline) row(list, item.label, book.render ? `Page ${item.index + 1}` : '', () => seek(starts[item.index]), item.index === view)
    if (book.render && book.outline.length) {
      for (const [i, page] of book.sections.entries()) row(list, page.label, '', () => seek(starts[i]), i === view)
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
    row($('books'), item.title, 'Passage ' + (item.position + 1), async () => openBook(await get('files', item.id), item.id), meta.id === item.id)
  }
  panel('library', 'Library')
})
for (const id of ['open','add']) on(id, () => $('file').click())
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
  $('voiceName').textContent = config.voice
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
  narrator.dispose()
  if (id === 'model') {
    chooseModel()
    $('voices').open = false
  }
  if (id === 'language') {
    chooseLanguage()
    // Reveal the language-specific speaker list when the current voice changes.
    $('voices').open = true
  }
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
  for (const details of $('settingsPanel').querySelectorAll('details')) details.open = details.id === section
  panel('settings', 'Reader settings')
  return refreshCache()
}
on('voice', () => settingsPanel('voices'))
on('locked', () => settingsPanel('storage'))
on('options', () => settingsPanel('models'))
on('scanNow', () => settingsPanel('scans'))
on('clearVoices', async () => {
  if (!confirm('Remove all cached models and voices from this browser? Books and bookmarks will stay. You will need to download or import voices again.')) return
  stop()
  narrator.dispose()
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
  const [glyph, label] = [['play','Play (Space)'],['square','Stop loading'],['pause','Pause (Space)'],
    ['play','Resume (Space)'],['square','Cancel export']][state]
  icon($('play'), glyph, label)
  if (media) media.playbackState = state === playing ? 'playing' : state === paused ? 'paused' : 'none'
}
function stop() {
  job?.abort()
  job = mode = null
  transition(event.stop)
  message()
}
const examples = { en: 'The ferry was already turning back toward the islands.', fr: 'Le bateau retournait déjà vers les îles.',
  de: 'Die Fähre fuhr schon zurück zu den Inseln.', es: 'El barco ya volvía hacia las islas.', pt: 'O barco já voltava para as ilhas.' }
async function start(kind) {
  stop()
  const config = selection()
  if (!$('gated').hidden && !config.consent) {
    await settingsPanel('models')
    throw Error('This gated checkpoint requires access, local files and noncommercial consent.')
  }
  const isExport = kind === 'passage' || kind === 'section'
  const play = kind === 'read' || kind === 'preview'
  if (kind === 'read' && !here().text) return settingsPanel('scans')
  if (kind !== 'save') drawer.close()
  const controller = job = new AbortController()
  const { signal } = controller
  const report = text => { if (!signal.aborted) message(text) }
  mode = kind
  transition(isExport ? event.export : event.play)
  try {
    if (play) await output.unlock()
    signal.throwIfAborted()
    const engine = await narrator.prepare(config, report, signal)
    signal.throwIfAborted()
    if (kind === 'save') {
      message('Selected voice verified and saved.', false, 2500)
    } else if (isExport) {
      const text = kind === 'section' ? meta.scans[view] || section().text : here().text
      await exportWave(engine, text, signal, `${book.title} - ${section().label}`, report)
      if (!signal.aborted) message('WAV ready.', false, 2000)
    } else {
      while (!signal.aborted) {
        const text = kind === 'preview' ? examples[config.lang] : here().text.trim()
        await output.play(engine, text, signal, () => {
          if (!signal.aborted) { transition(event.audio); message() }
        })
        if (signal.aborted || kind === 'preview' || meta.position + 1 === entries.length) break
        show(core.step(meta.position, entries.length, true))
        save()
        if (!here().text) { message('Scan this page to continue.', false, 3500); break }
        transition(event.seek)
      }
    }
  } catch (error) {
    if (!signal.aborted) {
      controller.abort()
      message(error.message, true)
    }
  } finally {
    if (controller === job) {
      job = mode = null
      transition(event.end)
      await refreshCache()
    }
  }
}
async function toggle() {
  if (state === stopped) return start('read')
  if (state === buffering || state === exporting) return stop()
  const pause = state === playing
  transition(pause ? event.pause : event.resume)
  await output.pause(pause)
}
on('play', toggle)
for (const [id, kind] of [['preview','preview'],['save','save'],['wav','passage'],['chapterWav','section']]) on(id, () => start(kind))
on('original', async () => {
  drawer.close()
  if (!pageImage) await renderPage()
  $('facsimile').scrollIntoView({ block: 'center' })
})
on('recognize', async () => {
  stop()
  drawer.close()
  if (!book.render) throw Error('Open a PDF to scan a page.')
  if (!pageImage) await renderPage()
  const capture = pageImage
  if (!capture) return
  await capture.ready
  const { recognize } = await import('./ocr.js')
  if (pageImage !== capture) return
  const text = await recognize(capture.canvas, msg => { if (pageImage === capture) message(msg) }, offline)
  if (pageImage !== capture) return
  if (!text.trim()) throw Error('No readable English text detected.')
  stop()
  const scans = { ...meta.scans, [view]: text }
  const built = layout(book, scans)
  const target = starts[view]
  const remap = id => {
    const s = entries[id].section
    return Math.min(built.offsets[s] + id - starts[s], (built.offsets[s + 1] ?? built.rows.length) - 1)
  }
  meta.scans = scans
  meta.bookmarks = [...new Set(meta.bookmarks.map(remap))]
  meta.history = [...new Set(meta.history.map(remap))]
  entries = built.rows
  starts = built.offsets
  index = built.search
  view = -1
  show(target, false)
  save()
  message('OCR text saved on this device.', false, 2200)
})
if (media) {
  for (const [action, fn] of Object.entries({ play: () => state === paused || state === stopped ? toggle() : undefined,
    pause: () => state === playing ? toggle() : stop(), stop, previoustrack: () => step(false), nexttrack: () => step(true) })) {
    try { media.setActionHandler(action, () => run(fn)) } catch (e) { if (e.name !== 'NotSupportedError') throw e }
  }
}
window.addEventListener('keydown', e => {
  if (drawer.open || !meta || e.altKey) return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('search').click(); return }
  if (e.metaKey || e.ctrlKey || e.target.matches('input,select,textarea')) return
  const id = { ArrowLeft:'prev', ArrowRight:'next', b:'bookmark', B:'bookmark', ' ':'play' }[e.key]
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
