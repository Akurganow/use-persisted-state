import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// The fixture imports the package by name. The fixture sits inside the package, so the name resolves through
// the package's own `exports` (https://nodejs.org/api/packages.html#self-referencing-a-package-using-its-name),
// which point at the built `esm/` wrappers over `lib/`, never at `src/`. The `dist/` folder is also the
// unpacked extension.
export default defineConfig({
  // Set explicitly: the config is passed by path, and Vite's default root is the working directory.
  root: import.meta.dirname,
  plugins: [react()],
  // Relative asset URLs keep the same build valid under `http://` and under `chrome-extension://`
  // (https://vite.dev/guide/build#relative-base).
  base: './',
  // The denied-storage test loads the app in a sandboxed frame. That frame has the origin `null`, and Vite's default
  // CORS policy refuses it the page's script (https://vite.dev/config/preview-options#preview-cors).
  preview: { cors: true },
  build: {
    emptyOutDir: true,
    rollupOptions: {
      // Vite builds one page by default; the extension page is a second entry (https://vite.dev/guide/build#multi-page-app).
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        extension: resolve(import.meta.dirname, 'extension/page.html'),
      },
    },
  },
})
