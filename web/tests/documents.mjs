// Run from web: node tests/documents.mjs. Fixtures stay in memory.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1'
const modules = new Map([
  ...['audiobook', 'output', 'wave', 'store'].map(name => [`/${name}.js`, `src/${name}.js`]),
  ['/documents.js', 'src/documents.js'],
  ['/vendor/fflate.js', 'node_modules/fflate/esm/browser.js'],
  ['/vendor/pdf/pdf.mjs', 'node_modules/pdfjs-dist/build/pdf.mjs'],
  ['/vendor/pdf/pdf.worker.mjs', 'node_modules/pdfjs-dist/build/pdf.worker.mjs'],
  ['/vendor/pdf/wasm/qcms_bg.wasm', 'node_modules/pdfjs-dist/wasm/qcms_bg.wasm'],
])
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  const unexpected = []
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.href === `${origin}/`) return route.fulfill({ contentType: 'text/html', body: '<title>Reader</title>' })
    if (url.origin === origin && modules.has(url.pathname)) {
      const contentType = url.pathname.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'
      return route.fulfill({ path: modules.get(url.pathname), contentType })
    }
    unexpected.push(url.href)
    return route.abort()
  })
  await page.goto(origin)
  await page.setContent(`<title>Résumé</title><h1>Café</h1><p>Welcome home, naïve reader.</p>
    <canvas style="display:block; break-before:page" width="600" height="180"></canvas>
    <h1 style="break-before:page">Fin</h1>`)
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    ctx.font = '40px Arial'
    ctx.fillText('A scanned page', 60, 90)
  })
  const pdf = await page.pdf({ tagged: true, outline: true })
  const { title, sections, outline, ink } = await page.evaluate(async bytes => {
    const { openDocument } = await import('/documents.js')
    const doc = await openDocument(new File([bytes], 'book.PDF'))
    try {
      const canvas = document.createElement('canvas')
      await doc.render(1, canvas)
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let ink = 0
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 100 && pixels[i + 3] === 255) ink++
      return { title: doc.title, sections: doc.sections, outline: doc.outline, ink }
    } finally {
      await doc.close()
    }
  }, new Uint8Array(pdf))
  assert.equal(title, 'Résumé')
  assert.deepEqual(sections.map(s => s.text), ['Café\nWelcome home, naïve reader.', '', 'Fin'])
  assert.deepEqual(outline, [{ label: 'Café', index: 0 }, { label: 'Fin', index: 2 }])
  assert.ok(ink > 1000)

  const columns = [1, 2, 3].map(i => `<div style="display:flex">
    <span style="width:52%">Left station ${i}</span><span>Right station ${i}</span></div>`).join('')
  const paperTitle = 'Rainfall observations across the northern mountain range'
  const abstract = 'Abstract: We recorded daily rainfall at six stations on both sides of the valley.'
  await page.setContent(`<style>
    body,h1 { margin:0; font:16px Arial }
    section { position:relative; break-after:page; height:1000px; margin:0 60px }
    header,main,aside,footer { position:absolute; width:100% }
    header { top:36px } main { top:140px } aside { top:958px } footer { top:982px }
    main div { margin-top:12px }
  </style>` + ['12', '- 13 -', 'Page 14 of 40', '15'].map((folio, i) => `<section>
    <header>Journal of Mountain Studies</header>
    <main>${[
      `<h1>${paperTitle}</h1><p>${abstract}</p>${columns}`,
      columns, '', '<h1>Conclusions</h1><p>Journal of Mountain Studies</p><p>123</p>',
    ][i]}</main><aside>Research archive</aside><footer>${folio}</footer></section>`).join(''))
  const paper = await page.pdf({ tagged: true, outline: true })
  const result = await page.evaluate(async bytes => {
    const { openDocument } = await import('/documents.js')
    const doc = await openDocument(new File([bytes], 'paper.pdf'))
    try {
      const margins = {}
      const scan = i => doc.scanText(i, 'raw scan', [
        ['Scan journal', .1, .03], ['Left A', .1, .3], ['Right A', .55, .31],
        ['Left B', .1, .35], ['Right B', .55, .36], ['- 12 -', .45, .96],
      ].map(([text, left, y]) => ({ text, left, right: left + .25, y, height: .02 })), margins)
      return { pages: doc.sections.map(s => [s.label, s.text]), outline: doc.outline, scans: [scan(0), scan(1)] }
    } finally { await doc.close() }
  }, new Uint8Array(paper))
  const ordered = 'Left station 1\nLeft station 2\nLeft station 3\nRight station 1\nRight station 2\nRight station 3'
  assert.deepEqual(result.pages, [
    ['Page 1', `Journal of Mountain Studies\n${paperTitle}\n${abstract}\n${ordered}`],
    ['Page 2', ordered], ['Page 3', ''], ['Page 4', 'Conclusions\nJournal of Mountain Studies\n123'],
  ])
  assert.deepEqual(result.outline, [{ label: paperTitle, index: 0 }, { label: 'Conclusions', index: 3 }])
  const scanBody = 'Left A\nLeft B\nRight A\nRight B'
  assert.deepEqual(result.scans, ['Scan journal\n' + scanBody, scanBody])

  await page.setContent(`<style>section {break-after:page; position:relative; height:1000px}
    main,header,footer {position:absolute} header {top:20px} main {top:200px} footer {top:980px}</style>` +
    ['The inter-', 'national trip.'].map((text, i) => `<section><header>Travel journal</header>
      <main>${text}</main><footer>${i + 1}</footer></section>`).join(''))
  const turns = await page.evaluate(async bytes => {
    const { openDocument } = await import('/documents.js')
    const { bookPassages } = await import('/audiobook.js')
    const { writeWave } = await import('/wave.js')
    const { Output } = await import('/output.js')
    const doc = await openDocument(new File([bytes], 'turn.pdf'))
    const rows = pages => pages.flatMap((page, section) => page.split('\n').map((text, paragraph) => ({ text, section, paragraph })))
    const plan = (pages, pdf = true, start = 0) => [...bookPassages(rows(pages), 'en', true, start, pdf)]
    const spoken = passages => passages.filter(p => p.part !== 1).map(p => p.speech?.text ?? p.text)
    const digital = plan(doc.sections.map(s => s.text))
    const margins = {}
    const scans = ['We crossed the', 'river together.'].map((body, i) => doc.scanText(i, 'raw', [
      ['Scan journal', .03], [body, .3], ['Archive copy', .92], [String(i + 1), .97],
    ].map(([text, y]) => ({ text, y, left: .1, right: .4, height: .02 })), margins))
    doc.suppressScanEdges(scans, margins, { 1: scans[1] })
    await doc.close()
    const calls = [], cues = [], highlights = [], chunks = []
    const engine = { sampleRate: 24000, async *stream(text) {
      calls.push(text)
      yield new Float32Array(7).fill(.25)
      yield new Float32Array(17).fill(.5)
    } }
    const signal = new AbortController().signal
    const pair = digital.slice(-2)
    await writeWave({ write() {}, seek() {}, close() {} }, engine, pair, signal, null, cue => cues.push(cue))
    window.AudioWorkletNode = class {
      port = { close() {}, postMessage: (data, transfer) => {
        if (data instanceof Float32Array) {
          if (!chunks.length || this.boundary) this.port.onmessage({ data: this.boundary || 'start' })
          this.boundary = null
          chunks.push(...structuredClone(data, { transfer }))
        } else if (data.boundary != null) this.boundary = data
        else if (data.end) this.port.onmessage({ data: 'drained' })
      } }
      connect() {}
      disconnect() {}
    }
    const output = new Output()
    output.ctx = {}
    await output.play(engine, pair, signal, (position, end) => highlights.push([position ?? pair[0].position, end]))
    const stops = [['Done.', 'more'], ['A Title', 'more'], ['CHAPTER ONE', 'more'], ['Options:', 'more'],
      ...['Next Chapter', 'section 2', '1. item', 'a) item', 'ii. item', '- item', '• item'].map(right => ['We crossed the', right])]
    return { calls, cues, highlights, chunks, original: pair.map(p => p.text), scan: spoken(plan(scans)),
      stops: stops.every(parts => spoken(plan(parts)).length === 2),
      blank: spoken(plan(['We crossed the', '', 'river.'])), epub: spoken(plan(['inter-', 'national'], false)),
      seek: spoken(plan(['inter-', 'national'], true, 1)),
      words: [['contin\u00ad', 'uation'], ['well-', 'known'], ['state-', 'of-the-art'], ['mother-in-', 'law'], ['ice‑', 'cold']]
        .flatMap(parts => spoken(plan(parts))) }
  }, new Uint8Array(await page.pdf()))
  assert.deepEqual(turns, {
    calls: ['The international trip.', 'The international trip.'], original: ['The inter-', 'national trip.'],
    cues: [{ position: 1, end: 1, section: 0, start: 0 }, { position: 2, end: 2, section: 1, start: 10 }],
    highlights: [[1, 1], [2, 2]], chunks: [...Array(7).fill(.25), ...Array(17).fill(.5)],
    scan: ['Scan journal', 'We crossed the river together.'], stops: true,
    blank: ['We crossed the', 'river.'], epub: ['inter-', 'national'], seek: ['national'],
    words: ['continuation', 'well-known', 'state-of-the-art', 'mother-in-law', 'ice‑cold'],
  })

  const epub = await page.evaluate(async () => {
    const { openDocument } = await import('/documents.js')
    const { strToU8, zipSync } = await import('/vendor/fflate.js')
    const bytes = zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="O/book.opf"/></rootfiles></container>'),
      'O/book.opf': strToU8(`<package xmlns="http://www.idpf.org/2007/opf">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>A &amp; B</dc:title></metadata>
        <manifest>
          <item id="end" href="end.html" media-type="text/html"/>
          <item id="first" href="Text/%C3%A9%201.xhtml" media-type="application/xhtml+xml"/>
          <item id="nav" href="nav/toc.xhtml" properties="nav"/>
          <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
          <item id="outside" href="../%2e%2E/end.html"/>
        </manifest>
        <spine><itemref idref="nav"/><itemref idref="end" linear="no"/><itemref idref="outside"/>
          <itemref idref="first"/><itemref idref="end"/></spine></package>`),
      'O/nav/toc.xhtml': strToU8(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc">
        <a href="../Text/%C3%A9%201.xhtml#start">Part <i>One</i></a></nav>`),
      'O/toc.ncx': strToU8('<ncx><navMap><navPoint><navLabel><text>Finale</text></navLabel><content src="end.html"/></navPoint></navMap></ncx>'),
      'O/Text/é 1.xhtml': strToU8(`<html><head><title>Skip</title></head><body><h1>Start</h1>
        <script>window.ran = true</script><iframe src="https://example.invalid/">Skip</iframe>
        <img src="https://example.invalid/image"/><p hidden>Skip</p><p style="display:none">Skip</p>
        <p>H<i>ell</i>o &amp; 世界 📖<br/>OK</p></body></html>`),
      'O/end.html': strToU8('<p>Done</p>'),
      'end.html': strToU8('<p>Outside</p>'),
    })
    const doc = await openDocument(new File([bytes], 'book.epub'))
    if (window.ran) throw Error('An EPUB script ran.')
    return doc
  })
  assert.deepEqual(epub, {
    title: 'A & B',
    sections: [{ label: 'Part One', text: 'Start\nHello & 世界 📖\nOK' }, { label: 'Finale', text: 'Done' }],
    outline: [{ label: 'Part One', index: 0 }, { label: 'Finale', index: 1 }],
  })
  await page.evaluate(async () => {
    const { openDocument } = await import('/documents.js')
    const { strToU8, zipSync } = await import('/vendor/fflate.js')
    window.readBook = (packageXml, chapter = '') => openDocument(new File([zipSync({
      'META-INF/container.xml': strToU8('<container><rootfile full-path="book.opf"/></container>'),
      'book.opf': strToU8(packageXml), 'text.html': strToU8(chapter),
    })], 'book.epub'))
  })
  await assert.rejects(page.evaluate(() => window.readBook('<package>')), /Invalid EPUB metadata/)
  await assert.rejects(page.evaluate(() => window.readBook('<package/>')), /No readable HTML/)
  await assert.rejects(page.evaluate(() => window.readBook('<!DOCTYPE x [<!ENTITY x "text">]><x/>')), /entity declaration/)
  const opf = '<package><manifest><item id="t" href="text.html"/></manifest><spine><itemref idref="t"/></spine></package>'
  const heading = await page.evaluate(async xml => {
    const doc = await window.readBook(xml, `<h1 hidden>Skip</h1><h1>${'a'.repeat(511)}📖é</h1>`)
    return doc.sections[0].label
  }, opf)
  assert.equal(heading, 'a'.repeat(511) + '📖')
  await assert.rejects(page.evaluate(xml => window.readBook(xml, '<'.repeat(500001)), opf), /markup too complex/)
  await assert.rejects(page.evaluate(() => window.readBook('x'.repeat(16 * 1024 * 1024 + 1))), /content too large/)
  assert.deepEqual(unexpected, [])
  console.log({ chrome: browser.version(), pdfPages: sections.length, scanPixels: ink, epubChapters: epub.sections.length })
} finally {
  await browser.close()
}
