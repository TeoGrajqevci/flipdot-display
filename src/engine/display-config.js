// The display server provides the dot grid of the display size chosen in the
// admin panel (from the layouts in display.config.js), so the page matches the panels.
async function load() {
  try {
    const response = await fetch('/api/display', { cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } catch (error) {
    console.error('Could not reach the display server; using an 84 × 42 grid.', error)
    return { width: 84, height: 42, layout: 0, layouts: [], offline: true }
  }
}

const display = await load()

// The grid the page draws. It can differ from the display's: without control of
// the display, you can try your file in another format (see setDotGrid).
export let DOT_COLUMNS = display.width
export let DOT_ROWS = display.height

export function setDotGrid(columns, rows) {
  DOT_COLUMNS = columns
  DOT_ROWS = rows
}
export const DISPLAY_LAYOUTS = display.layouts
export const DISPLAY_LAYOUT = display.layout
export const DISPLAY_OFFLINE = Boolean(display.offline)
