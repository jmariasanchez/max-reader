import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

const out = 'dist/ocr'
const core = 'node_modules/tesseract.js-core'
const engine = `${core}/tesseract-core-simd-lstm`
const model = 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'

await mkdir(out, { recursive: true })
const [glue, worker, license] = await Promise.all([
  readFile(`${engine}.js`, 'utf8'),
  readFile('src/ocr-worker.js', 'utf8'),
  readFile(`${core}/LICENSE`, 'utf8')
])
await Promise.all([
  writeFile(`${out}/worker.js`, `// Tesseract.js Core with Max Reader worker appended. See LICENSE.txt.\n${glue}\n${worker}`),
  copyFile(`${engine}.wasm`, `${out}/core.wasm`),
  copyFile(model, `${out}/eng.bin`),
  writeFile(`${out}/LICENSE.txt`, `Tesseract.js Core: https://github.com/naptha/tesseract.js-core
English 4.0.0_best_int: https://github.com/naptha/tessdata
Only the model is distributed, not the MIT-licensed npm wrapper.

${license}`)
])
