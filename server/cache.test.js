// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createVideoCache } from './sources/cache.js'
import { createUploads } from './uploads.js'

// Videos of 2 × 1 dots: 2 bytes per frame, 25 frames per second.
function setup(t, maxBytes = 1e6) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipdot-test-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const jobs = []
  const start = (_program, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { this.killed = true } })
    jobs.push({
      child,
      name: path.basename(args[args.indexOf('-i') + 1]),
      send: (...bytes) => child.stdout.emit('data', Buffer.from(bytes)),
      end: (code = 0) => child.emit('close', code),
    })
    return child
  }
  const cache = createVideoCache({ ffmpeg: 'ffmpeg', maxBytes, start })
  const video = (name, fields = {}) => {
    const file = path.join(folder, name)
    if (!fs.existsSync(file)) fs.writeFileSync(file, name)
    return { file, label: name, width: 2, height: 1, duration: 1, ...fields }
  }
  return { cache, jobs, video, folder }
}
const show = (source, count) => Array.from({ length: count }, () => source.frame()?.join('') ?? '-')

test('a video plays while it is converted, then loops from memory without decoding again', (t) => {
  const { cache, jobs, video } = setup(t)
  const source = cache.open(video('a'), {})
  assert.deepEqual(show(source, 1), ['-'])
  // Chunks do not stop at the end of a frame.
  jobs[0].send(255, 0, 0)
  assert.deepEqual(show(source, 2), ['10', '-'])
  jobs[0].send(255)
  jobs[0].end()
  assert.deepEqual(show(source, 4), ['01', '10', '01', '10'])
  source.stop()
  assert.equal(source.frame(), undefined)
  assert.deepEqual(show(cache.open(video('a'), {}), 2), ['10', '01'])
  assert.equal(jobs.length, 1)
})

test('the threshold applies to frames already converted', (t) => {
  const { cache, jobs, video } = setup(t)
  let level = 128
  const source = cache.open(video('a'), { getThreshold: () => level })
  jobs[0].send(100, 200)
  jobs[0].end()
  assert.deepEqual(show(source, 1), ['01'])
  level = 50
  assert.deepEqual(show(source, 1), ['11'])
})

test('videos are made ready one by one; the one that plays does not wait', (t) => {
  const { cache, jobs, video } = setup(t)
  cache.prepare([video('a'), video('b'), video('c')])
  assert.deepEqual(jobs.map((job) => job.name), ['a'])
  cache.open(video('c'), {})
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'c'])
  for (const job of [...jobs]) { job.send(1, 2); job.end() }
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'c', 'b'])
})

test('each format is converted; those of the other format are abandoned', (t) => {
  const { cache, jobs, video } = setup(t)
  cache.prepare([video('a')])
  cache.prepare([video('a', { width: 3 })])
  assert.equal(jobs[0].child.killed, true)
  assert.equal(jobs.length, 2)
})

test('memory is limited: what plays goes first, what was used longest ago is removed', (t) => {
  // Room for two videos of 1 second (26 frames of 2 bytes expected each).
  const { cache, jobs, video } = setup(t, 110)
  cache.prepare([video('a'), video('b'), video('c')])
  for (let i = 0; i < 2; i++) { jobs[i].send(...new Array(52).fill(255)); jobs[i].end() }
  assert.deepEqual(jobs.map((job) => job.name), ['a', 'b'], 'c does not push out the others')
  cache.open(video('c'), {})
  assert.equal(cache.has(video('a')), false)
  assert.equal(cache.has(video('b')), true)
  assert.equal(cache.open(video('long', { duration: 60 }), {}), undefined, 'too long to keep: decoded as it plays')
})

test('a video that resumes further than what is converted is decoded as it plays', (t) => {
  const { cache, jobs, video } = setup(t)
  assert.equal(cache.open(video('a', { duration: 60 }), { startSeconds: 30 }), undefined)
  assert.equal(jobs.length, 1, 'and is converted meanwhile')
})

test('a video that cannot be converted is reported once', (t) => {
  const { cache, jobs, video } = setup(t)
  const errors = []
  cache.prepare([video('a')])
  cache.open(video('a'), { onError: (error) => errors.push(error.message) })
  jobs[0].child.stderr.emit('data', 'bad file')
  jobs[0].end(1)
  assert.deepEqual(errors, ['bad file'])
  cache.prepare([video('a')])
  assert.equal(jobs.length, 1)
})

test('files are kept until there are too many, except the one that plays', (t) => {
  const { folder } = setup(t)
  const kept = path.join(folder, 'uploads')
  const uploads = createUploads({ folder: kept, keepFiles: 2, keepBytes: 1000, isPlaying: (id) => id === 'a' })
  const add = (id, bytes = 1, owner = '1') => {
    const file = path.join(kept, `${id}.mp4`)
    fs.writeFileSync(file, id)
    return uploads.add({ id, kind: 'video', label: id, file, owner, bytes })
  }
  add('a'); add('b'); add('c', 1, '2')
  assert.deepEqual(uploads.all.map((item) => item.id), ['a', 'c'])
  assert.deepEqual(fs.readdirSync(kept).sort(), ['a.mp4', 'c.mp4'])
  assert.deepEqual(uploads.listFor('1').map((item) => item.id), ['a'], 'each computer sees its own files')
  add('d', 1000)
  assert.deepEqual(uploads.all.map((item) => item.id), ['a', 'd'])
})
