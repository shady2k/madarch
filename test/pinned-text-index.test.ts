/**
 * The pinned-text cache's storage behaviour (ADR 0042, "R3 pinned-text index design"; task madarch-64o5.100, step 1).
 *
 * These cases run against the real PostgreSQL server of the run, on an owner prepared by the central store
 * preparation — the tables stand because `prepareStore` installed them, not because a test made them.
 */
import { expect, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import {
  pinnedTextIndex,
  type PinnedTextBlobKey, type PinnedTextMember, type PinnedTextPublication,
} from '../src/adapters/pinned-text-index.js';

const { maxContentBytes, missingPayloads: missingPinnedTextPayloads, putPayload: putPinnedTextPayload,
  stage: stagePinnedText, seal: sealPinnedText, sweep: sweepPinnedText, search: searchPinnedText } = pinnedTextIndex;

const publication = (revision: string, pins = 'repo@commit'): PinnedTextPublication => ({
  domain: 'product:one', pins, sourceRevision: revision,
});

const blobKey = (blob: string, repository = 'repo-uid'): PinnedTextBlobKey => ({
  repository, blob, objectFormat: 'sha1', indexFormat: 'utf8-folded-v1',
});

const file = (uid: string, path: string, blob: PinnedTextBlobKey, commit = 'commit-a'): PinnedTextMember => ({ uid, commit, path, blob });

/** A member with a payload it shares with no other: stages the payload and the membership together. */
async function stageFile(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, key: PinnedTextPublication,
  uid: string, path: string, blob: string, content: string): Promise<void> {
  const blobRef = blobKey(blob);
  await putPinnedTextPayload(owner, blobRef, { content });
  await stagePinnedText(owner, key, [file(uid, path, blobRef)]);
}

/** What the cache holds, by relation: the counts every sweep case names. */
async function cacheCounts(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>): Promise<{ publications: number; members: number; payloads: number }> {
  const counted = await owner.run(tx => tx.query<{ publications: number; members: number; payloads: number }>(
    `SELECT (SELECT count(*)::int FROM pinned_text_publication) AS publications,
            (SELECT count(*)::int FROM pinned_text_snapshot_member) AS members,
            (SELECT count(*)::int FROM pinned_text_payload) AS payloads`,
  ));
  return counted.rows[0]!;
}

async function payloadsOf(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>): Promise<string[]> {
  const rows = await owner.run(tx => tx.query<{ repository_uid: string; blob_id: string }>(
    'SELECT repository_uid, blob_id FROM pinned_text_payload ORDER BY repository_uid COLLATE "C", blob_id COLLATE "C"',
  ));
  return rows.rows.map(row => `${row.repository_uid}:${row.blob_id}`);
}

test('an unchanged blob is read once: the payload plan and staging are idempotent', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const held = blobKey('blob-1');
    const changed = blobKey('blob-2');
    expect(await missingPinnedTextPayloads(owner, [held, changed])).toEqual([held, changed]);
    await putPinnedTextPayload(owner, held, { content: 'beta' });
    // The second pass of the same refresh asks for the changed blob only: zero rereads of the unchanged one.
    expect(await missingPinnedTextPayloads(owner, [held, changed])).toEqual([changed]);
    const first = publication('revision-1');
    await stagePinnedText(owner, first, [file('file-1', 'README.md', held)]);
    await stagePinnedText(owner, first, [file('file-1', 'README.md', held)]);
    await sealPinnedText(owner, first);
    expect(await cacheCounts(owner)).toEqual({ publications: 1, members: 1, payloads: 1 });
  } finally { await owner.close(); }
}, 60_000);

test('a sealed revision gains no member, and a ready publication is immutable', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const sealed = publication('revision-sealed');
    await stageFile(owner, sealed, 'file-1', 'README.md', 'blob-1', 'beta');
    await sealPinnedText(owner, sealed);
    const later = file('file-2', 'README.md', blobKey('blob-2'));
    await putPinnedTextPayload(owner, blobKey('blob-2'), { content: 'later' });
    await expect(stagePinnedText(owner, sealed, [later])).rejects.toThrow('is sealed');
    // The database refuses the extension even where an adapter is bypassed: the guard is not advisory.
    await expect(owner.run(tx => tx.query(
      `INSERT INTO pinned_text_snapshot_member (source_revision, uid, repository_uid, commit_id, path, blob_id, object_format, index_format)
       VALUES ('revision-sealed', 'file-2', 'repo-uid', 'commit-a', 'README.md', 'blob-2', 'sha1', 'utf8-folded-v1')`,
    ))).rejects.toThrow('is sealed');
    await expect(sealPinnedText(owner, sealed)).rejects.toThrow('already sealed');
    await expect(owner.run(tx => tx.query("UPDATE pinned_text_publication SET state = 'staging', ready_at = NULL"))).rejects.toThrow('immutable');
    // A rebuilt snapshot is a new revision, and it stands beside the sealed one.
    const rebuilt = publication('revision-rebuilt');
    await stagePinnedText(owner, rebuilt, [file('file-1', 'README.md', blobKey('blob-2'))]);
    await sealPinnedText(owner, rebuilt);
    expect((await cacheCounts(owner)).publications).toBe(2);
  } finally { await owner.close(); }
}, 60_000);

test('a payload is immutable and bounded: oversized text is an exclusion, not a truncation', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    await putPinnedTextPayload(owner, blobKey('blob-big'), { content: 'a'.repeat(maxContentBytes) });
    await expect(putPinnedTextPayload(owner, blobKey('blob-bigger'), { content: 'a'.repeat(maxContentBytes + 1) }))
      .rejects.toThrow('above the 1048576-byte bound');
    await expect(owner.run(tx => tx.query(
      `INSERT INTO pinned_text_payload (repository_uid, blob_id, object_format, index_format, outcome, content)
       VALUES ('repo-uid', 'blob-direct', 'sha1', 'utf8-folded-v1', 'indexed', repeat('a', $1::int))`,
      [maxContentBytes + 1],
    ))).rejects.toThrow('pinned_text_payload_content_bounded');
    await putPinnedTextPayload(owner, blobKey('blob-binary'), { outcome: 'excluded', reason: 'binary' });
    expect(await missingPinnedTextPayloads(owner, [blobKey('blob-binary')])).toEqual([]);
    await expect(owner.run(tx => tx.query("UPDATE pinned_text_payload SET content = 'changed' WHERE blob_id = 'blob-big'")))
      .rejects.toThrow('immutable');
  } finally { await owner.close(); }
}, 60_000);

test('the sweep expires an abandoned staging publication and keeps a superseded one for its cursor window', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const abandoned = publication('revision-abandoned');
    await stageFile(owner, abandoned, 'file-abandoned', 'OLD.md', 'blob-abandoned', 'old text');
    const superseded = publication('revision-superseded');
    await stageFile(owner, superseded, 'file-1', 'README.md', 'blob-old', 'old text');
    await sealPinnedText(owner, superseded);
    const current = publication('revision-current');
    await stageFile(owner, current, 'file-1', 'README.md', 'blob-new', 'new text');
    await sealPinnedText(owner, current);
    // Live cursors keep both the abandoned staging and the superseded ready revision for the retention window.
    await sweepPinnedText(owner, { retainSeconds: 60 });
    expect(await cacheCounts(owner)).toEqual({ publications: 3, members: 3, payloads: 3 });
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await cacheCounts(owner)).toEqual({ publications: 1, members: 1, payloads: 1 });
    expect(await payloadsOf(owner)).toEqual(['repo-uid:blob-new']);
  } finally { await owner.close(); }
}, 60_000);

test('a payload shared by two revisions survives the sweep until neither names it', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const first = publication('revision-1');
    await stageFile(owner, first, 'file-1', 'README.md', 'blob-shared', 'shared text');
    await sealPinnedText(owner, first);
    const second = publication('revision-2');
    await stagePinnedText(owner, second, [file('file-1', 'README.md', blobKey('blob-shared'))]);
    await sealPinnedText(owner, second);
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await payloadsOf(owner)).toEqual(['repo-uid:blob-shared']);
    const third = publication('revision-3');
    await stageFile(owner, third, 'file-1', 'README.md', 'blob-changed', 'changed text');
    await sealPinnedText(owner, third);
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await payloadsOf(owner)).toEqual(['repo-uid:blob-changed']);
  } finally { await owner.close(); }
}, 60_000);

test('detaching a repository removes its payloads, and a bare blob id never stands for another repository', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const both = publication('revision-both', 'pins-a,pins-b');
    await putPinnedTextPayload(owner, blobKey('blob-same', 'repository-a'), { content: 'text of a' });
    await putPinnedTextPayload(owner, blobKey('blob-same', 'repository-b'), { content: 'text of b' });
    await stagePinnedText(owner, both, [
      file('file-a', 'README.md', blobKey('blob-same', 'repository-a')),
      file('file-b', 'README.md', blobKey('blob-same', 'repository-b')),
    ]);
    await sealPinnedText(owner, both);
    expect(await payloadsOf(owner)).toEqual(['repository-a:blob-same', 'repository-b:blob-same']);
    // The repository b is unlinked: its pins leave, so the next revision carries only repository a's file.
    const narrowed = publication('revision-narrowed', 'pins-a');
    await stagePinnedText(owner, narrowed, [file('file-a', 'README.md', blobKey('blob-same', 'repository-a'))]);
    await sealPinnedText(owner, narrowed);
    // The wider publication stands under another pin set, so it is superseded by the next sweep of that pin set.
    const refreshed = publication('revision-refreshed', 'pins-a,pins-b');
    await stagePinnedText(owner, refreshed, [file('file-a', 'README.md', blobKey('blob-same', 'repository-a'))]);
    await sealPinnedText(owner, refreshed);
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await payloadsOf(owner)).toEqual(['repository-a:blob-same']);
    // The search reads only repository a's text: the bare blob id never stands for the other repository.
    const found = await searchPinnedText(owner, refreshed, 'text of b', 10);
    expect(found).toEqual({ matches: [], total: 0, candidates: 0 });
  } finally { await owner.close(); }
}, 90_000);

test('the trigram prefilter is a superset and the folded literal decides: short needles, punctuation, escaping, Unicode', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const built = publication('revision-search');
    const corpus: readonly [string, string, string][] = [
      ['u1', 'README.md', 'alpha\nbeta gamma\n'],
      ['u2', 'src/foo.ts', 'const x = foo.bar(); // C++ and under_score\n'],
      ['u3', 'docs/ab.md', 'ab\n'],
      ['u4', 'docs/percent.md', '100% sure\nunder_score\n'],
      ['u5', 'docs/unicode.md', 'ÄÖÜẞ STRASSE\n'],
      ['u6', 'docs/decoy.md', 'fooXbar\n'],
    ];
    for (const [uid, path, content] of corpus) await stageFile(owner, built, uid, path, `blob-${uid}`, content);
    await putPinnedTextPayload(owner, blobKey('blob-excluded'), { outcome: 'excluded', reason: 'binary' });
    await stagePinnedText(owner, built, [{ uid: 'u7', commit: 'commit-a', path: 'docs/binary.bin', repository: 'repo-uid', omission: 'binary' }]);
    await sealPinnedText(owner, built);
    const searched = async (needle: string) => await searchPinnedText(owner, built, needle, 10);
    const uids = async (needle: string) => (await searched(needle)).matches.map(match => match.uid);

    expect(await uids('beta')).toEqual(['u1']);
    expect(await uids('BETA')).toEqual(['u1']);
    // A two-character needle has no trigram to index on; the literal predicate still finds it.
    expect(await uids('ab')).toEqual(['u3']);
    // Punctuation and regex-special characters are literal: `foo.bar` is not `fooXbar`, and `C++` is not a regex.
    expect(await uids('foo.bar')).toEqual(['u2']);
    expect(await uids('C++')).toEqual(['u2']);
    // `_` and `%` are escaped in the LIKE prefilter: only the literal characters match.
    expect(await uids('_')).toEqual(['u2', 'u4']);
    expect(await uids('%')).toEqual(['u4']);
    // Unicode case folding: `ß` folds to `ss`, so every spelling of the same text matches.
    expect(await uids('äöüß')).toEqual(['u5']);
    expect(await uids('strasse')).toEqual(['u5']);
    expect(await uids('Straße')).toEqual(['u5']);
    // An excluded blob carries no text, so nothing of it is ever found.
    expect(await uids('binary')).toEqual([]);
    expect(await uids('nothing here')).toEqual([]);

    // The prefilter kept every exact match (it is a superset): the count never falls below the verified total.
    for (const needle of ['beta', 'BETA', 'ab', 'foo.bar', 'C++', '_', '%', 'äöüß', 'strasse', 'nothing here']) {
      const found = await searched(needle);
      expect(found.candidates).toBeGreaterThanOrEqual(found.total);
      expect(found.total).toBeGreaterThanOrEqual(found.matches.length);
    }
    // `_` keeps two files and a third by the unescaped LIKE wildcard would be a bug, not a superset: the escape holds.
    expect((await searched('_')).total).toBe(2);

    const beta = await searched('beta');
    expect(beta.matches[0]).toEqual({ uid: 'u1', repository: 'repo-uid', commit: 'commit-a', path: 'README.md', blob: 'blob-u1', position: 7 });
    // A total is the number of files before the page, whatever the page size.
    const page = await searchPinnedText(owner, built, '_', 1);
    expect({ total: page.total, matches: page.matches.map(match => match.uid) }).toEqual({ total: 2, matches: ['u2'] });
  } finally { await owner.close(); }
}, 90_000);

test("an unsealed publication's coverage is unavailable, not empty; an empty needle is no search at all", async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const staged = publication('revision-staged');
    await stageFile(owner, staged, 'file-1', 'README.md', 'blob-1', 'beta');
    await expect(searchPinnedText(owner, staged, 'beta', 10)).rejects.toThrow('is not sealed: its coverage is unavailable, not empty');
    await expect(searchPinnedText(owner, publication('revision-absent'), 'beta', 10)).rejects.toThrow('is not sealed');
    await sealPinnedText(owner, staged);
    await expect(searchPinnedText(owner, staged, '', 10)).rejects.toThrow('an empty needle is not a search');
    await expect(searchPinnedText(owner, staged, 'beta', 0)).rejects.toThrow('at least one match');
  } finally { await owner.close(); }
}, 60_000);
