import { readFileSync as read, writeFileSync as write, readdirSync as ls, mkdirSync, cpSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const copy = (src, path) => cpSync(src, `dist/${path}`, {recursive: true})
const vendor = (src, dest) => copy(`node_modules/${src}`, `vendor/${dest}`)
mkdirSync('dist', {recursive:true})
execFileSync('blood', ['build','reader','--release','--target','wasm32-unknown-unknown','--emit','cdylib','-o','../dist/core.wasm'], {cwd:'core',stdio:'inherit'})
const wasm = read('dist/core.wasm')
const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm))
if (imports.length) throw Error('Unexpected host dependencies')
console.log(`Blood: ${wasm.length} bytes, zero imports`)
for (const file of ls('src')) {
  if (!['index.html','ocr-worker.js','tiny-worker.js','ferry.svg'].includes(file)) copy('src/' + file, file)
}
const { tinySize } = await import('./build-tiny.mjs')
const icons = new Set(['square','pause'])
const html = read('src/index.html','utf8').replace(/<i data-icon="([\w-]+)"><\/i>/g, (_, name) => {
  icons.add(name)
  return `<svg class="icon ${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`
})
const symbols = [...icons].map(name => {
  const svg = read(`node_modules/lucide-static/icons/${name}.svg`, 'utf8')
  return `<symbol id="i-${name}" viewBox="0 0 24 24">${svg.split(/<svg[^>]+>/)[1].split('</svg>')[0]}</symbol>`
})
write('dist/index.html', html.replace('<!-- icons -->', `<svg style="display:none" aria-hidden="true">${symbols.join('')}</svg>`)
  .replace('<!-- tiny-size -->', tinySize)
  .replace('<!-- ferry -->', read('src/ferry.svg','utf8')))
for (const [font, style, output] of [['source-serif-4','standard','serif'],['inter','wght','sans']]) {
  copy(`node_modules/@fontsource-variable/${font}/files/${font}-latin-${style}-normal.woff2`, `${output}.woff2`)
  copy(`node_modules/@fontsource-variable/${font}/LICENSE`, `licenses/${font}.txt`)
}
for (const pkg of ['lucide-static','pdfjs-dist','fflate']) copy(`node_modules/${pkg}/LICENSE`, `licenses/${pkg}.txt`)
vendor('fflate/esm/browser.js','fflate.js')
// Both sides of PDF.js use Map.getOrInsertComputed, absent in iOS 18 WebKit.
for (const part of ['pdf','pdf.worker']) vendor(`pdfjs-dist/legacy/build/${part}.min.mjs`, `pdf/${part}.mjs`)
copy('core-js-LICENSE.txt', 'licenses/core-js.txt')
for (const dir of ['cmaps','wasm','iccs','standard_fonts']) vendor(`pdfjs-dist/${dir}`,`pdf/${dir}`)
for (const file of ls('node_modules/phonon-tts')) {
  if (file.endsWith('.js') || file === 'gpu' || file.includes('LICENSE')) vendor(`phonon-tts/${file}`,`phonon/${file}`)
}
for (const file of ls('node_modules/phonon-tts/wasm')) {
  if (!file.endsWith('.ts')) vendor(`phonon-tts/wasm/${file}`, `phonon/wasm/${file}`)
}
copy('Blood-LICENSE.txt', 'licenses/blood.txt')
copy('../LICENSE', 'licenses/max-reader.txt')
copy('vercel.json', 'vercel.json')
await import('./build-ocr.mjs')
await import('./build-sw.mjs')
