import { defineConfig } from 'vite'

// Vite builds the pages; the display server (server/index.js) serves them and
// runs the queue. `npm run dev` starts that server with Vite inside it.
export default defineConfig({
  server: {
    // Reachable from other computers on the same network, by IP address or by
    // the computer's name, for example http://display-mac.local:5173
    allowedHosts: ['.local'],
  },
  build: {
    // p5.js alone is about 1.2 MB.
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: 'index.html',
        // The hidden page that plays sketches for the display (see server/player.js).
        player: 'player.html',
      },
    },
  },
})
