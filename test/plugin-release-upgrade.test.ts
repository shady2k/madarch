import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closureOf, type Closure } from '../src/plugin/closure.js';
import { BUNDLED_PLUGINS, bundledClosureHashes } from '../src/plugin/bundled.js';
import { closureTrustProblem, isReleaseClosure } from '../src/plugin/snapshot.js';
import { RELEASE_CLOSURE_HASHES, SUPERSEDED_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
import { closureOptionsFor, lockedClosureOf } from '../src/plugin/dependency-store.js';
import { parsePluginLock } from '../src/plugin/lock.js';
import predecessors from '../src/plugin/bundled-predecessors.json';
import { readSourceTree, sourceTreeDigest } from '../src/plugin/source-tree.js';
import { PluginHost } from '../src/plugin/host.js';
import { PROTOCOL_VERSION } from '../src/plugin/protocol.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const fixtures = join(import.meta.dir, 'fixtures');
const previous = join(fixtures, 'plugin-release-917462379');
const lockPath = join('madarch', 'plugins.lock');
const parent = cgroupParent();
const sandboxProblem = checkCgroupDelegation(parent) ?? await sandboxSetupProblem({ cgroupParent: parent }) ?? undefined;
if (sandboxProblem !== undefined) {
  if (process.env.MADARCH_SANDBOX_REQUIRED === '1') throw new Error(sandboxProblem.message);
  console.log(`plugin upgrade sandbox cases skipped: ${sandboxProblem.message}`);
}

function lockOf(product: string) {
  const file = join(product, lockPath);
  const lock = parsePluginLock(readFileSync(file, 'utf8'), file);
  if (!lock.ok) throw new Error(lock.message);
  return lock.entries;
}

test('the captured release fixture contains exactly the source trees and locks recorded for migration', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-captured-release-'));
  try {
    const source = previous;
    const recorded = predecessors['917462379'];
    execFileSync('tar', ['-xzf', join(source, 'plugins.tar.gz'), '-C', root]);
    const file = join(source, 'plugins.lock');
    const lock = parsePluginLock(readFileSync(file, 'utf8'), file);
    if (!lock.ok) throw new Error(`${file}:${lock.line}: ${lock.message}`);
    expect(readdirSync(root)).toEqual(['plugins']);
    expect(readdirSync(join(root, 'plugins')).sort()).toEqual(recorded.map(entry => entry.id).sort());
    expect(lock.entries.map(({ id, path, version, closure }) => ({
      id, path, version, closure, digest: sourceTreeDigest(readSourceTree(join(root, path))),
    }))).toEqual(recorded);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a release upgrade merges previous plugin sources and lock while preserving local edits and exact approvals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-plugin-release-upgrade-'));
  const product = join(root, 'product');
  const store = join(root, 'store');
  const git = (...args: string[]) => execFileSync('git', ['-C', product, ...args], { env: gitEnv(SAMPLE_IDENTITY), encoding: 'utf8' });
  const commit = (message: string) => {
    git('add', '-A');
    git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message);
  };
  const host = (closure: Closure, releaseHashes?: readonly string[]) => new PluginHost({
    pluginFolder: closure.folder, closure, repository: product, trust: 'production',
    workRoot: mkdtempSync(join(root, 'host-')), cgroupParent: parent, unconfined: false,
    ...(releaseHashes === undefined ? {} : { releaseHashes }),
  });

  try {
    mkdirSync(join(product, 'madarch'), { recursive: true });
    execFileSync('tar', ['-xzf', join(previous, 'plugins.tar.gz'), '-C', product]);
    cpSync(join(previous, 'plugins.lock'), join(product, lockPath));
    git('init', '--quiet', '--initial-branch=previous');
    commit('Previous release sources and lock');
    const oldLock = lockOf(product);
    const oldDisk = oldLock.find(entry => entry.id === 'disk')!;
    const diskFolder = join(product, oldDisk.path);
    const diskMain = join(diskFolder, 'main.ts');
    expect(() => lockedClosureOf(diskFolder, oldDisk, store)).toThrow('Merge the matching plugin sources');

    // Make a release commit from the previous tree and update its shipped sources and lock together.
    const seeded = join(root, 'new-release');
    mkdirSync(seeded);
    seedStarterSet(seeded, 'everything');
    git('switch', '--quiet', '-c', 'bundled-update');
    rmSync(join(product, 'plugins'), { recursive: true });
    cpSync(join(seeded, 'plugins'), join(product, 'plugins'), { recursive: true });
    cpSync(join(seeded, lockPath), join(product, lockPath));
    commit('Update the bundled sources and lock');
    const newLock = lockOf(product);
    const newDisk = newLock.find(entry => entry.id === 'disk')!;
    const bundledDisk = readFileSync(diskMain, 'utf8');
    expect(newLock.map(entry => entry.id).sort()).toEqual(oldLock.map(entry => entry.id).sort());
    expect(newDisk.closure).not.toBe(oldDisk.closure);
    for (const entry of newLock) {
      const closure = lockedClosureOf(join(product, entry.path), entry, store);
      expect(closure.hash).toBe(BUNDLED_PLUGINS.find(plugin => plugin.id === entry.id)!.hash);
      expect(closureTrustProblem(closure, 'production', join(closure.folder, 'plugin.json'))).toBeUndefined();
      if (sandboxProblem === undefined) {
        const session = await host(closure).open();
        try {
          expect(session.declared).toMatchObject({ protocol: PROTOCOL_VERSION, name: entry.id, rights: { network: 'none' } });
        } finally { await session.close(); }
      }
    }

    // A real merge from the previous release retains the user's edit, but the distributed lock cannot approve it.
    git('switch', '--quiet', '-c', 'customized', 'previous');
    const edit = '// Product-local inventory policy\n';
    const addEdit = (source: string) => source.replace('async function yieldToLoop()', edit + 'async function yieldToLoop()');
    const oldDiskMain = readFileSync(diskMain, 'utf8');
    expect(addEdit(oldDiskMain)).not.toBe(oldDiskMain);
    writeFileSync(diskMain, addEdit(oldDiskMain));
    commit('Customize the previous release');
    git('-c', 'commit.gpgsign=false', 'merge', '--quiet', '--no-edit', 'bundled-update');
    expect(readFileSync(diskMain, 'utf8')).toBe(addEdit(bundledDisk));
    expect(lockOf(product)).toEqual(newLock);
    expect(() => lockedClosureOf(diskFolder, newDisk, store)).toThrow('the sources and lock disagree');
    const edited = closureOf(diskFolder, closureOptionsFor(diskFolder, store));
    await expect(host(edited).open()).rejects.toMatchObject({ code: 'needs-approval' });

    // An installed third-party plugin needs the new exact hash both in its lock and in the approved set.
    const thirdParty = join(product, 'plugins', 'plugin-probe');
    cpSync(join(fixtures, 'plugin-probe'), thirdParty, { recursive: true });
    const original = closureOf(thirdParty);
    const probe = join(thirdParty, 'main.ts');
    const originalSource = readFileSync(probe, 'utf8');
    writeFileSync(probe, originalSource + '\n// A new third-party revision\n');
    const changed = closureOf(thirdParty);
    expect(() => lockedClosureOf(thirdParty, { id: 'plugin-probe', closure: original.hash }, store)).toThrow('the sources and lock disagree');
    const refreshed = lockedClosureOf(thirdParty, { id: 'plugin-probe', closure: changed.hash }, store);
    await expect(host(refreshed, [...RELEASE_CLOSURE_HASHES, original.hash]).open()).rejects.toMatchObject({ code: 'needs-approval' });
    const approved = [...RELEASE_CLOSURE_HASHES, changed.hash];
    expect(closureTrustProblem(refreshed, 'production', join(thirdParty, 'plugin.json'), approved)).toBeUndefined();
    if (sandboxProblem === undefined) {
      const session = await host(refreshed, approved).open();
      try {
        expect(session.declared).toMatchObject({ protocol: PROTOCOL_VERSION, name: 'plugin-probe' });
        expect(session.closureHash).toBe(changed.hash);
      } finally { await session.close(); }
    }
    expect(readFileSync(diskMain, 'utf8')).toBe(addEdit(bundledDisk));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('historical approvals remain exact hashes from their releases', () => {
  expect(RELEASE_CLOSURE_HASHES).toEqual([...bundledClosureHashes(), ...SUPERSEDED_CLOSURE_HASHES]);
  for (const hash of SUPERSEDED_CLOSURE_HASHES) {
    expect(isReleaseClosure(hash)).toBe(true);
    expect(isReleaseClosure((hash.startsWith('0') ? '1' : '0') + hash.slice(1))).toBe(false);
  }
});
