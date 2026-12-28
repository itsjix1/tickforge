import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

/** Server for the development mode. In production it serves the built files itself. */
const API = process.env.TICKFORGE_URL ?? 'http://127.0.0.1:3000';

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

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), licenses()],
  resolve: { conditions: ['@tickforge/source', ...defaultClientConditions] },
  build: {
    // Data URLs would need an exception in the content security policy.
    assetsInlineLimit: 0,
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
