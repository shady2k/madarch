import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { BUNDLED_PLUGINS } from '../src/plugin/bundled.js';
import { lockedClosureOf } from '../src/plugin/dependency-store.js';
import { planManifestFill } from '../src/plugin/fill-declarations.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { restrictRepositoryDeclarations } from './repository-contract-fixture.js';
import { readFolderManifestText } from './catalog-folder-fixture.js';

test('repository-only fixture writes sources and restores locked dependency closures', () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-repository-plugins-'));
  try {
    seedRepositoryPlugins(folder);
    restrictRepositoryDeclarations(folder);
    expect(readdirSync(join(folder, 'plugins')).sort()).toEqual(['disk', 'git']);
    const expected = STARTER_FILES.filter(file => file.path.startsWith('plugins/disk/') || file.path.startsWith('plugins/git/'));
    const actual = readdirSync(join(folder, 'plugins'), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(folder.length + 1)).sort();
    expect(actual).toEqual(expected.map(file => file.path).sort());
    for (const file of expected) {
      expect(readFileSync(join(folder, file.path))).toEqual(Buffer.from(file.bytes ?? file.content));
    }
    const lock = parse(readFileSync(join(folder, 'madarch/plugins.lock'), 'utf8'));
    const starterLock = parse(STARTER_FILES.find(file => file.path === 'madarch/plugins.lock')!.content);
    expect(lock.plugins).toEqual(starterLock.plugins.filter((plugin: { id: string }) => ['disk', 'git'].includes(plugin.id)));
    const manifest = parse(readFolderManifestText(folder));
    expect(manifest.plugins.map((plugin: { id: string }) => plugin.id).sort()).toEqual(['disk', 'git']);
    for (const plugin of manifest.plugins) {
      const bundled = BUNDLED_PLUGINS.find(item => item.id === plugin.id)!;
      const sources = expected.filter(file => file.path.startsWith(`plugins/${plugin.id}/`)).map(file => file.path);
      const dependencies = bundled.dependencies.map(file => `${bundled.folder}/${file.path}`);
      expect(plugin.closure.slice().sort()).toEqual([...sources, ...dependencies].sort());
      expect(existsSync(join(folder, 'plugins', plugin.id, 'node_modules'))).toBe(false);
      const entry = lock.plugins.find((item: { id: string }) => item.id === plugin.id);
      expect(lockedClosureOf(join(folder, 'plugins', plugin.id), entry, join(folder, 'store')).hash).toBe(entry.closure);
      expect(existsSync(join(folder, 'plugins', plugin.id, 'node_modules'))).toBe(false);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 10_000);

test('repository extraction closes with product interpretation and a product profile', () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-repository-closure-'));
  try {
    seedRepositoryPlugins(folder);
    const read = readKinds(folder);
    if (!read.present) throw new Error(`${folder}:1: no manifest`);
    const plan = planManifestFill(read.manifest, folder, ['code.repository', 'code.blob']);
    expect(plan.errors).toEqual([]);
    expect(plan.skipped).toEqual([]);
    expect(plan.selectedKinds).toContain('code.repository');
    expect(plan.selectedKinds).toContain('code.blob');
    // R1 (the owner's decision of 2026-11-19, 0b5028570): the closure roots on the engine's protected `system.product`, and
    // the catalogue kind `product` is the product's description, which no kind depends on any more.
    expect(plan.selectedKinds).not.toContain('product');
    expect(plan.selectedKinds).toContain('product-profile');
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 30_000);
