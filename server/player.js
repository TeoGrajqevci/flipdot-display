// Runs p5 sketches for the display in a hidden Chrome window (the "player"), on the
// display computer itself, so a sketch keeps playing whoever sent it and whether or
// not their page stays open. The player page (player.html) connects back over the
// WebSocket and streams the dots of the sketch it is told to load.
//
// A watchdog restarts Chrome if it crashes or a sketch freezes it (an endless loop),
// and the sketch that caused it is reported as failed.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MESSAGE, unpack } from './frames.js'

const CONNECT_TIMEOUT_MS = 30000
const SILENCE_MS = 8000
const LOAD_TIMEOUT_MS = 20000
const FRAME_TIMEOUT_MS = 5000
// The page sends "alive" every 2 s: longer silence means it is frozen.
const PAGE_HUNG_MS = 3500
const MAX_BACKOFF_MS = 30000

export function createPlayer({ chromePath, headless, origin, getSize, pixelsPerDot, log }) {
  const token = crypto.randomBytes(16).toString('hex')
  // One profile per server port: two servers on one computer each get their own Chrome.
  const port = new URL(origin).port || 'default'
  const profile = path.join(os.tmpdir(), `flipdot-player-${process.getuid?.() ?? 'user'}-${port}`)
  let child
  let socket
  let launchedAt = 0
  let lastMessage = 0
  let backoff = 1000
  let relaunchTimer
  let closed = false
  // The sketch being played: { id, url, loaded, startedAt, lastFrame, bits, onError, crashes }
  let session
  let nextSession = 1
  // Set from the page: the brightness where dots turn white, and pause.
  let options = { threshold: 128, paused: false }

  const available = Boolean(chromePath)
  if (!available) log('Player: Chrome or Chromium not found, sketches cannot play on the display. Set player.chromePath in display.config.js.')

  function launch() {
    if (!available || closed || child) return
    clearTimeout(relaunchTimer)
    fs.mkdirSync(profile, { recursive: true })
    const { width, height } = getSize()
    const url = `${origin}/player.html?token=${token}`
    const args = [
      ...(headless ? ['--headless=new'] : [`--app=${url}`]),
      `--user-data-dir=${profile}`,
      `--window-size=${width * pixelsPerDot + 40},${height * pixelsPerDot + 120}`,
      '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion,Translate',
      '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-sync',
      '--password-store=basic', '--use-mock-keychain', '--enable-unsafe-swiftshader',
      ...(headless ? [url] : []),
    ]
    launchedAt = Date.now()
    lastMessage = 0
    const process_ = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    child = process_
    let stderr = ''
    process_.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
    process_.on('error', (error) => {
      log(`Player: could not start Chrome (${error.message})`)
    })
    process_.on('exit', (code, signal) => {
      if (child !== process_) return
      child = undefined
      socket?.terminate()
      socket = undefined
      if (closed) return
      log(`Player: Chrome stopped (${code ?? signal})${stderr ? `: ${stderr.trim().split('\n').at(-1)}` : ''}`)
      scheduleLaunch()
    })
    log(`Player: started Chrome${headless ? ' (headless)' : ''}`)
  }

  function scheduleLaunch() {
    if (closed) return
    clearTimeout(relaunchTimer)
    relaunchTimer = setTimeout(launch, backoff)
    backoff = Math.min(MAX_BACKOFF_MS, backoff * 2)
  }

  function restart(reason) {
    log(`Player: restarting Chrome (${reason})`)
    socket?.terminate()
    socket = undefined
    const old = child
    child = undefined
    old?.kill('SIGKILL')
    scheduleLaunch()
  }

  function send(message) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message))
  }

  function sendLoad() {
    if (!session) return
    session.loaded = false
    session.loadSentAt = Date.now()
    const { width, height } = getSize()
    send({ type: 'load', session: session.id, url: session.url, width, height, pixelsPerDot, ...options })
  }

  function fail(target, message) {
    if (session !== target) return
    session = undefined
    send({ type: 'stop' })
    target.onError(new Error(message))
  }

  // Watchdog, once a second.
  const watchdog = setInterval(() => {
    if (!available || closed) return
    const now = Date.now()
    if (child && !socket && now - launchedAt > CONNECT_TIMEOUT_MS) {
      restart('the player page did not connect')
      return
    }
    if (socket && now - lastMessage > SILENCE_MS) {
      // Only the sketch that was running when the page froze is to blame; one sent
      // to the already frozen page is loaded again once Chrome has restarted.
      const frozen = session && session.loadSentAt <= lastMessage ? session : undefined
      restart('the player page stopped responding')
      if (frozen) fail(frozen, 'The sketch stopped responding (an endless loop?).')
      return
    }
    if (session && socket) {
      if (!session.loaded && now - session.loadSentAt > LOAD_TIMEOUT_MS) {
        const target = session
        if (now - lastMessage > PAGE_HUNG_MS) restart('a sketch froze the player while starting')
        fail(target, 'The sketch took too long to start.')
      } else if (session.loaded && !options.paused && now - session.lastFrame > FRAME_TIMEOUT_MS) {
        // The page stopped too (no "alive" either): the sketch froze it, start afresh.
        const target = session
        const hung = now - lastMessage > PAGE_HUNG_MS
        if (hung) restart('a sketch froze the player')
        fail(target, hung ? 'The sketch stopped responding (an endless loop?).' : 'The sketch stopped drawing.')
      }
    }
  }, 1000)

  launch()

  return {
    available,
    token,
    // A player page connected (already checked: from this computer, with the token).
    attach(ws) {
      if (socket && socket !== ws) socket.terminate()
      socket = ws
      lastMessage = Date.now()
      backoff = 1000
      log('Player: page connected')
      send({ type: 'options', ...options })
      ws.on('message', (data, isBinary) => {
        lastMessage = Date.now()
        if (isBinary) {
          const bytes = data instanceof Buffer ? data : Buffer.from(data)
          if (bytes[0] !== MESSAGE.PLAYER_FRAME || bytes.length < 5 || !session) return
          if (bytes.readUInt32BE(1) !== session.id) return
          const { width, height } = getSize()
          const bits = unpack(bytes.subarray(5), width * height)
          if (!bits) return
          session.bits = bits
          session.lastFrame = lastMessage
          return
        }
        let message
        try { message = JSON.parse(data) } catch { return }
        if (!session || message.session !== session.id) return
        if (message.type === 'loaded') {
          session.loaded = true
          session.lastFrame = Date.now()
        } else if (message.type === 'error') {
          fail(session, String(message.message || 'The sketch failed.').slice(0, 300))
        }
      })
      ws.on('close', () => {
        if (socket !== ws) return
        socket = undefined
      })
      // Picks up the sketch that was playing before Chrome restarted, once.
      if (session) {
        session.crashes = (session.crashes ?? 0) + 1
        if (session.crashes > 2) fail(session, 'The sketch made the player crash.')
        else sendLoad()
      }
    },
    // Starts a sketch; returns a source the output reads frames from.
    play({ url, onError }) {
      if (!available) throw new Error('Sketches cannot play: Chrome is not installed on the display computer.')
      const current = { id: nextSession++, url, loaded: false, lastFrame: 0, bits: undefined, onError, crashes: 0 }
      session = current
      if (!child) launch()
      sendLoad()
      return {
        frame() {
          if (session !== current || !current.bits) return
          const bits = current.bits
          current.bits = undefined
          return bits
        },
        stop() {
          if (session !== current) return
          session = undefined
          send({ type: 'stop' })
        },
      }
    },
    setOptions(next) {
      options = { ...options, ...next }
      send({ type: 'options', ...options })
    },
    // A key from the page that has control, for the sketch that plays.
    key({ kind, key, code, keyCode }) {
      if (session?.loaded) send({ type: 'key', kind, key, code, keyCode })
    },
    // The display size changed: the player page reloads with the new grid.
    reload() {
      send({ type: 'reload' })
    },
    get status() {
      return { available, running: Boolean(child), connected: Boolean(socket) }
    },
    close() {
      closed = true
      clearInterval(watchdog)
      clearTimeout(relaunchTimer)
      socket?.terminate()
      child?.kill('SIGKILL')
    },
  }
}
