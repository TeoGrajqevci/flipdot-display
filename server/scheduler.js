// What plays on the display. There is no waiting list: whatever someone plays
// replaces what is playing, right away. The page shows who sent what is playing
// (their IP address).
//
// Videos loop and sketches keep running until something else is sent (or for
// videoMaxSeconds / sketchSeconds, when set). When nothing is playing, the idle item
// plays (the time sketch by default).

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const IDLE_RETRY_MS = 10000

export function createScheduler({ queue: settings, startSource, getIdle, log = () => {}, notify = () => {}, onChange = () => {}, now = Date.now }) {
  // { item, source, startedAt, timer }
  let current
  let idleRetryTimer
  let idleFailedAt = -Infinity

  function playedMs(entry = current) {
    if (!entry) return 0
    return entry.item.playedMs + (now() - entry.startedAt)
  }

  // How long an item plays (Infinity: until something else is sent).
  function plannedMs(item) {
    if (item.idle) return Infinity
    const seconds = item.kind === 'video' ? settings.videoMaxSeconds : settings.sketchSeconds
    return seconds ? seconds * 1000 : Infinity
  }

  function start(item) {
    const entry = { item, startedAt: now() }
    current = entry
    const remaining = plannedMs(item) - item.playedMs
    const events = {
      startMs: item.playedMs,
      // Videos always loop: they play until something replaces them.
      loop: item.kind === 'video',
      onEnd: () => finish(entry, 'ended'),
      onError: (error) => finish(entry, 'error', error),
    }
    try {
      entry.source = startSource(item, events)
    } catch (error) {
      // Reported once this call has returned, so a failing source never recurses.
      setTimeout(() => finish(entry, 'error', error))
    }
    if (Number.isFinite(remaining)) entry.timer = setTimeout(() => finish(entry, 'time'), Math.max(0, remaining))
    log(`Playing ${item.idle ? 'idle ' : ''}${item.kind} "${item.label}"${item.owner ? ` from ${item.owner}` : ''}`)
    onChange()
  }

  function stopCurrent() {
    if (!current) return
    clearTimeout(current.timer)
    try { current.source?.stop() } catch (error) { log(`Could not stop ${current.item.label}: ${error.message}`) }
    current = undefined
  }

  function playIdle() {
    stopCurrent()
    const idle = getIdle()
    if (idle && now() - idleFailedAt >= IDLE_RETRY_MS) {
      start(idle)
      return
    }
    // The idle item failed a moment ago: try it again a bit later.
    if (idle && !idleRetryTimer) {
      idleRetryTimer = setTimeout(() => {
        idleRetryTimer = undefined
        if (!current) playIdle()
      }, IDLE_RETRY_MS)
    }
    onChange()
  }

  function finish(entry, reason, error) {
    if (current !== entry) return
    stopCurrent()
    const { item } = entry
    if (reason === 'error') {
      log(`"${item.label}" failed: ${error?.message}`)
      if (item.idle) idleFailedAt = now()
      else if (item.owner) notify(item.owner, 'error', `"${item.label}" could not play: ${error?.message || 'unknown error'}`)
    }
    playIdle()
  }

  function canControl(item, requester) {
    return requester.admin || (item.owner && item.owner === requester.ip)
  }

  return {
    plannedMs,

    // Plays an item now, in place of whatever was playing.
    play(item) {
      item.playedMs = 0
      item.addedAt = now()
      const replaced = current?.item
      stopCurrent()
      if (replaced && !replaced.idle) {
        log(`"${replaced.label}" replaced by "${item.label}" from ${item.owner}`)
        if (replaced.owner && replaced.owner !== item.owner) {
          notify(replaced.owner, 'info', `“${replaced.label}” was replaced by something newer.`)
        }
      }
      start(item)
    },

    // Stops what was sent and goes back to the idle item (sender or admin).
    stop(requester) {
      if (!current || current.item.idle) throw new UserError('Nothing to stop.', 409)
      if (!canControl(current.item, requester)) throw new UserError('Only the computer that sent it can stop it.', 403)
      log(`Stopped "${current.item.label}" (by ${requester.ip})`)
      finish(current, 'stopped')
    },

    // Its sender removed the file that plays: back to the idle item.
    removed(uploadId) {
      if (!current || current.item.uploadId !== uploadId) return
      log(`Stopped "${current.item.label}": its file was removed`)
      finish(current, 'stopped')
    },

    // Starts the current item again, for example with a new display size.
    restart() {
      if (!current) {
        playIdle()
        return
      }
      const entry = current
      if (!entry.item.idle) entry.item.playedMs = playedMs(entry)
      stopCurrent()
      start(entry.item)
    },

    // The idle item changed (for example its file was edited): play the new one.
    refreshIdle() {
      if (!current || current.item.idle) {
        idleFailedAt = -Infinity
        playIdle()
      }
    },

    frame() {
      return current?.source?.frame()
    },

    get current() { return current?.item },

    state() {
      if (!current) return { now: null }
      const { item } = current
      return {
        now: {
          id: item.id,
          kind: item.kind,
          label: item.label,
          origin: item.origin,
          owner: item.owner ?? null,
          // Set when it comes from the library: pages can play it themselves.
          libraryId: item.libraryId ?? null,
          // Set when somebody sent it: the pages of its sender can play it themselves.
          uploadId: item.uploadId ?? null,
          idle: Boolean(item.idle),
          startedAt: current.startedAt,
          playedMs: playedMs(),
          plannedMs: Number.isFinite(plannedMs(item)) ? plannedMs(item) : null,
        },
      }
    },

    start() {
      playIdle()
    },

    close() {
      clearTimeout(idleRetryTimer)
      stopCurrent()
    },
  }
}
