// The files people sent. They stay on the display computer's disk, also when the
// server starts again, so their sender finds them at once the next time. Each person
// (each browser, see userFrom in hub.js) sees and plays only their own files, in the
// order they chose. When there are too many, the ones used longest ago are removed.
import fs from 'node:fs'
import path from 'node:path'

const INDEX = 'index.json'
const NAME = /^([a-f0-9]{16})\.[a-z0-9]+$/

export function createUploads({ folder, keepBytes, keepFiles, isPlaying = () => false, onChange = () => {}, log = () => {} }) {
  // In the order of the lists: each person's files keep their order among these.
  let items = new Map()
  let clock = 0
  const indexFile = path.join(folder, INDEX)

  function make(fields) {
    return { ...fields, url: `/media/upload/${path.basename(fields.file)}` }
  }

  // The list as it was saved. Files that are not in it (an unfinished upload, files
  // from an older version) are removed.
  function load() {
    fs.mkdirSync(folder, { recursive: true })
    let saved = []
    try { saved = JSON.parse(fs.readFileSync(indexFile, 'utf8')).items ?? [] } catch { /* None yet. */ }
    for (const fields of Array.isArray(saved) ? saved : []) {
      const match = NAME.exec(String(fields?.name))
      if (!match || match[1] !== fields.id || items.has(fields.id) || typeof fields.user !== 'string') continue
      const file = path.join(folder, fields.name)
      let bytes
      try { bytes = fs.statSync(file).size } catch { continue }
      const lastUsed = Number(fields.lastUsed) || 0
      items.set(fields.id, make({
        id: fields.id, kind: fields.kind === 'sketch' ? 'sketch' : 'video', label: String(fields.label ?? fields.name),
        file, user: fields.user, owner: String(fields.owner ?? ''), bytes,
        duration: typeof fields.duration === 'number' ? fields.duration : NaN, lastUsed,
      }))
      clock = Math.max(clock, lastUsed)
    }
    const kept = new Set([...items.values()].map((item) => path.basename(item.file)))
    for (const name of fs.readdirSync(folder)) {
      if (name !== INDEX && !kept.has(name)) fs.rmSync(path.join(folder, name), { recursive: true, force: true })
    }
    if (items.size) log(`${items.size} file${items.size === 1 ? '' : 's'} sent before kept for their senders`)
  }

  // Written to a temporary file first, so a crash never leaves a half-written list.
  function save() {
    const list = [...items.values()].map(({ id, kind, label, file, user, owner, bytes, duration, lastUsed }) => ({
      id, name: path.basename(file), kind, label, user, owner, bytes, duration: Number.isFinite(duration) ? duration : null, lastUsed,
    }))
    try {
      const temporary = `${indexFile}.tmp`
      fs.writeFileSync(temporary, `${JSON.stringify({ items: list })}\n`)
      fs.renameSync(temporary, indexFile)
    } catch (error) {
      log(`Could not save the list of files sent (${error.message}).`)
    }
  }

  function remove(item) {
    if (items.get(item.id) !== item) return
    items.delete(item.id)
    try { fs.rmSync(item.file, { force: true }) } catch (error) { log(`Could not remove ${item.label}: ${error.message}`) }
    save()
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

  const of = (user) => [...items.values()].filter((item) => item.user === user)

  load()
  save()

  return {
    get all() { return [...items.values()] },
    get(id) { return items.get(id) },
    // { id, kind, label, file, user, owner, bytes, duration }: added at the end of the
    // list of its sender (`user`). `owner` is the IP address it came from.
    add(fields) {
      const item = make({ ...fields, lastUsed: ++clock })
      items.set(item.id, item)
      save()
      trim(item)
      onChange(item)
      return item
    },
    used(item) {
      item.lastUsed = ++clock
      save()
    },
    remove,
    // The files of one person, in their order.
    of,
    // The file after this one in the list of its sender, back to the first after the
    // last; undefined when it is the only one.
    after(item) {
      const list = of(item.user)
      const index = list.indexOf(item)
      return list.length > 1 && index >= 0 ? list[(index + 1) % list.length] : undefined
    },
    // Puts one person's files in the order of `ids`. Files left out keep their order,
    // after the others. Returns whether anything moved.
    reorder(user, ids) {
      const list = of(user)
      const chosen = [...new Set(ids)].map((id) => items.get(id)).filter((item) => item?.user === user)
      const order = [...chosen, ...list.filter((item) => !chosen.includes(item))]
      if (order.every((item, index) => item === list[index])) return false
      // Their places among everybody's files stay the same; only who is where changes.
      let next = 0
      items = new Map([...items.values()].map((item) => {
        const placed = item.user === user ? order[next++] : item
        return [placed.id, placed]
      }))
      save()
      onChange(order[0])
      return true
    },
    // What the pages of one person list.
    listFor(user) {
      return of(user).map(({ id, kind, label, url, bytes }) => ({ id, type: kind, label, url, bytes }))
    },
  }
}
