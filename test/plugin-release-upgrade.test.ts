/**
 * The upgrade contract of a product's `plugins.lock` (decision 0035, item 4; ALX-1937; ALX-2067 finding 2; ALX-2113;
 * madarch-imports-ts-compiler-api-iqwdq).
 *
 * The lock captured from a product initialized at 917462379 remains valid after replacing the engine wherever the release
 * can still form its closure: the same SDK bytes preserve the unchanged plugin closures, and the release trusts the
 * changed plugins' historical hashes. A plugin whose dependency closure changed is refused as `closure-lock` until the
 * product takes the release's own sources and lock, which then run without a person's approval. A mismatched lock still
 * fails before the trust list is consulted.
 */
import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClosureRefusal, SDK_PACKAGE, closureHashOf, closureOf } from '../src/plugin/closure.js';
import { bundledClosureHashes } from '../src/plugin/bundled.js';
import { closureTrustProblem, isReleaseClosure } from '../src/plugin/snapshot.js';
import { RELEASE_CLOSURE_HASHES, SUPERSEDED_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
import { closureOptionsFor, lockedClosureOf } from '../src/plugin/dependency-store.js';
import { parsePluginLock } from '../src/plugin/lock.js';
import { seedStarterSet } from '../src/knowledge/seed.js';

const repository = fileURLToPath(new URL('..', import.meta.url));
const baselineFixture = join(import.meta.dir, 'fixtures', 'plugin-release-917462379');
const baselineDisk = () => readFileSync(join(baselineFixture, 'disk-main.ts.txt'), 'utf8');
/** The disk folder the previous builds carried: their own `main.ts` and `partition.ts`, as exact fixture bytes. */
const ALX2935 = join(import.meta.dir, 'fixtures', 'alx2935');
const previousDiskPartition = () => readFileSync(join(ALX2935, 'disk-partition.ts.txt'));
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/** The disk plugin's main.ts as the previous release carried it: the `product.uses-repository` condition it had. */
function previousDiskMain(current: string): string {
  const now = [
    '    // The product that pinned this repository refers to it (0039, item 1): the host names the product\'s own vertex, and',
    '    // the edge carries the same inventory evidence as the vertex it ends at. A product with no home kind is named here',
    '    // by nothing. Every pinned repository a turn reads is one the product\'s manifest linked, so the edge is stated for',
    '    // each of them and the product\'s own checkout never reaches this plugin (ALX-1937).',
    '    if (inputs.product !== undefined) edges.push(',
  ].join('\n');
  const then = [
    '    // The product that pinned this repository refers to it (0039, item 1): the host names the product\'s own vertex, and',
    '    // the edge carries the same inventory evidence as the vertex it ends at. A product with no home kind is named here',
    '    // by nothing, and the product\'s own checkout is no repository it uses, so neither states an edge.',
    '    if (inputs.product !== undefined && pin.repository !== inputs.productRepository) edges.push(',
  ].join('\n');
  // The plugin's input type named the product's own repository too; the release that carried the exception described its
  // input with that field, and the field left with the exception.
  const typedNow = "product?: { kind: string; key: Record<string, string | number | boolean> } };";
  const typedThen = "product?: { kind: string; key: Record<string, string | number | boolean> }; productRepository?: string };";
  if (![now, typedNow].every(part => current.includes(part))) throw new Error(`${baselineFixture}:1: the Disk fixture does not hold the edits that distinguish the two releases`);
  return current.replace(now, then).replace(typedNow, typedThen);
}


/** Restore the exact source and dependency layout preceding the glob change. */
function withoutGlob(folder: string, name: 'git' | 'disk'): void {
  for (const file of ['package.json', 'bun.lock', 'glob.ts', 'node_modules']) rmSync(join(folder, file), { recursive: true, force: true });
  writeFileSync(join(folder, 'reader.ts'), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy', `${name}-reader.ts.txt`)));
  writeFileSync(join(folder, 'main.ts'), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy', `${name}-main.ts.txt`)));
  if (name === 'git') {
    writeFileSync(join(folder, 'plugin.json'), readFileSync(join(import.meta.dir, 'fixtures/glob-legacy', 'git-plugin.json.txt')));
  }
}

/** The previous release's disk plugin folder, rebuilt from the edits this release carries. */
function previousDiskFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-release-upgrade-'));
  roots.push(root);
  const folder = join(root, 'plugins/disk');
  cpSync(join(repository, 'plugins/disk'), folder, { recursive: true });
  withoutGlob(folder, 'disk');
  writeFileSync(join(folder, 'main.ts'), previousDiskMain(baselineDisk()));
  writeFileSync(join(folder, 'partition.ts'), previousDiskPartition());
  return folder;
}

/** The refusal one call answers, or `undefined` where it answered: the code and words a person reads. */
function refusalOf(call: () => unknown): ClosureRefusal | undefined {
  try { call(); return undefined; } catch (error) {
    if (error instanceof ClosureRefusal) return error;
    throw error;
  }
}

test('the closure of the release before this one is trusted by its exact hash, and only its own bytes', () => {
  const folder = previousDiskFolder();
  const previous = closureOf(folder);
  // The recorded superseded closure is this folder's own hash as THIS build hashes it: the plugin's bytes as the previous
  // release carried them, beside the SDK this build hands every plugin. An edit of any other file moves the hash and has
  // to move this record with it.
  expect(SUPERSEDED_CLOSURE_HASHES).toContain(previous.hash);
  expect(isReleaseClosure(previous.hash)).toBe(true);
  expect(isReleaseClosure(previous.hash, bundledClosureHashes())).toBe(false);
  // A closure the release carries runs without approval; one byte changed in it does not.
  const changed = mkdtempSync(join(tmpdir(), 'madarch-release-upgrade-edited-'));
  roots.push(changed);
  cpSync(folder, changed, { recursive: true });
  writeFileSync(join(changed, 'main.ts'), `${readFileSync(join(changed, 'main.ts'), 'utf8')}\n// an edit in the product\n`);
  const edited = closureOf(changed);
  expect(isReleaseClosure(edited.hash)).toBe(false);
  expect(closureTrustProblem(edited, 'production', join(changed, 'plugin.json'))?.code).toBe('needs-approval');
  // The trust list is the release's closures and the superseded ones, never a wider rule.
  expect(RELEASE_CLOSURE_HASHES).toEqual([...bundledClosureHashes(), ...SUPERSEDED_CLOSURE_HASHES]);
});

test('a lock with different SDK bytes is refused by the fill, and the matching release closure is trusted', () => {
  const folder = previousDiskFolder();
  const closure = closureOf(folder);
  // The SDK's files are part of every closure. Simulate a lock produced with different SDK bytes to exercise the
  // refusal from `lockedClosureOf` before any trust list is consulted.
  const sdk = closure.files.find((file) => file.path === `node_modules/${SDK_PACKAGE}/index.ts`);
  expect(sdk).toBeDefined();
  const earlier = closureHashOf(closure.files.map((file) => file.path === sdk!.path
    ? { ...file, sha256: createHash('sha256').update('the SDK before ALX-2108 changed it').digest('hex') }
    : file));
  expect(earlier).not.toBe(closure.hash);
  const unchanged = refusalOf(() => lockedClosureOf(folder, { id: 'disk', closure: earlier }, undefined));
  expect(unchanged?.code).toBe('closure-lock');
  expect(unchanged?.message).toContain(earlier);
  expect(unchanged?.message).toContain(closure.hash);
  // The release trusts the matching closure without a person's approval.
  const held = lockedClosureOf(folder, { id: 'disk', closure: closure.hash }, undefined);
  expect(held.hash).toBe(closure.hash);
  expect(isReleaseClosure(held.hash)).toBe(true);
  expect(closureTrustProblem(held, 'production', join(folder, 'plugin.json'))).toBeUndefined();
  // A refreshed lock naming the RELEASE's own disk folder is trusted the same way: the product merged upstream as
  // decision 0035 item 3 describes, and runs the bytes this release carries.
  const current = closureOf(join(repository, 'plugins/disk'));
  expect(bundledClosureHashes()).toContain(current.hash);
  expect(lockedClosureOf(join(repository, 'plugins/disk'), { id: 'disk', closure: current.hash }, undefined).hash).toBe(current.hash);
  expect(closureTrustProblem(current, 'production', join(repository, 'plugins/disk/plugin.json'))).toBeUndefined();
});

test('the private build Git closure is trusted only for its exact bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-git-upgrade-'));
  roots.push(root);
  const folder = join(root, 'git');
  cpSync(join(repository, 'plugins/git'), folder, { recursive: true });
  withoutGlob(folder, 'git');
  writeFileSync(join(folder, 'main.ts'), readFileSync(join(baselineFixture, 'git-main.ts.txt')));
  const hash = 'c8b70599deda8820046428c0276ad6278376598748363e456d0f4098c883a1fa';
  const closure = lockedClosureOf(folder, { id: 'git', closure: hash }, undefined);
  expect(closure.hash).toBe(hash);
  expect(closureTrustProblem(closure, 'production', join(folder, 'plugin.json'))).toBeUndefined();
  writeFileSync(join(folder, 'main.ts'), `${readFileSync(join(folder, 'main.ts'), 'utf8')}\n`);
  const edited = closureOf(folder);
  expect(closureTrustProblem(edited, 'production', join(folder, 'plugin.json'))?.code).toBe('needs-approval');
  expect(refusalOf(() => lockedClosureOf(folder, { id: 'git', closure: hash }, undefined))?.code).toBe('closure-lock');
});

test('an existing extracted-glossary product opens its baseline locks, and the plugin whose packages changed needs the refresh', () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-release-locked-product-'));
  roots.push(folder);
  // Restore the exact changed plugin sources and lock captured from the baseline release.
  seedStarterSet(folder, 'extracted-glossary');
  withoutGlob(join(folder, 'plugins/disk'), 'disk');
  withoutGlob(join(folder, 'plugins/git'), 'git');
  writeFileSync(join(folder, 'plugins', 'disk', 'main.ts'), baselineDisk());
  writeFileSync(join(folder, 'plugins', 'disk', 'partition.ts'), previousDiskPartition());
  const gitFolder = join(folder, 'plugins', 'git');
  writeFileSync(join(gitFolder, 'main.ts'), readFileSync(join(baselineFixture, 'git-main.ts.txt')));
  const gitReaderPath = join(gitFolder, 'reader.ts');
  const gitReader = readFileSync(gitReaderPath, 'utf8');
  const cacheStart = gitReader.indexOf('interface ParsedBlob {');
  expect(cacheStart).toBeGreaterThan(0);
  writeFileSync(gitReaderPath, gitReader.slice(0, cacheStart) + readFileSync(join(baselineFixture, 'git-blob-reader.ts.txt'), 'utf8'));
  const glossaryFolder = join(folder, 'plugins', 'glossary');
  const previousGlossary = readFileSync(join(baselineFixture, 'glossary-main.ts.txt'), 'utf8');
  writeFileSync(join(glossaryFolder, 'main.ts'), previousGlossary);
  writeFileSync(join(glossaryFolder, 'usages.ts'), readFileSync(join(baselineFixture, 'glossary-usages.ts.txt')));
  const lockFile = join(folder, 'madarch', 'plugins.lock');
  const lockText = readFileSync(join(baselineFixture, 'plugins.lock'), 'utf8');
  writeFileSync(lockFile, lockText);
  const lock = parsePluginLock(readFileSync(lockFile, 'utf8'), lockFile);
  if (!lock.ok) throw new Error(lock.message);
  const store = join(folder, 'store');
  // A plugin whose sources this release did not change opens the baseline lock: its bytes beside the dependencies the
  // engine restores still hash to the recorded closure, and the release trusts that superseded closure by its hash.
  for (const name of ['disk', 'git', 'glossary']) {
    const entry = lock.entries.find(plugin => plugin.id === name);
    expect(entry).toBeDefined();
    const location = join(folder, entry!.path);
    const closure = lockedClosureOf(location, entry!, store);
    expect(closure.hash).toBe(entry!.closure);
    expect(closureTrustProblem(closure, 'production', join(location, 'plugin.json'))).toBeUndefined();
    expect(bundledClosureHashes().includes(closure.hash)).toBe(false);
  }
  // The imports plugin's dependency closure changed (madarch-imports-ts-compiler-api-iqwdq: the TypeScript compiler and
  // the package its library requires), so a lock the previous release wrote names bytes this release does not carry. The
  // fill refuses that entry as `closure-lock` until the product takes the new plugin sources and lock, exactly as the
  // db-schema plugin's own packages did; the closure this release carries is one it trusts, so the refreshed lock runs
  // with no person's approval.
  const importsEntry = lock.entries.find(plugin => plugin.id === 'imports');
  expect(importsEntry).toBeDefined();
  const importsFolder = join(folder, importsEntry!.path);
  const stale = refusalOf(() => lockedClosureOf(importsFolder, importsEntry!, store));
  expect(stale?.code).toBe('closure-lock');
  expect(stale?.message).toContain(importsEntry!.closure);
  const currentImports = closureOf(importsFolder, closureOptionsFor(importsFolder, store));
  expect(currentImports.hash).not.toBe(importsEntry!.closure);
  expect(bundledClosureHashes()).toContain(currentImports.hash);
  expect(lockedClosureOf(importsFolder, { id: 'imports', closure: currentImports.hash }, store).hash).toBe(currentImports.hash);
  expect(closureTrustProblem(currentImports, 'production', join(importsFolder, 'plugin.json'))).toBeUndefined();
  expect(readFileSync(lockFile, 'utf8')).toBe(lockText);
  // The first partition increase also reached the stand. It changed only this constant in the plugin closure.
  writeFileSync(join(glossaryFolder, 'main.ts'), previousGlossary.replace('48 * 1024', '1024 * 1024'));
  const oneMiB = '73318377b4ccd70a6c21da84e0d7dc4f1d97ced60f0ffc7dd7ae0d3dc409302d';
  expect(closureOf(glossaryFolder).hash).toBe(oneMiB);
  expect(isReleaseClosure(oneMiB)).toBe(true);
});


/**
 * The disk plugin folder the previous build carried: the former release's own `main.ts` and `partition.ts`, beside the
 * files this release keeps byte for byte. The fixtures are those exact bytes, so no Git history is read and the hash the
 * superseded list records is the one only they form beside the SDK every closure carries.
 */
function previousReleaseDiskFolder(root: string): string {
  const folder = join(root, 'plugins/disk');
  cpSync(join(repository, 'plugins/disk'), folder, { recursive: true });
  withoutGlob(folder, 'disk');
  writeFileSync(join(folder, 'main.ts'), readFileSync(join(ALX2935, 'disk-main.ts.txt')));
  writeFileSync(join(folder, 'partition.ts'), readFileSync(join(ALX2935, 'disk-partition.ts.txt')));
  return folder;
}

test('the previous build disk closure is trusted by its exact hash, and only those bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-release-disk-'));
  roots.push(root);
  const folder = previousReleaseDiskFolder(root);
  const previous = closureOf(folder);
  // The recorded entry is this folder's hash as THIS build hashes it: the former release's bytes beside the SDK this
  // release hands every plugin. A product seeded by that build keeps its lock without a person's approval.
  expect(previous.hash).toBe('a8c3232721381f80e1012019f854cd35123c325f48328756b441eada99a62ecb');
  expect(SUPERSEDED_CLOSURE_HASHES).toContain(previous.hash);
  expect(isReleaseClosure(previous.hash)).toBe(true);
  expect(bundledClosureHashes()).not.toContain(previous.hash);
  expect(lockedClosureOf(folder, { id: 'disk', closure: previous.hash }, undefined).hash).toBe(previous.hash);
  expect(closureTrustProblem(previous, 'production', join(folder, 'plugin.json'))).toBeUndefined();
  // The release carries its own disk folder: the changed bytes are no superseded closure, and a lock a product refreshed
  // to them names the folder this build trusts.
  const current = closureOf(join(repository, 'plugins/disk'));
  expect(current.hash).not.toBe(previous.hash);
  expect(bundledClosureHashes()).toContain(current.hash);
  expect(lockedClosureOf(join(repository, 'plugins/disk'), { id: 'disk', closure: current.hash }, undefined).hash).toBe(current.hash);
  // One byte edited in the former folder is not trusted, and a lock naming it is refused before trust is consulted.
  const edited = mkdtempSync(join(tmpdir(), 'madarch-release-disk-edited-'));
  roots.push(edited);
  cpSync(folder, edited, { recursive: true });
  writeFileSync(join(edited, 'main.ts'), `${readFileSync(join(edited, 'main.ts'), 'utf8')}\n// an edit in the product\n`);
  const changed = closureOf(edited);
  expect(isReleaseClosure(changed.hash)).toBe(false);
  expect(closureTrustProblem(changed, 'production', join(edited, 'plugin.json'))?.code).toBe('needs-approval');
  expect(refusalOf(() => lockedClosureOf(edited, { id: 'disk', closure: previous.hash }, undefined))?.code).toBe('closure-lock');
});
