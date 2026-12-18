// Finds the programs the server needs (ffmpeg, ffprobe, Chrome). Services started at
// boot (launchd, systemd) often have a short PATH, so common folders are searched too.
import fs from 'node:fs'
import path from 'node:path'

const folders = [
  ...(process.env.PATH ?? '').split(path.delimiter),
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin',
].filter(Boolean)

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export function findProgram(names, configured) {
  if (configured) return executable(configured) ? configured : undefined
  for (const name of names) {
    if (path.isAbsolute(name)) {
      if (executable(name)) return name
      continue
    }
    for (const folder of folders) {
      const file = path.join(folder, name)
      if (executable(file)) return file
    }
  }
}

export function findChrome(configured) {
  return findProgram([
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'chromium-browser', 'chromium', 'google-chrome', 'google-chrome-stable',
  ], configured)
}
