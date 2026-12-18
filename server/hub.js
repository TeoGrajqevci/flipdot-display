// Every open page connects here over a WebSocket (/ws): it receives the state
// (what plays and who sent it, who is connected) and the live frames of the display.
// The hidden player page connects here too, to stream the dots of the sketch it plays.
import crypto from 'node:crypto'
import os from 'node:os'
import { WebSocketServer } from 'ws'
import { MESSAGE, pack } from './frames.js'

const HEARTBEAT_MS = 15000
// A page that cannot keep up (slow Wi-Fi) skips preview frames instead of piling them up.
const MAX_BUFFERED = 64 * 1024

export function normalizeIp(address = '') {
  if (address.startsWith('::ffff:')) return address.slice(7)
  if (address === '::1') return '127.0.0.1'
  return address
}

// Each browser keeps a random key in a cookie (set by the page, see src/app/user.js):
// it says whose files are whose, even when the computer's IP address changes. Without
// it (cookies turned off), the IP address stands in.
const USER_COOKIE = /(?:^|;\s*)flipdot-user=([a-f0-9]{32})(?:;|$)/
export function userFrom(req, ip) {
  const match = USER_COOKIE.exec(String(req.headers.cookie ?? ''))
  return match ? match[1] : `ip:${ip}`
}

// The display computer itself: loopback, or one of its own network addresses.
export function isLocalAddress(ip) {
  if (ip.startsWith('127.')) return true
  return Object.values(os.networkInterfaces()).flat().some((entry) => entry && normalizeIp(entry.address) === ip)
}

// Keys from the page with control: at most this many per second (holding a key down
// repeats it about 30 times a second).
const KEYS_PER_SECOND = 60

function cleanKey(message) {
  const kind = message.kind === 'down' || message.kind === 'up' ? message.kind : undefined
  const key = typeof message.key === 'string' && message.key.length <= 32 ? message.key : undefined
  const code = typeof message.code === 'string' && message.code.length <= 32 ? message.code : ''
  const keyCode = Number.isInteger(message.keyCode) && message.keyCode >= 0 && message.keyCode < 1024 ? message.keyCode : 0
  return kind && key ? { kind, key, code, keyCode } : undefined
}

export function createHub({ httpServer, player, checkPassword, getState, getFrame, getUploads = () => [], onClients = () => {}, log }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  const clients = new Set()
  let stateTimer
  // The page that has taken control of the display: only it can send files to the
  // display and change its options. One page at a time; the newest one takes it.
  let controller

  httpServer.on('upgrade', (req, socket, head) => {
    let url
    try { url = new URL(req.url, 'http://localhost') } catch { return }
    // Other upgrades (Vite's hot reload in development) are left to their owner.
    if (url.pathname !== '/ws') return
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req, url))
  })

  function sendJson(client, message) {
    if (client.ws.readyState === 1) client.ws.send(typeof message === 'string' ? message : JSON.stringify(message))
  }

  function sendFrame(client, bytes) {
    if (client.ws.readyState !== 1 || client.ws.bufferedAmount > MAX_BUFFERED) return
    client.ws.send(bytes, { binary: true })
  }

  function frameMessage(frame) {
    if (!frame) return
    // A new buffer each time: ws may still be sending the previous one.
    const message = new Uint8Array(Math.ceil(frame.length / 8) + 1)
    message[0] = MESSAGE.PREVIEW_FRAME
    pack(frame, message.subarray(1))
    return message
  }

  function connect(ws, req, url) {
    const ip = normalizeIp(req.socket.remoteAddress)
    const local = isLocalAddress(ip)
    if (url.searchParams.get('role') === 'player') {
      if (local && url.searchParams.get('token') === player.token) player.attach(ws)
      else ws.close(1008, 'Not allowed')
      return
    }
    const client = {
      // The id also proves which page an upload comes from, so it is hard to guess.
      ws, ip, local, id: crypto.randomBytes(16).toString('hex'), admin: local, user: userFrom(req, ip),
      connectedAt: Date.now(), alive: true,
    }
    clients.add(client)
    ws.on('pong', () => { client.alive = true })
    ws.on('error', () => {})
    ws.on('close', () => {
      clients.delete(client)
      if (controller === client) {
        controller = undefined
        log(`${ip} left: nobody controls the display`)
      }
      scheduleState()
      onClients()
    })
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      let message
      try { message = JSON.parse(data) } catch { return }
      if (message?.type === 'hello') {
        if (message.password && Date.now() - (client.lastAdminTry ?? 0) >= 1000) {
          client.lastAdminTry = Date.now()
          if (checkPassword(message.password)) client.admin = true
        }
        sendJson(client, { type: 'welcome', you: { id: client.id, ip, admin: client.admin, local } })
        scheduleState()
      } else if (message?.type === 'key') {
        if (controller !== client) return
        const now = Date.now()
        if (now - (client.keyWindow ?? 0) >= 1000) {
          client.keyWindow = now
          client.keyCount = 0
        }
        if (++client.keyCount > KEYS_PER_SECOND) return
        const key = cleanKey(message)
        if (key) player.key?.(key)
      } else if (message?.type === 'control') {
        setControl(client, Boolean(message.take), Boolean(message.ifFree))
      } else if (message?.type === 'admin') {
        // One try per second, so the password cannot be guessed quickly.
        if (Date.now() - (client.lastAdminTry ?? 0) < 1000) return
        client.lastAdminTry = Date.now()
        const ok = checkPassword(message.password)
        if (ok) client.admin = true
        sendJson(client, { type: 'admin', ok, you: { id: client.id, ip, admin: client.admin, local } })
      }
    })
    sendJson(client, { type: 'welcome', you: { id: client.id, ip, admin: client.admin, local } })
    sendJson(client, { type: 'uploads', items: getUploads(client.user) })
    sendJson(client, { type: 'state', state: getState() })
    const current = frameMessage(getFrame())
    if (current) sendFrame(client, current)
    log(`Page opened from ${ip}`)
    scheduleState()
    onClients()
  }

  function setControl(client, take, ifFree) {
    if (take) {
      // After a reconnection the page asks again, but does not take control from somebody else.
      if (controller && controller !== client && ifFree) {
        sendJson(client, { type: 'control', yours: false, by: controller.ip })
        return
      }
      const previous = controller
      controller = client
      if (previous && previous !== client) sendJson(previous, { type: 'control', yours: false, by: client.ip })
      sendJson(client, { type: 'control', yours: true })
      if (previous !== client) log(`${client.ip} took control of the display`)
    } else if (controller === client) {
      controller = undefined
      sendJson(client, { type: 'control', yours: false })
      log(`${client.ip} let go of the display`)
    }
    scheduleState()
  }

  // The IP addresses connected, one row per computer (several tabs count once).
  function connections() {
    const byIp = new Map()
    for (const client of clients) {
      const entry = byIp.get(client.ip) ?? { ip: client.ip, tabs: 0, since: client.connectedAt, local: client.local }
      entry.tabs++
      entry.since = Math.min(entry.since, client.connectedAt)
      byIp.set(client.ip, entry)
    }
    return [...byIp.values()].sort((a, b) => a.since - b.since)
  }

  // Changes often come in bursts (USB status, playback): send the state once per burst.
  function scheduleState() {
    if (stateTimer) return
    stateTimer = setTimeout(() => {
      stateTimer = undefined
      const message = JSON.stringify({ type: 'state', state: getState() })
      for (const client of clients) sendJson(client, message)
    }, 50)
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.ws.terminate()
        continue
      }
      client.alive = false
      try { client.ws.ping() } catch { /* Closing. */ }
    }
  }, HEARTBEAT_MS)

  return {
    connections,
    // The people with a page open (their user keys), the one who came last first.
    users() {
      const sorted = [...clients].sort((a, b) => b.connectedAt - a.connectedAt)
      return [...new Set(sorted.map((client) => client.user))]
    },
    hasControl: (id) => typeof id === 'string' && Boolean(controller) && controller.id === id,
    get control() { return controller ? { ip: controller.ip } : null },
    scheduleState,
    broadcastFrame(frame) {
      const message = frameMessage(frame)
      if (!message) return
      for (const client of clients) sendFrame(client, message)
    },
    // A message for the pages of one computer, such as "your video could not play".
    notify(ip, level, message) {
      for (const client of clients) if (client.ip === ip) sendJson(client, { type: 'notice', level, message })
    },
    // The files of one person changed: only their pages list them.
    sendUploads(user) {
      const items = getUploads(user)
      for (const client of clients) if (client.user === user) sendJson(client, { type: 'uploads', items })
    },
    broadcast(message) {
      const text = JSON.stringify(message)
      for (const client of clients) sendJson(client, text)
    },
    close() {
      clearInterval(heartbeat)
      clearTimeout(stateTimer)
      for (const client of clients) client.ws.terminate()
      wss.close()
    },
  }
}
