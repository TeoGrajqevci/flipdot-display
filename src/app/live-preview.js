// The preview on the page: draws a frame of dots (one 0/1 per dot), either the
// frames the display server sends to the panels, or your own file played on this
// computer, with the same flip-dot simulation.
import { DOT_COLUMNS as COLUMNS, DOT_ROWS as ROWS } from '../engine/display-config.js'
import { createShaderOverlay } from '../engine/shader-overlay.js'
import { unpackBits } from '../engine/frame-sampler.js'

export function createLivePreview(stage, { effect = true, onImpacts } = {}) {
  // The grid when the preview is made: a new format makes a new preview.
  const DOT_COLUMNS = COLUMNS
  const DOT_ROWS = ROWS
  const canvas = document.createElement('canvas')
  stage.prepend(canvas)
  const context = canvas.getContext('2d', { alpha: false })
  const bits = new Uint8Array(DOT_COLUMNS * DOT_ROWS)
  let overlay
  let enabled = effect

  try {
    overlay = createShaderOverlay(canvas, stage, { onImpacts })
    overlay.setEnabled(enabled)
  } catch (error) {
    console.error('The flip-dot effect is unavailable in this browser.', error)
  }

  function draw() {
    const width = canvas.width
    const height = canvas.height
    context.fillStyle = '#000'
    context.fillRect(0, 0, width, height)
    const cellWidth = width / DOT_COLUMNS
    const cellHeight = height / DOT_ROWS
    // The 3D effect reads whole cells; without it, round dots look closer to the panels.
    const round = !(overlay && enabled)
    const radius = Math.min(cellWidth, cellHeight) * 0.42
    context.fillStyle = '#fff'
    context.beginPath()
    for (let row = 0; row < DOT_ROWS; row++) {
      for (let column = 0; column < DOT_COLUMNS; column++) {
        if (!bits[row * DOT_COLUMNS + column]) continue
        if (round) {
          const x = (column + 0.5) * cellWidth
          const y = (row + 0.5) * cellHeight
          context.moveTo(x + radius, y)
          context.arc(x, y, radius, 0, Math.PI * 2)
        } else {
          context.rect(column * cellWidth, row * cellHeight, Math.ceil(cellWidth), Math.ceil(cellHeight))
        }
      }
    }
    context.fill()
  }

  function resize() {
    const cssWidth = Math.max(1, Math.floor(stage.clientWidth))
    const cssHeight = Math.max(1, Math.floor(cssWidth * DOT_ROWS / DOT_COLUMNS))
    const density = Math.min(2, window.devicePixelRatio || 1)
    canvas.style.width = `${cssWidth}px`
    canvas.style.height = `${cssHeight}px`
    canvas.width = Math.round(cssWidth * density)
    canvas.height = Math.round(cssHeight * density)
    draw()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(stage)
  resize()

  return {
    // A frame from the server: packed, 8 dots per byte.
    setFrame(packed) {
      if (packed.length !== Math.ceil(bits.length / 8)) return
      unpackBits(packed, bits)
      draw()
    },
    // The original picture (a canvas), without dots: when the flip-dot effect is off.
    setImage(source, { invert = false } = {}) {
      if (!source?.width || !source?.height) return
      context.drawImage(source, 0, 0, canvas.width, canvas.height)
      if (!invert) return
      context.globalCompositeOperation = 'difference'
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.globalCompositeOperation = 'source-over'
    },
    // A frame made on this page.
    setBits(next) {
      if (next.length !== bits.length) return
      bits.set(next)
      draw()
    },
    setEffect(value) {
      enabled = Boolean(value)
      overlay?.setEnabled(enabled)
      draw()
    },
    get hasEffect() { return Boolean(overlay) },
    destroy() {
      observer.disconnect()
      overlay?.destroy()
      canvas.remove()
    },
  }
}
