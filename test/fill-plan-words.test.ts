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
import { fillPlanView } from '../src/knowledge/fill-plan.js';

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
