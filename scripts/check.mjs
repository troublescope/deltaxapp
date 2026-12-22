import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
  );
}
const modules = files('tgcloud').filter((file) => file.endsWith('.js'));
for (const file of modules) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status) throw new Error(result.stderr);
  for (const match of readFileSync(file, 'utf8').matchAll(
    /(?:from\s*|import\s*)['"]([^'"]+)['"]/g,
  )) {
    const name = match[1];
    if (name === 'sdk' || name.startsWith('sdk/')) continue;
    if (!name.startsWith('.') || !name.endsWith('.js') || !existsSync(resolve(dirname(file), name)))
      throw new Error(`Invalid import in ${file}: ${name}`);
  }
}
console.log(`Checked syntax and imports for ${modules.length} modules.`);
