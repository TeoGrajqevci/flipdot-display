// Who you are for the display computer: a random key that this browser keeps. The
// display computer keeps your files under it, so you find them again the next time
// you open the page (also after a restart), and nobody else sees or plays them.
// It goes along with every request in a cookie (see userFrom in server/hub.js).
const KEY = 'flipdot-user'
const VALID = /^[a-f0-9]{32}$/

function newKey() {
  // crypto.randomUUID only exists on https; getRandomValues works everywhere.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function ensureUser() {
  let key
  try { key = localStorage.getItem(KEY) } catch { /* Storage may be unavailable. */ }
  if (!VALID.test(key ?? '')) key = new RegExp(`(?:^|;\\s*)${KEY}=([a-f0-9]{32})`).exec(document.cookie)?.[1]
  if (!VALID.test(key ?? '')) key = newKey()
  try { localStorage.setItem(KEY, key) } catch { /* Kept in the cookie only. */ }
  // Written again on each visit: browsers keep a cookie at most about a year.
  document.cookie = `${KEY}=${key}; path=/; max-age=${400 * 24 * 3600}; samesite=strict`
  return key
}
