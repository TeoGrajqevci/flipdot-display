// Fixed-gain voices preserve each recorded decay. New clicks share available
// headroom; they never duck, compress, or interrupt a click already playing.
class FlipDotMixer extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = []
    this.voices = Array.from({ length: 64 }, () => ({ active: false }))
    this.enabled = false
    this.fade = 0
    this.port.onmessage = ({ data }) => {
      if (data.type === 'init') {
        this.samples = data.samples
        this.enabled = data.enabled
      } else if (data.type === 'enabled') {
        this.enabled = data.enabled
      } else if (data.type === 'impacts' && this.enabled && this.samples.length) {
        this.addImpacts(data.events, data.columns)
      }
    }
  }

  addImpacts(events, columns) {
    const free = this.voices.filter((voice) => !voice.active)
    const count = Math.min(free.length, events.length)
    if (!count) return
    let reserved = 0
    for (const voice of this.voices) {
      if (voice.active) reserved += voice.gain * (voice.remainingPeak[Math.max(0, voice.position)] || 0)
    }
    // Sample an overloaded batch evenly rather than queuing contacts or stealing
    // voices. The sum of all possible remaining peaks stays below 0.12.
    const selected = []
    let requested = 0
    for (let i = 0; i < count; i++) {
      const event = events[Math.floor(i * events.length / count)]
      const bank = this.samples[(event.index * 13) % this.samples.length]
      const gain = 0.07 * Math.max(0, Math.min(1, event.strength))
      selected.push({ event, bank, gain })
      requested += gain * bank.peak
    }
    const scale = Math.min(1, Math.max(0, 0.12 - reserved) / Math.max(requested, 0.000001))
    if (scale <= 0) return
    for (let i = 0; i < count; i++) {
      const { event, bank, gain } = selected[i]
      this.addImpact(free[i], event, columns, bank, gain * scale)
    }
  }

  addImpact(voice, event, columns, bank, gain) {
    const pan = columns > 1 ? ((event.index % columns) / (columns - 1) - 0.5) * 1.1 : 0
    const stagger = ((event.index * 73) % 127) / 127 * 0.0015
    Object.assign(voice, {
      active: true, sample: bank.samples, remainingPeak: bank.remainingPeak, gain,
      position: -Math.round((0.003 + stagger + Math.min(0.035, event.delay)) * sampleRate),
      left: Math.sqrt((1 - pan) / 2), right: Math.sqrt((1 + pan) / 2),
    })
  }

  process(inputs, outputs) {
    const [left, right] = outputs[0]
    if (!right) return true
    const fadeStep = 1 / (sampleRate * 0.012)
    for (let i = 0; i < left.length; i++) {
      this.fade += Math.max(-fadeStep, Math.min(fadeStep, (this.enabled ? 1 : 0) - this.fade))
      let l = 0, r = 0
      for (const voice of this.voices) {
        if (!voice.active) continue
        if (!this.enabled && this.fade <= 0) {
          voice.active = false
          continue
        }
        const position = voice.position++
        if (position < 0) continue
        if (position >= voice.sample.length) {
          voice.active = false
          continue
        }
        const value = voice.sample[position] * voice.gain
        l += value * voice.left
        r += value * voice.right
      }
      left[i] = l * this.fade
      right[i] = r * this.fade
    }
    return true
  }
}

registerProcessor('flip-dot-mixer', FlipDotMixer)
