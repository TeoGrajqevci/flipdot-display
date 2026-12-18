// The page. One page at a time can take control of the display.
// - "take control of display" not ticked: nothing you do changes the display. A file
//   you drop or choose plays on your screen only, and the options (flips, invert,
//   threshold, pause) change only that. Without a file of yours, the screen shows
//   the display, live.
// - ticked: the screen shows the display, live. What you drop or choose is sent to it,
//   and the options change it. Ticking it sends the file and the options you were
//   trying. If somebody else ticks it, you lose control.
import './style.css'
import { DOT_COLUMNS, DOT_ROWS, DISPLAY_OFFLINE, DISPLAY_LAYOUTS, DISPLAY_LAYOUT, setDotGrid } from '../engine/display-config.js'
import { sources as initialLibrary } from '../engine/source-catalog.js'
import { createSketchSource } from '../engine/sketch-source.js'
import { createVideoSource } from '../engine/video-source.js'
import { createFrameSampler, unpackBits } from '../engine/frame-sampler.js'
import { transformFrame } from '../engine/transform.js'
import { createFlipDotSound } from '../engine/flip-dot-sound.js'
import { createLivePreview } from './live-preview.js'
import { createServerLink } from './server-link.js'
import { installDrop, isPlayable } from './drop.js'
import { api, setClientId, uploadFile } from './api.js'

const $ = (id) => document.getElementById(id)
const signal = new AbortController().signal
const on = (target, event, callback) => (typeof target === 'string' ? $(target) : target).addEventListener(event, callback, { signal })
const CHOOSE_FILE = '__file'
// Sketches play on a canvas of this many pixels per dot, like on the display.
const PIXELS_PER_DOT = 10

let state
let you = {}
let library = initialLibrary
const files = [] // Files dropped or chosen on this page.
let selected // The entry chosen last: a library item or one of `files`.
let sending = false
let link
// Granted by the display server (the checkbox is ticked before the answer comes).
let controlling = false
// Without control, ▷II freezes your screen only (the display goes on).
let previewPaused = false
// The options while you do not have control: they change only your screen.
let localOptions = { flipH: true, flipV: true, invert: true, threshold: 128 }
let messageTimer

// Your file, playing on this computer (while you do not have control).
// `requested` is set at once, `entry` once it plays. `mirror`: it is not your file but
// what the display plays, replayed here because you look at another format.
const local = { source: undefined, entry: undefined, requested: undefined, mirror: false, mirrorKey: null, paused: false, version: 0, queue: Promise.resolve() }
const localStage = document.createElement('div')
localStage.hidden = true
document.body.append(localStage)
let sampler = createFrameSampler(DOT_COLUMNS, DOT_ROWS)
let transformed = new Uint8Array(DOT_COLUMNS * DOT_ROWS)
// The format you chose without control (an index in the display's layouts), or
// undefined: the display's own format.
let localLayout

// --- Options --------------------------------------------------------------------------

const sound = createFlipDotSound()
const makePreview = () => createLivePreview($('live-stage'), {
  effect: $('opt-effect').checked,
  onImpacts: (events, columns) => sound.play(events, columns),
})
let preview = makePreview()
if (!preview.hasEffect) {
  $('opt-effect').checked = false
  $('opt-effect').disabled = true
}

// Flip sounds need an AudioWorklet, which browsers only allow on localhost or https.
if (!window.isSecureContext) {
  $('opt-sound').disabled = true
  $('opt-sound').parentElement.title = 'Sound only plays on the display computer itself.'
}

function updateSound() {
  sound.setEnabled($('opt-effect').checked && $('opt-sound').checked && !document.hidden)
}

async function unlockSound() {
  if (!$('opt-effect').checked || !$('opt-sound').checked) return
  try { await sound.unlock() } catch (error) { console.error('Could not start flip-dot audio:', error) }
}

// The display's options when you have control, otherwise your own.
function currentOptions() {
  return controlling && state?.options ? state.options : localOptions
}

function setOptions(changes) {
  if (!controlling) {
    localOptions = { ...localOptions, ...changes }
    return
  }
  if (state?.options) state.options = { ...state.options, ...changes }
  void api('/api/options', { body: changes }).catch((error) => showMessage(error.message))
}

// --- Messages -------------------------------------------------------------------------

function showMessage(text, { keep = false } = {}) {
  clearTimeout(messageTimer)
  $('message').textContent = text
  if (!keep && text) messageTimer = setTimeout(() => { $('message').textContent = '' }, 6000)
}

// --- What the screen shows ---------------------------------------------------------------

// The screen shows a file played on this page: yours (without control), or what the
// display plays, replayed here (another format, or the original picture).
const showingLocal = () => Boolean(local.source) && (!controlling || local.mirror)
const effectOn = () => $('opt-effect').checked
// The invert the screen shows: yours, or the display's when you have control.
const viewInvert = () => Boolean(currentOptions().invert)
// Files you sent, by the id the display gave them: they can be replayed here.
const sentFiles = new Map()

function closeLocal() {
  const request = ++local.version
  local.requested = undefined
  local.mirror = false
  local.mirrorKey = null
  local.queue = local.queue.then(async () => {
    const source = local.source
    local.source = undefined
    local.entry = undefined
    await source?.destroy()
    if (request === local.version) localStage.replaceChildren()
  }).catch((error) => console.error(error))
  renderPlayPause()
}

function openLocal(entry, { mirror = false, key = null } = {}) {
  const request = ++local.version
  local.requested = entry
  local.mirror = mirror
  local.mirrorKey = key
  local.paused = false
  local.queue = local.queue.then(async () => {
    const previous = local.source
    local.source = undefined
    await previous?.destroy()
    if (request !== local.version) return
    localStage.replaceChildren()
    sampler.reset()
    // A fresh URL for library sketches, so an edited file is loaded again.
    const url = entry.file || entry.type !== 'sketch' ? entry.url : `${entry.url}?v=${Date.now()}`
    const options = {
      url,
      width: DOT_COLUMNS * PIXELS_PER_DOT,
      height: DOT_ROWS * PIXELS_PER_DOT,
      parent: localStage,
      onError: (error) => { if (request === local.version) showMessage(error.message || 'This file cannot be played.') },
    }
    try {
      const source = entry.type === 'sketch'
        ? await createSketchSource({ ...options, isDotTextEnabled: () => true })
        : await createVideoSource({ ...options, onPlaybackChange: () => renderPlayPause() })
      if (request !== local.version) {
        await source.destroy()
        return
      }
      local.source = source
      local.entry = entry
    } catch (error) {
      if (request === local.version && error.name !== 'AbortError') showMessage(error.message || `Could not play ${entry.label}.`)
    }
    renderPlayPause()
  }).catch((error) => console.error(error))
}

// Your file, sampled to dots with the shared options, 30 times a second.
let lastLocalFrame = -Infinity
function localLoop(time) {
  requestAnimationFrame(localLoop)
  if (!showingLocal() || time - lastLocalFrame < 33) return
  lastLocalFrame = time
  // Flip-dot effect off: the original picture, not dots.
  if (!effectOn()) {
    preview.setImage(local.source.canvas, { invert: viewInvert() })
    return
  }
  const bits = sampler.sample(local.source.canvas, currentOptions().threshold)
  if (!bits) return
  // Not flipped: the flips only turn the panels, which hang upside down, upright.
  preview.setBits(transformFrame(bits, DOT_COLUMNS, DOT_ROWS, { invert: viewInvert() }, transformed))
}
requestAnimationFrame(localLoop)

// --- Sending ------------------------------------------------------------------------------

async function send(entry) {
  if (sending) return
  sending = true
  try {
    if (entry.file) {
      showMessage(`sending ${entry.label}… 0%`, { keep: true })
      const result = await uploadFile(entry.file, {
        onProgress: (progress) => showMessage(`sending ${entry.label}… ${Math.round(progress * 100)}%`, { keep: true }),
      })
      if (result?.id) sentFiles.set(result.id, entry)
      syncMirror()
    } else {
      showMessage(`sending ${entry.label}…`, { keep: true })
      await api('/api/play', { body: { libraryId: entry.id } })
    }
    showMessage(`${entry.label} is on the display`)
  } catch (error) {
    showMessage(error.message)
  } finally {
    sending = false
  }
}

// A file or a library item was chosen: send it, or play it here.
function choose(entry) {
  selected = entry
  renderSelect()
  void unlockSound()
  if (controlling) {
    closeLocal()
    void send(entry)
  } else {
    openLocal(entry)
  }
}

function addFiles(list) {
  const file = [...list].find(isPlayable)
  if (!file) {
    showMessage('Choose a video (MP4, WebM, MOV…) or a p5 sketch (.js).')
    return
  }
  let entry = files.find((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)
  if (!entry) {
    entry = {
      id: `file/${files.length + 1}`,
      type: /\.js$/i.test(file.name) ? 'sketch' : 'video',
      label: file.name,
      url: URL.createObjectURL(file),
      file,
    }
    files.push(entry)
  }
  choose(entry)
}

// --- Rendering -------------------------------------------------------------------------------

function renderSelect() {
  const select = $('library-select')
  // Shown while nothing is chosen.
  const placeholder = new Option('choose a file…', '')
  placeholder.disabled = true
  placeholder.hidden = true
  select.replaceChildren(placeholder)
  const groups = [
    ['sketches', library.filter((item) => item.type === 'sketch')],
    ['videos', library.filter((item) => item.type === 'video')],
    ['your files', files],
  ]
  for (const [label, items] of groups) {
    if (!items.length) continue
    const group = document.createElement('optgroup')
    group.label = label
    group.append(...items.map((item) => new Option(item.label, item.id)))
    select.append(group)
  }
  select.append(new Option('upload a file…', CHOOSE_FILE))
  select.value = selected && [...library, ...files].includes(selected) ? selected.id : ''
}

// Online: the flip-dot itself is plugged into the display computer (at least one of
// its USB adapters), not just this page connected to the server.
function renderStatus(connected) {
  const devices = state?.display?.devices ?? []
  const plugged = devices.filter((device) => device.connected).length
  const online = connected && plugged > 0
  $('status').dataset.online = String(online)
  $('status-text').textContent = online ? 'online' : 'offline'
  $('status').title = connected
    ? `${plugged} of ${devices.length} USB adapters of the flip-dot connected`
    : 'the display server does not answer'
  // The address of the display computer: the one this page was opened with, if it is
  // an IP address, otherwise the computer's own.
  const host = location.hostname
  const address = /^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== '127.0.0.1' ? host : state?.addresses?.[0] ?? host
  $('server-address').textContent = address
}

function renderPlayPause() {
  const paused = controlling
    ? Boolean(state?.options?.paused)
    : showingLocal() ? (local.source.paused ?? local.paused) : previewPaused
  const button = $('play-pause')
  button.setAttribute('aria-pressed', String(Boolean(paused)))
  button.setAttribute('aria-label', paused ? 'Play' : 'Pause')
}

// The display formats (layouts in display.config.js). Without control, the one you
// choose only changes your screen.
function renderFormats() {
  const select = $('format-select')
  const items = layouts()
  if (select.dataset.count !== String(items.length)) {
    select.dataset.count = String(items.length)
    select.replaceChildren(...items.map((layout, index) => {
      const option = new Option(layout.label ?? layout.name, String(index))
      option.title = layout.name
      return option
    }))
  }
  select.value = String(shownLayout())
}

function renderOptions() {
  renderFormats()
  const options = currentOptions()
  $('opt-invert').checked = options.invert
  $('opt-flip-v').checked = options.flipV
  $('opt-flip-h').checked = options.flipH
  // Not while someone is dragging the slider on this page.
  if (document.activeElement !== $('opt-threshold')) $('opt-threshold').value = String(options.threshold)
}

// --- Format ------------------------------------------------------------------------------------

const layouts = () => state?.display?.layouts ?? DISPLAY_LAYOUTS
const displayLayout = () => state?.display?.layout ?? DISPLAY_LAYOUT
// The format the screen shows: the display's when you have control, else yours.
const shownLayout = () => (controlling ? displayLayout() : localLayout ?? displayLayout())
const showsDisplayFormat = () => shownLayout() === displayLayout()

// Redraws the screen with the grid of the format shown, if it changed.
// The screen keeps the room of the tallest format, so switching moves nothing else.
function sizeScreen() {
  const style = document.documentElement.style
  const ratios = layouts().map((layout) => layout.width / layout.height).filter(Number.isFinite)
  style.setProperty('--frame-ratio', String(Math.min(DOT_COLUMNS / DOT_ROWS, ...ratios)))
  style.setProperty('--grid-ratio', String(DOT_COLUMNS / DOT_ROWS))
}

function applyGrid() {
  const layout = layouts()[shownLayout()]
  sizeScreen()
  if (!layout || (layout.width === DOT_COLUMNS && layout.height === DOT_ROWS)) return
  setDotGrid(layout.width, layout.height)
  sizeScreen()
  preview.destroy()
  preview = makePreview()
  sampler = createFrameSampler(layout.width, layout.height)
  transformed = new Uint8Array(layout.width * layout.height)
  showLive()
  // Your file starts again in the new size (a sketch gets a canvas of the new size).
  if (local.requested) openLocal(local.requested, { mirror: local.mirror, key: local.mirrorKey })
}

// Without a file of yours, when you look at another format than the display's, or
// turned the flip-dot effect off (original picture): replay here what the display
// plays, when it comes from the library or from you. A file somebody else sent stays
// on the display computer (it is never run in other people's pages): its dots are
// shown instead, cropped to your format.
function syncMirror() {
  const reason = !effectOn() || (!controlling && !showsDisplayFormat())
  const wanted = reason && (!local.requested || local.mirror)
  const now = state?.now
  const entry = !wanted || !now ? undefined
    : now.libraryId ? library.find((item) => item.id === now.libraryId) : sentFiles.get(now.id)
  if (!entry) {
    if (local.mirror) {
      closeLocal()
      local.queue.then(showLive)
    }
    return
  }
  const key = `${now.id}:${now.startedAt}`
  if (local.mirror && local.mirrorKey === key) return
  openLocal(entry, { mirror: true, key })
  local.queue.then(followPause)
}

// With control, ▷II pauses the display: what is replayed here pauses with it.
function followPause() {
  const source = local.source
  if (!controlling || !local.mirror || !source) return
  const paused = Boolean(state?.options?.paused)
  if (source.play) {
    if (paused && !source.paused) source.pause()
    else if (!paused && source.paused) void source.play().catch(() => {})
  } else if (paused !== local.paused) {
    local.paused = paused
    source.pause(paused)
  }
}

// The display's last frame: the server sends a frame only when it changes, so a new
// grid draws this one at once.
let lastFrame

function showLive() {
  if (!lastFrame || showingLocal() || !state?.display) return
  const bits = fitFrame(lastFrame, state.display.width, state.display.height)
  if (viewInvert()) for (let i = 0; i < bits.length; i++) bits[i] ^= 1
  preview.setBits(bits)
}

// A frame of the display, cropped or padded around its center to the grid shown.
let displayBits
let fitted
function fitFrame(packed, width, height) {
  if (displayBits?.length !== width * height) displayBits = new Uint8Array(width * height)
  if (fitted?.length !== DOT_COLUMNS * DOT_ROWS) fitted = new Uint8Array(DOT_COLUMNS * DOT_ROWS)
  unpackBits(packed, displayBits)
  fitted.fill(0)
  const dx = Math.floor((width - DOT_COLUMNS) / 2)
  const dy = Math.floor((height - DOT_ROWS) / 2)
  for (let y = 0; y < DOT_ROWS; y++) {
    const sy = y + dy
    if (sy < 0 || sy >= height) continue
    for (let x = 0; x < DOT_COLUMNS; x++) {
      const sx = x + dx
      if (sx >= 0 && sx < width) fitted[y * DOT_COLUMNS + x] = displayBits[sy * width + sx]
    }
  }
  return fitted
}

function chooseFormat(layout) {
  if (controlling) {
    showMessage('changing the format…', { keep: true })
    void api('/api/settings', { body: { layout } })
      .then(() => showMessage(''))
      .catch((error) => {
        showMessage(error.message)
        renderFormats()
      })
    return
  }
  localLayout = layout === displayLayout() ? undefined : layout
  applyGrid()
  syncMirror()
  renderFormats()
}

// --- Wiring ----------------------------------------------------------------------------------

// The display server answered: you have control, or not (any more).
function onControl({ yours, by }) {
  const had = controlling
  controlling = Boolean(yours)
  $('opt-control').checked = controlling
  if (controlling && !had) {
    previewPaused = false
    // Send what you were trying: your format, your options, then your file.
    if (localLayout !== undefined && localLayout !== displayLayout()) {
      void api('/api/settings', { body: { layout: localLayout } }).catch((error) => showMessage(error.message))
    }
    localLayout = undefined
    const { flipH, flipV, invert, threshold } = localOptions
    setOptions({ flipH, flipV, invert, threshold })
    if (local.requested && !local.mirror) void send(local.requested)
    closeLocal()
  } else if (!controlling && had) {
    // Keep the display's options as yours, so nothing jumps.
    if (state?.options) {
      const { flipH, flipV, invert, threshold } = state.options
      localOptions = { flipH, flipV, invert, threshold }
    }
    if (by) showMessage(`${by} took control of the display`)
  } else if (!controlling && by && $('opt-control').dataset.asked === 'true') {
    showMessage(`${by} has control of the display`)
  }
  delete $('opt-control').dataset.asked
  applyGrid()
  syncMirror()
  local.queue.then(showLive)
  renderOptions()
  renderPlayPause()
}

link = createServerLink({
  getHello: () => ({}),
  onWelcome(message) {
    const before = you.id
    you = message.you ?? you
    setClientId(you.id)
    // A new connection (Wi-Fi hiccup, server restart): ask for control again if
    // nobody else took it meanwhile.
    if (you.id !== before && $('opt-control').checked) {
      controlling = false
      link?.send({ type: 'control', take: true, ifFree: true })
    }
  },
  onControl,
  onState(next) {
    // The server was unreachable when the page opened: start again properly.
    if (next.display && DISPLAY_OFFLINE) {
      location.reload()
      return
    }
    state = next
    applyGrid()
    syncMirror()
    followPause()
    showLive()
    renderStatus(true)
    renderOptions()
    renderPlayPause()
  },
  onFrame(packed) {
    // Without a file of yours: the display live, cropped if you look at another format.
    if (!previewPaused || controlling) lastFrame = packed
    showLive()
  },
  onNotice: ({ message }) => showMessage(message),
  onLibrary({ items, changed }) {
    library = items
    if (selected && !selected.file) selected = library.find((item) => item.id === selected.id)
    renderSelect()
    // The library file playing here was edited: load it again.
    if (local.entry && !local.mirror && !local.entry.file && (!changed || changed === local.entry.id) && selected) openLocal(selected)
    syncMirror()
  },
  onConnection: (connected) => renderStatus(connected),
})

installDrop({
  signal,
  onDragChange: (active) => { $('drop-overlay').hidden = !active },
  onFiles: addFiles,
})

on('library-select', 'change', () => {
  const value = $('library-select').value
  if (value === CHOOSE_FILE) {
    renderSelect()
    $('file-input').click()
    return
  }
  const entry = [...library, ...files].find((item) => item.id === value)
  if (entry) choose(entry)
})
on('file-input', 'change', () => {
  if ($('file-input').files.length) addFiles($('file-input').files)
  $('file-input').value = ''
})

on('format-select', 'change', () => chooseFormat(Number($('format-select').value)))

on('opt-control', 'change', () => {
  const take = $('opt-control').checked
  $('opt-control').dataset.asked = 'true'
  link.send({ type: 'control', take })
})

on('play-pause', 'click', async () => {
  if (controlling) {
    setOptions({ paused: !state?.options?.paused })
    followPause()
  } else if (showingLocal()) {
    const source = local.source
    if (source.play) {
      try {
        if (source.paused) await source.play()
        else source.pause()
      } catch (error) {
        showMessage(error.message)
      }
    } else {
      local.paused = !local.paused
      source.pause(local.paused)
    }
  } else {
    previewPaused = !previewPaused
  }
  renderPlayPause()
})

on('opt-invert', 'change', () => {
  setOptions({ invert: $('opt-invert').checked })
  showLive()
})
on('opt-flip-v', 'change', () => setOptions({ flipV: $('opt-flip-v').checked }))
on('opt-flip-h', 'change', () => setOptions({ flipH: $('opt-flip-h').checked }))
let thresholdTimer
on('opt-threshold', 'input', () => {
  const threshold = Number($('opt-threshold').value)
  if (!controlling) {
    setOptions({ threshold })
    return
  }
  if (state?.options) state.options.threshold = threshold
  clearTimeout(thresholdTimer)
  thresholdTimer = setTimeout(() => setOptions({ threshold }), 60)
})
on('opt-effect', 'change', () => {
  preview.setEffect(effectOn())
  syncMirror()
  showLive()
  updateSound()
  void unlockSound()
})
on('opt-sound', 'change', () => {
  updateSound()
  void unlockSound()
})
// With control, the keys you press go to the sketch on the display too (sketches can
// have hotkeys). Not while you type in a field of the page.
const heldKeys = new Map()
function sendKey(kind, event) {
  link.send({ type: 'key', kind, key: event.key, code: event.code, keyCode: event.keyCode || event.which || 0 })
}
const TYPING = 'select, textarea, input[type="text"], input[type="range"], input:not([type])'
on(window, 'keydown', (event) => {
  if (!controlling || event.metaKey || event.ctrlKey || event.target.closest?.(TYPING)) return
  // Keep the page from scrolling when the sketch uses the arrows or the space bar.
  if (event.key.startsWith('Arrow') || event.key === ' ') event.preventDefault()
  heldKeys.set(event.code || event.key, { key: event.key, code: event.code, keyCode: event.keyCode })
  sendKey('down', event)
})
on(window, 'keyup', (event) => {
  if (!heldKeys.delete(event.code || event.key)) return
  sendKey('up', event)
})
// After a mouse click on a box or a button, or a choice in a list, the keyboard goes
// back to the page: otherwise the space bar would tick the box or pause again.
on(document, 'click', (event) => {
  if (event.detail === 0) return
  setTimeout(() => {
    if (document.activeElement?.matches?.('button, input[type="checkbox"]')) document.activeElement.blur()
  })
})
on(document, 'change', (event) => {
  if (event.target.matches?.('select')) event.target.blur()
})
// Keys still held when the page loses focus would stay down on the display.
on(window, 'blur', () => {
  for (const key of heldKeys.values()) sendKey('up', key)
  heldKeys.clear()
})

on(document, 'pointerdown', () => { void unlockSound() })
on(document, 'visibilitychange', updateSound)

sizeScreen()
renderSelect()
renderStatus(false)
renderOptions()
renderPlayPause()
updateSound()
