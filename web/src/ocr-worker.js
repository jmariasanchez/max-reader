// Appended to the TesseractCore browser script by build-ocr.mjs.
self.onmessage = async ({ data: { image, wasm, model } }) => {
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
    api.End()
    core.destroy(api)
    self.postMessage({ text })
  } catch (error) {
    self.postMessage({ error: error.message || 'Unable to recognize this page.' })
  }
}
