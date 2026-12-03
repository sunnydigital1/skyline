import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

// Forge serves the built files from static/skyline/build, so asset paths must be relative.
// `--mode mock` builds a local preview with sample data and a stand-in Forge bridge.
//
// File names are fixed (no content hashes), so each build overwrites the last one and old files
// never pile up in build/assets. Browsers still pick up new versions because index.html loads
// them with a ?v=<build time> query. Everything is bundled into a single script (see below).
const version = Date.now().toString(36)

function cacheBust() {
  return {
    name: 'skyline-cache-bust',
    transformIndexHtml(html) {
      return html.replace(/(src|href)="(\.\/assets\/[^"?]+)"/g, `$1="$2?v=${version}"`)
    },
  }
}

export default defineConfig(({ mode }) => ({
  base: './',
  resolve: mode === 'mock'
    ? { alias: { '@forge/bridge': fileURLToPath(new URL('./dev/bridge-stub.js', import.meta.url)) } }
    : {},
  plugins: [cacheBust()],
  build: {
    outDir: 'build',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        // One script file. A split-off chunk would import "./index.js" without the ?v= tag, and
        // the browser would treat that as a different file and run the app a second time.
        inlineDynamicImports: true,
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
}))
