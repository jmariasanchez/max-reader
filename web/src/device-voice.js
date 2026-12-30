// Offer an explicit, download-free escape hatch. Never pass a book to the
// browser's unspecified default voice, which may be a network service.
export function localVoice(lang) {
  try {
    const voices = window.speechSynthesis?.getVoices().filter(voice =>
      voice.localService === true && voice.lang.toLowerCase().split(/[-_]/)[0] === lang)
    return voices?.find(voice => voice.default) || voices?.[0]
  } catch { return undefined }
}

export class DeviceSpeaker {
  #readyAt = 0

  // Mobile implementations disagree on whether pause() cancels an utterance.
  // Hold our own cursor and restart at the last reported word or passage.
  async play(voice, passages, signal, rate, started) {
    if (!voice?.localService) throw Error('No matching local voice. Choose a reader voice instead.')
    for (const passage of passages) {
      signal.throwIfAborted()
      await new Promise((resolve, reject) => {
        let current, offset = 0, timer
        const cancel = () => {
          clearTimeout(timer)
          if (!current) return
          current = null
          // WebKit can end a replacement utterance without starting it while
          // the native synthesizer is still shutting down the previous one.
          if (speechSynthesis.speaking) this.#readyAt = performance.now() + 120
          speechSynthesis.cancel()
        }
        const finish = error => {
          signal.removeEventListener('abort', abort)
          clearTimeout(timer)
          this.pause = null
          if (error) { cancel(); reject(error) }
          else { current = null; resolve() }
        }
        const abort = () => finish(signal.reason)
        const stalled = () => finish(Error('The device voice stopped responding. Tap Play to use the reader voice.'))
        const speak = () => {
          const wait = this.#readyAt - performance.now()
          if (wait > 0) { timer = setTimeout(speak, Math.ceil(wait)); return }
          try {
            let began = false
            const from = offset
            const line = current = new SpeechSynthesisUtterance(passage.text.slice(from))
            line.voice = voice
            line.lang = voice.lang
            line.rate = rate()
            line.onboundary = e => {
              if (line === current && e.charIndex >= 0 && e.charIndex < line.text.length) offset = from + e.charIndex
            }
            line.onstart = () => {
              if (line !== current) return
              began = true
              clearTimeout(timer)
              timer = setTimeout(stalled, 15000 + line.text.length * 250 / line.rate)
              try { started(passage.position, passage.end) } catch (error) { finish(error) }
            }
            line.onend = () => { if (line === current) began ? finish() : stalled() }
            line.onerror = () => { if (line === current) stalled() }
            timer = setTimeout(stalled, 8000)
            speechSynthesis.speak(line)
          } catch (error) { finish(error) }
        }
        signal.addEventListener('abort', abort, { once: true })
        this.pause = paused => paused ? cancel() : speak()
        speak()
      })
    }
  }
}
