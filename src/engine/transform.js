// Flips and inverts a frame (one 0/1 per dot, row by row). Used by the display
// server for what plays, and by the page for the preview of your own files, so
// both look the same.
export function transformFrame(bits, width, height, { flipH = false, flipV = false, invert = false } = {}, target = new Uint8Array(bits.length)) {
  const flip = invert ? 1 : 0
  for (let y = 0; y < height; y++) {
    const source = (flipV ? height - 1 - y : y) * width
    const row = y * width
    for (let x = 0; x < width; x++) {
      target[row + x] = bits[source + (flipH ? width - 1 - x : x)] ^ flip
    }
  }
  return target
}
