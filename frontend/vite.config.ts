import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  // GitHub Pages serves from /<repo>/; set VITE_BASE=/gigradar/ there. Default works at a domain root.
  base: process.env.VITE_BASE ?? '/',
  build: { chunkSizeWarningLimit: 1600 },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png', 'icon-192.png'],
      manifest: {
        name: 'GigRadar — Delivery Driver Intelligence',
        short_name: 'GigRadar',
        description: 'Predicted delivery hotspots, schedules and earnings tracking from free public data.',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only. Map tiles are deliberately NOT cached (OSM tile policy forbids offline
        // tile storage); API data is kept offline in IndexedDB by the app itself.
        globPatterns: ['**/*.{js,mjs,css,html,png,svg,webmanifest,woff2}'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
        skipWaiting: true,
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
  test: { environment: 'node', setupFiles: ['fake-indexeddb/auto'] },
})
