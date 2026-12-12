import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClosureRefusal } from '../src/plugin/closure.js';
import { BUNDLED_PLUGINS, bundledClosureHashes } from '../src/plugin/bundled.js';
import { closureTrustProblem, isReleaseClosure } from '../src/plugin/snapshot.js';
import { RELEASE_CLOSURE_HASHES, SUPERSEDED_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
import { lockedClosureOf } from '../src/plugin/dependency-store.js';
import { parsePluginLock } from '../src/plugin/lock.js';
import { seedStarterSet } from '../src/knowledge/seed.js';

test('a protocol upgrade requires the plugin sources and lock to move together', () => {
  const product = mkdtempSync(join(tmpdir(), 'madarch-plugin-release-upgrade-'));
  try {
    const previousLock = readFileSync(join(import.meta.dir, 'fixtures/plugin-release-917462379/plugins.lock'), 'utf8');
    const lockFile = join(product, 'madarch', 'plugins.lock');
    const store = join(product, 'store');
    seedStarterSet(product, 'everything');
    const bundledLock = readFileSync(lockFile, 'utf8');
    const old = parsePluginLock(previousLock, lockFile);
    const current = parsePluginLock(bundledLock, lockFile);
    if (!old.ok || !current.ok) throw new Error('Both release locks must parse');

    // Restore actual source bytes from the previous release, not only its lock.
    const diskFolder = join(product, 'plugins', 'disk');
    rmSync(diskFolder, { recursive: true });
    cpSync(join(import.meta.dir, 'fixtures/plugin-release-917462379/plugins/disk'), diskFolder, { recursive: true });
    writeFileSync(lockFile, previousLock);
    const oldDisk = old.entries.find(entry => entry.id === 'disk')!;
    expect(() => lockedClosureOf(diskFolder, oldDisk, store)).toThrow(ClosureRefusal);
    expect(readFileSync(lockFile, 'utf8')).toBe(previousLock);
    const oldMain = join(diskFolder, 'main.ts');
    const oldEdit = readFileSync(oldMain, 'utf8') + '\n// Product-local change\n';
    writeFileSync(oldMain, oldEdit);
    expect(() => lockedClosureOf(diskFolder, oldDisk, store)).toThrow('approval');
    expect(readFileSync(oldMain, 'utf8')).toBe(oldEdit);
    // The upgrade supplies matching current source and lock together.
    const currentDisk = mkdtempSync(join(tmpdir(), 'madarch-current-disk-'));
    try {
      seedStarterSet(currentDisk, 'everything');
      rmSync(diskFolder, { recursive: true });
      cpSync(join(currentDisk, 'plugins', 'disk'), diskFolder, { recursive: true });
    } finally { rmSync(currentDisk, { recursive: true, force: true }); }

    // Applying the bundled lock trusts the bundled sources only. A local edit stays an intentional review.
    const localFile = join(product, 'plugins', 'disk', 'partition.ts');
    const bundledText = readFileSync(localFile, 'utf8');
    const customization = bundledText + '\n// Product-local change\n';
    writeFileSync(localFile, customization);
    const disk = current.entries.find(entry => entry.id === 'disk')!;
    writeFileSync(lockFile, bundledLock);
    expect(() => lockedClosureOf(join(product, disk.path), disk, store)).toThrow('merge the matching plugin sources');
    expect(readFileSync(localFile, 'utf8')).toBe(customization);

    writeFileSync(localFile, bundledText);
    expect(current.entries.map(entry => entry.id).sort()).toEqual(BUNDLED_PLUGINS.map(plugin => plugin.id).sort());
    for (const entry of current.entries) {
      const folder = join(product, entry.path);
      const closure = lockedClosureOf(folder, entry, store);
      expect(closure.hash).toBe(BUNDLED_PLUGINS.find(plugin => plugin.id === entry.id)!.hash);
      expect(closureTrustProblem(closure, 'production', join(folder, 'plugin.json'))).toBeUndefined();
    }
  } finally {
    rmSync(product, { recursive: true, force: true });
  }
});

test('historical approvals remain exact hashes from their releases', () => {
  expect(RELEASE_CLOSURE_HASHES).toEqual([...bundledClosureHashes(), ...SUPERSEDED_CLOSURE_HASHES]);
  for (const hash of SUPERSEDED_CLOSURE_HASHES) {
    expect(isReleaseClosure(hash)).toBe(true);
    expect(isReleaseClosure((hash.startsWith('0') ? '1' : '0') + hash.slice(1))).toBe(false);
  }
});
