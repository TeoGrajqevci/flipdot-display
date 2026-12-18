// Drag a video or a p5 sketch anywhere on the page (onto the display picture) to
// play it on the display.
export function isPlayable(file) {
  return file.type.startsWith('video/') || /\.(mp4|webm|ogv|m4v|mov|js)$/i.test(file.name)
}

export function installDrop({ signal, onFiles, onDragChange }) {
  let depth = 0

  function hasFiles(event) {
    return Array.from(event.dataTransfer?.types || []).includes('Files')
  }

  document.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth++
    onDragChange(true)
  }, { signal })
  document.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }, { signal })
  document.addEventListener('dragleave', () => {
    if (!depth) return
    depth = Math.max(0, depth - 1)
    if (!depth) onDragChange(false)
  }, { signal })
  document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth = 0
    onDragChange(false)
    if (event.dataTransfer.files.length) onFiles(event.dataTransfer.files)
  }, { signal })
}
