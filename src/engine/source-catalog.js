// The sketches (src/skect/) and videos (video/) on the display computer. The server
// sends an updated list whenever a file there is added, removed or edited.
async function load() {
  try {
    const response = await fetch('/api/library', { cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } catch (error) {
    console.error('Could not load the list of sketches and videos.', error)
    return []
  }
}

export const sources = await load()
export const defaultSourceId = sources[0]?.id ?? ''
