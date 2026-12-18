// Drives the real flip-dot panels over USB serial (runs in Node, inside the server).
// Missing or unplugged adapters are retried, so they never stop the server.
import * as Panels from './flipdisc/panels/index.js'

const RETRY_MS = 2000
// A write that has not drained after this long means the adapter is stuck: reopen it.
const STUCK_MS = 3000
const panelTypes = { alfazeta: Panels.AlfaZetaPanel, hanover: Panels.HanoverPanel }

// How the picture is turned before it reaches the panels. Set from the admin panel and
// saved on the display computer. The ECAL server mirrored left to right.
export const defaultSettings = { mirror: true, flip: false, invert: false }

export function pickSettings(data) {
  const settings = {}
  for (const key of Object.keys(defaultSettings)) {
    if (typeof data?.[key] === 'boolean') settings[key] = data[key]
  }
  return settings
}

export function frameSize({ panel, layout }) {
  return { width: layout[0].length * panel.width, height: layout.length * panel.height }
}

// Turns a frame (Uint8Array of 0/1, row by row) into one serial message per adapter,
// the same way the ECAL server's flipdisc Display does.
export function createEncoder(config) {
  const { panel, layout, devices } = config
  const Panel = panelTypes[panel.type]
  if (!Panel) throw new Error(`Unknown panel type "${panel.type}" in display.config.js.`)
  const { width, height } = frameSize(config)
  const panels = layout.map((row) => row.map((address) => new Panel(address, panel.width, panel.height)))

  return function encode(bits, { mirror = false, flip = false, invert = false } = {}) {
    const frame = Array.from({ length: height }, (_, y) => {
      const row = Array.from({ length: width }, (_, x) => ((bits[y * width + x] === 1) !== invert ? 1 : 0))
      return mirror ? row.reverse() : row
    })
    if (flip) frame.reverse()
    const messages = new Map()
    for (const device of devices) {
      const bytes = []
      panels.forEach((row, r) => row.forEach((item, c) => {
        if (!device.addresses.includes(item.address)) return
        item.setContent(frame.slice(r * panel.height, (r + 1) * panel.height)
          .map((line) => line.slice(c * panel.width, (c + 1) * panel.width)))
        bytes.push(...item.getSerialFormat(true))
      }))
      messages.set(device.path, Uint8Array.from(bytes))
    }
    return messages
  }
}

// macOS lists adapters as /dev/tty.*; accept /dev/cu.* names in the config too.
const portName = (path) => path.replace(/^\/dev\/cu\./, '/dev/tty.')

// The FTDI serial number identifies an adapter on every system: macOS names it
// /dev/tty.usbserial-<serial>, Linux /dev/ttyUSB<n> (or /dev/serial/by-id/...<serial>...).
export function serialOf(device) {
  if (device.serialNumber) return String(device.serialNumber)
  return device.path?.match(/usbserial-([A-Za-z0-9]+)$/)?.[1]
}

// Finds the system path of a configured adapter among the ports that are plugged in.
export function findPort(device, listed) {
  const wanted = portName(device.path ?? '')
  const byPath = listed.find((port) => portName(port.path) === wanted)
  if (byPath) return byPath.path
  const serial = serialOf(device)
  if (!serial) return
  const bySerial = listed.find((port) => port.serialNumber === serial
    || port.path.includes(serial) || port.pnpId?.includes(serial))
  return bySerial?.path
}

export function createFlipdotLink(config, { SerialPort, settings: saved, onStatus = () => {}, log = console.log }) {
  const encode = createEncoder(config)
  const { width, height } = frameSize(config)
  const ports = new Map()
  const opening = new Set()
  const errors = new Map()
  let settings = { ...defaultSettings, ...pickSettings(saved) }
  let latestBits
  let latest
  let closed = false
  let scanning = false

  function status() {
    return {
      width,
      height,
      settings,
      devices: config.devices.map(({ path }) => ({
        path, connected: ports.has(path), port: ports.get(path)?.port.path, error: errors.get(path),
      })),
    }
  }

  function show(bits) {
    if (closed) return
    latestBits = bits
    latest = encode(bits, settings)
    for (const path of ports.keys()) write(path)
  }

  function setError(path, message) {
    if (errors.get(path) === message) return
    if (message) {
      errors.set(path, message)
      log(`Flip-dot: ${path} ${message}`)
    } else {
      errors.delete(path)
    }
    onStatus(status())
  }

  // Write the newest frame; frames that arrive while the port is busy are skipped,
  // so the display never lags behind.
  function write(path) {
    const entry = ports.get(path)
    const bytes = latest?.get(path)
    if (!entry || !bytes) return
    if (entry.busy) {
      entry.pending = true
      if (Date.now() - entry.busySince > STUCK_MS) {
        log(`Flip-dot: ${path} stopped responding, reopening it`)
        drop(path)
      }
      return
    }
    entry.busy = true
    entry.busySince = Date.now()
    entry.pending = false
    try {
      entry.port.write(bytes)
      entry.port.drain((error) => {
        if (ports.get(path) !== entry) return
        entry.busy = false
        if (error) setError(path, error.message)
        else if (entry.pending) write(path)
      })
    } catch (error) {
      setError(path, error.message)
      drop(path)
    }
  }

  // Forget a port so the next scan opens it again.
  function drop(path) {
    const entry = ports.get(path)
    if (!entry) return
    ports.delete(path)
    try { entry.port.close(() => {}) } catch { /* Already closed. */ }
    onStatus(status())
  }

  function open(device, systemPath) {
    opening.add(device.path)
    const port = new SerialPort({
      path: systemPath, baudRate: device.baudRate ?? config.baudRate ?? 57600, autoOpen: false,
    })
    port.open((error) => {
      opening.delete(device.path)
      if (closed) {
        if (!error) port.close()
        return
      }
      if (error) {
        setError(device.path, error.message)
        return
      }
      const entry = { port, busy: false, busySince: 0, pending: false }
      ports.set(device.path, entry)
      port.on('error', (portError) => setError(device.path, portError.message))
      port.on('close', () => {
        if (ports.get(device.path) === entry) ports.delete(device.path)
        if (closed) return
        log(`Flip-dot: ${device.path} disconnected`)
        onStatus(status())
      })
      log(`Flip-dot: ${device.path} connected${systemPath !== device.path ? ` (${systemPath})` : ''}`)
      setError(device.path)
      onStatus(status())
      write(device.path)
    })
  }

  async function scan() {
    if (scanning || closed) return
    scanning = true
    try {
      const listed = await SerialPort.list()
      for (const device of config.devices) {
        if (closed || ports.has(device.path) || opening.has(device.path)) continue
        const systemPath = findPort(device, listed)
        if (systemPath) open(device, systemPath)
        else setError(device.path, 'not plugged in')
      }
    } catch (error) {
      log(`Flip-dot: could not list USB devices: ${error.message}`)
    } finally {
      scanning = false
    }
  }

  log(`Flip-dot: ${width} × ${height} display, looking for ${config.devices.length} USB adapters`)
  const timer = setInterval(scan, RETRY_MS)
  void scan()

  return {
    width,
    height,
    get status() { return status() },
    get settings() { return settings },
    show,
    // Applies immediately: the current picture is sent again with the new settings.
    setSettings(next) {
      settings = { ...settings, ...pickSettings(next) }
      if (latestBits) show(latestBits)
      onStatus(status())
    },
    // Resolves once the ports are released, so another link can open them.
    close() {
      closed = true
      clearInterval(timer)
      const closing = [...ports.values()].map(({ port }) => new Promise((resolve) => {
        try { port.close(() => resolve()) } catch { resolve() }
      }))
      ports.clear()
      return Promise.all(closing)
    },
  }
}
