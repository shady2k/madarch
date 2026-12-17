import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bundledPluginById, type BundledPlugin } from './bundled.js';
import { ClosureRefusal } from './closure-refusal.js';
import { majorOf, type PluginLockEntry } from './lock.js';
import predecessors from './bundled-predecessors.json';
import { readSourceTree, sourceTreeDigest } from './source-tree.js';

type PluginDeclaration = { readonly id: string; readonly path?: string; readonly version: string };
type Match =
  | { readonly state: 'current' }
  | { readonly state: 'previous'; readonly target: BundledPlugin; readonly digest: string }
  | { readonly state: 'skipped'; readonly reason: string };

export function bundledUpgradeOf(product: string, declaration: PluginDeclaration, lock: PluginLockEntry | undefined): Match {
  const target = bundledPluginById(declaration.id);
  if (target === undefined) return { state: 'skipped', reason: 'no bundled plugin has this id' };
  if (declaration.path !== target.folder || (lock !== undefined && lock.path !== target.folder)) {
    return { state: 'skipped', reason: 'the declared or locked path differs from the bundled path' };
  }
  if (lock === undefined) return { state: 'skipped', reason: 'the plugin has no lock entry' };
  if (declaration.version !== majorOf(target.version) || declaration.version !== majorOf(lock.version)) {
    return { state: 'skipped', reason: 'the current bundle does not match the declared major version' };
  }
  const folder = join(product, target.folder);
  if (!lstatSync(dirname(folder), { throwIfNoEntry: false })?.isDirectory()) {
    return { state: 'skipped', reason: 'the plugins directory is missing, linked or is not a directory' };
  }
  if (lstatSync(folder, { throwIfNoEntry: false }) === undefined) {
    return { state: 'skipped', reason: 'the plugin directory is missing' };
  }
  let digest: string;
  try {
    digest = sourceTreeDigest(readSourceTree(folder));
  } catch (error) {
    return { state: 'skipped', reason: (error as Error).message };
  }
  if (lock.closure === target.hash && lock.version === target.version && digest === sourceTreeDigest(target.files)) {
    return { state: 'current' };
  }
  const known = Object.values(predecessors).flat().find(entry => entry.id === lock.id && entry.path === lock.path
    && entry.version === lock.version && entry.closure === lock.closure && entry.digest === digest);
  if (known !== undefined) return { state: 'previous', target, digest };
  return { state: 'skipped', reason: 'the locked version and complete source tree do not match a known bundle' };
}

export function explainPluginUpgrade(error: unknown, product: string, declaration: PluginDeclaration, lock: PluginLockEntry): unknown {
  if (!(error instanceof ClosureRefusal) || !['closure-lock', 'interpreter-pin', 'needs-approval'].includes(error.code)) return error;
  let match: Match;
  try {
    match = bundledUpgradeOf(product, declaration, lock);
  } catch {
    return error;
  }
  const path = join(product, declaration.path ?? lock.path);
  const hint = match.state === 'previous'
    ? `Stop the product and its Fill, run madarch catalogue update in ${product}, then restart and retry Fill.`
    : `This plugin was not updated automatically. Keep any local edits separately, then restore matching plugin sources and lock from the installed release, or roll back the binary, sources and lock together.`;
  const reason = error.message.endsWith('.') ? error.message : `${error.message}.`;
  return new ClosureRefusal(error.code, `${reason} ${path}:1: ${declaration.id}. ${hint}`, error.file, error.line);
}
