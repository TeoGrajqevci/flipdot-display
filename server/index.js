// The display server. Run on the computer plugged into the panels:
//   npm run dev    while working on the code (pages reload when files change)
//   npm start      for the installation (serves the built pages, see README)
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { config, paths, ROOT, loadSettings, saveSettings, layoutIndex, sizeOf, linkConfig } from './config.js'
import { findProgram, findChrome } from './tools.js'
import { createLibrary } from './library.js'
import { createUploads } from './uploads.js'
import { createScheduler } from './scheduler.js'
import { createOutput } from './output.js'
import { createHub } from './hub.js'
import { createApi, createStatic, sendJson } from './http.js'
import { createPlayer } from './player.js'
import { createVideoSource, probeVideo } from './sources/video.js'
import { createVideoCache } from './sources/cache.js'
import { createFlipdotLink, pickSettings } from '../hardware/flipdot-link.js'

const dev = process.argv.includes('--dev') || process.env.NODE_ENV === 'development'

function log(message) {
  const time = new Date().toLocaleTimeString('en-GB')
  console.log(`${time} ${message}`)
}

process.on('unhandledRejection', (error) => log(`Unhandled error: ${error?.stack || error}`))
// Anything else unexpected: stop, so the service manager starts a clean server again.
process.on('uncaughtException', (error) => {
  log(`Fatal error: ${error?.stack || error}`)
  shutdown(1)
})

// Set once the server is listening; used by callbacks that may run before.
let hub
let settings = loadSettings()
const size = () => sizeOf(config.layouts[layoutIndex(settings)].panels)

// Programs.
const ffmpeg = findProgram(['ffmpeg'], config.ffmpegPath)
const ffprobe = findProgram(['ffprobe'], config.ffprobePath)
if (!ffmpeg || !ffprobe) log('Videos cannot play: ffmpeg is not installed (macOS: brew install ffmpeg, Linux: sudo apt install ffmpeg).')

// The USB link to the panels.
let SerialPort
let usbUnavailable
try {
  ({ SerialPort } = await import('serialport'))
} catch (error) {
  usbUnavailable = error.message
  log(`USB link unavailable (${error.message}). Everything else still works.`)
}
let link
function connectLink() {
  if (!SerialPort) return
  link = createFlipdotLink(linkConfig(layoutIndex(settings)), {
    SerialPort, settings, log: (message) => log(message), onStatus: () => hub?.scheduleState(),
  })
}
connectLink()

function checkPassword(password) {
  if (!config.adminPassword || typeof password !== 'string' || !password) return false
  const a = crypto.createHash('sha256').update(password).digest()
  const b = crypto.createHash('sha256').update(String(config.adminPassword)).digest()
  return crypto.timingSafeEqual(a, b)
}

// Library and playback.
const library = createLibrary({ sketches: paths.sketches, videos: paths.videos, log })
const durations = new Map()
async function probe(file) {
  if (!ffprobe) throw new Error('Videos cannot play: ffmpeg is not installed on the display computer.')
  const { mtimeMs } = fs.statSync(file)
  const cached = durations.get(file)
  if (cached?.mtimeMs === mtimeMs) return cached.result
  const result = await probeVideo(ffprobe, file)
  durations.set(file, { mtimeMs, result })
  return result
}

// What people sent (kept on the disk, also after a restart), and the videos already
// converted to dots (in memory).
const MB = 1024 * 1024
const cache = createVideoCache({ ffmpeg, maxBytes: config.uploads.cacheMB * MB, log })
const uploads = createUploads({
  folder: paths.uploads,
  keepBytes: config.uploads.keepMB * MB,
  keepFiles: config.uploads.keepFiles,
  isPlaying: (id) => scheduler.current?.uploadId === id,
  onChange(item) {
    if (!uploads.get(item.id)) cache.forget(item.file)
    prepareVideos()
    hub?.sendUploads(item.user)
  },
  log,
})

// Converts the videos people sent to the current format, before they are played: first
// those of the people with a page open (the one who came last first, each list in its
// order), then the others, used last first, while there is room.
function prepareVideos() {
  const users = hub?.users() ?? []
  const rank = new Map(users.map((user, index) => [user, index]))
  const order = (item) => rank.get(item.user) ?? Infinity
  // Infinity - Infinity is NaN: both not connected, the one used last first. The sort
  // is stable, so each person's files stay in their order.
  const videos = uploads.all.filter((item) => item.kind === 'video')
    .sort((a, b) => (order(a) - order(b)) || (order(a) === Infinity ? b.lastUsed - a.lastUsed : 0))
  cache.prepare(videos.map(({ file, duration, label }) => ({ file, duration, label, ...size() })))
}

const makeItem = (fields) => ({ playedMs: 0, ...fields })

// The options on the page, set by the page that has control: they change what the
// display shows. (The orientation of the panels themselves, mirror/flip/invert in
// display.settings.json, is applied on top, in the USB link.)
const DEFAULT_OPTIONS = { flipH: true, flipV: true, invert: true, threshold: 128 }
let options = { ...DEFAULT_OPTIONS, ...pickOptions(settings.options), paused: false }

function pickOptions(data) {
  const picked = {}
  for (const key of ['flipH', 'flipV', 'invert', 'paused']) {
    if (typeof data?.[key] === 'boolean') picked[key] = data[key]
  }
  const threshold = Number(data?.threshold)
  if (data?.threshold !== undefined && Number.isFinite(threshold)) picked.threshold = Math.round(Math.min(254, Math.max(1, threshold)))
  return picked
}

function setOptions(next, who) {
  const changed = Object.entries(pickOptions(next)).filter(([key, value]) => options[key] !== value)
  if (!changed.length) return
  options = { ...options, ...Object.fromEntries(changed) }
  player?.setOptions({ threshold: options.threshold, paused: options.paused })
  const { paused, ...saved } = options
  settings = { ...settings, options: saved }
  saveSettings(settings, log)
  log(`Options: ${changed.map(([key, value]) => `${key} ${value}`).join(', ')}${who ? ` (by ${who.ip})` : ''}`)
  hub?.scheduleState()
}

function getIdle() {
  const entry = config.queue.idle && library.get(config.queue.idle)
  if (!entry) return
  return makeItem({ id: 'idle', idle: true, kind: entry.type, label: entry.label, libraryId: entry.id, file: entry.file, url: entry.url, duration: NaN })
}

let player
function startSource(item, { startMs, loop, onEnd, onError }) {
  const { width, height } = size()
  if (item.kind === 'video') {
    if (!ffmpeg) throw new Error('Videos cannot play: ffmpeg is not installed on the display computer.')
    const startSeconds = Number.isFinite(item.duration) && item.duration > 0 ? (startMs / 1000) % item.duration : 0
    const getThreshold = () => options.threshold
    const video = { file: item.file, duration: item.duration, label: item.label, width, height }
    return cache.open(video, { startSeconds, getThreshold, onError }) ?? createVideoSource({
      ffmpeg, file: item.file, width, height, startSeconds, loop: loop || item.idle, onEnd, onError, log, getThreshold,
    })
  }
  // A new URL each time, so an edited sketch is loaded fresh.
  return player.play({ url: `${item.url}${item.url.includes('?') ? '&' : '?'}v=${Date.now()}`, onError })
}

const scheduler = createScheduler({
  queue: config.queue,
  startSource,
  getIdle,
  log,
  notify: (ip, level, message) => hub?.notify(ip, level, message),
  onChange: () => hub?.scheduleState(),
})

library.onChange((changed) => {
  hub?.broadcast({ type: 'library', items: library.items, changed })
  // Somebody edited the file that is playing: show the new version.
  const current = scheduler.current
  if (current?.libraryId && (!changed || changed === current.libraryId)) scheduler.restart()
  else if (!current) scheduler.refreshIdle()
})

function getState() {
  const { width, height } = size()
  const linkStatus = link?.status
  return {
    display: {
      width,
      height,
      layout: layoutIndex(settings),
      layouts: config.layouts.map(({ name, label, panels }) => ({ name, label: label ?? name, ...sizeOf(panels) })),
      settings: link?.settings ?? pickSettings(settings),
      devices: linkStatus?.devices ?? [],
      usbUnavailable,
    },
    options,
    // Who has control of the display: { ip }, or null.
    control: hub?.control ?? null,
    // This computer's addresses on the network, to show where the page is connected.
    addresses: networkAddresses(),
    player: player?.status,
    videos: Boolean(ffmpeg),
    limits: {
      maxVideoMB: config.uploads.maxVideoMB,
      maxSketchKB: config.uploads.maxSketchKB,
    },
    adminPassword: Boolean(config.adminPassword),
    serverTime: Date.now(),
    ...scheduler.state(),
    clients: hub?.connections() ?? [],
  }
}

function networkAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((entry) => entry?.family === 'IPv4' && !entry.internal).map((entry) => entry.address)
}

async function onSettings(body, who) {
  const layout = body?.layout
  if (Number.isInteger(layout) && layout >= 0 && layout < config.layouts.length && layout !== layoutIndex(settings)) {
    settings = { ...settings, layout }
    saveSettings(settings, log)
    log(`Display size ${config.layouts[layout].name} (by ${who.ip})`)
    const previous = link
    link = undefined
    await previous?.close()
    connectLink()
    player.reload()
    scheduler.restart()
    prepareVideos()
    hub.scheduleState()
    return
  }
  const options = pickSettings(body)
  if (!Object.keys(options).length) return
  settings = { ...settings, ...options }
  link?.setSettings(options)
  saveSettings(settings, log)
  const { mirror, flip, invert } = { ...settings }
  log(`Flip left–right ${mirror ? 'on' : 'off'}, upside down ${flip ? 'on' : 'off'}, invert ${invert ? 'on' : 'off'} (by ${who.ip})`)
  hub.scheduleState()
}

// HTTP server: the API first, then the page (Vite while developing, the build otherwise).
const api = createApi({
  config, paths, library, uploads, scheduler, probeVideo: probe, checkPassword, getState, makeItem, onSettings, setOptions, log,
  hasControl: (id) => Boolean(hub?.hasControl(id)),
})
let pages
// Uploaded sketches run in the player, on this computer, where requests count as
// admin: this policy keeps them away from the API (they can still load their own
// files and anything on https).
function playerPolicy() {
  const origin = `127.0.0.1:${config.server.port}`
  return [
    `connect-src http://${origin}/api/display http://${origin}/media/ ws://${origin}/ https: data: blob:`,
    "form-action 'none'",
  ].join('; ')
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url?.startsWith('/player.html')) res.setHeader('Content-Security-Policy', playerPolicy())
    if (await api(req, res)) return
    pages(req, res)
  } catch (error) {
    log(`Request failed: ${error.stack || error.message}`)
    if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong on the display computer.' })
    else res.destroy()
  }
})
server.requestTimeout = 0 // Large video uploads over slow Wi-Fi can take a while.
server.headersTimeout = 20000
server.keepAliveTimeout = 10000

let vite
if (dev) {
  const { createServer } = await import('vite')
  vite = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.js'),
    // Browser console messages stay in the browsers (the player's are very chatty).
    server: { middlewareMode: true, ws: { server }, forwardConsole: false },
    appType: 'mpa',
  })
  pages = (req, res) => vite.middlewares(req, res, () => sendJson(res, 404, { error: 'Not found.' }))
} else {
  if (!fs.existsSync(path.join(paths.dist, 'index.html'))) {
    log('The pages are not built yet: run `npm run build` first (or `npm run dev`).')
    process.exit(1)
  }
  pages = createStatic(paths.dist)
}

hub = createHub({
  httpServer: server,
  player: { get token() { return player.token }, attach: (ws) => player.attach(ws), key: (key) => player?.key(key) },
  checkPassword,
  getState,
  getFrame: () => output.frame,
  getUploads: (user) => uploads.listFor(user),
  // Somebody opened or closed a page: their videos come first.
  onClients: () => prepareVideos(),
  log,
})

const output = createOutput({
  getFrame: () => scheduler.frame(),
  getSize: size,
  getOptions: () => options,
  show: (bits) => link?.show(bits),
  broadcast: (bits) => hub.broadcastFrame(bits),
})

const { port, host } = config.server
server.on('error', (error) => {
  log(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use: is the server already running? Stop it, or choose another port with PORT=…`
    : `Server error: ${error.message}`)
  shutdown(1)
})
server.listen(port, host, () => {
  player = createPlayer({
    chromePath: findChrome(config.player.chromePath),
    headless: config.player.headless,
    origin: `http://127.0.0.1:${port}`,
    getSize: size,
    pixelsPerDot: config.player.pixelsPerDot,
    log,
  })
  player.setOptions({ threshold: options.threshold, paused: options.paused })
  output.start()
  scheduler.start()
  // The videos sent before the server started: ready before anybody asks.
  prepareVideos()
  const addresses = networkAddresses()
  log(`Flip-dot server ready${dev ? ' (development)' : ''}:`)
  log(`  This computer:  http://localhost:${port}`)
  for (const address of addresses) log(`  Network:        http://${address}:${port}`)
  log(`  By name:        http://${os.hostname().replace(/\.local$/, '')}.local:${port}`)
})

let stopping = false
async function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  log('Stopping…')
  const force = setTimeout(() => process.exit(code), 3000)
  force.unref()
  try {
    output.close()
    scheduler.close()
    cache.close()
    player?.close()
    library.close()
    hub.close()
    await link?.close()
    await vite?.close()
    server.close()
  } catch (error) {
    log(`Error while stopping: ${error.message}`)
  }
  process.exit(code)
}
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

