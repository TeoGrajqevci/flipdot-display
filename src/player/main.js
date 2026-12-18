// The player: runs in a hidden Chrome on the display computer (started by
// server/player.js). It plays the sketch the server asks for and streams its dots
// back, so a sketch keeps playing on the display whoever sent it.
import { DOT_COLUMNS, DOT_ROWS } from '../engine/display-config.js'
import { createSketchSource } from '../engine/sketch-source.js'
import { createFrameSampler, packBits } from '../engine/frame-sampler.js'

const PLAYER_FRAME = 1
const SEND_INTERVAL_MS = 30
const ALIVE_MS = 2000

const token = new URLSearchParams(location.search).get('token')
const stage = document.getElementById('stage')
const statusLine = document.getElementById('status')
const sampler = createFrameSampler(DOT_COLUMNS, DOT_ROWS)
const message = new Uint8Array(5 + Math.ceil((DOT_COLUMNS * DOT_ROWS) / 8))
const view = new DataView(message.buffer)
let socket
let current
let session = 0
let version = 0
let loading = Promise.resolve()
let lastSent = -Infinity
let threshold = 128
let paused = false

function setStatus(text) {
  statusLine.textContent = text
}

function send(data) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(data)
}

function sendJson(data) {
  send(JSON.stringify(data))
}

async function stopCurrent() {
  const playing = current
  current = undefined
  session = 0
  sampler.reset()
  await playing?.destroy()
  stage.replaceChildren()
}

function setOptions(options) {
  if (Number.isFinite(options.threshold)) threshold = options.threshold
  if (typeof options.paused === 'boolean' && options.paused !== paused) {
    paused = options.paused
    current?.pause?.(paused)
  }
}

function load({ session: id, url, width, height, pixelsPerDot = 10, ...options }) {
  setOptions(options)
  // The display size changed: start again with the new grid.
  if (width !== DOT_COLUMNS || height !== DOT_ROWS) {
    location.reload()
    return
  }
  const request = ++version
  loading = loading.then(async () => {
    await stopCurrent()
    if (request !== version) return
    setStatus(`Loading ${url}`)
    try {
      const source = await createSketchSource({
        url,
        width: DOT_COLUMNS * pixelsPerDot,
        height: DOT_ROWS * pixelsPerDot,
        parent: stage,
        isDotTextEnabled: () => true,
        onError(error) {
          if (session === id) sendJson({ type: 'error', session: id, message: error?.message || String(error) })
        },
      })
      if (request !== version) {
        await source.destroy()
        return
      }
      current = source
      session = id
      if (paused) source.pause(true)
      setStatus(`Playing ${url}`)
      sendJson({ type: 'loaded', session: id })
    } catch (error) {
      if (request === version) {
        setStatus(`Error: ${error?.message}`)
        sendJson({ type: 'error', session: id, message: error?.message || String(error) })
      }
    }
  }).catch((error) => console.error(error))
}

// A key pressed on the page that has control of the display: the sketch gets it as
// if this computer had a keyboard (p5 listens on window: key, code, keyCode).
function pressKey({ kind, key, code, keyCode }) {
  if (!current || (kind !== 'down' && kind !== 'up')) return
  const event = new KeyboardEvent(`key${kind}`, { key, code, bubbles: true, cancelable: true })
  // keyCode and which cannot be set in the constructor.
  Object.defineProperty(event, 'keyCode', { value: keyCode })
  Object.defineProperty(event, 'which', { value: keyCode })
  window.dispatchEvent(event)
  if (kind === 'down' && key.length === 1) {
    const press = new KeyboardEvent('keypress', { key, code, bubbles: true, cancelable: true })
    Object.defineProperty(press, 'keyCode', { value: key.charCodeAt(0) })
    Object.defineProperty(press, 'which', { value: key.charCodeAt(0) })
    window.dispatchEvent(press)
  }
}

function stop() {
  ++version
  loading = loading.then(stopCurrent).then(() => setStatus('Waiting for a sketch')).catch((error) => console.error(error))
}

function tick(time) {
  requestAnimationFrame(tick)
  if (!current || !session || time - lastSent < SEND_INTERVAL_MS) return
  const bits = sampler.sample(current.canvas, threshold)
  if (!bits) return
  lastSent = time
  message[0] = PLAYER_FRAME
  view.setUint32(1, session)
  packBits(bits, message, 5)
  // A copy: the browser may still be sending the previous frame.
  send(message.slice())
}

function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=player&token=${encodeURIComponent(token)}`)
  socket.addEventListener('open', () => setStatus('Connected, waiting for a sketch'))
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return
    let data
    try { data = JSON.parse(event.data) } catch { return }
    if (data.type === 'load') load(data)
    else if (data.type === 'stop') stop()
    else if (data.type === 'options') setOptions(data)
    else if (data.type === 'key') pressKey(data)
    else if (data.type === 'reload') location.reload()
  })
  socket.addEventListener('close', () => {
    setStatus('Disconnected, retrying…')
    stop()
    setTimeout(connect, 1000)
  })
}

// Tells the server this page is alive even when no sketch plays. A sketch stuck in
// an endless loop blocks this too, and the server then restarts the player.
setInterval(() => sendJson({ type: 'alive' }), ALIVE_MS)
requestAnimationFrame(tick)
connect()
