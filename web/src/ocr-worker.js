// Appended to the TesseractCore browser script by build-ocr.mjs.
self.onmessage = async ({ data: { image, wasm, model, width, height } }) => {
  try {
    const core = await TesseractCore({
      wasmBinary: wasm,
      TesseractProgress: percent => self.postMessage({ percent: Math.round(percent) })
    })
    const weights = new Blob([model]).stream().pipeThrough(new DecompressionStream('gzip'))
    core.FS.writeFile('eng.traineddata', new Uint8Array(await new Response(weights).arrayBuffer()))
    core.FS.writeFile('/input', new Uint8Array(await image.arrayBuffer()))

    const api = new core.TessBaseAPI()
    if (api.Init(null, 'eng', 1) !== 0) throw new Error('Could not initialize the English model.')
    if (api.SetImageFile(1, 0) !== 0) throw new Error('Could not decode the page image.')
    const text = api.GetUTF8Text().trim()
    const lines = []
    if (width && height && text) {
      // TSV level 4 is a line rectangle, followed by level 5 words.
      for (const row of api.GetTSVText(0).split('\n')) {
        const cells = row.split('\t')
        if (cells[0] === '4') {
          const [x, y, w, h] = cells.slice(6, 10).map(Number)
          lines.push({ text: '', left: x / width, right: (x + w) / width, y: (y + h / 2) / height, height: h / height })
        } else if (cells[0] === '5' && lines.length && cells[11]) {
          const line = lines.at(-1)
          line.text += (line.text ? ' ' : '') + cells[11]
        }
      }
    }
    api.End()
    core.destroy(api)
    self.postMessage({ text, lines: lines.filter(line => line.text) })
  } catch (error) {
    self.postMessage({ error: error.message || 'Unable to recognize this page.' })
  }
}
