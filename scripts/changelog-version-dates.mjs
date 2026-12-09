/**
 * Fills empty `date` fields in src/changelog/playerChangelog.json from git history.
 * A date is the Europe/Berlin calendar day of the oldest commit that added the
 * `### vX.Y.Z ` heading of that version to CHANGELOG.md. CHANGELOG.md is only read.
 * Dry run by default. `--write` saves the file.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = resolve(root, 'src/changelog/playerChangelog.json');
const write = process.argv.includes('--write');

function git(args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TZ: 'Europe/Berlin' },
  }).trim();
}

if (git(['rev-parse', '--is-shallow-repository']) === 'true') {
  console.log('Shallow clone, fetching the full history.');
  try {
    git(['fetch', '--unshallow']);
  } catch (error) {
    console.error(`git fetch --unshallow failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const entries = JSON.parse(readFileSync(dataPath, 'utf8'));
const missing = [];
for (const entry of entries) {
  if (entry.date) continue;
  const pattern = `^### v${entry.version.replaceAll('.', '\\.')} `;
  const dates = git(['log', '--reverse', '--format=%ad', '--date=format-local:%Y-%m-%d', `-G${pattern}`, '--', 'CHANGELOG.md']);
  const oldest = dates.split('\n')[0];
  if (oldest) entry.date = oldest;
  else missing.push(entry.version);
}
if (missing.length > 0) {
  console.error(`No commit adds a CHANGELOG.md heading for: ${missing.join(', ')}`);
  process.exit(1);
}

const clamped = [];
let newerDate = null;
for (const entry of entries) {
  if (newerDate !== null && entry.date > newerDate) {
    clamped.push(`${entry.version}: ${entry.date} -> ${newerDate}`);
    entry.date = newerDate;
  }
  newerDate = entry.date;
}

for (const entry of entries) console.log(`${entry.version}\t${entry.date}`);
if (clamped.length > 0) console.log(`Set to the date of the next newer entry:\n${clamped.join('\n')}`);
if (write) {
  writeFileSync(dataPath, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(`Wrote ${dataPath}`);
} else {
  console.log('Dry run. Run with --write to save.');
}
