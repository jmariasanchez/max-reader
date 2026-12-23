// Fresh temporary profile only. Downloads the public Q8 model and Reuben voice.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'

const url = process.argv[2] || 'http://127.0.0.1:4781'
const engine = process.argv[3] || 'chrome'
const browser = await ({ chrome: chromium, firefox, webkit })[engine].launch(engine === 'chrome' ? { channel: 'chrome' } : {})
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: engine === 'webkit' })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().split('?')[0].slice(0, 150)) })
const el = id => page.locator('#' + id)
const click = id => el(id).click()
const until = check => page.waitForFunction(check, undefined, { timeout: 100000 })
async function ready() {
  await until(() => !document.querySelector('#lock').disabled || document.querySelector('#shell').textContent.includes('unavailable'))
  assert.match(await el('shell').textContent(), /saved in this browser/)
  assert.match(await page.locator('article .active').textContent(), /At ten past midnight/)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
}
async function play() {
  await click('play')
  await until(() => document.querySelector('#play').title.startsWith('Pause') || document.querySelector('#notice.error'))
  assert.match(await el('play').getAttribute('title'), /Pause/, await el('notice').textContent())
  await page.keyboard.press('Escape')
}
try {
  assert.equal((await page.goto(url)).status(), 200)
  await ready()
  const runtimes = await page.evaluate(async () => {
    const shell = (await caches.keys()).find(k => k.startsWith('max-reader-shell-'))
    return (await (await caches.open(shell)).keys()).map(r => new URL(r.url).pathname).filter(p => /phonon.*wasm$/.test(p))
  })
  assert.equal(runtimes.length, 1)
  console.log(engine, browser.version(), runtimes)
  await page.keyboard.press('b')
  await click('options')
  await el('privacy').locator('summary').click()
  assert.match(await el('privacy').innerText(), /not uploaded/)
  await click('close')
  await play()
  await click('options')
  await el('storage').locator('summary').click()
  await until(() => document.querySelector('#voiceStorage').textContent.includes('65,051,089 bytes'))
  await el('lock').check()
  await el('locked').waitFor({ state: 'visible' })
  await click('close')
  await page.reload()
  await ready()
  assert.equal(await el('lock').isChecked(), true)
  await play()
  await click('locked')
  page.once('dialog', d => d.dismiss())
  await click('clearVoices')
  assert.equal(await el('clearVoices').isDisabled(), false)
  page.once('dialog', d => d.accept())
  await click('clearVoices')
  await until(() => document.querySelector('#clearVoices').disabled)
  assert.match(await el('voiceStorage').textContent(), /No voice files saved/)
  await click('close')
  await page.reload()
  await ready()
  assert.equal(await el('bookmark').getAttribute('aria-pressed'), 'true')
  await click('play')
  await until(() => document.querySelector('#notice').textContent.includes('Offline lock'))
  assert.deepEqual(errors, [])
  console.log(engine, 'privacy, playback, locked restart, cancel/confirm removal and bookmark retention OK')
} finally {
  console.log(engine, await el('shell').textContent({ timeout: 1000 }).catch(() => ''), await el('notice').textContent({ timeout: 1000 }).catch(() => ''), errors)
  await browser.close()
}
