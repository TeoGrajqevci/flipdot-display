// The files people sent. They stay on the display computer after something else plays,
// so their sender can switch back to them; the ones used longest ago are removed when
// there are too many. They are removed when the server starts again.
import fs from 'node:fs'
import path from 'node:path'

export function createUploads({ folder, keepBytes, keepFiles, isPlaying = () => false, onChange = () => {}, log = () => {} }) {
  const items = new Map()
  let clock = 0
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { recursive: true })

  function remove(item) {
    items.delete(item.id)
    try { fs.rmSync(item.file, { force: true }) } catch (error) { log(`Could not remove ${item.label}: ${error.message}`) }
    onChange(item)
  }

  function trim(added) {
    const total = () => [...items.values()].reduce((sum, item) => sum + item.bytes, 0)
    const removable = [...items.values()]
      .filter((item) => item !== added && !isPlaying(item.id))
      .sort((a, b) => a.lastUsed - b.lastUsed)
    while (removable.length && (items.size > keepFiles || total() > keepBytes)) {
      const item = removable.shift()
      log(`"${item.label}" from ${item.owner} removed to make room`)
      remove(item)
    }
  }

  return {
    get all() { return [...items.values()] },
    get(id) { return items.get(id) },
    // { id, kind, label, file, owner, bytes, duration }
    add(fields) {
      const item = { ...fields, url: `/media/upload/${path.basename(fields.file)}`, lastUsed: ++clock }
      items.set(item.id, item)
      trim(item)
      onChange(item)
      return item
    },
    used(item) { item.lastUsed = ++clock },
    // What the page of their sender shows.
    listFor(ip) {
      return [...items.values()].filter((item) => item.owner === ip)
        .map(({ id, kind, label, url, bytes }) => ({ id, type: kind, label, url, bytes }))
    },
  }
}
