// A frame is a Uint8Array with one 0/1 value per dot, row by row. On the network it
// travels packed, 8 dots per byte, first dot in the highest bit.
export const MESSAGE = { PLAYER_FRAME: 1, PREVIEW_FRAME: 2 }

export function pack(bits, target = new Uint8Array(Math.ceil(bits.length / 8))) {
  target.fill(0)
  for (let i = 0; i < bits.length; i++) if (bits[i]) target[i >> 3] |= 128 >> (i & 7)
  return target
}

export function unpack(bytes, count) {
  if (bytes.length !== Math.ceil(count / 8)) return
  const bits = new Uint8Array(count)
  for (let i = 0; i < count; i++) bits[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1
  return bits
}

export function sameFrame(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// Same rule as the browser (src/engine/flip-dot-state.js): with the default level
// of 128, a dot turns white above 144 and black again below 112, so soft edges do
// not chatter.
export function threshold(gray, previous, target = new Uint8Array(gray.length), level = 128) {
  const on = level + 16
  const off = level - 16
  for (let i = 0; i < gray.length; i++) target[i] = gray[i] > (previous?.[i] ? off : on) ? 1 : 0
  return target
}
