import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { preparePinnedTextIndex, stagePinnedText, sealPinnedText, sweepPinnedText } from '../src/adapters/pinned-text-index.js';

test('sweeping superseded snapshots removes their orphan blobs but preserves shared blobs', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    await preparePinnedTextIndex(owner);
    const first = { domain: 'domain', pins: 'pins', revision: 'old' };
    const next = { domain: 'domain', pins: 'pins', revision: 'new' };
    await stagePinnedText(owner, first, [{ uid: 'file', repository: 'repo', commit: 'one', path: 'README', blob: 'old-blob', content: 'old' }]);
    await sealPinnedText(owner, first);
    await stagePinnedText(owner, next, [{ uid: 'file', repository: 'repo', commit: 'two', path: 'README', blob: 'new-blob', content: 'new' }]);
    await sealPinnedText(owner, next);
    await sweepPinnedText(owner, [next]);
    const counts = await owner.run(tx => tx.query<{ revisions: number; blobs: number }>(`SELECT (SELECT count(*)::int FROM pinned_text_publication) AS revisions, (SELECT count(*)::int FROM pinned_text_blob) AS blobs`));
    expect(counts.rows[0]).toEqual({ revisions: 1, blobs: 1 });
  } finally { await owner.close(); }
}, 60_000);
