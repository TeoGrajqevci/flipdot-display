// The HTTP side of the server: the JSON API used by the page, uploads, and files.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { UserError } from './scheduler.js'
import { VIDEO_EXTENSIONS, SKETCH_EXTENSIONS } from './library.js'
import { normalizeIp, isLocalAddress, userFrom } from './hub.js'

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
}

const MAX_JSON_BYTES = 16 * 1024
const MAX_UPLOADS_AT_ONCE = 4
const MAX_LIST = 1000

export function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

// Sends a file, with byte ranges: Safari only plays videos served this way.
export function sendFile(req, res, file, { cache = 'no-cache' } = {}) {
  let stat
  try { stat = fs.statSync(file) } catch { stat = undefined }
  if (!stat?.isFile()) {
    sendJson(res, 404, { error: 'Not found.' })
    return
  }
  const headers = {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(),
  }
  let start = 0
  let end = stat.size - 1
  let status = 200
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  if (range && stat.size) {
    if (range[1]) start = Number(range[1])
    if (range[2]) end = range[1] ? Math.min(Number(range[2]), end) : end
    if (!range[1] && range[2]) start = Math.max(0, stat.size - Number(range[2]))
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
      res.end()
      return
    }
    status = 206
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`
  }
  headers['Content-Length'] = stat.size ? end - start + 1 : 0
  res.writeHead(status, headers)
  if (req.method === 'HEAD' || !stat.size) {
    res.end()
    return
  }
  const stream = fs.createReadStream(file, { start, end })
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}

async function readJson(req) {
  // A JSON content type also stops other websites from posting here (it needs CORS).
  if (!String(req.headers['content-type']).startsWith('application/json')) {
    throw new UserError('Expected JSON.', 415)
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_JSON_BYTES) throw new UserError('Request too large.', 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { throw new UserError('Invalid JSON.') }
}

function limit(bytes) {
  let seen = 0
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length
      if (seen > bytes) callback(new UserError(`This file is too large (max ${Math.round(bytes / 1024 / 1024) || 1} MB).`, 413))
      else callback(null, chunk)
    },
  })
}

export function cleanFilename(name) {
  // eslint-disable-next-line no-control-regex
  const base = path.basename(String(name ?? '')).replace(/[\u0000-\u001f\u007f/\\]/g, '').trim()
  return base.slice(0, 80) || 'file'
}

export function createApi({ config, paths, library, uploads, scheduler, probeVideo, checkPassword, getState, makeItem, onSettings, setOptions, hasControl, log }) {
  const uploading = new Map()

  function requester(req) {
    const ip = normalizeIp(req.socket.remoteAddress)
    const local = isLocalAddress(ip)
    return {
      ip,
      local,
      // Whose files these are: the key of this browser (see userFrom in hub.js).
      user: userFrom(req, ip),
      admin: local || checkPassword(req.headers['x-flipdot-admin']),
      // The page sends its id: it must be the page that has taken control of the display.
      control: hasControl(req.headers['x-flipdot-client']),
    }
  }

  function needControl(who) {
    if (!who.control) throw new UserError('Tick “take control of display” first.', 403)
  }

  // Receives a file and keeps it for its sender, at the end of their list; POST
  // /api/play then plays it. Sending does not change the display: no control needed.
  async function upload(req, res, url, who) {
    if (req.headers['content-type'] !== 'application/octet-stream') throw new UserError('Expected a file.', 415)
    const filename = cleanFilename(url.searchParams.get('filename'))
    const extension = path.extname(filename).toLowerCase()
    const kind = VIDEO_EXTENSIONS.has(extension) ? 'video' : SKETCH_EXTENSIONS.has(extension) ? 'sketch' : undefined
    if (!kind) throw new UserError('Send a video (MP4, WebM, MOV…) or a p5 sketch (.js).', 415)
    const maxBytes = kind === 'video' ? config.uploads.maxVideoMB * 1024 * 1024 : config.uploads.maxSketchKB * 1024
    const declared = Number(req.headers['content-length'])
    if (declared > maxBytes) throw new UserError(`This file is too large (max ${kind === 'video' ? `${config.uploads.maxVideoMB} MB` : `${config.uploads.maxSketchKB} KB`}).`, 413)
    if ((uploading.get(who.ip) ?? 0) >= 1) throw new UserError('Wait until your other upload has finished.', 429)
    if ([...uploading.values()].reduce((sum, count) => sum + count, 0) >= MAX_UPLOADS_AT_ONCE) {
      throw new UserError('The display is busy receiving other files. Try again in a moment.', 503)
    }

    const id = crypto.randomBytes(8).toString('hex')
    const file = path.join(paths.uploads, `${id}${extension}`)
    const partial = `${file}.part`
    uploading.set(who.ip, (uploading.get(who.ip) ?? 0) + 1)
    try {
      fs.mkdirSync(paths.uploads, { recursive: true })
      await pipeline(req, limit(maxBytes), fs.createWriteStream(partial))
      fs.renameSync(partial, file)
    } catch (error) {
      fs.rmSync(partial, { force: true })
      throw error instanceof UserError ? error : new UserError('The upload was interrupted.', 400)
    } finally {
      const count = (uploading.get(who.ip) ?? 1) - 1
      if (count) uploading.set(who.ip, count)
      else uploading.delete(who.ip)
    }

    try {
      let duration
      if (kind === 'video') {
        ({ duration } = await probeVideo(file))
      } else {
        const code = fs.readFileSync(file, 'utf8')
        // Only parsed here, never run: a syntax error is reported to the sender right away.
        try {
          // eslint-disable-next-line no-new-func
          new Function('scope', `with (scope) {\n${code}\n}`)
        } catch (error) {
          throw new UserError(`This sketch has an error: ${error.message}`)
        }
        if (!/function\s+(setup|draw)\b|\b(setup|draw)\s*=/.test(code)) {
          throw new UserError('This sketch needs a setup() or draw() function.')
        }
      }
      uploads.add({ id, kind, label: filename, file, user: who.user, owner: who.ip, bytes: fs.statSync(file).size, duration })
      log(`Received "${filename}" from ${who.ip}`)
      return { ok: true, id }
    } catch (error) {
      fs.rmSync(file, { force: true })
      throw error instanceof UserError ? error : new UserError(error.message)
    }
  }

  // A file this person sent before, or undefined: nobody else can play it.
  function ownUpload(id, who) {
    const entry = uploads.get(String(id))
    return entry && (entry.user === who.user || who.admin) ? entry : undefined
  }

  function play(fields, who) {
    const item = makeItem({ id: crypto.randomBytes(8).toString('hex'), owner: who.ip, ...fields })
    scheduler.play(item)
    // Something new plays: the display is no longer paused.
    setOptions({ paused: false }, who)
    return { ok: true, id: item.id }
  }

  function playUpload(entry, who) {
    uploads.used(entry)
    const { kind, label, file, url, duration } = entry
    return play({ kind, label, file, url, duration, origin: 'upload', uploadId: entry.id }, who)
  }

  async function playItem(req, who) {
    const { libraryId, uploadId } = await readJson(req)
    if (uploadId !== undefined) {
      const entry = ownUpload(uploadId, who)
      if (!entry) throw new UserError('This file is no longer on the display computer: send it again.', 404)
      return playUpload(entry, who)
    }
    const entry = library.get(String(libraryId))
    if (!entry) throw new UserError('This sketch or video no longer exists.', 404)
    let duration
    if (entry.type === 'video') ({ duration } = await probeVideo(entry.file))
    return play({
      kind: entry.type, label: entry.label, origin: 'library', libraryId: entry.id, file: entry.file, url: entry.url, duration,
    }, who)
  }

  // Puts your files in a new order: { ids: [upload ids] }.
  async function orderUploads(req, who) {
    const { ids } = await readJson(req)
    if (!Array.isArray(ids) || ids.length > MAX_LIST || !ids.every((id) => typeof id === 'string')) {
      throw new UserError('Expected a list of files.')
    }
    uploads.reorder(who.user, ids)
    return { ok: true }
  }

  // Removes one of your files: { id }. When it plays on the display, your next file
  // plays instead, or the idle item after your last one.
  async function removeUpload(req, who) {
    const { id } = await readJson(req)
    const entry = ownUpload(id, who)
    if (!entry) throw new UserError('This file is no longer on the display computer.', 404)
    const playing = scheduler.current?.uploadId === entry.id
    if (playing && !who.control && !who.admin) {
      throw new UserError('It is playing on the display: tick “take control of display” to remove it.', 403)
    }
    const next = playing ? uploads.after(entry) : undefined
    if (next) playUpload(next, who)
    else if (playing) scheduler.removed(entry.id)
    uploads.remove(entry)
    log(`"${entry.label}" removed by ${who.ip}`)
    return { ok: true }
  }

  // Returns true when the request was handled here.
  return async function handle(req, res) {
    let url
    try { url = new URL(req.url, 'http://localhost') } catch { return false }
    const route = url.pathname
    if (!route.startsWith('/api/') && !route.startsWith('/media/')) return false
    const who = requester(req)
    try {
      if (route.startsWith('/media/library/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = library.fileFor(route.slice('/media/library/'.length))
        if (!file) throw new UserError('Not found.', 404)
        sendFile(req, res, file)
        return true
      }
      // Uploaded files are only for the player on this computer and for the person
      // who sent them, never for other visitors.
      if (route.startsWith('/media/upload/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const name = route.slice('/media/upload/'.length)
        const entry = /^[a-f0-9]{16}\.[a-z0-9]+$/.test(name) ? uploads.get(name.slice(0, 16)) : undefined
        if (!entry || !(who.local || entry.user === who.user)) throw new UserError('Not found.', 404)
        sendFile(req, res, entry.file, { cache: 'no-store' })
        return true
      }
      const key = `${req.method} ${route}`
      if (key === 'GET /api/display') sendJson(res, 200, getState().display)
      else if (key === 'GET /api/library') sendJson(res, 200, library.items)
      else if (key === 'GET /api/state' || key === 'GET /api/health') sendJson(res, 200, getState())
      else if (key === 'POST /api/upload') sendJson(res, 200, await upload(req, res, url, who))
      else if (key === 'POST /api/uploads/order') sendJson(res, 200, await orderUploads(req, who))
      else if (key === 'POST /api/uploads/remove') sendJson(res, 200, await removeUpload(req, who))
      else if (key === 'POST /api/play') {
        needControl(who)
        sendJson(res, 200, await playItem(req, who))
      } else if (key === 'POST /api/stop') {
        await readJson(req)
        if (!who.admin) needControl(who)
        scheduler.stop(who)
        sendJson(res, 200, { ok: true })
      } else if (key === 'POST /api/options') {
        const body = await readJson(req)
        needControl(who)
        setOptions(body, who)
        sendJson(res, 200, { ok: true })
      } else if (key === 'POST /api/admin') {
        const { password } = await readJson(req)
        const ok = who.local || checkPassword(password)
        if (!ok) await new Promise((resolve) => setTimeout(resolve, 1000))
        sendJson(res, ok ? 200 : 403, ok ? { ok } : { error: 'Wrong password.' })
      } else if (key === 'POST /api/settings') {
        const body = await readJson(req)
        // The format can be changed by the page that has control; the orientation of
        // the panels only by the admin.
        const onlyLayout = Object.keys(body ?? {}).every((name) => name === 'layout')
        if (!who.admin && !(onlyLayout && who.control)) {
          throw new UserError(onlyLayout ? 'Tick “take control of display” first.' : 'Only the admin can change the display options.', 403)
        }
        await onSettings(body, who)
        sendJson(res, 200, { ok: true })
      } else {
        throw new UserError('Not found.', 404)
      }
    } catch (error) {
      if (!(error instanceof UserError)) log(`${req.method} ${route} failed: ${error.stack || error.message}`)
      if (res.headersSent) res.destroy()
      else sendJson(res, error.status ?? 500, { error: error instanceof UserError ? error.message : 'Something went wrong on the display computer.' })
      // Stop receiving a refused upload.
      if (!req.complete) req.resume()
    }
    return true
  }
}

export function createStatic(root) {
  return function serve(req, res) {
    let route
    try { route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname) } catch { route = '/' }
    if (route === '/' || route === '') route = '/index.html'
    const file = path.resolve(root, `.${route}`)
    if (!file.startsWith(root + path.sep) || route.includes('\0')) {
      sendJson(res, 404, { error: 'Not found.' })
      return
    }
    const hashed = route.startsWith('/assets/')
    sendFile(req, res, file, { cache: hashed ? 'public, max-age=31536000, immutable' : 'no-cache' })
  }
}
