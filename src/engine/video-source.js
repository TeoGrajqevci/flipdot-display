// Videos feed the same canvas interface as sketches; no p5.js is involved.
export async function createVideoSource({
  url,
  width,
  height,
  parent,
  signal,
  onError = () => {},
  onPlaybackChange = () => {},
}) {
  const abortError = () => new DOMException('Video loading was cancelled.', 'AbortError')
  if (signal?.aborted) throw abortError()

  const video = document.createElement('video')
  video.muted = true
  video.defaultMuted = true
  video.loop = true
  video.playsInline = true
  video.preload = 'auto'

  const canvas = document.createElement('canvas')
  canvas.dataset.sourceType = 'video'
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('This browser could not create a video canvas.')

  let destroyed = false
  let failure
  let frameHandle = null
  let lastFrameTime = -1
  let loadingTimeout
  let resolveLoading
  let rejectLoading
  const listeners = []
  const useVideoFrames = typeof video.requestVideoFrameCallback === 'function'
  const loaded = new Promise((resolve, reject) => {
    resolveLoading = resolve
    rejectLoading = reject
  })

  function listen(type, listener) {
    video.addEventListener(type, listener)
    listeners.push([type, listener])
  }

  function stopFrames() {
    if (frameHandle === null) return
    if (useVideoFrames) video.cancelVideoFrameCallback(frameHandle)
    else cancelAnimationFrame(frameHandle)
    frameHandle = null
  }

  function render() {
    if (destroyed) return
    context.fillStyle = 'black'
    context.fillRect(0, 0, canvas.width, canvas.height)
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return

    const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
    const frameWidth = video.videoWidth * scale
    const frameHeight = video.videoHeight * scale
    context.drawImage(video, (canvas.width - frameWidth) / 2,
      (canvas.height - frameHeight) / 2, frameWidth, frameHeight)
    lastFrameTime = video.currentTime
  }

  function nextFrame() {
    if (destroyed || video.paused || video.ended || frameHandle !== null) return
    if (useVideoFrames) frameHandle = video.requestVideoFrameCallback(frame)
    else frameHandle = requestAnimationFrame(frame)
  }

  function frame() {
    frameHandle = null
    if (destroyed || video.paused) return
    // The RAF fallback avoids copying the same decoded frame repeatedly.
    if (useVideoFrames || lastFrameTime !== video.currentTime) render()
    nextFrame()
  }

  function resize(nextWidth, nextHeight) {
    if (destroyed) return
    const cssWidth = Math.max(1, Math.floor(nextWidth))
    const cssHeight = Math.max(1, Math.floor(nextHeight))
    const density = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(cssWidth * density)
    canvas.height = Math.round(cssHeight * density)
    canvas.style.width = `${cssWidth}px`
    canvas.style.height = `${cssHeight}px`
    render()
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    stopFrames()
    clearTimeout(loadingTimeout)
    signal?.removeEventListener('abort', destroy)
    for (const [type, listener] of listeners) video.removeEventListener(type, listener)
    rejectLoading?.(failure || abortError())
    resolveLoading = null
    rejectLoading = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    canvas.remove()
  }

  function fail(error) {
    if (destroyed) return
    failure = error
    destroy()
    onError(error)
  }

  function checkReady() {
    if (destroyed || video.readyState < 2) return
    if (!video.videoWidth || !video.videoHeight) {
      fail(new Error('This file does not contain a playable video track.'))
      return
    }
    render()
    resolveLoading?.()
    resolveLoading = null
    rejectLoading = null
  }

  function playbackChanged() {
    if (destroyed) return
    if (video.paused) {
      stopFrames()
      render()
    } else {
      nextFrame()
    }
    onPlaybackChange(video.paused)
  }

  async function play() {
    if (destroyed) throw failure || abortError()
    try {
      await video.play()
      if (destroyed) throw failure || abortError()
      nextFrame()
      onPlaybackChange(video.paused)
    } catch (error) {
      if (destroyed) throw failure || abortError()
      onPlaybackChange(video.paused)
      throw error
    }
  }

  function pause() {
    if (destroyed) return
    video.pause()
    stopFrames()
    render()
    onPlaybackChange(true)
  }

  listen('loadeddata', checkReady)
  listen('canplay', checkReady)
  listen('seeked', render)
  listen('play', playbackChanged)
  listen('pause', playbackChanged)
  listen('error', () => {
    const explanations = {
      1: 'Video loading was interrupted.',
      2: 'The video could not be loaded. Check that the file is available.',
      3: 'The browser could not decode this video. Try an MP4 or WebM with a supported codec.',
      4: 'This video format or codec is not supported by your browser.',
    }
    fail(new Error(explanations[video.error?.code] || 'The video could not be played.'))
  })
  signal?.addEventListener('abort', destroy, { once: true })
  resize(width, height)
  parent.append(canvas)

  // A stalled or invalid local file must not leave the source selector loading forever.
  loadingTimeout = setTimeout(() => fail(new Error('The video did not finish loading. Try another file.')), 30000)
  video.src = url
  video.load()

  await loaded
  try {
    await play()
  } catch (error) {
    // A native Play button can retry autoplay restrictions after a user gesture.
    if (error.name !== 'NotAllowedError') {
      if (!destroyed) fail(error)
      throw error
    }
  } finally {
    clearTimeout(loadingTimeout)
  }
  if (destroyed) throw failure || abortError()

  return {
    canvas,
    resize,
    play,
    pause,
    destroy,
    get paused() { return video.paused },
  }
}
