// Run with: npm test
import { test, mock, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createScheduler } from './scheduler.js'

afterEach(() => mock.timers.reset())

const defaults = { sketchSeconds: null, videoMaxSeconds: null, idle: 'idle' }

function setup({ idle = true, ...overrides } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const started = []
  const sources = []
  const notices = []
  const scheduler = createScheduler({
    queue: { ...defaults, ...overrides },
    now: () => Date.now(),
    getIdle: () => (idle ? { id: 'idle', idle: true, kind: 'sketch', label: 'Idle', playedMs: 0 } : undefined),
    startSource(item, events) {
      started.push({ label: item.label, loop: events.loop })
      const source = { item, events, stopped: false, frame: () => undefined, stop() { this.stopped = true } }
      sources.push(source)
      return source
    },
    notify: (ip, level, message) => notices.push({ ip, level, message }),
  })
  scheduler.start()
  return { scheduler, started, sources, notices }
}

let next = 0
const item = (label, owner = '10.0.0.1', fields = {}) => ({ id: `id-${next++}`, kind: 'sketch', label, owner, ...fields })
const video = (label, owner, fields = {}) => item(label, owner, { kind: 'video', duration: 4, ...fields })

test('the idle item plays at first; what is sent replaces it at once', () => {
  const { scheduler, started } = setup()
  assert.equal(scheduler.current.label, 'Idle')
  scheduler.play(item('A'))
  assert.equal(scheduler.current.label, 'A')
  assert.deepEqual(started.map((entry) => entry.label), ['Idle', 'A'])
})

test('a new item replaces the current one right away and its sender is told', () => {
  const { scheduler, sources, notices } = setup()
  scheduler.play(video('A', '1'))
  mock.timers.tick(100)
  scheduler.play(item('B', '2'))
  assert.equal(scheduler.current.label, 'B')
  assert.equal(sources.at(-2).stopped, true)
  assert.deepEqual(notices.map((notice) => notice.ip), ['1'])
})

test('the state says who is playing', () => {
  const { scheduler } = setup()
  scheduler.play(item('A', '192.168.1.42'))
  const { now } = scheduler.state()
  assert.equal(now.owner, '192.168.1.42')
  assert.equal(now.label, 'A')
  assert.equal(now.idle, false)
  assert.deepEqual(Object.keys(scheduler.state()), ['now'], 'no waiting list')
})

test('videos loop and sketches run until something else is sent', () => {
  const { scheduler, started } = setup()
  scheduler.play(video('Clip', '1'))
  assert.equal(started.at(-1).loop, true)
  mock.timers.tick(5 * 60 * 60 * 1000)
  assert.equal(scheduler.current.label, 'Clip')
  scheduler.play(item('Sketch', '2'))
  mock.timers.tick(5 * 60 * 60 * 1000)
  assert.equal(scheduler.current.label, 'Sketch')
})

test('optional limits send the display back to the idle item', () => {
  const { scheduler } = setup({ sketchSeconds: 60, videoMaxSeconds: 600 })
  scheduler.play(item('A', '1'))
  mock.timers.tick(60000)
  assert.equal(scheduler.current.label, 'Idle')
  scheduler.play(video('B', '1'))
  mock.timers.tick(599000)
  assert.equal(scheduler.current.label, 'B')
  mock.timers.tick(1000)
  assert.equal(scheduler.current.label, 'Idle')
})

test('only the sender or the admin can stop what plays', () => {
  const { scheduler } = setup()
  scheduler.play(item('A', '1'))
  assert.throws(() => scheduler.stop({ ip: '2', admin: false }), /Only the computer/)
  scheduler.stop({ ip: '1', admin: false })
  assert.equal(scheduler.current.label, 'Idle')
  scheduler.play(item('B', '1'))
  scheduler.stop({ ip: '3', admin: true })
  assert.equal(scheduler.current.label, 'Idle')
  assert.throws(() => scheduler.stop({ ip: '3', admin: true }), /Nothing to stop/)
})

test('a failing item is reported to its sender and the idle item plays', () => {
  const { scheduler, sources, notices } = setup()
  scheduler.play(item('A', '1'))
  sources.at(-1).events.onError(new Error('boom'))
  assert.equal(scheduler.current.label, 'Idle')
  assert.equal(notices[0].ip, '1')
  assert.match(notices[0].message, /boom/)
})

test('a failing idle item is retried later instead of in a loop', () => {
  const { scheduler, sources, started } = setup()
  sources.at(-1).events.onError(new Error('no chrome'))
  assert.equal(scheduler.current, undefined)
  assert.equal(started.length, 1)
  mock.timers.tick(10000)
  assert.equal(scheduler.current.label, 'Idle')
})

test('removing the file that plays goes back to the idle item; another file changes nothing', () => {
  const { scheduler, sources } = setup()
  scheduler.play(video('A', '1', { uploadId: 'a' }))
  scheduler.removed('b')
  assert.equal(scheduler.current.label, 'A')
  scheduler.removed('a')
  assert.equal(scheduler.current.label, 'Idle')
  assert.equal(sources[1].stopped, true)
})
