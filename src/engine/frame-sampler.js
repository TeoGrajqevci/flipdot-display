// Turns a canvas into the dots of the display (one 0/1 per dot, row by row), with the
// same sampling and threshold as the on-screen simulation.
import { dotTarget } from './flip-dot-state.js'

export function createFrameSampler(columns, rows) {
  const sampler = document.createElement('canvas')
  sampler.width = columns
  sampler.height = rows
  const context = sampler.getContext('2d', { willReadFrequently: true })
  context.imageSmoothingEnabled = false
  const targets = new Uint8Array(columns * rows)

  return {
    sample(canvas, threshold) {
      if (!canvas?.width || !canvas.height) return
      context.clearRect(0, 0, columns, rows)
      context.drawImage(canvas, 0, 0, columns, rows)
      const pixels = context.getImageData(0, 0, columns, rows).data
      for (let i = 0; i < targets.length; i++) targets[i] = dotTarget(pixels, i * 4, targets[i], threshold)
      return targets
    },
    reset() {
      targets.fill(0)
    },
  }
}

// 8 dots per byte, first dot in the highest bit (same as server/frames.js).
export function packBits(bits, target, offset = 0) {
  target.fill(0, offset)
  for (let i = 0; i < bits.length; i++) if (bits[i]) target[offset + (i >> 3)] |= 128 >> (i & 7)
  return target
}

export function unpackBits(bytes, target) {
  for (let i = 0; i < target.length; i++) target[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1
  return target
}
