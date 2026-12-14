/**
 * The words the plan answers with (ALX-3122): every kind it names carries the reader-facing name its declaration gives, so
 * the preparation panel and a run's page never show the key of a kind the sidebar happens to leave out.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { parseDocument } from 'yaml';
import { fillPlanView, prepareFillAdmission } from '../src/knowledge/fill-plan.js';
import { committedFillManifests } from '../src/product/manifest/fill-config.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { commitProduct } from './knowledge-fixture.js';
import { fixture } from './plugin-fill-scenario-fixture.js';

test('the plan names every kind with the words its declaration gives, in every language it declares (ALX-3122)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'fill-plan-words-'));
  try {
    seedStarterSet(folder);
    const read = readKinds(folder);
    if (!read.present) throw new Error(`${folder}:1: the starter set has no kinds manifest`);
    expect(read.manifest.findings).toEqual([]);
    const kinds = [...read.manifest.kinds.keys()];
    const plan = fillPlanView(read.manifest, folder, kinds, kinds, [], true);
    expect(plan.kinds.length).toBeGreaterThan(0);
    for (const kind of plan.kinds) {
      const declared = read.manifest.kinds.get(kind.kind)?.labels;
      if (declared === undefined) continue;
      // The same words, in the same languages: a page reads them and never falls back to the key.
      expect(kind.labels).toEqual(declared);
    }
    // A kind the left menu leaves out is named all the same, under the words of its own declaration.
    expect(plan.kinds.find((one) => one.kind === 'product-profile')?.labels?.ru?.many).toBe('Профили продукта');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('confirmation retains the applicability refresh edge from a deterministic producer to an agent', async () => {
  const { product } = fixture('applicability');
  const plan = async () => {
    const snapshot = await committedFillManifests(product);
    if (snapshot === undefined || !snapshot.kindsRead.present) throw new Error(`${product}:1: committed fixture catalogue missing`);
    return prepareFillAdmission({
      folder: product, files: snapshot.files, manifest: snapshot.kindsRead.manifest, lock: snapshot.lockRead,
      selected: ['B', 'X'], pluginsOnly: false, marks: [],
      settings: { language: 'en' }, executor: { agent: 'claude-code', model: 'fixture-model', reasoning: null },
    }).admission;
  };
  const before = await plan();
  expect(before.declaration.refreshes).toEqual([['probe-agent:B', ['scenarios:X']]]);

  const document = parseDocument(readFolderManifestText(product));
  document.setIn(['kinds', 'B', 'applicability', 'dependencies'], []);
  writeFolderManifest(product, document.toString());
  commitProduct(product, 'Remove the applicability refresh');
  const after = await plan();
  expect(after.declaration.refreshes).toEqual([]);
  expect(after.planDigest).not.toBe(before.planDigest);
});
