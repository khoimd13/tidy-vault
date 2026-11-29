import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { crx } from '@crxjs/vite-plugin';
import manifest from './manifest.config.ts';
import { noRemoteCode } from './scripts/noRemoteCode.ts';

export default defineConfig(({ command }) => ({
  plugins: [preact(), crx({ manifest }), noRemoteCode()],
  // Source maps stay in development only: the Store package should hold just the code it runs.
  build: { target: 'es2022', sourcemap: command === 'serve' },
  // The AI worker is built separately; it is where the libraries' remote defaults live.
  worker: { format: 'es', plugins: () => [noRemoteCode()] },
}));
