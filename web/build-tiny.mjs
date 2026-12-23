import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const out = 'dist/ocr/tiny'
const indra = 'https://huggingface.co/datalab-to/indra-tiny/resolve/3ad0f39b22b21028792139f257a80986b51ea51b'
const models = {
  'det.onnx': '3b7af3238a3fdc7edb042a169b977bcc9fa24675ba89d580e0603c4ba4132c82',
  'rec.onnx': 'b8606c991c411b4f7c95dbe0b87d4de952bcb1fe418190ddfbc53a5080d17019',
  'orient.onnx': '1d3b50d64ac37774475db48511ae2c0e8819e0728df3af43bde4dd5138773592',
  'meta.json': '269982c8d877324427ab90c2a99b3d07995a168e8f3873e5ef8cedcb6886e3bd'
}

// The npm tarball omits the license and notices. Use the matching v1.31.1 release.
const microsoft = 'https://raw.githubusercontent.com/microsoft/onnxruntime/6af1a932e2286d5c58166085d24c68783033edee'
const ort = 'node_modules/onnxruntime-web'
if (JSON.parse(readFileSync(`${ort}/package.json`, 'utf8')).version !== '1.31.1') {
  throw Error('Expected onnxruntime-web 1.31.1. Run npm ci --ignore-scripts.')
}
const local = {
  'worker.js': 'src/tiny-worker.js',
  'ort.mjs': `${ort}/dist/ort.wasm.bundle.min.mjs`,
  'ort.wasm': `${ort}/dist/ort-wasm-simd-threaded.wasm`
}

const sha256 = data => createHash('sha256').update(data)
async function pinned(base, name, hash, destination = name) {
  const path = `${out}/${destination}`
  if (existsSync(path) && sha256(readFileSync(path)).digest('hex') === hash) return
  const url = `${base}/${name}`
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (sha256(bytes).digest('hex') !== hash) throw Error(`SHA-256 mismatch for ${url}`)
  writeFileSync(path, bytes)
}

mkdirSync(out, { recursive: true })
for (const [name, source] of Object.entries(local)) copyFileSync(source, `${out}/${name}`)
await Promise.all([
  ...Object.entries(models).map(([name, hash]) => pinned(indra, name, hash)),
  pinned(indra, 'LICENSE', 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'),
  pinned(microsoft, 'LICENSE', '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c', 'ort-LICENSE.txt'),
  pinned(microsoft, 'ThirdPartyNotices.txt', '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3')
])

const assets = {}
let total = 0
for (const name of [...Object.keys(local), ...Object.keys(models)]) {
  const data = readFileSync(`${out}/${name}`)
  assets[name] = 'sha256-' + sha256(data).digest('base64')
  total += data.length
}
writeFileSync('dist/tiny-assets.js', `export const assets = ${JSON.stringify(assets)}\n`)
export const tinySize = `${(total / 1e6).toFixed(1)} MB`
