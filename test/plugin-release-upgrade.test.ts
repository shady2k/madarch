/**
 * The upgrade contract of a product's `plugins.lock` (decision 0035, item 4; ALX-1937; ALX-2067 finding 2; ALX-2113).
 *
 * A product seeded by the release before this one holds the disk plugin's sources and a `madarch/plugins.lock` as that
 * release wrote them. Two things moved since: the plugin's own `product.uses-repository` exception left the plugin
 * (ALX-1937), and `src/plugin-sdk.ts` changed (ALX-2108, PR C) — and the SDK's own files are part of EVERY closure, so
 * the hash that build recorded is not the hash this build computes for the same folder bytes.
 *
 * The contract is therefore stated as it is, never weakened: the unchanged lock is refused as `closure-lock` by the very
 * read a fill makes (`lockedClosureOf`), and refreshing the lock to this release's closure hash runs without a person's
 * approval, because this release trusts that exact closure (`SUPERSEDED_CLOSURE_HASHES`, `isReleaseClosure`). The
 * recorded superseded entry is the hash of the exact superseded `plugins/disk` folder bytes as this build hashes them.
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
import { lockedClosureOf } from '../src/plugin/dependency-store.js';

const repository = fileURLToPath(new URL('..', import.meta.url));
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
  const inventoryNow = [
    '    // File relations and files without text cite the inventory that the repository turn supports.',
    '    // Partition keys narrow file reads, but their partial inventory cannot serve as that evidence.',
    '    const evidenceInventory = wanted !== undefined && tree.files.length > 0',
    '      ? (await readRepositoryTree(pin, { fileFacts: false })).inventory',
    '      : inventory;',
    '    const inventoryContent = JSON.stringify(evidenceInventory);',
  ].join('\n');
  if (![now, typedNow, inventoryNow].every(part => current.includes(part))) throw new Error(`${join(repository, 'plugins/disk/main.ts')}:1: this test rebuilds the previous disk plugin from the edits this release carries, and the file no longer holds them`);
  return current.replace(now, then).replace(typedNow, typedThen).replace(inventoryNow, '    const inventoryContent = JSON.stringify(inventory);');
}

/** The previous release's disk plugin folder, rebuilt from the edits this release carries. */
function previousDiskFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-release-upgrade-'));
  roots.push(root);
  const folder = join(root, 'plugins/disk');
  cpSync(join(repository, 'plugins/disk'), folder, { recursive: true });
  writeFileSync(join(folder, 'main.ts'), previousDiskMain(readFileSync(join(folder, 'main.ts'), 'utf8')));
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
  expect(previous.hash).toBe(SUPERSEDED_CLOSURE_HASHES[0]!);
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

test('an unchanged lock from before the SDK change is refused by the fill, and refreshing it to the release closure runs', () => {
  const folder = previousDiskFolder();
  const closure = closureOf(folder);
  // The record a product seeded by the previous release holds: that build hashed these same folder bytes with the SDK IT
  // carried. The SDK's files are part of every closure and this build's SDK is another text, so the recorded hash is not
  // the one the fill computes — the lock is refused by `lockedClosureOf` before any trust list is consulted.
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
  // Refreshing the lock to this release's closure hash is the supported upgrade: the bytes match, and the release trusts
  // that exact closure, so no person's approval stands in the way.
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
