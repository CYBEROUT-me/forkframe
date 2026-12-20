/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const backend = process.env.FORKFRAME_BACKEND ?? 'http://127.0.0.1:8765';

/** In development, serve the pages at the same paths the Python server uses. */
function pages(): Plugin {
  const routes: [RegExp, string][] = [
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
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), pages()],
  build: {
    outDir: resolve(import.meta.dirname, '../src/forkframe/static'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        editor: resolve(import.meta.dirname, 'editor.html'),
        start: resolve(import.meta.dirname, 'start.html'),
      },
    },
  },
  server: {
    port: 5173,
    // The node catalog lives in the Python package (src/forkframe/nodes.json).
    fs: { allow: [resolve(import.meta.dirname, '..')] },
    proxy: Object.fromEntries(['/api', '/workspace', '/dashboard', '/healthz'].map((path) => [path, backend])),
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
});
