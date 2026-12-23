// Copies the canonical skills from <repo>/skills into packages/cli/skills so they
// are bundled with the published npm package.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../../../skills');
const dest = resolve(here, '../skills');

if (!existsSync(source)) {
  console.error(`copy-skills: source directory not found: ${source}`);
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
cpSync(source, dest, { recursive: true });
console.log(`copy-skills: copied ${source} → ${dest}`);
