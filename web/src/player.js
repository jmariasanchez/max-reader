// Voice PCM is always 24 kHz. Each 16 ms synthesis hop advances an independent
// input clock. Matching within +/-7 ms changes the splice, never the clock.
const HOP = 384, OVERLAP = 288, SEARCH = 168
const HISTORY = HOP + SEARCH, LOOKAHEAD = HOP * 2.5

class ReaderOutput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.input = new Float32Array(HISTORY + LOOKAHEAD + 1)
    this.tail = new Float32Array(OVERLAP)
    this.hop = new Float32Array(HOP)
    this.position = this.size = this.overlap = 0
    this.phase = this.count = 0
    this.offset = 0
    this.rate = 1
    this.peak = this.meterFrames = this.waitFrames = 0
    this.notice = 'start'
    this.port.onmessage = ({ data }) => {
      if (this.stopped) return
      if (data.stop) {
        this.stopped = true
        this.first = this.last = null
      } else if (Number.isFinite(data.rate)) {
        this.rate = Math.min(2.5, Math.max(0.5, data.rate))
        if (data.meter) this.meter = true
      } else if (data.end) this.end = true
      else if (data.length || Number.isFinite(data.boundary)) {
        const item = { data }
        if (this.last) this.last.next = item
        else this.first = item
        this.last = item
      }
    }
  }

  pop() {
    this.first = this.first.next
    if (!this.first) this.last = null
    this.offset = 0
  }

  // Keep a fixed window across arbitrary chunk splits. Never read through a
  // passage marker: even the last, short hop must use only this passage's PCM.
  fill() {
    const drop = Math.floor(this.position) - HISTORY
    if (drop > 0) {
      this.input.copyWithin(0, drop, this.size)
      this.size -= drop
      this.position -= drop
    }
    while (this.first?.data.length && this.size < this.input.length) {
      const pcm = this.first.data
      const n = Math.min(pcm.length - this.offset, this.input.length - this.size)
      for (let i = 0; i < n; i++) this.input[this.size++] = pcm[this.offset++]
      if (this.offset === pcm.length) this.pop()
    }
  }

  // Normalized correlation, first at a coarse stride then around the winner.
  match(center, length, latest) {
    const lo = Math.max(0, center - SEARCH), hi = Math.min(latest, center + SEARCH)
    let energy = 0
    for (let i = 0; i < length; i += 3) energy += this.tail[i] ** 2
    if (energy < 1e-10) return center
    let best = center, score = -Infinity
    for (let step = 3; step >= 1; step -= 2) {
      const from = step === 3 ? lo : Math.max(lo, best - 2)
      const to = step === 3 ? hi : Math.min(hi, best + 2)
      for (let j = from; j <= to; j += step) {
        let dot = 0, power = 0
        for (let i = 0; i < length; i += 3) {
          const x = this.input[j + i]
          dot += x * this.tail[i]
          power += x * x
        }
        const similarity = dot / Math.sqrt(energy * power + 1e-20) - 0.02 * Math.abs(j - center) / SEARCH
        if (similarity > score) { score = similarity; best = j }
      }
    }
    return best
  }

  prepare() {
    this.fill()
    while (this.position >= this.size && this.first) {
      this.notice = this.first.data
      this.pop()
      this.position = this.size = this.overlap = 0
      this.fill()
    }
    const left = this.size - this.position
    if (!left || (this.rate !== 1 && !this.end && !this.first && left < LOOKAHEAD)) return false

    // Fractional advances can leave a rounding residue at the very last sample.
    const remaining = Math.max(1, Math.ceil(left / this.rate - 1e-7))
    this.count = Math.min(HOP, remaining)
    const blend = Math.min(this.count, this.overlap)
    const fade = blend === this.count ? OVERLAP : blend
    // At slow rates leave room for the next splice, even near the end.
    const reserve = Math.min(OVERLAP, remaining - this.count)
    const latest = Math.max(0, this.size - this.count - reserve)
    let start = Math.min(Math.round(this.position), latest)
    if (blend && this.rate !== 1) start = this.match(start, blend, latest)
    for (let i = 0; i < this.count; i++) {
      // Only a sub-hop clip at slow speed can be shorter than its output.
      const x = this.input[(start + i) % this.size]
      this.hop[i] = i < blend ? this.tail[i] + (x - this.tail[i]) * (i / fade) : x
    }
    this.overlap = this.rate === 1 ? 0 : Math.max(0, Math.min(OVERLAP, this.size - start - this.count))
    for (let i = 0; i < this.overlap; i++) this.tail[i] = this.input[start + this.count + i]
    this.position = remaining <= HOP ? this.size : this.position + HOP * this.rate
    return true
  }

  process(_, outputs) {
    if (this.stopped) return false
    const out = outputs[0][0]
    for (let i = 0; i < out.length; i++) {
      while (this.phase >= this.count) {
        this.phase -= this.count
        this.count = 0
        if (!this.prepare()) {
          if (!this.end) {
            // A slow voice can run out of queued PCM. Tell the UI that the
            // graph is still alive without claiming to have played a sample.
            if (this.meter && (this.waitFrames += out.length - i) >= sampleRate / 2) {
              this.port.postMessage({ level: 0, waiting: true })
              this.waitFrames = 0
            }
            return true
          }
          this.port.postMessage('drained')
          this.stopped = true
          return false
        }
        this.waitFrames = 0
      }
      if (this.notice) {
        this.port.postMessage(this.notice)
        this.notice = null
      }
      // The device output clock runs independently of the 24 kHz voice.
      const k = Math.floor(this.phase), x = this.hop[k]
      out[i] = k === this.phase || k + 1 === this.count ? x : x + (this.hop[k + 1] - x) * (this.phase - k)
      if (this.meter) {
        this.peak = Math.max(this.peak, Math.abs(out[i]))
        if (++this.meterFrames >= sampleRate / 10) {
          this.port.postMessage({ level: this.peak })
          this.peak = this.meterFrames = 0
        }
      }
      this.phase += 24000 / sampleRate
    }
    return true
  }
}
registerProcessor('reader-output', ReaderOutput)
