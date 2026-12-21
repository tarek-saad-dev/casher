/**
 * Writes a tsconfig that typechecks exactly the given files.
 *
 * Used by .github/workflows/changed-files-typecheck.yml. Files that do not exist on disk are
 * skipped, so the same list can be used against a base worktree where a new file has no version.
 *
 * Usage: node scripts/ci/changed-files-tsconfig.mjs <list.txt> <out.json> <root>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const [listPath, outPath, rootArg] = process.argv.slice(2);
if (!listPath || !outPath) {
  console.error('usage: changed-files-tsconfig.mjs <list.txt> <out.json> <root>');
  process.exit(2);
}

const root = resolve(rootArg ?? process.cwd());
const requested = readFileSync(listPath, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

const present = requested.filter((file) => {
  const absolute = isAbsolute(file) ? file : join(root, file);
  return existsSync(absolute);
});

const skipped = requested.length - present.length;

writeFileSync(
  outPath,
  `${JSON.stringify(
    {
      extends: join(root, 'tsconfig.json'),
      compilerOptions: {
        noEmit: true,
        incremental: false,
        skipLibCheck: true,
      },
      files: present,
    },
    null,
    2,
  )}\n`,
);

console.log(`tsconfig: ${present.length} file(s)${skipped > 0 ? `, ${skipped} skipped (absent here)` : ''}`);
for (const file of present) console.log(`  ${file}`);
