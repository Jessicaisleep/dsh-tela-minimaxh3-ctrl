#!/usr/bin/env node
/**
 * Copy the backend modules the standalone build needs into `standalone/lib/`.
 *
 * The standalone folder has to be self-contained (a user copies it alone to a
 * machine with no DSH), which means it cannot import from `../lib/`. Keeping a
 * second copy risks drift: a fix lands in `lib/routes.js` and the web build
 * keeps serving the old route table. This script is the only supported way to
 * refresh that copy, and `tests/smoke.mjs` fails when the two disagree.
 *
 *   node scripts/sync-standalone.mjs          # copy
 *   node scripts/sync-standalone.mjs --check  # verify only, exit 1 on drift
 */
import { copyFile, readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * The dependency closure of `standalone/server.mjs`, derived by following every
 * `from './x.js'` it and the modules it pulls in. `tools.js` is deliberately
 * absent: only `index.js` uses it, to register agent tools with the DSH host.
 */
export const MODULES = [
  'schema.js',
  'store.js',
  'probe.js',
  'download.js',
  'server.js',
  'runtime.js',
  'routes.js',
];

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FROM = join(ROOT, 'lib');
const TO = join(ROOT, 'standalone', 'lib');
const checkOnly = process.argv.includes('--check');

// Imported by `tests/smoke.mjs` for the module list alone — only act when run
// directly, so a test run never rewrites the copies it is checking.
const invokedDirectly = process.argv[1] !== undefined
  && fileURLToPath(import.meta.url) === join(process.argv[1]);

if (invokedDirectly) await sync();

async function sync() {
  const drift = [];
  const copied = [];

  await mkdir(TO, { recursive: true });
  for (const name of MODULES) {
    const source = await readFile(join(FROM, name));
    let current;
    try {
      current = await readFile(join(TO, name));
    } catch {
      current = undefined;
    }
    if (current !== undefined && source.equals(current)) continue;
    if (checkOnly) {
      drift.push(`${name} (${current === undefined ? 'missing' : 'differs'})`);
      continue;
    }
    await copyFile(join(FROM, name), join(TO, name));
    copied.push(name);
  }

  if (checkOnly) {
    if (drift.length > 0) {
      console.error(`standalone/lib is out of date: ${drift.join(', ')}`);
      console.error('run: node scripts/sync-standalone.mjs');
      process.exitCode = 1;
    } else {
      console.log(`standalone/lib matches lib/ (${MODULES.length} modules)`);
    }
  } else {
    console.log(copied.length === 0
      ? `standalone/lib already up to date (${MODULES.length} modules)`
      : `copied ${copied.length}: ${copied.join(', ')}`);
  }
}
