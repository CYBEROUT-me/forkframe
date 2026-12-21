/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const backend = process.env.FORKFRAME_BACKEND ?? 'http://127.0.0.1:8765';

/**
 * In development, serve the pages at the same paths the Python server uses; in site mode
 * (the static forkframe.app build) at the site's paths: home at /, editor at /editor.
 */
function pages(site: boolean): Plugin {
  const routes: [RegExp, string][] = site ? [
    [/^\/(index\.html)?(\?.*)?$/, '/start.html'],
    [/^\/editor(\?.*)?$/, '/editor.html'],
    [/^\/privacy(\?.*)?$/, '/site/privacy.html'],
    [/^\/plans(\?.*)?$/, '/site/plans.html'],
    [/^\/feedback(\?.*)?$/, '/site/feedback.html'],
  ] : [
    [/^\/(index\.html)?(\?.*)?$/, '/editor.html'],
    [/^\/project\/[a-f0-9]{32}(\?.*)?$/, '/editor.html'],
    [/^\/start(\?.*)?$/, '/start.html'],
  ];
  return {
    name: 'forkframe-pages',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const match = routes.find(([pattern]) => pattern.test(req.url ?? ''));
        if (match) req.url = match[1];
        // pdf.js data (fonts, character maps, decoders), copied into the site by site/finish.mjs.
        else if (site && req.url?.startsWith('/pdfjs/')) req.url = '/node_modules/pdfjs-dist/' + req.url.slice(7);
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), pages(mode === 'site')],
  build: {
    // The site goes to Cloudflare (site/finish.mjs completes it); the app's pages into the Python package.
    outDir: mode === 'site' ? resolve(import.meta.dirname, 'dist-site') : resolve(import.meta.dirname, '../src/forkframe/static'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        editor: resolve(import.meta.dirname, 'editor.html'),
        start: resolve(import.meta.dirname, 'start.html'),
        // The feedback form is the site's only (site/finish.mjs moves it to /feedback).
        ...(mode === 'site' ? { feedback: resolve(import.meta.dirname, 'site/feedback.html') } : {}),
      },
    },
  },
  server: {
    port: 5173,
    // The node catalog lives in the Python package (src/forkframe/nodes.json).
    fs: { allow: [resolve(import.meta.dirname, '..')] },
    proxy: Object.fromEntries(['/api', '/workspace', '/dashboard', '/healthz'].map((path) => [path, backend])),
  },
  worker: { format: 'es' },
  test: {
    include: ['src/**/*.test.ts'],
  },
}));
