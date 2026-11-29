/**
 * A publication's own reconciliation loads the disputes of the slots it wrote and never the store's whole dispute
 * history (madarch-47vw.8: startup publication of a filled store spent minutes and gigabytes on a store whose disputes
 * were mostly elsewhere).
 */
import { test, expect } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { publicationCounts } from './publication-counts.js';
import { contract, productFolder, validatedOf, contest } from './publication-dispute-fixture.js';

const ELSEWHERE = 30;
const elsewhere = Array.from({ length: ELSEWHERE }, (_, index) => ({ name: `elsewhere-${String(index)}`, amount: index }));

test('a catalogue publication reads its own slots and not the disputes anchored on the product it does not publish', async () => {
  const measured = async (crowded: boolean): Promise<{ statements: number; rows: number; maxRows: number }> => {
    const owner = await createTestDatabaseOwner({ graphContract: contract });
    try {
      await contest(owner, [{ name: 'target', amount: 0 }]);
      if (crowded) await contest(owner, elsewhere);
      const value = await validatedOf(productFolder());
      const counts = await publicationCounts(owner, async publishing => { await publishValidatedManifests(publishing, value, contract); });
      expect(counts.after.nodes).toBeGreaterThan(counts.before.nodes);
      return { statements: counts.statements, rows: counts.rows, maxRows: counts.maxRows };
    } finally { await owner.close(); }
  };
  expect(await measured(true)).toEqual(await measured(false));
}, 30_000);
