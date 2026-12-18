// Keeps videos already converted to the dot grid in memory, so switching between them
// is instant: no file to decode again. Each video is converted once per format, in the
// background, and can play while it is still being converted. Frames stay gray (the
// threshold is applied when they are shown), so the slider works on them as before.
import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { threshold } from '../frames.js'
import { FPS, decodeArgs, lastLine } from './video.js'

const BLOCK_FRAMES = 250

// Frames of the same size, in blocks: no copy of everything each time it grows.
function createFrames(frameBytes) {
  const blockBytes = BLOCK_FRAMES * frameBytes
  const blocks = []
  let bytes = 0
  return {
    get bytes() { return bytes },
    get count() { return Math.floor(bytes / frameBytes) },
    append(chunk) {
      for (let offset = 0; offset < chunk.length;) {
        const at = bytes % blockBytes
        if (at === 0) blocks.push(new Uint8Array(blockBytes))
        const part = chunk.subarray(offset, offset + blockBytes - at)
        blocks.at(-1).set(part, at)
        bytes += part.length
        offset += part.length
      }
    },
    get(index) {
      const start = (index % BLOCK_FRAMES) * frameBytes
      return blocks[Math.floor(index / BLOCK_FRAMES)].subarray(start, start + frameBytes)
    },
  }
}

export function createVideoCache({ ffmpeg, maxBytes, log = () => {}, start: startProcess = spawn }) {
  // key → { key, video, frames, estimate, done, child, users, lastUsed }
  const entries = new Map()
  // The videos to have ready in the background, the most wanted first: key → video.
  let wanted = new Map()
  let rank = new Map()
  // Videos that are not wanted come last (Infinity).
  const rankOf = (key) => rank.get(key) ?? Infinity
  // Not converted in the background: they failed, or there is no room for them now.
  const failed = new Set()
  const noRoom = new Set()
  let clock = 0
  let closed = false

  // Undefined when the video cannot be kept (its length is unknown, or it is gone).
  function keyFor({ file, width, height, duration }) {
    if (!ffmpeg || !(duration > 0)) return
    try { return `${file}|${fs.statSync(file).mtimeMs}|${width}x${height}` } catch { /* Removed. */ }
  }
  const estimate = ({ width, height, duration }) => Math.ceil(duration * FPS + 1) * width * height
  const cost = (entry) => (entry.done ? entry.frames.bytes : Math.max(entry.estimate, entry.frames.bytes))

  function drop(entry) {
    if (entries.get(entry.key) === entry) entries.delete(entry.key)
    entry.child?.kill('SIGKILL')
    entry.child = undefined
  }

  // Makes room for a video (`key`), removing the videos wanted least, and among those
  // the ones used longest ago. In the background, only videos wanted less than this one
  // are removed, so the most wanted stay and nothing is converted twice in a loop.
  function makeRoom(bytes, background, key) {
    let free = maxBytes
    for (const entry of entries.values()) free -= cost(entry)
    const removable = [...entries.values()]
      .filter((entry) => !entry.users.size && !(background && rankOf(entry.key) <= rankOf(key)))
      // Infinity - Infinity is NaN: both not wanted, the one used longest ago first.
      .sort((a, b) => (rankOf(b.key) - rankOf(a.key)) || (a.lastUsed - b.lastUsed))
    const removed = []
    while (free < bytes && removable.length) {
      const entry = removable.shift()
      free += cost(entry)
      removed.push(entry)
    }
    if (free < bytes) return false
    removed.forEach(drop)
    return true
  }

  function convert(key, video, background) {
    const { file, width, height, label } = video
    const entry = {
      key, video, frames: createFrames(width * height), estimate: estimate(video),
      done: false, users: new Set(), lastUsed: ++clock,
    }
    entries.set(key, entry)
    const startedAt = Date.now()
    let stderr = ''
    const child = startProcess(ffmpeg, decodeArgs({ file, width, height }), { stdio: ['ignore', 'pipe', 'pipe'] })
    entry.child = child
    // What plays comes first.
    if (background && child.pid) try { os.setPriority(child.pid, 10) } catch { /* Not allowed. */ }

    function fail(message) {
      if (entry.child !== child) return
      drop(entry)
      failed.add(key)
      log(`Could not convert "${label}": ${message}`)
      for (const onError of entry.users) onError(new Error(message))
      next()
    }
    child.stdout.on('data', (chunk) => {
      if (entry.child !== child) return
      entry.frames.append(chunk)
      // The file is much longer than it says.
      if (entry.frames.bytes > maxBytes) fail('This video is too long.')
    })
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000) })
    child.on('error', (error) => fail(`Could not start ffmpeg (${error.message}).`))
    child.on('close', (code) => {
      if (entry.child !== child) return
      if (code !== 0 || !entry.frames.count) {
        fail(lastLine(stderr) || 'The video could not be decoded.')
        return
      }
      entry.child = undefined
      entry.done = true
      log(`"${label}" is ready in ${width} × ${height} (${entry.frames.count} frames, ${((Date.now() - startedAt) / 1000).toFixed(1)} s)`)
      next()
    })
    return entry
  }

  // Converts the next video to have ready, one at a time.
  function next() {
    if (closed || [...entries.values()].some((entry) => !entry.done)) return
    for (const [key, video] of wanted) {
      if (entries.has(key) || failed.has(key) || noRoom.has(key)) continue
      if (makeRoom(estimate(video), true, key)) {
        convert(key, video, true)
        return
      }
      noRoom.add(key)
      log(`"${video.label}" is converted only when it plays: the video memory is full`)
    }
  }

  return {
    // The videos to have ready, the most wanted first: { file, width, height, duration, label }.
    prepare(videos) {
      wanted = new Map(videos.map((video) => [keyFor(video), video]).filter(([key]) => key))
      rank = new Map([...wanted.keys()].map((key, index) => [key, index]))
      noRoom.clear()
      for (const entry of [...entries.values()]) {
        if (!entry.done && !entry.users.size && !wanted.has(entry.key)) drop(entry)
      }
      next()
    },

    // Plays a video from memory, in a loop. Undefined when it has to be decoded as it
    // plays: too long to keep, or not converted yet at the place where it starts.
    open(video, { startSeconds = 0, getThreshold = () => 128, onError }) {
      const key = keyFor(video)
      if (!key) return
      let index = Math.round(startSeconds * FPS)
      const later = index > FPS
      let entry = entries.get(key)
      if (!entry) {
        if (!makeRoom(estimate(video), false, key)) return
        entry = convert(key, video, later)
      }
      entry.lastUsed = ++clock
      if (entry.done) index %= entry.frames.count
      else if (later && index >= entry.frames.count) return
      const { frames, users } = entry
      const report = (error) => onError?.(error)
      users.add(report)
      let previous
      let stopped = false
      return {
        // Called on every tick of the output: the next frame, or nothing to hold the last one.
        frame() {
          if (stopped) return
          if (index >= frames.count) {
            if (!entry.done) return
            index = 0
          }
          previous = threshold(frames.get(index++), previous, undefined, getThreshold())
          return previous
        },
        stop() {
          if (stopped) return
          stopped = true
          users.delete(report)
          entry.lastUsed = ++clock
        },
      }
    },

    // The file was removed.
    forget(file) {
      for (const entry of [...entries.values()]) if (entry.video.file === file) drop(entry)
      next()
    },

    has(video) { return Boolean(entries.get(keyFor(video))?.done) },

    close() {
      closed = true
      for (const entry of [...entries.values()]) drop(entry)
    },
  }
}
