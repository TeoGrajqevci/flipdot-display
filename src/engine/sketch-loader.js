// Give each beginner sketch its own scope while keeping ordinary p5 calls.
// No imports, exports, or p. prefixes are needed in the student files.
const callbacks = [
  'setup', 'draw', 'mousePressed', 'mouseReleased', 'mouseMoved', 'mouseDragged',
  'mouseClicked', 'doubleClicked', 'mouseWheel', 'keyPressed', 'keyReleased',
  'keyTyped', 'touchStarted', 'touchMoved', 'touchEnded', 'windowResized',
]

export async function loadSketch(url, { signal } = {}) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Could not load the sketch (${response.status}).`)
  const code = await response.text()
  signal?.throwIfAborted()
  const exports = callbacks.map((name) => `${name}: typeof ${name} === 'function' ? ${name} : undefined`).join(',')
  // The scope stays with this p5 instance, including after an asynchronous setup.
  // Function construction is deliberately inside the engine, never the student file.
  return new Function('scope', `with (scope) {\n${code}\nreturn {${exports}}\n}`)
}
