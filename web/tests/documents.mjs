// Run from web: node tests/documents.mjs. Fixtures stay in memory.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1'
const modules = new Map([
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
