class ReaderOutput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = 0
    this.rate = 1
    this.port.onmessage = ({ data }) => {
      if (data.stop) this.stopped = true
      else if (data.rate) this.rate = data.rate
      else if (data.end) this.end = true
      else this.queue.push(data)
    }
  }
  process(_, outputs) {
    if (this.stopped) return false
    const out = outputs[0][0]
    for (let i = 0; i < out.length; i++) {
      const chunk = this.queue[0]
      if (!chunk) {
        if (!this.end) break
        this.port.postMessage('drained')
        return false
      }
      if (!this.started) {
        this.started = true
        this.port.postMessage('start')
      }
      const k = Math.floor(this.offset)
      const next = chunk[k + 1] ?? this.queue[1]?.[0] ?? chunk[k]
      out[i] = chunk[k] + (next - chunk[k]) * (this.offset - k)
      this.offset += this.rate * 24000 / sampleRate
      if (this.offset >= chunk.length) {
        this.offset -= chunk.length
        this.queue.shift()
      }
    }
    return true
  }
}
registerProcessor('reader-output', ReaderOutput)
