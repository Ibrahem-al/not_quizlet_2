import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import path from 'path'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'StudyFlow',
        short_name: 'StudyFlow',
        description: 'Flashcards, study games, and spaced repetition that sync to the cloud and keep working offline',
        theme_color: '#1b6ca8',
        background_color: '#ffffff',
        display: 'standalone',
        icons: [
          { src: '/favicon.svg', sizes: '192x192', type: 'image/svg+xml' },
          { src: '/favicon.svg', sizes: '512x512', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        // The photo reader is large and rarely used: only fetched when needed.
        globIgnores: ['**/tesseract*', '**/worker.min*'],
        runtimeCaching: [
          {
            // A stored picture never changes: download it once, then keep it
            // on the device. Saves transfer and makes pictures work offline.
            urlPattern: ({ url }) =>
              url.pathname.includes('/storage/v1/object/public/card-images/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'card-images',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 1500, purgeOnQuotaError: true },
              fetchOptions: { mode: 'cors', credentials: 'omit' },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/') || id.includes('node_modules/react-router-dom')) return 'vendor-react';
          if (id.includes('node_modules/@tiptap')) return 'vendor-editor';
          if (id.includes('node_modules/@dnd-kit')) return 'vendor-dnd';
          if (id.includes('node_modules/framer-motion')) return 'vendor-motion';
          if (id.includes('node_modules/zustand')) return 'vendor-state';
          // Separate chunk so app deploys don't invalidate the cached client.
          if (id.includes('node_modules/@supabase')) return 'vendor-supabase';
        },
      },
    },
    target: 'es2022',
    chunkSizeWarningLimit: 500,
  },
})
