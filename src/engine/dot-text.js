import { DOT_COLUMNS, DOT_ROWS } from './display-config.js'

const SAMPLES = 8
const COVERAGE = 0.3

export function installDotText(p, isEnabled, renderer) {
  const descriptor = Object.getOwnPropertyDescriptor(p, 'text')
  const originalText = p.text.bind(p)
  const existingMain = document.querySelector('main')
  const mask = p.createGraphics(DOT_COLUMNS * SAMPLES, DOT_ROWS * SAMPLES)
  mask.pixelDensity(1)
  const maskParent = mask.canvas.parentElement
  mask.canvas.remove()
  // p5 creates a <main> for graphics buffers; an empty one would shift the layout.
  if (!existingMain && maskParent?.tagName === 'MAIN' && !maskParent.childNodes.length) {
    maskParent.remove()
  }
  const cache = new Map()
  const clearCache = () => cache.clear()
  document.fonts.addEventListener('loadingdone', clearCache)

  function cellsFor(value, x, y, box, stroke) {
    const context = p.drawingContext
    const transform = context.getTransform()
    const { textFont, font, ...properties } = p.textProperties()
    const key = JSON.stringify([
      value, x, y, box, properties, context.font,
      p.width, p.height, context.canvas.width, context.canvas.height,
      [...transform.toFloat64Array()], renderer.states.rectMode,
      stroke, stroke && [context.lineWidth, context.lineJoin, context.miterLimit],
    ])
    if (cache.has(key)) return cache.get(key)

    mask.clear()
    // Let p5 lay out the chosen font, including loaded fonts, wrapping and alignment.
    mask.textFont(p.textFont())
    mask.textProperties(properties)
    mask.rectMode(renderer.states.rectMode)
    if (stroke) {
      mask.noFill()
      mask.stroke(255)
      mask.strokeWeight(context.lineWidth)
      mask.drawingContext.lineJoin = context.lineJoin
      mask.drawingContext.miterLimit = context.miterLimit
    } else {
      mask.noStroke()
      mask.fill(255)
    }
    const sx = mask.width / context.canvas.width
    const sy = mask.height / context.canvas.height
    mask.drawingContext.setTransform(
      transform.a * sx, transform.b * sy,
      transform.c * sx, transform.d * sy,
      transform.e * sx, transform.f * sy,
    )
    mask.drawingContext.font = context.font
    mask.text(value, x, y, ...box)

    // Measure the whole dot cell, instead of a single point that can miss a stem.
    // Each result addresses exactly one physical dot; there is no enlarged alphabet.
    const pixels = mask.drawingContext.getImageData(0, 0, mask.width, mask.height).data
    const cells = []
    const threshold = 255 * SAMPLES * SAMPLES * COVERAGE
    for (let row = 0; row < DOT_ROWS; row++) {
      for (let column = 0; column < DOT_COLUMNS; column++) {
        let coverage = 0
        for (let dy = 0; dy < SAMPLES; dy++) {
          let index = ((row * SAMPLES + dy) * mask.width + column * SAMPLES) * 4 + 3
          for (let dx = 0; dx < SAMPLES; dx++, index += 4) coverage += pixels[index]
        }
        if (coverage >= threshold) cells.push([column, row])
      }
    }
    if (cache.size >= 32) cache.delete(cache.keys().next().value)
    cache.set(key, cells)
    return cells
  }

  const text = (value, x, y, ...box) => {
    if (!isEnabled()) return originalText(value, x, y, ...box)
    const context = p.drawingContext
    const states = renderer.states
    const layers = []
    if (states.strokeColor && states.strokeSet) {
      layers.push([cellsFor(value, x, y, box, true), context.strokeStyle])
    }
    if (states.fillColor) {
      layers.push([cellsFor(value, x, y, box, false), states.fillSet ? context.fillStyle : '#000'])
    }
    // The mask already includes translate/rotate/scale. Paint in display coordinates.
    p.push()
    try {
      p.resetMatrix()
      const cellWidth = p.width / DOT_COLUMNS
      const cellHeight = p.height / DOT_ROWS
      for (const [cells, color] of layers) {
        context.fillStyle = color
        for (const [column, row] of cells) {
          context.fillRect(column * cellWidth, row * cellHeight, cellWidth, cellHeight)
        }
      }
    } finally {
      p.pop()
    }
    return p
  }

  // Work with both an instance method and p5's configurable, read-only globals.
  Object.defineProperty(p, 'text', {
    configurable: true, enumerable: true, writable: true, ...descriptor, value: text,
  })
  return () => {
    if (descriptor) Object.defineProperty(p, 'text', descriptor)
    else delete p.text
    document.fonts.removeEventListener('loadingdone', clearCache)
    mask.remove()
    cache.clear()
  }
}
