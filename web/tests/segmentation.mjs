// node tests/segmentation.mjs after a web build and a native release build.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import sample from '../dist/sample.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const story = Array(400).fill(sample.sections.map(s => s.text).join('\n\n')).join('\n\n')
const book = readFileSync(join(root, 'src/book.rs'), 'utf8')
const deps = join(root, 'target/release/deps')
const libs = ['anyhow', 'unicode_segmentation'].flatMap(name => {
  const files = readdirSync(deps).filter(f => f.startsWith(`lib${name}-`) && f.endsWith('.rlib'))
  assert.equal(files.length, 1, `Expected one release rlib for ${name}`)
  return ['--extern', `${name}=${join(deps, files[0])}`]
})

// Compile only the harness, taking the sample, limit and both functions verbatim.
const harness = `
use anyhow::{Result, ensure};
use unicode_segmentation::UnicodeSegmentation;
${book.match(/const SAMPLE:[\s\S]*?\n\];/)[0]}
${book.match(/const LIMIT:[\s\S]*?(?=pub struct Loader)/)[0]}
fn main() -> Result<()> {
    let src = SAMPLE.iter().map(|s| s.1).collect::<Vec<_>>().repeat(400).join("\\n\\n");
    assert_eq!(src, std::io::read_to_string(std::io::stdin())?);
    let expected = phrases(&src)?;
    let mut times = Vec::new();
    for _ in 0..35 {
        let start = std::time::Instant::now();
        let rows = std::hint::black_box(phrases(std::hint::black_box(&src))?);
        times.push(start.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(rows, expected);
    }
    println!("{times:?}");
    print!("{}", expected.join("\\n"));
    Ok(())
}`
const dir = mkdtempSync(join(process.env.JCODE_SCRATCH_DIR || tmpdir(), 'segmentation-'))
const binary = join(dir, 'native')
let native
try {
  execFileSync('rustc', ['--edition=2024', '-O', ...libs, '-', '-o', binary], { cwd: root, input: harness })
  native = execFileSync(binary, { input: story, encoding: 'utf8' })
} finally {
  rmSync(dir, { recursive: true })
}
const [times, ...expected] = native.split('\n')
function report(label, runs) {
  const ms = runs.slice(4).sort((a, b) => a - b)
  console.log(`${label}: median ${ms[15].toFixed(3)} ms, p95 ${ms[29].toFixed(3)} ms`)
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('http://reader.test/', route => route.fulfill({ contentType: 'text/html', body: '<title>Segmentation</title>' }))
  for (const file of ['core.js', 'core.wasm']) {
    await page.route(`http://reader.test/${file}`, route => route.fulfill({ path: join(root, 'web/dist', file) }))
  }
  await page.goto('http://reader.test/')
  const runs = await page.evaluate(async ({ story, expected }) => {
    const { loadCore } = await import('/core.js')
    const core = await loadCore(), times = []
    for (let i = 0; i < 35; i++) {
      const start = performance.now(), rows = []
      for (const line of story.split(/\n+/)) {
        for (const text of core.segment(line.trim())) rows.push(text)
      }
      times.push(performance.now() - start)
      if (rows.length !== expected.length) throw Error(`Expected ${expected.length} passages, got ${rows.length}`)
      const mismatch = rows.findIndex((text, j) => text.trim() !== expected[j])
      if (mismatch !== -1) throw Error(`Passage ${mismatch} differs from Rust`)
    }
    return times
  }, { story, expected })
  console.log(`${Buffer.byteLength(story)} bytes, ${expected.length} matching trimmed passages, 4 warmups + 31 runs`)
  report('Rust', JSON.parse(times))
  report(`Blood WASM + JS (Chrome ${browser.version()})`, runs)
} finally {
  await browser.close()
}
