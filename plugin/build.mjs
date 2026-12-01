/** Bundle the Client half into the single ModuleLoader artifact DSH loads. */
import { build } from 'esbuild';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const result = await build({
  entryPoints: [join(root, 'src', 'client.js')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2020',
  external: ['react', 'react/*', '@deepseek-ai/*'],
  write: false,
  legalComments: 'none',
});
const code = result.outputFiles[0].text;
const wrapped = `/* built from src/client.js — do not edit by hand */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-yearning',
  factory(require) {
    var module = { exports: {} }; var exports = module.exports;
${code}
    return module.exports;
  },
});
`;
const out = join(root, 'lib', 'client.js');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, wrapped, 'utf8');
console.log(`lib/client.js: ${(Buffer.byteLength(wrapped) / 1024).toFixed(1)} KB`);
