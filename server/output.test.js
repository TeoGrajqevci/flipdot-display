// Run with: npm test
import { test, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createOutput, FRAME_INTERVAL_MS } from './output.js'

afterEach(() => mock.timers.reset())

// A 4 × 2 picture with only the top-left dot white.
const raw = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0])

function run(options) {
  mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const shown = []
  const previews = []
  const output = createOutput({
    getFrame: () => raw,
    getSize: () => ({ width: 4, height: 2 }),
    getOptions: () => options,
    show: (frame) => shown.push([...frame]),
    broadcast: (frame) => previews.push([...frame]),
  })
  output.start()
  mock.timers.tick(FRAME_INTERVAL_MS)
  output.close()
  return { panels: shown.at(-1), preview: previews.at(-1), frame: [...output.frame] }
}

test('the flips turn the panels only; the preview is the picture as it plays', () => {
  const { panels, preview, frame } = run({ flipH: true, flipV: true, invert: false, paused: false })
  assert.deepEqual(panels, [0, 0, 0, 0, 0, 0, 0, 1])
  assert.deepEqual(preview, [1, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(frame, preview)
})

test('invert shows on the panels; each page inverts its own preview', () => {
  const { panels, preview } = run({ flipH: false, flipV: false, invert: true, paused: false })
  assert.deepEqual(panels, [0, 1, 1, 1, 1, 1, 1, 1])
  assert.deepEqual(preview, [1, 0, 0, 0, 0, 0, 0, 0])
})
