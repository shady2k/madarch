/** Verify that every source and restored dependency closure matches the compiled binary's init lock. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_PLUGINS } from '../src/plugin/bundled.js';
import { interpreterPinProblem } from '../src/plugin/closure.js';
import { lockedClosureOf } from '../src/plugin/dependency-store.js';
import { parsePluginLock, PLUGINS_LOCK_FILE } from '../src/plugin/lock.js';
import { readSourceTree, sourceTreeDigest } from '../src/plugin/source-tree.js';

const [product, store] = process.argv.slice(2);
if (product === undefined || store === undefined) throw new Error('Usage: bun scripts/check-upgraded-plugins.ts <product> <scratch-store>');
const file = join(product, PLUGINS_LOCK_FILE);
const lock = parsePluginLock(readFileSync(file, 'utf8'), file);
if (!lock.ok) throw new Error(`${file}:${lock.line}: ${lock.message}`);

for (const plugin of BUNDLED_PLUGINS) {
  const entry = lock.entries.find(candidate => candidate.id === plugin.id);
  const folder = join(product, plugin.folder);
  if (entry?.closure !== plugin.hash || entry.path !== plugin.folder || entry.version !== plugin.version) {
    throw new Error(`${file}:1: the lock entry for ${plugin.id} does not match the bundled closure`);
  }
  if (sourceTreeDigest(readSourceTree(folder)) !== sourceTreeDigest(plugin.files)) {
    throw new Error(`${folder}:1: the source tree does not match the bundled files`);
  }
  const pin = interpreterPinProblem(lockedClosureOf(folder, entry, store));
  if (pin !== undefined) throw pin;
}
