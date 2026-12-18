// The sketches in src/skect/ and the videos in video/, read from disk so that files
// added or edited there show up on every page without restarting anything.
import fs from 'node:fs'
import path from 'node:path'

export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.ogv', '.m4v', '.mov'])
export const SKETCH_EXTENSIONS = new Set(['.js'])

export function labelFor(relativePath) {
  return relativePath.replace(/\.[^.]+$/, '').split('/').map((part) => {
    const words = part.replace(/[-_]+/g, ' ')
    return words.charAt(0).toUpperCase() + words.slice(1)
  }).join(' / ')
}

function walk(folder, extensions, prefix = '') {
  let entries
  try { entries = fs.readdirSync(path.join(folder, prefix), { withFileTypes: true }) } catch { return [] }
  return entries.flatMap((entry) => {
    if (entry.name.startsWith('.')) return []
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) return walk(folder, extensions, relative)
    return entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase()) ? [relative] : []
  })
}

export function createLibrary({ sketches, videos, log }) {
  const folders = { sketch: sketches, video: videos }
  const prefixes = { sketch: 'skect', video: 'video' }
  let items = []
  const listeners = new Set()
  const watchers = []
  let timer

  function scan() {
    const list = (type, extensions) => walk(folders[type], extensions).map((relative) => ({
      id: `${prefixes[type]}/${relative}`,
      type,
      label: labelFor(relative),
      url: `/media/library/${prefixes[type]}/${relative.split('/').map(encodeURIComponent).join('/')}`,
      file: path.join(folders[type], relative),
    })).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    const sketchItems = list('sketch', SKETCH_EXTENSIONS)
    // The time sketch comes first, as before.
    const time = sketchItems.findIndex((item) => item.id === 'skect/time.js')
    if (time > 0) sketchItems.unshift(...sketchItems.splice(time, 1))
    items = [...sketchItems, ...list('video', VIDEO_EXTENSIONS)]
  }

  function changed(file) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      scan()
      for (const listener of listeners) listener(file)
    }, 300)
  }

  scan()
  for (const [type, folder] of Object.entries(folders)) {
    try {
      fs.mkdirSync(folder, { recursive: true })
      const watcher = fs.watch(folder, { recursive: true }, (_event, name) => {
        changed(name ? `${prefixes[type]}/${String(name).split(path.sep).join('/')}` : undefined)
      })
      watcher.on('error', () => {})
      watchers.push(watcher)
    } catch (error) {
      log?.(`Library: cannot watch ${folder} (${error.message}); restart to see new files.`)
    }
  }

  return {
    get items() { return items.map(({ file, ...item }) => item) },
    get(id) { return items.find((item) => item.id === id) },
    // A library file from its URL path, never outside the library folders.
    fileFor(relativeUrl) {
      const [prefix, ...rest] = relativeUrl.split('/')
      const type = Object.keys(prefixes).find((key) => prefixes[key] === prefix)
      if (!type || !rest.length) return
      let parts
      try { parts = rest.map(decodeURIComponent) } catch { return }
      if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) return
      const file = path.resolve(folders[type], ...parts)
      if (!file.startsWith(path.resolve(folders[type]) + path.sep)) return
      return file
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      clearTimeout(timer)
      for (const watcher of watchers) watcher.close()
    },
  }
}
