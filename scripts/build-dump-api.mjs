import { build } from 'esbuild';
import { resolve } from 'node:path';

await build({
  entryPoints: ['vercel/src/dump.mjs'],
  outfile: 'vercel/api/dump.mjs',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  alias: { sdk: resolve('vercel/src/platform.mjs') },
  legalComments: 'inline',
});
console.log('Built vercel/api/dump.mjs');
