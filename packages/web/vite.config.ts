import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

/** Server for the development mode. In production it serves the built files itself. */
const API = process.env.TICKFORGE_URL ?? 'http://127.0.0.1:3000';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SERVICE_WORKER = 'sw.js';

/** Everything that ends up in the build, with the notices its license asks for. */
const THIRD_PARTY: readonly { readonly name: string; readonly notice?: string }[] = [
  { name: 'react' },
  { name: 'react-dom' },
  { name: 'scheduler' },
  {
    name: 'lightweight-charts',
    notice:
      'TradingView Lightweight Charts™\n' +
      'Copyright (c) TradingView, Inc. https://www.tradingview.com/\n\n',
  },
  { name: '@fontsource-variable/hanken-grotesk' },
  { name: '@fontsource/ibm-plex-sans-arabic' },
];

/** This package names its license but contains no text of it. */
const FANCY_CANVAS = `fancy-canvas
============

Copyright (c) TradingView, Inc. https://github.com/tradingview/fancy-canvas
Released under the MIT License, whose terms are those of react above.`;

/** Adds `licenses.txt` to the build. */
function licenses(): Plugin {
  return {
    name: 'licenses',
    apply: 'build',
    async generateBundle() {
      const sections = await Promise.all(
        THIRD_PARTY.map(async ({ name, notice = '' }) => {
          const file = new URL(`../../node_modules/${name}/LICENSE`, import.meta.url);
          return `${name}\n${'='.repeat(name.length)}\n\n${notice}${await readFile(file, 'utf8')}`;
        }),
      );
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source: [...sections, FANCY_CANVAS].join('\n\n') });
    },
  };
}

/**
 * Tells the service worker which files to store. It runs after everything is written,
 * because the version depends on the final content.
 */
function serviceWorkerFiles(): Plugin {
  return {
    name: 'service-worker-files',
    apply: 'build',
    async writeBundle({ dir = '' }) {
      const assets = (await readdir(join(dir, 'assets'))).sort();
      const files = ['index.html', ...assets.map((name) => `assets/${name}`)];
      const script = join(dir, SERVICE_WORKER);
      const source = await readFile(script, 'utf8');
      const hash = createHash('sha256').update(source);
      for (const file of files) {
        hash.update(file).update(await readFile(join(dir, file)));
      }
      const paths = files.map((file) => (file === 'index.html' ? '/' : `/${file}`));
      const result = source
        .replaceAll('__SHELL__', () => JSON.stringify(paths))
        .replaceAll('__VERSION__', () => JSON.stringify(hash.digest('hex').slice(0, 16)));
      await writeFile(script, result);
    },
  };
}

export default defineConfig({
  root: ROOT,
  plugins: [react(), licenses(), serviceWorkerFiles()],
  resolve: { conditions: ['@tickforge/source', ...defaultClientConditions] },
  build: {
    // Data URLs would need an exception in the content security policy.
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { index: join(ROOT, 'index.html'), sw: join(ROOT, 'service-worker/sw.ts') },
      output: {
        // Its address must never change, or browsers would keep the old one for good.
        entryFileNames: ({ name }) =>
          name === 'sw' ? SERVICE_WORKER : 'assets/[name]-[hash].js',
      },
    },
  },
  server: {
    proxy: {
      '/v1': {
        target: API,
        ws: true,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReqWs', (request) => {
            request.setHeader('origin', API);
          });
        },
      },
    },
  },
});
