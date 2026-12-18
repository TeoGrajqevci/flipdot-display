// Real hardware contact recordings; source and MIT license are in public/audio/.
const CLICK_PITCH_SEMITONES = 15

async function prepareRecording(decoded, sampleRate) {
  const rate = 2 ** (CLICK_PITCH_SEMITONES / 12)
  const duration = decoded.duration / rate
  const offline = new OfflineAudioContext(1, Math.ceil((duration + 0.012) * sampleRate), sampleRate)
  const player = offline.createBufferSource()
  player.buffer = decoded
  player.playbackRate.value = rate
  const highPass = offline.createBiquadFilter()
  highPass.type = 'highpass'
  highPass.frequency.value = 220
  highPass.Q.value = Math.SQRT1_2
  const lowPass = offline.createBiquadFilter()
  lowPass.type = 'lowpass'
  lowPass.frequency.value = 7200
  lowPass.Q.value = Math.SQRT1_2
  player.connect(highPass).connect(lowPass).connect(offline.destination)
  player.start(0)
  const rendered = await offline.startRendering()
  const samples = new Float32Array(rendered.getChannelData(0))
  // The asset already has edge fades. Only taper the otherwise-silent filter
  // tail here, rather than applying another envelope across the contact.
  const release = Math.ceil(0.004 * sampleRate)
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const fadeOut = Math.sin(Math.min(1, (samples.length - 1 - i) / release) * Math.PI / 2) ** 2
    samples[i] *= fadeOut
    peak = Math.max(peak, Math.abs(samples[i]))
  }
  // Filtering can overshoot slightly; reserve headroom without clipping peaks.
  if (peak > 0.55) for (let i = 0; i < samples.length; i++) samples[i] *= 0.55 / peak
  return samples
}

async function loadSamples(context) {
  return Promise.all(Array.from({ length: 8 }, async (_, variant) => {
    const url = `${import.meta.env.BASE_URL}audio/flip-dot-${variant + 1}.wav`
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load flip-dot recording: ${response.status}`)
    const decoded = await context.decodeAudioData(await response.arrayBuffer())
    const recording = await prepareRecording(decoded, context.sampleRate)
    let peak = 0
    const remainingPeak = new Float32Array(recording.length)
    for (let i = recording.length - 1; i >= 0; i--) {
      peak = Math.max(peak, Math.abs(recording[i]))
      remainingPeak[i] = peak
    }
    return { samples: recording, peak, remainingPeak }
  }))
}

export function createFlipDotSound() {
  let context
  let mixer
  let initialization
  let enabled = true
  let destroyed = false

  return {
    async unlock() {
      if (destroyed) return
      if (!context) context = new AudioContext({ latencyHint: 'interactive' })
      // Resume inside the user gesture, before awaiting the worklet download.
      const resumed = context.resume()
      if (!initialization) {
        initialization = Promise.all([
          context.audioWorklet.addModule(new URL('./flip-dot-audio-worklet.js', import.meta.url)),
          loadSamples(context),
        ]).then(([, samples]) => {
          if (destroyed) return
          mixer = new AudioWorkletNode(context, 'flip-dot-mixer', {
            numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
          })
          mixer.port.postMessage({ type: 'init', samples, enabled })
          mixer.connect(context.destination)
        }).catch((error) => {
          initialization = undefined
          throw error
        })
      }
      await Promise.all([resumed, initialization])
    },
    play(events, columns) {
      // Never queue old flips while muted, suspended, or waiting for a gesture.
      if (!enabled || !mixer || context.state !== 'running' || document.hidden) return
      // The recording already contains the mechanical contact: play it once at
      // the physical stop, without layering a second artificial actuator click.
      const contacts = events.filter((event) => event.kind === 1)
      if (contacts.length) mixer.port.postMessage({ type: 'impacts', events: contacts, columns })
    },
    setEnabled(value) {
      enabled = Boolean(value)
      mixer?.port.postMessage({ type: 'enabled', enabled })
    },
    destroy() {
      destroyed = true
      mixer?.disconnect()
      mixer?.port.close()
      if (context && context.state !== 'closed') void context.close()
    },
  }
}
