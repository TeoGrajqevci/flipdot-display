# Recorded flip-dot samples

These eight samples are excerpts of a real AlfaZeta XY5 flip-dot panel in Michael von Bothmer’s `mdbug/flipdot` hardware demo. They replace the earlier synthesized sounds.

- Source: https://github.com/mdbug/flipdot/blob/master/docs/videos/tank.mp4
- Project and hardware: https://github.com/mdbug/flipdot
- Source audio processing notes: https://github.com/mdbug/flipdot/blob/master/docs/videos/AUDIO_NOTES.md
- License: MIT; full copyright and permission notice in LICENSE.txt.

The source author has already reduced fan noise. Asset edits: mono conversion, eight 80 ms excerpts with longer contact decay, DC removal, 0.5 ms entry / 18 ms exit fades, and one shared gain adjustment to keep the loudest excerpt at 0.55. Relative levels between recordings are preserved. These are hardware-contact excerpts from a working panel, not studio recordings of individually isolated disks.

Playback raises pitch by five semitones using the browser's offline audio renderer and applies 220 Hz high-pass / 7.2 kHz low-pass filters. It preserves each full recording and filter tail. Every voice has a fixed gain for its entire lifetime; new voices share the remaining headroom without ducking or cutting off existing clicks. Up to 1.5 ms of per-dot staggering reduces synchronized sample buildup.

Excerpt start times (seconds): 70.524, 41.446, 83.886, 79.352, 78.752, 63.478, 7.882, 11.252.

Source MP4 SHA-256: `ee3d0da03b70491e4fd27148ba1d9f39640705655456c5f212909d7f47b3237c`
