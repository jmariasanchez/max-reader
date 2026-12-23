import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { RELAXED_SIMD_PROBE } from './node_modules/phonon-tts/simd.js'

const template = await readFile(new URL('./sw-template.js', import.meta.url), 'utf8')
const digest = data => createHash('sha256').update(data)
const shell = {}, ocr = {}

// Allow only static runtime formats. In particular, never include voice or model weights.
const runtime = /\.(?:html|css|m?js|wasm|json|webmanifest|svg|png|ico|webp|jpe?g|woff2?|otf|ttf|pfb|bcmap|icc|txt)$/i
const entries = await readdir('dist', { recursive: true, withFileTypes: true })
const paths = entries.filter(entry => entry.isFile()).map(entry =>
  relative('dist', join(entry.parentPath, entry.name)).split(sep).join('/'))
for (const path of paths.sort()) {
  if (path === 'sw.js' || path === 'vercel.json' || path.split('/').some(part =>
    part.startsWith('.') || /(?:notices?|licenses?)|^(?:models?|weights?)$/i.test(part))) continue
  const lazy = path.startsWith('ocr/')
  if (!runtime.test(path) && !(lazy && /\.(?:bin|traineddata(?:\.gz)?)$/i.test(path))) continue
  const url = '/' + path.split('/').map(encodeURIComponent).join('/')
  const files = lazy ? ocr : shell
  files[url] = 'sha256-' + digest(await readFile(`dist/${path}`)).digest('base64')
}
if (!shell['/index.html']) throw Error('Build the app into dist before generating sw.js.')

const probe = JSON.stringify([...RELAXED_SIMD_PROBE])
const version = digest(template).update(probe).update(JSON.stringify(shell)).update(JSON.stringify(ocr)).digest('hex')
const ocrVersion = digest(JSON.stringify(ocr)).digest('hex')
const manifest = JSON.stringify({ version, ocrVersion, shell, ocr })
await writeFile('dist/sw.js', `const { version, ocrVersion, shell, ocr } = ${manifest}\nconst simdProbe = ${probe}\n${template}`)
