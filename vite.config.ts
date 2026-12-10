import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    preact(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'capture-worklet.js'],
      manifest: {
        name: 'Parola',
        short_name: 'Parola',
        description: 'A podcast studio on the iPad. One line per voice.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f2f2f5',
        theme_color: '#f2f2f5',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,woff2,svg,png,webmanifest}'],
        maximumFileSizeToCacheInBytes: 3_000_000,
        // the background blur is fetched the first time it is turned on, then kept for offline use
        globIgnores: ['mp/**'],
        runtimeCaching: [{ urlPattern: /\/mp\//, handler: 'CacheFirst', options: { cacheName: 'parola-mp', expiration: { maxEntries: 20 } } }],
        navigateFallback: '/index.html',
        // the legal pages are plain pages of their own, never the app
        navigateFallbackDenylist: [/^\/(privacy|terms)(\.html)?$/],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: false },
  server: { port: 5173 },
});
