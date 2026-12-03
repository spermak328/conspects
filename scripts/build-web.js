import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'public');
const output = path.join(root, 'dist');

await fs.rm(output, { recursive: true, force: true });
await fs.cp(source, output, { recursive: true });
await fs.rm(path.join(output, 'js'), { recursive: true, force: true });
await fs.mkdir(path.join(output, 'js'), { recursive: true });
await build({
  entryPoints: [path.join(source, 'js', 'app.js')],
  outfile: path.join(output, 'js', 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  minify: true,
  sourcemap: false,
  legalComments: 'none'
});
console.log(`Web assets built in ${output}`);
