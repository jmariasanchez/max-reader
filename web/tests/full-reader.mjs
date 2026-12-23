// From web/ after building: node tests/full-reader.mjs <private-model-directory>
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

const dir = process.argv[2]
assert.ok(dir, 'Pass the directory containing the four local Indra OCR files')
const files = ['meta.json', 'rec.onnx', 'det.onnx', 'orient.onnx'].map(name => {
  try {
    return { name, mimeType: 'application/octet-stream', buffer: readFileSync(join(dir, name)) }
  } catch { throw Error(`Cannot read local ${name}`) }
})
const origin = 'http://127.0.0.1'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  const errors = [], ocr = []
  page.on('pageerror', () => errors.push('Page error'))
  await page.context().route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url())
    if (host !== origin || route.request().method() !== 'GET') {
      errors.push('External or non-GET request')
      return route.abort()
    }
    if (pathname.startsWith('/ocr/')) ocr.push(pathname)
    return route.fulfill({ path: 'dist' + (pathname === '/' ? '/index.html' : pathname) })
  })

  await page.setContent('<canvas width="800" height="180"></canvas>')
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    ctx.font = '32px Georgia'
    ctx.fillStyle = '#f5f5f5'
    ctx.fillText('The morning train leaves at nine.', 80, 120)
  })
  const pdf = await page.pdf()
  await page.goto(origin)
  await page.locator('article .active').waitFor()
  await page.locator('#file').setInputFiles({ name: 'faint.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.click('#scanNow')
  const input = page.locator('#fullFiles'), consent = page.locator('#fullConsent')
  const status = hasText => page.locator('#fullStatus').filter({ hasText }).waitFor()
  const checkOptOut = async () => {
    assert.ok(await input.isHidden())
    await page.click('#fallbackToggle')
    assert.ok(await input.isVisible() && await input.isDisabled())
    assert.equal(await consent.isChecked(), false)
    assert.equal(await input.inputValue(), '')
    assert.equal(await page.textContent('#fullStatus'), '')
  }
  await checkOptOut()
  await consent.check()
  assert.ok(await input.isEnabled())
  await input.setInputFiles(files.slice(1))
  await status('Select all four')
  // Keep sizes and filenames intact so validation must reach the digest check.
  for (const file of files) {
    const buffer = Buffer.from(file.buffer)
    buffer[0] ^= 1
    await input.setInputFiles(files.map(f => f === file ? { ...f, buffer } : f))
    await status(`hash mismatch: ${file.name}`)
  }
  await page.click('#scanPage')
  await page.locator('#panelMessage').filter({ hasText: 'Verify the four Indra OCR files' }).waitFor()
  await input.setInputFiles(files)
  await status('Files verified for this tab')
  assert.deepEqual(ocr, [])
  await page.click('#scanPage')
  await page.locator('#notice').filter({ hasText: /OCR text saved.*Indra OCR fallback.*1 line recovered/ }).waitFor()
  const words = page.locator('article').filter({ hasText: /morning train leaves at nine/i })
  await words.waitFor()
  assert.ok(ocr.includes('/ocr/tiny/rec.onnx'))

  await page.reload()
  await words.waitFor()
  await page.click('#options')
  await page.click('#scans summary')
  await checkOptOut()
  await page.click('#scanPage')
  await page.locator('#notice').filter({ hasText: /^No text detected\. Page unchanged\.$/ }).waitFor()
  await words.waitFor()
  assert.ok(ocr.every(path => path.startsWith('/ocr/tiny/')))
  assert.deepEqual(errors, [])
  console.log('Full reader: consent, file verification, faint PDF recovery and Tiny-only reload OK')
} finally { await browser.close() }
