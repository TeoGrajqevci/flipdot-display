// Plays a video file on the display: ffmpeg decodes it straight to the dot grid
// (25 frames per second, gray, letterboxed like in the browser) and each tick of
// the output takes the next frame. Nothing depends on a browser being open.
import { spawn, execFile } from 'node:child_process'
import { threshold } from '../frames.js'

export const FPS = 25
const BUFFER_HIGH = 50
const BUFFER_LOW = 20

// Checks that a file is a playable video and returns its length in seconds
// (NaN when the file does not say, as with some WebM recordings).
export function probeVideo(ffprobe, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobe, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file,
    ], { timeout: 20000 }, (error, stdout, stderr) => {
      if (error) {
        // ffprobe names the file in its message: keep only the reason.
        const reason = lastLine(stderr)?.split(': ').at(-1)
        reject(new Error(`This file is not a video the display can play${reason ? ` (${reason})` : ''}.`))
        return
      }
      try {
        const data = JSON.parse(stdout)
        const stream = data.streams?.[0]
        if (stream?.codec_type !== 'video' || !stream.width || !stream.height) {
          reject(new Error('This file does not contain a video track.'))
          return
        }
        resolve({ duration: Number.parseFloat(data.format?.duration), width: stream.width, height: stream.height })
      } catch {
        reject(new Error('This file is not a video the display can play.'))
      }
    })
  })
}

export function lastLine(text) {
  return String(text ?? '').trim().split('\n').filter(Boolean).at(-1)?.slice(0, 200)
}

// Decodes a file to raw gray frames of the size of the dot grid, on standard output.
export function decodeArgs({ file, width, height, before = [] }) {
  const filter = [
    `fps=${FPS}`,
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=area`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
    'format=gray',
  ].join(',')
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', ...before,
    '-i', file, '-an', '-sn', '-dn', '-vf', filter,
    '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
  ]
}

// Decodes while it plays: for videos that are not kept in memory (see cache.js).
export function createVideoSource({ ffmpeg, file, width, height, startSeconds = 0, loop = false, getThreshold = () => 128, onEnd, onError, log }) {
  const frameBytes = width * height
  const frames = []
  let partial = Buffer.alloc(0)
  let previous
  let exited = false
  let stopped = false
  let paused = false
  let stderr = ''

  const args = decodeArgs({
    file, width, height,
    before: [
      ...(loop ? ['-stream_loop', '-1'] : []),
      ...(startSeconds > 0.05 ? ['-ss', startSeconds.toFixed(2)] : []),
    ],
  })
  const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] })

  child.stdout.on('data', (chunk) => {
    partial = partial.length ? Buffer.concat([partial, chunk]) : chunk
    while (partial.length >= frameBytes) {
      // Kept gray: the threshold is applied when the frame is shown, so moving the
      // slider changes the display at once, not after the frames already decoded.
      frames.push(Buffer.from(partial.subarray(0, frameBytes)))
      partial = partial.subarray(frameBytes)
    }
    if (!paused && frames.length > BUFFER_HIGH) {
      paused = true
      child.stdout.pause()
    }
  })
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000) })
  child.on('error', (error) => {
    exited = true
    if (!stopped) onError(new Error(`Could not start ffmpeg (${error.message}).`))
  })
  child.on('close', (code, signal) => {
    exited = true
    if (stopped) return
    if (code !== 0) {
      log?.(`ffmpeg stopped (${code ?? signal}): ${stderr.trim()}`)
      onError(new Error(lastLine(stderr) || 'The video could not be decoded.'))
    } else if (!frames.length) {
      stopped = true
      onEnd()
    }
  })

  return {
    // Called on every tick of the output: the next frame, or nothing to hold the last one.
    frame() {
      if (stopped) return
      const gray = frames.shift()
      const next = gray && (previous = threshold(gray, previous, undefined, getThreshold()))
      if (paused && frames.length < BUFFER_LOW) {
        paused = false
        child.stdout.resume()
      }
      // Every frame has been shown and ffmpeg is done: the video is over.
      if (!next && exited) {
        stopped = true
        queueMicrotask(onEnd)
      }
      return next
    },
    stop() {
      if (stopped && exited) return
      stopped = true
      frames.length = 0
      if (!exited) child.kill('SIGKILL')
    },
  }
}
