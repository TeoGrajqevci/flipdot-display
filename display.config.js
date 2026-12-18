// The real flip-dot display. The dev server uses this file to drive the panels over
// USB, and the on-screen simulation takes its dot grid from the chosen layout.
export default {
  // AlfaZeta panels of 28 × 7 dots.
  panel: { type: 'alfazeta', width: 28, height: 7 },

  // Display formats to choose from on the page (format). `label` is what the page
  // shows. Each row lists the panel addresses as they hang, top row first.
  layouts: [
    {
      label: '3 × 3',
      name: '84 × 42 (3 panels wide)',
      panels: [
        [1, 7, 13],
        [2, 8, 14],
        [3, 9, 15],
        [4, 10, 16],
        [5, 11, 17],
        [6, 12, 18],
      ],
    },
    {
      // The 4th column is not installed yet: check its addresses (19–24 here) and
      // its USB adapter below once it is. If it shows the wrong part of the picture,
      // move its addresses to the start of each row.
      label: '4 × 4',
      name: '112 × 42 (4 panels wide)',
      panels: [
        [1, 7, 13, 19],
        [2, 8, 14, 20],
        [3, 9, 15, 21],
        [4, 10, 16, 22],
        [5, 11, 17, 23],
        [6, 12, 18, 24],
      ],
    },
  ],

  // To turn the picture (flip left–right, upside down) or invert it, use the
  // Display admin options on the page; they are saved in display.settings.json.

  // Whatever someone sends replaces what is playing. Its sender can switch back to it.
  // Videos loop and sketches run until something else is sent.
  queue: {
    sketchSeconds: null, // stop a sketch after this many seconds (null: never)
    videoMaxSeconds: null, // stop a video after this many seconds (null: never)
    idle: 'skect/time.js', // plays when nothing was sent, or after Stop (null: blank display)
  },

  // The files sent stay on the disk for their sender, also after a restart, up to
  // keepMB and keepFiles for everybody together (those played longest ago go first).
  // Videos converted to dots stay in memory up to cacheMB, to switch between them at
  // once (those of the people with the page open first): about 7 MB per minute of
  // video in 4 × 4.
  uploads: { maxVideoMB: 300, maxSketchKB: 256, keepMB: 3000, keepFiles: 50, cacheMB: 512 },

  // Admin options (stop anything, display size and orientation) are
  // open on the display computer itself. To use them from another computer, set a
  // password here, or with FLIPDOT_ADMIN_PASSWORD=… when starting the server.
  adminPassword: '',

  // Sketches play in a hidden Chrome or Chromium, found automatically. Set chromePath
  // if it is installed somewhere else; headless: false shows its window.
  player: { chromePath: null, headless: true, pixelsPerDot: 10 },

  server: { port: 5173 },

  // Each USB adapter drives the panels listed in `addresses`. To find an adapter's
  // name, plug it in and run `ls /dev/tty.usbserial*` in a terminal. The adapter is
  // recognised by the serial number in its name (BG00XYPR…), so the same names also
  // work on Linux, where adapters are called /dev/ttyUSB0, /dev/ttyUSB1…
  baudRate: 57600,
  devices: [
    { path: '/dev/tty.usbserial-BG00XYPR', addresses: [1, 2, 3, 4, 5, 6] },
    { path: '/dev/tty.usbserial-BG00Q55A', addresses: [7, 8, 9, 10, 11, 12] },
    { path: '/dev/tty.usbserial-B00008XX', addresses: [13, 14, 15, 16, 17, 18] },
    // 4th column, not installed yet: replace with its adapter's real name.
    { path: '/dev/tty.usbserial-CHANGE-ME', addresses: [19, 20, 21, 22, 23, 24] },
  ],
}
