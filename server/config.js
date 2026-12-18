// Reads display.config.js and the options saved from the admin panel
// (display.settings.json), and fills in defaults for everything that is optional.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import displayConfig from '../display.config.js'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const defaults = {
  server: { port: 5173, host: '0.0.0.0' },
  // Whatever is sent replaces what is playing. Videos loop and sketches run until
  // something else is sent; these limits (in seconds) stop them earlier (null: never).
  queue: {
    sketchSeconds: null,
    videoMaxSeconds: null,
    // What plays when nothing was sent: a library id such as 'skect/time.js', or null for a blank display.
    idle: 'skect/time.js',
  },
  // keepMB, keepFiles: how much of what people sent stays on the disk, to switch back to
  // it. cacheMB: memory for converted videos (about 7 MB per minute in 112 × 42).
  uploads: { maxVideoMB: 300, maxSketchKB: 256, keepMB: 3000, keepFiles: 50, cacheMB: 512 },
  player: {
    // Chrome or Chromium runs the p5 sketches. Found automatically when null.
    chromePath: null,
    // Set to false to see the player window (useful to debug a sketch).
    headless: true,
    // Size of the sketch canvas, in pixels per dot.
    pixelsPerDot: 10,
  },
  ffmpegPath: null,
  ffprobePath: null,
  library: { sketches: 'src/skect', videos: 'video' },
  // Anyone can use the page. The admin panel (stop what plays,
  // display options) is open on the display computer itself, and on other computers
  // with this password. Leave it empty to allow admin only on the display computer.
  adminPassword: '',
}

function merge(base, extra) {
  const result = { ...base }
  for (const [key, value] of Object.entries(extra ?? {})) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object'
      ? merge(base[key], value)
      : value
  }
  return result
}

export const config = merge(defaults, displayConfig)
if (process.env.PORT) config.server.port = Number(process.env.PORT)
if (process.env.FLIPDOT_ADMIN_PASSWORD) config.adminPassword = process.env.FLIPDOT_ADMIN_PASSWORD
if (process.env.CHROME_PATH) config.player.chromePath = process.env.CHROME_PATH
if (process.env.FLIPDOT_HEADLESS === '0') config.player.headless = false

export const paths = {
  settings: path.join(ROOT, 'display.settings.json'),
  uploads: path.join(ROOT, 'uploads'),
  dist: path.join(ROOT, 'dist'),
  sketches: path.resolve(ROOT, config.library.sketches),
  videos: path.resolve(ROOT, config.library.videos),
}

export function loadSettings() {
  try { return JSON.parse(fs.readFileSync(paths.settings, 'utf8')) } catch { return {} }
}

// Written to a temporary file first, so a crash never leaves a half-written file.
export function saveSettings(settings, log) {
  try {
    const temporary = `${paths.settings}.tmp`
    fs.writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`)
    fs.renameSync(temporary, paths.settings)
  } catch (error) {
    log?.(`Could not save display options (${error.message}).`)
  }
}

export function layoutIndex(settings) {
  const index = settings.layout
  return Number.isInteger(index) && index >= 0 && index < config.layouts.length ? index : 0
}

export function sizeOf(panels) {
  return { width: panels[0].length * config.panel.width, height: panels.length * config.panel.height }
}

// What the USB link needs for one layout: only the adapters of its panels.
export function linkConfig(index) {
  const panels = config.layouts[index].panels
  const used = new Set(panels.flat())
  return {
    panel: config.panel,
    baudRate: config.baudRate,
    layout: panels,
    devices: config.devices.filter((device) => device.addresses.some((address) => used.has(address))),
  }
}
