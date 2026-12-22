// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

// WebPC is served at /pc/ (with / redirecting there). Keep every emitted file under /pc/ (plus
// the /third-party/ notices) so self-hosters can also copy dist/pc and dist/third-party as they are.
export default defineConfig({
  site: 'https://webpc-app.github.io',
  vite: { plugins: [tailwindcss()] },
  build: { inlineStylesheets: 'auto', assets: 'pc/_astro' },
});
