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
  stage: stagePinnedText, seal: sealPinnedText, sweep: sweepPinnedText, search: searchPinnedText, searchIn: searchPinnedTextIn } = pinnedTextIndex;

const publication = (revision: string, pins = 'repo@commit', domain = 'product:one'): PinnedTextPublication => ({
  domain, pins, sourceRevision: revision,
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

/** The publications one domain holds, by revision: what the sweep kept. */
async function revisionsOf(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, domain = 'product:one'): Promise<string[]> {
  const rows = await owner.run(tx => tx.query<{ source_revision: string }>(
    'SELECT source_revision FROM pinned_text_publication WHERE domain = $1 ORDER BY source_revision COLLATE "C"',
    [domain],
  ));
  return rows.rows.map(row => row.source_revision);
}

/**
 * Seals a staged publication with a birthday and a seal of its own, so a retention window can be measured: the
 * adapter's `seal` always answers "now", and a case that would wait two hours is no case at all. The trigger that
 * keeps a ready publication immutable leaves a row that is still staging, which is why this sets both at once.
 */
async function sealAgo(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, key: PinnedTextPublication,
  ago: { readonly created: number; readonly ready: number }): Promise<void> {
  await owner.run(tx => tx.query(
    `UPDATE pinned_text_publication
     SET state = 'ready',
         created_at = clock_timestamp() - make_interval(secs => $4::double precision),
         ready_at = clock_timestamp() - make_interval(secs => $5::double precision)
     WHERE domain = $1 AND pins = $2 AND source_revision = $3`,
    [key.domain, key.pins, key.sourceRevision, ago.created, ago.ready],
  ));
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
    // Two paths of one snapshot on one blob are one cache key: the plan names it once, so the caller reads it once.
    expect(await missingPinnedTextPayloads(owner, [held, held, changed, changed])).toEqual([changed]);
    const first = publication('revision-1');
    await stagePinnedText(owner, first, [file('file-1', 'README.md', held)]);
    await stagePinnedText(owner, first, [file('file-1', 'README.md', held)]);
    await sealPinnedText(owner, first);
    expect(await cacheCounts(owner)).toEqual({ publications: 1, members: 1, payloads: 1 });
    // A whole snapshot stages in one statement, both forms of membership among its rows.
    const many = publication('revision-many');
    const batch: PinnedTextMember[] = [];
    for (let index = 0; index < 50; index += 1) {
      const key = blobKey(`blob-batch-${String(index)}`);
      await putPinnedTextPayload(owner, key, { content: `batch text ${String(index)}` });
      batch.push(file(`file-batch-${String(index)}`, `docs/${String(index)}.md`, key));
    }
    batch.push({ uid: 'file-omitted', commit: 'commit-a', path: 'docs/binary.bin', repository: 'repo-uid', omission: 'binary' });
    await stagePinnedText(owner, many, batch);
    // Staging the same batch again adds nothing: the statement is idempotent row by row.
    await stagePinnedText(owner, many, batch);
    await sealPinnedText(owner, many);
    expect(await cacheCounts(owner)).toEqual({ publications: 2, members: 52, payloads: 51 });
  } finally { await owner.close(); }
}, 60_000);

test('replaying a staged file with different membership refuses the entire batch', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const key = publication('revision-conflict');
    const original = blobKey('blob-original');
    await putPinnedTextPayload(owner, original, { content: 'original' });
    await stagePinnedText(owner, key, [file('file-1', 'old.md', original)]);
    await expect(stagePinnedText(owner, key, [
      file('file-2', 'new.md', original),
      file('file-1', 'renamed.md', original),
    ])).rejects.toThrow('conflicting pinned text membership');
    const rows = await owner.run(tx => tx.query<{ uid: string; path: string }>(
      'SELECT uid, path FROM pinned_text_snapshot_member WHERE source_revision = $1 ORDER BY uid',
      [key.sourceRevision],
    ));
    expect(rows.rows).toEqual([{ uid: 'file-1', path: 'old.md' }]);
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
    // The other two ways into a sealed snapshot's membership are refused as well, not only the insert.
    await expect(owner.run(tx => tx.query("DELETE FROM pinned_text_snapshot_member WHERE source_revision = 'revision-sealed'")))
      .rejects.toThrow('is sealed');
    await expect(owner.run(tx => tx.query("UPDATE pinned_text_snapshot_member SET source_revision = 'revision-open' WHERE source_revision = 'revision-sealed'")))
      .rejects.toThrow('is sealed');
    // A membership names all three payload keys or none of them: a partial NULL no longer switches the foreign key off.
    await expect(owner.run(tx => tx.query(
      `INSERT INTO pinned_text_snapshot_member (source_revision, uid, repository_uid, commit_id, path, blob_id, object_format, index_format)
       VALUES ('revision-open', 'file-ghost', 'repo-uid', 'commit-a', 'README.md', 'ghost', NULL, 'utf8-folded-v1')`,
    ))).rejects.toThrow('pinned_text_member_payload_key');
    // The lookup the sweep's `NOT EXISTS` and the foreign key's own check make is indexed, over the payload rows only.
    const indexes = await owner.run(tx => tx.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'pinned_text_snapshot_member'",
    ));
    expect(indexes.rows.map(row => row.indexdef).some(definition =>
      definition.includes('(repository_uid, blob_id, object_format, index_format)')
      && definition.includes('blob_id IS NOT NULL'))).toBe(true);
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

test('the sweep keeps a cursor window: an abandoned staging from its birth, a superseded publication from the moment it was superseded', async () => {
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

    // A publication that served for two hours is not deleted two seconds after it was superseded: the window runs from
    // the seal that superseded it, not from its own birthday, or the cursor that opened just before is torn.
    const aged = publication('revision-aged', 'repo@commit', 'product:two');
    // Its payload was put down two hours ago too: an orphan goes by its own age, so this one is old enough to collect.
    await owner.run(tx => tx.query(
      `INSERT INTO pinned_text_payload (repository_uid, blob_id, object_format, index_format, outcome, content, created_at)
       VALUES ('repo-uid', 'blob-aged', 'sha1', 'utf8-folded-v1', 'indexed', 'aged text',
               clock_timestamp() - make_interval(secs => 7200))`,
    ));
    await stagePinnedText(owner, aged, [file('file-2', 'LONG.md', blobKey('blob-aged'))]);
    await sealAgo(owner, aged, { created: 7200, ready: 3600 });
    const middle = publication('revision-middle', 'repo@commit', 'product:two');
    await stageFile(owner, middle, 'file-2', 'LONG.md', 'blob-middle', 'middle text');
    await sealAgo(owner, middle, { created: 7200, ready: 1800 });
    const fresh = publication('revision-fresh', 'repo@commit', 'product:two');
    await stageFile(owner, fresh, 'file-2', 'LONG.md', 'blob-fresh', 'fresh text');
    await sealPinnedText(owner, fresh);
    await sweepPinnedText(owner, { retainSeconds: 900 });
    // The aged one was superseded 1800 s ago and goes; the middle one, whose birthday is as old, was superseded just now
    // and stands: its cursor is alive, and its own age says nothing about that.
    expect(await revisionsOf(owner, 'product:two')).toEqual(['revision-fresh', 'revision-middle']);
    expect(await payloadsOf(owner)).not.toContain('repo-uid:blob-aged');
    expect(await payloadsOf(owner)).toEqual(expect.arrayContaining(['repo-uid:blob-fresh', 'repo-uid:blob-middle']));
    expect((await searchPinnedText(owner, fresh, 'fresh text', 10)).total).toBe(1);

    // A payload put down before its membership is staged is no orphan: the sweep leaves it for the retention window, so
    // the staging that follows the write still finds it (a store preparation sweeps in between, and it must not break it).
    const inFlight = blobKey('blob-in-flight');
    await putPinnedTextPayload(owner, inFlight, { content: 'in flight' });
    await sweepPinnedText(owner, { retainSeconds: 60 });
    const next = publication('revision-next', 'repo@commit', 'product:two');
    await stagePinnedText(owner, next, [file('file-in-flight', 'README.md', inFlight)]);
    await sealPinnedText(owner, next);
    expect(await payloadsOf(owner)).toContain('repo-uid:blob-in-flight');
    // A retention that is not a finite number of seconds is refused before PostgreSQL spells it as an interval.
    await expect(sweepPinnedText(owner, { retainSeconds: Number.POSITIVE_INFINITY })).rejects.toThrow('finite number of seconds');
    await expect(sweepPinnedText(owner, { retainSeconds: Number.NaN })).rejects.toThrow('finite number of seconds');
    await expect(sweepPinnedText(owner, { retainSeconds: -1 })).rejects.toThrow('finite number of seconds');
  } finally { await owner.close(); }
}, 90_000);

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

test('a new pin set in one domain retires the publication it replaced and every payload it alone named', async () => {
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
    // The repository b is unlinked: `pins-a,pins-b` becomes `pins-a`, so no reader ever asks for the old set again.
    const narrowed = publication('revision-narrowed', 'pins-a');
    await stagePinnedText(owner, narrowed, [file('file-a', 'README.md', blobKey('blob-same', 'repository-a'))]);
    await sealPinnedText(owner, narrowed);
    // The set that replaced it retires it without another publication under the old pins: its revision, its member and
    // the payload only repository b named all go, or a detached repository's text stays in the store forever.
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await revisionsOf(owner)).toEqual(['revision-narrowed']);
    expect(await payloadsOf(owner)).toEqual(['repository-a:blob-same']);
    // A bare blob id never stands for the repository that left: its text is gone, not read through repository a's row.
    expect((await searchPinnedText(owner, narrowed, 'text of b', 10)).total).toBe(0);
    expect((await searchPinnedText(owner, narrowed, 'text of a', 10)).total).toBe(1);

    // The same repository moving to another commit changes its pins too; the blob both commits share is read once and stays.
    await putPinnedTextPayload(owner, blobKey('blob-changed', 'repository-a'), { content: 'text of the next commit' });
    const advanced = publication('revision-advanced', 'pins-a@commit2');
    await stagePinnedText(owner, advanced, [
      file('file-a', 'README.md', blobKey('blob-same', 'repository-a'), 'commit2'),
      file('file-c', 'CHANGELOG.md', blobKey('blob-changed', 'repository-a'), 'commit2'),
    ]);
    await sealPinnedText(owner, advanced);
    await sweepPinnedText(owner, { retainSeconds: 0 });
    expect(await revisionsOf(owner)).toEqual(['revision-advanced']);
    expect(await payloadsOf(owner)).toEqual(['repository-a:blob-changed', 'repository-a:blob-same']);
    const after = await searchPinnedText(owner, advanced, 'text of the next commit', 10);
    expect(after.matches.map(match => [match.uid, match.commit, match.path])).toEqual([['file-c', 'commit2', 'CHANGELOG.md']]);
  } finally { await owner.close(); }
}, 120_000);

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
      // The escape character itself, and the two characters it escapes, as text a source file really holds.
      ['u8', 'docs/backslash.md', 'path a\\b here\nconst C:\\\\temp\n50\\% off\nfile\\_name\n'],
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
    expect(await uids('_')).toEqual(['u2', 'u4', 'u8']);
    expect(await uids('%')).toEqual(['u4', 'u8']);
    // Unicode case folding: `ß` folds to `ss`, so every spelling of the same text matches.
    expect(await uids('äöüß')).toEqual(['u5']);
    expect(await uids('strasse')).toEqual(['u5']);
    expect(await uids('Straße')).toEqual(['u5']);
    // A backslash is a literal of the text, escaped in the prefilter like `%` and `_`: one, two, `\%` and `\_` all find it.
    expect(await uids('\\')).toEqual(['u8']);
    expect(await uids('\\\\')).toEqual(['u8']);
    expect(await uids('\\%')).toEqual(['u8']);
    expect(await uids('\\_')).toEqual(['u8']);
    expect(await uids('a\\b')).toEqual(['u8']);
    // An excluded blob carries no text, so nothing of it is ever found.
    expect(await uids('binary')).toEqual([]);
    expect(await uids('nothing here')).toEqual([]);

    // The prefilter is a superset of the exact predicate: every needle is compared with an independent reference that
    // runs the literal `strpos` of the same fold over the whole revision and never mentions the LIKE prefilter. A broken
    // prefilter, an unescaped wildcard or a different fold on either side shows up here as a missing or extra file.
    const reference = async (needle: string): Promise<string[]> => {
      const rows = await owner.run(tx => tx.query<{ uid: string }>(
        `SELECT m.uid FROM pinned_text_snapshot_member m
         JOIN pinned_text_payload p
           ON p.repository_uid = m.repository_uid AND p.blob_id = m.blob_id
          AND p.object_format = m.object_format AND p.index_format = m.index_format
         WHERE m.source_revision = $1::text
           AND strpos(casefold(p.content COLLATE pg_catalog.pg_unicode_fast),
                      casefold($2::text COLLATE pg_catalog.pg_unicode_fast)) > 0
         ORDER BY m.uid COLLATE "C"`,
        [built.sourceRevision, needle],
      ));
      return rows.rows.map(row => row.uid);
    };
    for (const needle of ['beta', 'BETA', 'ab', 'a', 'foo.bar', 'C++', '_', '%', '\\', '\\\\', '\\%', '\\_', 'äöüß', 'strasse',
      'nothing here']) {
      const expected = await reference(needle);
      const found = await searched(needle);
      expect([needle, found.matches.map(match => match.uid)]).toEqual([needle, expected]);
      expect(found.total).toBe(expected.length);
      expect(found.candidates).toBeGreaterThanOrEqual(found.total);
    }
    // `_` keeps two files and a third by the unescaped LIKE wildcard would be a bug, not a superset: the escape holds.
    expect((await searched('_')).total).toBe(3);

    const beta = await searched('beta');
    // The second-line `beta` of the contract's acceptance: the match names the lines it starts and ends on, counted on
    // the same fold, and a preview taken from the original text's own line.
    expect(beta.matches[0]).toEqual({
      uid: 'u1', repository: 'repo-uid', commit: 'commit-a', path: 'README.md', blob: 'blob-u1',
      position: 7, lineStart: 2, lineEnd: 2, preview: 'beta gamma',
    });
    // A total is the number of files before the page, whatever the page size.
    const page = await searchPinnedText(owner, built, '_', 1);
    expect({ total: page.total, matches: page.matches.map(match => match.uid) }).toEqual({ total: 3, matches: ['u2'] });
    // A page past the last match still reports the exact total: one statement answers both the counts and the page.
    const beyond = await searchPinnedText(owner, built, '_', 100);
    expect({ total: beyond.total, matches: beyond.matches.length }).toEqual({ total: 3, matches: 3 });
  } finally { await owner.close(); }
}, 90_000);

test("a search restricted to the reader's admissible tuples matches and counts only them", async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const built = publication('revision-admissible');
    await stageFile(owner, built, 'u1', 'a.md', 'blob-u1', 'beta one\n');
    await stageFile(owner, built, 'u2', 'b.md', 'blob-u2', 'beta two\n');
    await sealPinnedText(owner, built);
    const restricted = async (admissible?: readonly { uid: string; path: string; blob: string; commit: string }[]) =>
      await owner.transaction('snapshot', async transaction => await searchPinnedTextIn(transaction, built, 'beta', 10, admissible));
    // No restriction is the whole revision; one tuple is one row, and its total is one.
    expect((await restricted()).total).toBe(2);
    const single = await restricted([{ uid: 'u1', path: 'a.md', blob: 'blob-u1', commit: 'commit-a' }]);
    expect(single.matches.map(match => match.uid)).toEqual(['u1']);
    expect(single.total).toBe(1);
    // A tuple of another path, blob or commit is not this reader's file: nothing of it is matched or counted.
    expect((await restricted([])).total).toBe(0);
    for (const tuple of [
      { uid: 'u1', path: 'moved.md', blob: 'blob-u1', commit: 'commit-a' },
      { uid: 'u1', path: 'a.md', blob: 'blob-other', commit: 'commit-a' },
      { uid: 'u1', path: 'a.md', blob: 'blob-u1', commit: 'commit-b' },
    ]) expect((await restricted([tuple])).total).toBe(0);
  } finally { await owner.close(); }
}, 120_000);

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
