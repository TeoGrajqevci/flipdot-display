// The display's clock: 25 times a second it takes the current frame of what plays,
// applies the options chosen on the page (flips, invert, pause) and sends it to the
// panels. Every page gets the frame before flips and invert, as the live preview: the
// panels hang upside down, so the flips only put them upright, and each page applies
// the invert it shows (yours, or the display's when you have control).
import { sameFrame } from './frames.js'
import { transformFrame } from '../src/engine/transform.js'

// Each USB adapter needs about 33 ms to send a frame at 57600 baud.
export const FRAME_INTERVAL_MS = 40
// Unchanged frames are sent again now and then, in case an adapter missed one.
const REFRESH_MS = 2000

export function createOutput({ getFrame, getSize, getOptions, show, broadcast }) {
  // The frame from what plays, before the options, and the frame last shown.
  let raw
  let last
  let lastPreview
  let lastShown = 0
  let timer

  function tick() {
    const { width, height } = getSize()
    const count = width * height
    const options = getOptions()
    // Paused: what plays is not asked for new frames, so a video waits where it is.
    if (!options.paused) {
      let frame
      try { frame = getFrame() } catch { frame = undefined }
      if (frame?.length === count) raw = frame
    }
    if (raw?.length !== count) raw = new Uint8Array(count)
    const frame = transformFrame(raw, width, height, options)
    const changed = !sameFrame(frame, last)
    if (!changed && Date.now() - lastShown < REFRESH_MS) return
    last = frame
    lastShown = Date.now()
    show(frame)
    if (!changed || sameFrame(raw, lastPreview)) return
    lastPreview = Uint8Array.from(raw)
    broadcast(lastPreview)
  }

  return {
    start() {
      if (!timer) timer = setInterval(tick, FRAME_INTERVAL_MS)
    },
    // The preview of the display right now, for pages that just connected.
    get frame() { return lastPreview },
    close() {
      clearInterval(timer)
      timer = undefined
    },
  }
}
