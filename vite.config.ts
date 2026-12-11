import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// La prima visita scarica JS e CSS prima che il service worker controlli la pagina.
// Vite conosce i loro nomi definitivi e li include nella copia installabile della stessa build.
function offlineFiles(): Plugin {
  return {
    name: 'ledgy-offline-files',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const bundled = Object.keys(bundle).filter((name) => name.startsWith('assets/')).sort();
      const fixed = ['theme.js', 'manifest.webmanifest', 'icon.svg', 'brand/apple-touch-icon-acqua.png', 'brand/app-icon-acqua-192.png', 'brand/app-icon-acqua-512.png', 'brand/app-icon-acqua-maskable-512.png'];
      const files = ['/', ...[...fixed, ...bundled].map((name) => '/' + name)];
      const template = readFileSync(new URL('./public/sw.js', import.meta.url), 'utf8');
      const hash = createHash('sha256').update(template).update(files.join('\n'));
      for (const path of ['index.html', ...fixed.map((name) => 'public/' + name)]) {
        hash.update(readFileSync(new URL(path, import.meta.url)));
      }
      const build = { revision: hash.digest('hex').slice(0, 16), files };
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: `self.LEDGY_BUILD = ${JSON.stringify(build)};\n${template}` });
    },
  };
}

export default defineConfig({
  plugins: [react(), offlineFiles()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
