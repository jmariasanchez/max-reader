// See docs/browser-check.md for scratch-only dependencies.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.JCODE_SCRATCH_DIR) throw new Error('Set JCODE_SCRATCH_DIR');
const work = resolve(process.env.JCODE_SCRATCH_DIR, 'browser-check');
process.env.TMPDIR = work;
const { chromium } = createRequire(join(work, 'package.json'))('playwright-core');
const sumo = process.argv.includes('--sumo');
const models = sumo ? join(work, 'sumo') : join(homedir(), 'Library/Caches/max-reader/ppocr-v6-tiny');
const hashes = sumo ? {
  'det.onnx': '78bed24595282cb897e1cd51e09fb620b85a0f8a7551d81cd640c49e933bf86e',
  'rec.onnx': '8db35a6113fab67651cda4f146899ca8fc4a0475d95f324b03964ec6519d2d2d',
  'rec.classes.json': 'f0535c555ba12fea4620ebcaf6fa44d84f7870322db28645d59bfd5292c8aeaa',
} : {
  'det.onnx': '193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8',
  'rec.onnx': '9ef676d6ed3c88256a2d92c640c44f25b0c40947e111b14b8be8f594091563e6',
  'inference.yml': '66170210bad538e83fff3c4a3867e547d6bf20b50d64b20347c4b913f3034ea1',
};
for (const [file, expected] of Object.entries(hashes)) {
  const digest = createHash('sha256').update(readFileSync(join(models, file))).digest('hex');
  if (digest !== expected) throw new Error(`Unexpected SHA-256 for ${file}`);
}
const dist = join(work, 'package/dist');
const origin = 'https://ocr.invalid/';
const files = new Map([
  ['ort.wasm.min.js', dist],
  ['ort-wasm-simd-threaded.mjs', dist],
  ['ort-wasm-simd-threaded.wasm', dist],
  ...Object.keys(hashes).map(file => [file, models]),
]);

const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
try {
  console.log('Chrome', browser.version());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    const name = url.slice(origin.length);
    if (!url.startsWith(origin) || !files.has(name)) return route.abort();
    return route.fulfill({ path: join(files.get(name), name) });
  });
  await page.goto(origin);
  await page.addScriptTag({ url: origin + 'ort.wasm.min.js' });
  console.log(await page.evaluate(async sumo => {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = location.href;
    const results = [sumo ? 'SumoOCR tiny' : 'PP-OCRv6 Tiny'];
    const cases = [
      ['det', [1, 3, 320, 320], '1x1x320x320'],
      sumo ? ['rec', [1, 3, 40, 320], '1x80x758'] : ['rec', [1, 3, 48, 320], '1x40x6906'],
    ];
    for (const [model, dims, expected] of cases) {
      const session = await ort.InferenceSession.create(`${model}.onnx`, {
        executionProviders: ['wasm'],
      });
      const input = new ort.Tensor('float32', new Float32Array(dims.reduce((a, b) => a * b)), dims);
      const outputs = await session.run({ [session.inputNames[0]]: input });
      const output = outputs[session.outputNames[0]];
      if (output.type !== 'float32' || output.dims.join('x') !== expected) {
        throw new Error(`${model}: unexpected ${output.type} ${output.dims.join('x')}`);
      }
      if (!output.data.length || !output.data.every(Number.isFinite)) {
        throw new Error(`${model}: empty or nonfinite output`);
      }
      results.push(`${model}: ${dims.join('x')} -> ${output.type} ${output.dims.join('x')}`);
      const height = dims[2];
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 320, height);
      ctx.fillStyle = 'black';
      ctx.font = '36px Arial';
      ctx.fillText('Welcome home', 4, height / 2 + 13);
      const rgba = ctx.getImageData(0, 0, 320, height).data;
      const plane = 320 * height;
      const pixels = Float32Array.from({length: plane * 3}, (_, i) => rgba[4 * (i % plane)] / 127.5 - 1);
      const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', pixels, dims) };
      const times = [];
      let scores;
      for (let n = 0; n < 17; n++) {
        const start = performance.now();
        scores = (await session.run(feeds))[session.outputNames[0]].data;
        if (n >= 2) times.push(performance.now() - start);
      }
      results.push(`Warm median: ${times.sort((a,b) => a-b)[7].toFixed(2)} ms`);
      if (model === 'det') {
        const inside = scores.slice(140 * 320, 180 * 320);
        if (!inside.some(value => value > 0.5)) throw new Error('Text line not detected');
      } else {
        let labels;
        if (sumo) {
          labels = await (await fetch('rec.classes.json')).json();
          labels[0] = '';
        } else {
          const yaml = await (await fetch('inference.yml')).text();
          const lines = yaml.split('  character_dict:\n')[1].trimEnd().split('\n');
          labels = ['', ...lines.map(line => {
            const item = line.slice(4);
            return item === "''''" ? "'" : item.replace(/^'|'$/g, '');
          }), ' '];
        }
        if (labels.length !== output.dims[2]) throw new Error('Unexpected CTC dictionary');
        let previous = 0;
        let decoded = '';
        for (let offset = 0; offset < scores.length; offset += labels.length) {
          let best = 0;
          for (let j = 1; j < labels.length; j++) {
            if (scores[offset + j] > scores[offset + best]) best = j;
          }
          if (best !== previous) decoded += labels[best];
          previous = best;
        }
        if (decoded !== 'Welcome home') throw new Error(`Unexpected recognition: ${decoded}`);
        results.push(`Line read: ${decoded}`);
      }
      await session.release();
    }
    return results.join('\n');
  }, sumo));
} finally {
  await browser.close();
}
