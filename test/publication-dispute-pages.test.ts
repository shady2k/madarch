/**
 * A store-wide revalidation — the pass an `evidence-support` or evidence-schema change asks for — reads the store's
 * anchored slots in bounded pages, so the single snapshot of a pass never grows with the store's whole dispute history
 * (madarch-47vw.8: `reconcileDisputes(..., 'all')` once collected every anchored slot into one snapshot and drove the
 * `api` role to gigabytes of resident memory during startup publication).
 */
import { test, expect } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { readDispute } from '../src/graph/dispute-read.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publicationCounts } from './publication-counts.js';
import { contract, productFolder, contest, retain, resolveSlot, seedDisputes, subjectIdOf, supportChange } from './publication-dispute-fixture.js';

const CROWD = 209;

test('a store-wide revalidation judges its anchored slots in pages, not in one snapshot of the whole corpus', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    // One decision stands among the corpus, so the pass re-judges a resolution as well as the open questions.
    await contest(owner, [{ name: 'target', amount: 0 }]);
    const target = await subjectIdOf(owner, 'target');
    const digest = await retain(owner, 'Retained bytes');
    await resolveSlot(owner, 'target', 1, digest);
    await seedDisputes(owner, Array.from({ length: CROWD }, (_, index) => ({ name: `crowd-${String(index)}`, amount: index })));
    const counts = await publicationCounts(owner, async publishing => {
      await publishValidatedManifests(publishing, await supportChange(productFolder()), contract);
    });
    // No read of the pass takes the whole anchored corpus in one answer: each is at most one page of it.
    const anchors = counts.answers.filter(answer => answer.sql.includes('system.dispute-anchor'));
    expect(anchors.length).toBeGreaterThan(0);
    expect(Math.max(...anchors.map(answer => answer.rows))).toBeLessThan(CROWD + 1);
    const state = await owner.transaction('snapshot', async tx => await readDispute(tx, contract,
      await loadAssertions(tx, 'vertex', 'sample', ['amount'], [target]), { validAt: new Date().toISOString(), recordedAt: new Date().toISOString(), contexts: [1] }));
    const [record] = await owner.transaction('snapshot', async tx => readKindAssertions(tx, 'vertex', 'sample', ['amount'],
      { contract, subjectIds: [target], validAt: new Date().toISOString(), recordedAt: new Date().toISOString() }));
    // The decision survives the pass, and answers for its subject.
    expect(state?.state).toBe('RESOLVED');
    expect(record?.values['amount']).toBe(1);
  } finally { await owner.close(); }
}, 60_000);
