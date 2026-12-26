import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

// Only stage current inputs. Keep JS (including vendored libraries) byte-for-byte intact.
const files = new Map();
for (const file of readdirSync('src', { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || file.name.endsWith('.d.ts')) continue;
  const source = join(file.parentPath, file.name);
  const modulePath = relative('src', source).replace(/\.ts$/, '.js');
  const output = join('tgcloud', modulePath);
  if (files.has(output)) throw new Error(`Duplicate module: ${output}`);
  files.set(output, source.endsWith('.ts') ? join('dist', modulePath) : source);
}
if (existsSync('tgcloud') && !existsSync('tgcloud/.generated')) {
  throw new Error('Move the existing non-generated tgcloud directory aside before building.');
}
rmSync('tgcloud', { recursive: true, force: true });
mkdirSync('tgcloud');
writeFileSync('tgcloud/.generated', 'Edit src/ instead.\n');
for (const [output, source] of files) {
  mkdirSync(dirname(output), { recursive: true });
  copyFileSync(source, output);
}
