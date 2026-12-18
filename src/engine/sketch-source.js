import p5 from 'p5'
import { loadSketch } from './sketch-loader.js'
import { installDotText } from './dot-text.js'

export async function createSketchSource({ url, width, height, parent, signal, isDotTextEnabled, onError }) {
  const instantiate = await loadSketch(url, { signal })
  signal?.throwIfAborted()
  let drawing
  let canvas
  let sourceWidth = width
  let sourceHeight = height
  let removeDotText
  let destroyed = false
  let destruction
  let ready = false
  let wasLooping = true
  let paused = false
  let resolveReady
  let rejectReady
  const started = new Promise((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  function fail(error) {
    if (destroyed) return
    drawing?.noLoop()
    if (!ready) rejectReady(error)
    else onError?.(error)
  }

  function destroy() {
    if (destruction) return destruction
    destroyed = true
    signal?.removeEventListener('abort', abort)
    if (drawing) {
      drawing.hitCriticalError = true
      drawing.noLoop()
    }
    removeDotText?.()
    removeDotText = undefined
    destruction = Promise.resolve(drawing?.remove())
    return destruction
  }

  function abort() {
    rejectReady(signal.reason || new DOMException('Sketch loading was cancelled.', 'AbortError'))
    void destroy()
  }

  try {
    drawing = new p5((p) => {
      const createCanvas = p.createCanvas.bind(p)
      p.createCanvas = (_width, _height, ...options) => {
        if (destroyed) throw new DOMException('Sketch was stopped.', 'AbortError')
        // The display owns the dimensions, including for pasted p5 examples.
        // Reuse its renderer so the overlay and text adapter keep the same source.
        if (canvas) return p._renderer
        const renderer = createCanvas(sourceWidth, sourceHeight, ...options)
        canvas = renderer.elt
        canvas.dataset.sourceType = 'sketch'
        return renderer
      }
      const methods = new WeakMap()
      const scope = new Proxy(p, {
        get(target, key) {
          const value = Reflect.get(target, key, target)
          if (typeof value !== 'function') return value
          if (!methods.has(value)) methods.set(value, (...args) => {
            if (destroyed) throw new DOMException('Sketch was stopped.', 'AbortError')
            return value.apply(target, args)
          })
          return methods.get(value)
        },
      })
      const student = instantiate(scope)
      if (!student.setup && !student.draw) throw new Error('This sketch needs a setup() or draw() function.')
      p.setup = async () => {
        if (destroyed) return
        try {
          const renderer = p.createCanvas(sourceWidth, sourceHeight)
          removeDotText = installDotText(p, isDotTextEnabled, renderer)
          await student.setup?.()
          // Later p5 calls from a cancelled setup are rejected by its isolated scope.
          if (destroyed) return
          ready = true
          resolveReady()
        } catch (error) {
          p.hitCriticalError = true
          fail(error)
        }
      }
      p.draw = () => {
        if (destroyed) return
        try {
          const result = student.draw?.()
          return result?.catch ? result.catch(fail) : result
        } catch (error) {
          fail(error)
        }
      }
      for (const [name, callback] of Object.entries(student)) {
        if (name === 'setup' || name === 'draw' || !callback) continue
        p[name] = (...args) => {
          if (destroyed) return
          try { return callback(...args) } catch (error) { fail(error) }
        }
      }
    }, parent)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    await started
    signal?.throwIfAborted()
  } catch (error) {
    await destroy()
    throw error
  }

  return {
    canvas,
    resize(nextWidth, nextHeight) {
      if (destroyed || (drawing.width === nextWidth && drawing.height === nextHeight)) return
      sourceWidth = nextWidth
      sourceHeight = nextHeight
      // Keep setup-only drawings visible when the controls or viewport resize.
      let snapshot
      if (!drawing.isLooping()) {
        snapshot = document.createElement('canvas')
        snapshot.width = canvas.width
        snapshot.height = canvas.height
        snapshot.getContext('2d').drawImage(canvas, 0, 0)
      }
      drawing.resizeCanvas(nextWidth, nextHeight, true)
      if (snapshot) drawing.drawingContext.drawImage(snapshot, 0, 0, nextWidth, nextHeight)
      void drawing.redraw()
    },
    redraw() {
      if (!destroyed && !drawing.isLooping()) void drawing.redraw()
    },
    // Pauses the animation; a sketch that had stopped itself (noLoop) stays stopped.
    pause(value) {
      if (destroyed || Boolean(value) === paused) return
      paused = Boolean(value)
      if (paused) {
        wasLooping = drawing.isLooping()
        drawing.noLoop()
      } else if (wasLooping) {
        drawing.loop()
      }
    },
    destroy,
  }
}
