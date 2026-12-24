// Run from web after building: node tests/reader-layout.mjs [local app directory]
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const root = process.argv[2] || 'dist'
const origin = 'http://127.0.0.1'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const fixture = await browser.newPage()
  await fixture.setContent(`<style>body{font:12px/16px Arial}canvas,section{display:block;break-before:page}</style>
    <p>${'The ferry crossed the bay before the morning fog lifted. '.repeat(70)}</p>
    <canvas></canvas><section>Passengers stepped ashore.</section>`)
  const buffer = await fixture.pdf()
  await fixture.close()

  for (const [width, height] of [[1280, 800], [390, 844], [320, 568]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width < 600, serviceWorkers: 'block' })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.context().route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        errors.push(url.href)
        return route.abort()
      }
      return route.fulfill({ path: root + (url.pathname === '/' ? '/index.html' : url.pathname) })
    })
    const $ = id => page.locator('#' + id)
    const at = n => $('sectionNumber').filter({ hasText: `${n} of 3` }).waitFor()
    // Playwright clicks auto-scroll. Check bounds and hit targets before interacting.
    async function reachable() {
      for (const id of ['back', 'play', 'forward']) {
        assert.ok(await $(id).evaluate(button => {
          const { left, top, right, bottom } = button.getBoundingClientRect()
          return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight &&
            button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
        }), `${id} unreachable at ${width}px`)
      }
    }
    await page.goto(origin)
    await page.locator('article .active').waitFor()
    await $('file').setInputFiles({ name: 'layout.pdf', mimeType: 'application/pdf', buffer })
    await at(1)
    await reachable()
    await page.evaluate(() => document.fonts.ready.then(() => scrollTo(0, document.documentElement.scrollHeight)))
    assert.ok(await page.evaluate(() => scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 1))
    await reachable()
    await $('forward').click()
    await at(3)
    await $('pages').getByText('Passengers stepped ashore.').waitFor()
    await reachable()
    await $('back').click()
    await at(1)
    await $('chapter').click()
    await $('destination').fill('2')
    await $('destination').press('Enter')
    await at(2)
    await $('scanNote').filter({ hasText: 'No text' }).waitFor()
    await reachable()
    await $('options').click()
    await $('settingsPanel').waitFor()
    for (const id of ['models', 'model', 'recognize']) assert.equal(await $(id).isVisible(), false, id)
    await page.locator('#scans > summary').click()
    const canvas = page.locator('#facsimile canvas')
    assert.equal(await canvas.count(), 0)
    await $('original').click()
    await canvas.waitFor()
    assert.deepEqual(errors, [])
    await page.close()
  }
} finally {
  await browser.close()
}
