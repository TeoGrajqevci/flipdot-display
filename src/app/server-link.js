// The page's live connection to the display server: state, preview frames and
// messages. Reconnects by itself (Wi-Fi drops, server restarts).
const PREVIEW_FRAME = 2

export function createServerLink({ getHello, onWelcome, onState, onFrame, onNotice, onLibrary, onUploads, onControl, onConnection }) {
  let socket
  let retry = 1000
  let timer
  let closed = false

  function connect() {
    if (closed) return
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
    ws.binaryType = 'arraybuffer'
    socket = ws
    ws.addEventListener('open', () => {
      retry = 1000
      onConnection(true)
      ws.send(JSON.stringify({ type: 'hello', ...getHello() }))
    })
    ws.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data)
        if (bytes[0] === PREVIEW_FRAME) onFrame(bytes.subarray(1))
        return
      }
      let message
      try { message = JSON.parse(event.data) } catch { return }
      if (message.type === 'state') onState(message.state)
      else if (message.type === 'welcome' || message.type === 'admin') onWelcome(message)
      else if (message.type === 'notice') onNotice(message)
      else if (message.type === 'library') onLibrary(message)
      else if (message.type === 'uploads') onUploads?.(message)
      else if (message.type === 'control') onControl?.(message)
    })
    ws.addEventListener('close', () => {
      if (socket !== ws) return
      socket = undefined
      onConnection(false)
      if (closed) return
      clearTimeout(timer)
      timer = setTimeout(connect, retry)
      retry = Math.min(10000, retry * 1.5)
    })
  }

  connect()
  // Phones put pages to sleep: reconnect right away when the page comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !socket) {
      clearTimeout(timer)
      connect()
    }
  })

  return {
    send(message) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    },
    get connected() { return socket?.readyState === WebSocket.OPEN },
    close() {
      closed = true
      clearTimeout(timer)
      socket?.close()
    },
  }
}
