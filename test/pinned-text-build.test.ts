/**
 * The pinned text index's build and read gate (ADR 0042, "R3 pinned-text index design"; task madarch-64o5.100, step 2).
 *
 * These cases run against the real PostgreSQL server of the run and the cache tables the central store preparation
 * installs. The membership is a fixture's own source — a map of repositories, pins and files — so the build's own rules
 * are what is under test: one read per blob, staging in batches, a seal only when every planned file has an outcome, a
 * job the graph overtook, a revision a newer publication superseded, and the intersection a read makes before it
 * matches. The graph's own corpus is `pinnedTextCorpusIn`, covered by the store's record reads.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { countStatements } from './sql-statements.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { restrictRepositoryDeclarations } from './repository-contract-fixture.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishValidatedManifests, validateProductManifests, type ValidatedManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { advanceRunIn, createRunIn, fillEdge, putFillVertexIn, readRunGraphUidIn } from '../src/graph/fill-state.js';
import { newUid } from '../src/graph/uid.js';
import type { PinnedFileFact } from '../src/graph/records.js';
import type { FileTextResult } from '../src/knowledge/file-text-shape.js';
import {
  buildPinnedTextRevision, graphPinnedTextCorpus, pinnedTextPublicationOf, type PinnedTextBuildJob, type PinnedTextCorpusSource,
} from '../src/knowledge/pinned-text-build.js';
import {
  readResolvedPinnedText, resolvePinnedText, type PinnedTextReadOptions, type PinnedTextScope,
} from '../src/knowledge/pinned-text-read.js';
import { pinnedTextSourceRevision } from '../src/knowledge/pinned-text-revision.js';
import { pinnedTextIndex } from '../src/adapters/pinned-text-index.js';
import { openFillRunQueue } from '../src/fill/run-jobs.js';
import { PINNED_TEXT_QUEUE, declarePinnedTextIndexQueue, requestPinnedTextBuild, servePinnedTextIndexes } from '../src/knowledge/pinned-text-build.js';

/** One scope's search, resolved and read as the host does it. */
async function readPinnedTextIn(
  transaction: Parameters<typeof resolvePinnedText>[0], scope: PinnedTextScope, needle: string, limit: number,
  corpus: PinnedTextCorpusSource, options?: PinnedTextReadOptions,
) {
  return await readResolvedPinnedText(transaction, await resolvePinnedText(transaction, scope, corpus), needle, limit, options);
}

const SCOPE: PinnedTextScope = {
  domain: 'fill:fixture', product: '/fixture/product', roots: { shop: '/fixture/product/repos/shop' }, repositories: ['shop'],
};

const POLICY = { text: 'kind=code.file\npath=path\nblob=blob\nmode=mode\nremovedAt=removedAt\nmax-bytes=1048576\nindex-format=utf8-folded-v1\nexclude=**/node_modules/**,**/dist/**', exclusions: ['**/node_modules/**', '**/dist/**'] };

const file = (path: string, blob: string, form: 'text' | 'binary' | null = 'text', mode = '100644', bytes: number | null = null): PinnedFileFact =>
  ({ uid: `uid:${path}`, path, blob, mode, form, bytes, removed: false });

/** A corpus fixture: one repository at one pin, its files and its policy. */
function corpusOf(files: readonly PinnedFileFact[], commit = 'commit-a', policy = POLICY): PinnedTextCorpusSource {
  return async (_transaction, repositories) => ({
    pins: repositories.map(repository => ({ repository, commit })),
    files: new Map(repositories.map(repository => [repository, files])),
    policy,
  });
}

/** The blob reader a case hands the build: a fixture's bytes, or the answer that overrides them, and a count of reads. */
function reader(bytes: Readonly<Record<string, string>>, overrides: Readonly<Record<string, FileTextResult>> = {}) {
  const reads: string[] = [];
  return {
    reads,
    readBlob: async (ask: { readonly blob: string; readonly from?: number; readonly fromColumn?: number }) => {
      reads.push(ask.blob);
      const override = overrides[ask.blob];
      if (override !== undefined) return override;
      const text = bytes[ask.blob] ?? '';
      // The host's own bound: a text longer than one page continues where it stopped.
      const from = ask.from ?? 1;
      const fromColumn = ask.fromColumn ?? 1;
      const lines = text.split('\n');
      const selected = lines.slice(from - 1).join('\n');
      const head = fromColumn > 1 ? selected.slice(fromColumn - 1) : selected;
      const bounded = head.length > 64 ? { text: head.slice(0, 64), complete: false, next: { line: from, column: fromColumn + 64 } }
        : { text: head, complete: true, next: null };
      const answer: FileTextResult = { text: bounded.text, bytes: Buffer.byteLength(text), binary: false, lines: lines.length, complete: bounded.complete, next: bounded.next };
      return answer;
    },
  };
}

/** Number of publication headers stored for `revision`. */
async function publicationCount(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, revision: string): Promise<number> {
  const held = await owner.run(tx => tx.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM pinned_text_publication WHERE source_revision = $1', [revision]));
  return held.rows[0]?.count ?? 0;
}

/** The snapshot and job a scope resolves to, from the same corpus the read gate would use. */
async function plan(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, corpus: PinnedTextCorpusSource): Promise<PinnedTextBuildJob> {
  const answer = await owner.transaction('snapshot', async transaction =>
    await readPinnedTextIn(transaction, SCOPE, 'nothing', 10, corpus));
  return answer.build!;
}

test('a build reads each missing blob once, stages and seals, and a search finds the exact lines', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const files = [file('README.md', 'blob-readme'), file('src/main.ts', 'blob-main')];
    const bytes = { 'blob-readme': 'alpha\nbeta gamma\n', 'blob-main': 'const x = foo.bar();\n' };
    const corpus = corpusOf(files);
    const job = await plan(owner, corpus);
    const fixture = reader(bytes);
    expect(await buildPinnedTextRevision(owner, job, { readBlob: fixture.readBlob, corpus })).toBe('sealed');
    expect(fixture.reads).toEqual(['blob-readme', 'blob-main']);

    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'beta', 10, corpus));
    expect(found.coverage).toBe('complete');
    expect(found.total).toBe(1);
    expect(found.matches).toEqual([{ uid: 'uid:README.md', path: 'README.md', lineStart: 2, lineEnd: 2, preview: 'beta gamma' }]);
    // Punctuation and a two-character needle: the same exact predicate, not a word search.
    expect((await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'foo.bar', 10, corpus))).matches.map(match => match.uid))
      .toEqual(['uid:src/main.ts']);
    // A two-character needle has no trigram to index on; the literal predicate still finds it.
    expect((await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'ph', 10, corpus))).matches.map(match => match.uid))
      .toEqual(['uid:README.md']);

    // A second build of the same revision reads nothing and invokes corpus 0 times: already sealed.
    const again = reader(bytes);
    let againCorpusCalls = 0;
    const countedAgainCorpus: PinnedTextCorpusSource = async (tx, repos) => {
      againCorpusCalls += 1;
      return await corpus(tx, repos);
    };
    expect(await buildPinnedTextRevision(owner, job, { readBlob: again.readBlob, corpus: countedAgainCorpus })).toBe('sealed');
    expect(againCorpusCalls).toBe(0);
    expect(again.reads).toEqual([]);
  } finally { await owner.close(); }
}, 120_000);

test('a changed blob is the only one read again, and a renamed path is a new revision', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const first = [file('README.md', 'blob-readme'), file('src/main.ts', 'blob-main')];
    const firstJob = await plan(owner, corpusOf(first));
    const firstReader = reader({ 'blob-readme': 'alpha\n', 'blob-main': 'one\n' });
    expect(await buildPinnedTextRevision(owner, firstJob, { readBlob: firstReader.readBlob, corpus: corpusOf(first) })).toBe('sealed');

    // The unchanged blob is reused; the changed one is read.
    const changed = [file('README.md', 'blob-readme-2'), file('src/main.ts', 'blob-main')];
    const changedJob = await plan(owner, corpusOf(changed));
    expect(changedJob.revision).not.toBe(firstJob.revision);
    const changedReader = reader({ 'blob-readme-2': 'alpha\n', 'blob-main': 'one\n' });
    expect(await buildPinnedTextRevision(owner, changedJob, { readBlob: changedReader.readBlob, corpus: corpusOf(changed) })).toBe('sealed');
    expect(changedReader.reads).toEqual(['blob-readme-2']);

    // A renamed path with the same bytes is a new revision and reads nothing: the payload is the same blob.
    const renamed = [file('docs/README.md', 'blob-readme-2'), file('src/main.ts', 'blob-main')];
    const renamedJob = await plan(owner, corpusOf(renamed));
    expect(renamedJob.revision).not.toBe(changedJob.revision);
    const renamedReader = reader({});
    expect(await buildPinnedTextRevision(owner, renamedJob, { readBlob: renamedReader.readBlob, corpus: corpusOf(renamed) })).toBe('sealed');
    expect(renamedReader.reads).toEqual([]);
    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpusOf(renamed)));
    expect(found.matches.map(match => match.path)).toEqual(['docs/README.md']);
  } finally { await owner.close(); }
}, 120_000);

test('an oversized or binary blob is a named omission, and an unreadable one seals as unavailable on the last attempt', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    // The size the graph states excludes a blob unread; a blob without one is read and refused at the same bound.
    const files = [file('big.txt', 'blob-big', 'text', '100644', 2 * 1024 * 1024), file('logo.png', 'blob-png', 'binary'),
      file('gone.txt', 'blob-gone'), file('README.md', 'blob-readme'), file('unknown.bin', 'blob-unknown')];
    const corpus = corpusOf(files);
    const job = await plan(owner, corpus);
    const fixture = reader({ 'blob-readme': 'readable\n' }, {
      'blob-big': { text: '', bytes: 2 * 1024 * 1024, binary: false, lines: 0, complete: false, next: { line: 1, column: 1 } },
      'blob-png': { text: '', bytes: 12, binary: true, lines: 0, complete: true, next: null },
      'blob-unknown': { text: '', bytes: 3 * 1024 * 1024, binary: false, lines: 0, complete: false, next: { line: 1, column: 1 } },
    });
    const failing = { ...fixture, readBlob: async (ask: { readonly blob: string }) => { if (ask.blob === 'blob-gone') throw new Error('the blob is gone'); return await fixture.readBlob(ask); } };

    // Before the queue's last attempt the job fails, so the queue retries it.
    await expect(buildPinnedTextRevision(owner, job, { readBlob: failing.readBlob, corpus, terminalOnFailure: false })).rejects.toThrow('gone');
    // The blob the graph states past the bound is never read; the one it states binary is never read either.
    expect(fixture.reads).not.toContain('blob-big');
    expect(fixture.reads).not.toContain('blob-png');
    // On the last attempt the unreadable or unsearchable files are terminal reasons and the revision seals.
    expect(await buildPinnedTextRevision(owner, job, { readBlob: failing.readBlob, corpus, terminalOnFailure: true })).toBe('sealed');

    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'readable', 10, corpus));
    expect(found.coverage).toBe('partial');
    expect(found.excludedReasons).toEqual(['PINNED_TEXT_BINARY', 'PINNED_TEXT_OVER_LIMIT', 'PINNED_TEXT_SOURCE_UNAVAILABLE']);
    expect(found.matches.map(match => match.path)).toEqual(['README.md']);
    // Nothing of an excluded file is ever found, whatever the needle.
    for (const needle of ['big', 'png', 'gone', 'unknown']) {
      expect((await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, needle, 10, corpus))).total).toBe(0);
    }
    // A read that failed is this revision's omission, never an immutable payload: the blob is unchanged, so a later
    // revision reads it again instead of inheriting the failure forever.
    const payloads = await owner.run(tx => tx.query<{ blob_id: string }>('SELECT blob_id FROM pinned_text_payload ORDER BY blob_id'));
    expect(payloads.rows.map(row => row.blob_id)).not.toContain('blob-gone');
  } finally { await owner.close(); }
}, 120_000);

test('a policy exclusion is a named reason and never a hidden match', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const files = [file('node_modules/pkg/index.js', 'blob-vendor'), file('README.md', 'blob-readme')];
    const corpus = corpusOf(files);
    const job = await plan(owner, corpus);
    const fixture = reader({ 'blob-vendor': 'vendor text\n', 'blob-readme': 'alpha\n' });
    expect(await buildPinnedTextRevision(owner, job, { readBlob: fixture.readBlob, corpus })).toBe('sealed');
    // The excluded file's bytes are never read, and the reason is stated without naming a file.
    expect(fixture.reads).toEqual(['blob-readme']);
    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'vendor', 10, corpus));
    expect(found.total).toBe(0);
    expect(found.excludedReasons).toEqual(['PINNED_TEXT_POLICY_EXCLUDED']);
    expect(found.coverage).toBe('complete');
  } finally { await owner.close(); }
}, 120_000);

test('a job the graph overtook seals nothing and a superseded revision is dropped', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const before = corpusOf([file('README.md', 'blob-one')]);
    const move = await plan(owner, before);
    // The graph moved past the job while it waited: the pin is another commit and another blob.
    const after = corpusOf([file('README.md', 'blob-two')], 'commit-b');
    const stale = reader({ 'blob-one': 'one\n' });
    expect(await buildPinnedTextRevision(owner, move, { readBlob: stale.readBlob, corpus: after })).toBe('stale');
    expect(await publicationCount(owner, move.revision)).toBe(0);
    expect(await owner.transaction('snapshot', tx => pinnedTextIndex.stateIn(tx, pinnedTextPublicationOf(move)))).toBe('absent');

    // A newer ready publication takes the domain before the older job seals: the older staging is dropped, not sealed.
    // The seal writes the request moment its job carries as the publication's ready moment, and a plan reads that
    // moment from the clock in milliseconds, so two plans of one millisecond name one instant — and a publication
    // requested at the same instant is not newer than the job sealing (the next case). Name the two moments here, one
    // millisecond apart, so this case holds the ordering it is about rather than the clock's resolution.
    const requestedAt = Date.now();
    const older = { ...await plan(owner, corpusOf([file('README.md', 'blob-one')])), requestedAt };
    const newer = { ...await plan(owner, corpusOf([file('README.md', 'blob-two')])), requestedAt: requestedAt + 1 };
    expect(await buildPinnedTextRevision(owner, newer, { readBlob: reader({ 'blob-two': 'two\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-two')]) })).toBe('sealed');
    expect(await buildPinnedTextRevision(owner, older, { readBlob: reader({ 'blob-one': 'one\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-one')]) })).toBe('superseded');
    expect(await publicationCount(owner, older.revision)).toBe(0);
    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'two', 10, corpusOf([file('README.md', 'blob-two')])));
    expect(found.matches.map(match => match.path)).toEqual(['README.md']);
  } finally { await owner.close(); }
}, 120_000);

test('central store preparation installs the build queue, and the fill role opens it and enqueues', async () => {
  const owner = await createTestDatabaseOwner();
  const queue = await openFillRunQueue(owner);
  try {
    // The store preparation installs the queue with the build's own settings: the fill role's client then opens the
    // store at all, and its `declare` of the same declaration is accepted rather than refused.
    const prepared = await owner.run(tx => tx.query<{ name: string; policy: string; expire_seconds: number; retry_limit: number }>(
      'SELECT name, policy, expire_seconds, retry_limit FROM pgboss.queue WHERE name = $1', [PINNED_TEXT_QUEUE]));
    expect(prepared.rows).toEqual([{ name: PINNED_TEXT_QUEUE, policy: 'exclusive', expire_seconds: 900, retry_limit: 1 }]);
    // One revision is one unfinished job: a second search of the same revision creates nothing.
    const job: PinnedTextBuildJob = {
      domain: 'preparation:fixture', pins: [], pinsText: '', revision: 'revision-prepared',
      requestedAt: Date.now(), product: '/fixture/product', roots: {}, files: [],
    };
    await declarePinnedTextIndexQueue(queue);
    expect(await requestPinnedTextBuild(queue, job)).toEqual(expect.any(String));
    expect(await requestPinnedTextBuild(queue, { ...job, revision: 'revision-next' })).toEqual(expect.any(String));
    // The revision's job is unfinished: a second ask creates nothing, and asks the queue to hand back a dead claim.
    expect(await requestPinnedTextBuild(queue, job)).toBeNull();
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 120_000);

/** One publication's request moment and ready moment, in epoch milliseconds, as the store holds them. */
async function publicationTimes(owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>, revision: string): Promise<{ readonly created: number; readonly ready: number | null }> {
  const held = await owner.run(tx => tx.query<{ created: number; ready: number | null }>(
    `SELECT (extract(epoch FROM created_at) * 1000)::bigint AS created, (extract(epoch FROM ready_at) * 1000)::bigint AS ready
     FROM pinned_text_publication WHERE source_revision = $1`, [revision]));
  return { created: held.rows[0]!.created, ready: held.rows[0]!.ready };
}

test('a revision requested at the same moment as an already ready publication is sealed, not dropped as superseded', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    // Both jobs were requested inside one millisecond: the moment a reader's search asked, which the queue keeps in
    // milliseconds. The first publication's ready moment is that same moment, so it is not *newer* than the second.
    const requestedAt = Date.now();
    const first = await plan(owner, corpusOf([file('README.md', 'blob-one')]));
    expect(await buildPinnedTextRevision(owner, { ...first, requestedAt },
      { readBlob: reader({ 'blob-one': 'one\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-one')]) })).toBe('sealed');
    // The store's own record names the request moment, not a later clock reading of the seal.
    expect(await publicationTimes(owner, first.revision)).toEqual({ created: requestedAt, ready: requestedAt });

    const second = await plan(owner, corpusOf([file('README.md', 'blob-two')]));
    expect(await buildPinnedTextRevision(owner, { ...second, requestedAt },
      { readBlob: reader({ 'blob-two': 'two\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-two')]) })).toBe('sealed');
    expect((await publicationTimes(owner, second.revision)).ready).not.toBeNull();

    // A revision requested before that publication became ready is still dropped: it may have been overtaken.
    const older = await plan(owner, corpusOf([file('README.md', 'blob-three')]));
    expect(await buildPinnedTextRevision(owner, { ...older, requestedAt: requestedAt - 1 },
      { readBlob: reader({ 'blob-three': 'three\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-three')]) })).toBe('superseded');
  } finally { await owner.close(); }
}, 120_000);

test('a kind selection without the file kind is a complete empty source scope, and asks for no build', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    let read = 0;
    const corpus: PinnedTextCorpusSource = async (transaction, repositories) => {
      read += 1;
      return await corpusOf([file('README.md', 'blob-readme')])(transaction, repositories);
    };
    // A search of other kinds has no file text in its scope: a complete, empty answer, and no build to ask for.
    expect(await owner.transaction('snapshot', async transaction =>
      await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpus, { kinds: ['unknown.kind'], fileKind: 'code.file' })))
      .toEqual({ coverage: 'complete', excludedReasons: [], total: 0, matches: [] });
    // The same scope with the file kind named is unbuilt, so it is honestly lagging and names its build.
    const lagging = await owner.transaction('snapshot', async transaction =>
      await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpus, { kinds: ['code.file'], fileKind: 'code.file' }));
    expect(lagging.coverage).toBe('unavailable');
    expect(lagging.build).toBeDefined();
    expect(read).toBeGreaterThanOrEqual(1);
  } finally { await owner.close(); }
}, 120_000);

test('the projection stamp names the state and revision a continuation is bound to', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const corpus = corpusOf([file('README.md', 'blob-readme')]);
    const planned = await owner.transaction('snapshot', async transaction => await resolvePinnedText(transaction, SCOPE, corpus));
    expect(planned.state).toBe('absent');
    expect(planned.stamp).toBe(`absent:${planned.publication!.sourceRevision}`);
    expect(planned.build).toBeDefined();
    expect(await buildPinnedTextRevision(owner, planned.build!, { readBlob: reader({ 'blob-readme': 'alpha\n' }).readBlob, corpus })).toBe('sealed');
    const ready = await owner.transaction('snapshot', async transaction => await resolvePinnedText(transaction, SCOPE, corpus));
    expect(ready.state).toBe('ready');
    expect(ready.stamp).toBe(`ready:${planned.publication!.sourceRevision}`);
    expect(ready.build).toBeUndefined();
    // The same inputs name the same stamp; a component that moved names another one.
    expect((await owner.transaction('snapshot', async transaction => await resolvePinnedText(transaction, SCOPE, corpus))).stamp).toBe(ready.stamp);
    const moved = await owner.transaction('snapshot', async transaction =>
      await resolvePinnedText(transaction, SCOPE, corpusOf([file('README.md', 'blob-other')])));
    expect(moved.stamp).not.toBe(ready.stamp);
  } finally { await owner.close(); }
}, 120_000);

test('a repository that moved to another commit makes the job stale even when no file changed', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const files = [file('README.md', 'blob-readme')];
    const job = await plan(owner, corpusOf(files, 'commit-a'));
    const bytes = reader({ 'blob-readme': 'alpha\n' });
    // The pin moved while the job waited; the same bytes are not proof that the pin is the one the job planned.
    expect(await buildPinnedTextRevision(owner, job, { readBlob: bytes.readBlob, corpus: corpusOf(files, 'commit-b') })).toBe('stale');
    expect(await publicationCount(owner, job.revision)).toBe(0);
  } finally { await owner.close(); }
}, 120_000);

test('a throwing blob read still retries when current and returns stale without retry once the pin moves', async () => {
  const owner = await createTestDatabaseOwner();
  const queue = await openFillRunQueue(owner);
  try {
    await declarePinnedTextIndexQueue(queue);
    const files = [file('README.md', 'blob-readme')];
    const currentCorpus = corpusOf(files, 'commit-a');
    const movedCorpus = corpusOf(files, 'commit-b');
    const job = await plan(owner, currentCorpus);
    const failingRead = async (): Promise<FileTextResult> => {
      throw new Error('the blob is gone');
    };

    // Pin moved to another commit while the job waited: a throwing read settles as stale with no publication and no retry.
    expect(await buildPinnedTextRevision(owner, job, {
      readBlob: failingRead, corpus: movedCorpus, terminalOnFailure: false,
    })).toBe('stale');
    expect(await publicationCount(owner, job.revision)).toBe(0);
    expect(await owner.transaction('snapshot', tx => pinnedTextIndex.stateIn(tx, pinnedTextPublicationOf(job)))).toBe('absent');

    const staleJobId = await requestPinnedTextBuild(queue, job);
    expect(staleJobId).toEqual(expect.any(String));
    expect(await servePinnedTextIndexes(queue, owner, { readBlob: failingRead, corpus: movedCorpus })).toBe(1);
    const staleRow = (await owner.run(tx => tx.query<{ state: string; retry_count: number; output: { result?: string } | null }>(
      'SELECT state::text AS state, retry_count, output FROM pgboss.job WHERE id = $1::uuid', [staleJobId],
    ))).rows[0];
    expect(staleRow).toEqual({ state: 'completed', retry_count: 0, output: { result: 'stale' } });
    expect(await publicationCount(owner, job.revision)).toBe(0);

    // Same pin-move fixture while the pin is still current: a throwing read keeps the normal retry path.
    await expect(buildPinnedTextRevision(owner, job, {
      readBlob: failingRead, corpus: currentCorpus, terminalOnFailure: false,
    })).rejects.toThrow('gone');
    expect(await publicationCount(owner, job.revision)).toBe(0);

    const currentJobId = await requestPinnedTextBuild(queue, job);
    expect(currentJobId).toEqual(expect.any(String));
    expect(await servePinnedTextIndexes(queue, owner, { readBlob: failingRead, corpus: currentCorpus })).toBe(1);
    const retryRow = (await owner.run(tx => tx.query<{ state: string; retry_count: number; output: { value?: { message?: string } } | null }>(
      'SELECT state::text AS state, retry_count, output FROM pgboss.job WHERE id = $1::uuid', [currentJobId],
    ))).rows[0];
    expect(retryRow).toEqual({ state: 'retry', retry_count: 0, output: { value: { message: 'the blob is gone' } } });
    expect(await publicationCount(owner, job.revision)).toBe(0);
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 120_000);

test('a seal of one domain waits for another seal of that domain, whichever revision each holds', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const built = await plan(owner, corpusOf([file('README.md', 'blob-readme')]));
    expect(await buildPinnedTextRevision(owner, built, { readBlob: reader({ 'blob-readme': 'alpha\n' }).readBlob, corpus: corpusOf([file('README.md', 'blob-readme')]) })).toBe('sealed');
    // A publication requested later waits to be staged and sealed in the same domain.
    const later = await plan(owner, corpusOf([file('docs/README.md', 'blob-readme')]));
    const publication = pinnedTextPublicationOf({ ...later, requestedAt: later.requestedAt + 1000 });
    await pinnedTextIndex.stage(owner, publication, [{ uid: 'uid:docs/README.md', commit: 'commit-a', path: 'docs/README.md',
      blob: { repository: 'shop', blob: 'blob-readme', objectFormat: 'sha1', indexFormat: 'utf8-folded-v1' } }]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let holding!: () => void;
    const locked = new Promise<void>(resolve => { holding = resolve; });
    const holder = owner.transaction('write', async transaction => {
      await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pinned-text-domain:${SCOPE.domain}`]);
      holding();
      await gate;
    });
    await locked;
    let settled = false;
    const sealing = pinnedTextIndex.sealUnlessSuperseded(owner, publication, new Date(publication.requestedAt!)).then(result => { settled = true; return result; });
    await Bun.sleep(300);
    // The seal waits on the domain's lock; it cannot decide while another seal of the domain is in flight.
    expect(settled).toBe(false);
    release();
    await holder;
    expect(await sealing).toBe('sealed');
  } finally { await owner.close(); }
}, 120_000);

test('a pass that reaches its bound stages what it read and a continuation seals the rest', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const files = [file('a.md', 'blob-a'), file('b.md', 'blob-b')];
    const corpus = corpusOf(files);
    const job = await plan(owner, corpus);
    const first = reader({ 'blob-a': 'alpha\n', 'blob-b': 'beta\n' });
    // One blob per batch and no time at all: the pass reads one, stages it, and asks for the rest.
    expect(await buildPinnedTextRevision(owner, job, { readBlob: first.readBlob, corpus, batchSize: 1, yieldAfterMs: 0 })).toBe('continued');
    expect(first.reads).toEqual(['blob-a']);
    // Nothing is sealed yet: the revision's coverage is honestly lagging.
    const lagging = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpus));
    expect(lagging.coverage).toBe('unavailable');
    // The continuation reads only the blob the cache lacks and seals the revision.
    const second = reader({ 'blob-a': 'alpha\n', 'blob-b': 'beta\n' });
    expect(await buildPinnedTextRevision(owner, job, { readBlob: second.readBlob, corpus })).toBe('sealed');
    expect(second.reads).toEqual(['blob-b']);
    expect((await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'beta', 10, corpus))).total).toBe(1);
  } finally { await owner.close(); }
}, 120_000);

test('an empty applicable scope seals a revision of no members instead of staying lagging', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const corpus = corpusOf([]);
    const job = await plan(owner, corpus);
    expect(job.files).toEqual([]);
    // No blob is read and no member is staged, yet the revision is published: an empty scope is a complete answer.
    expect(await buildPinnedTextRevision(owner, job, { readBlob: reader({}).readBlob, corpus })).toBe('sealed');
    expect(await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'anything', 10, corpus)))
      .toEqual({ coverage: 'complete', excludedReasons: [], total: 0, matches: [] });
  } finally { await owner.close(); }
}, 120_000);

test('a read resolves only the exact sealed scope: an unbuilt revision is lagging, a moved file is not served', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const corpus = corpusOf([file('README.md', 'blob-readme')]);
    // Nothing built yet: unavailable, never an absence, and the build to ask for is handed back.
    const missing = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpus));
    expect(missing).toMatchObject({ coverage: 'unavailable', total: 0, matches: [], excludedReasons: ['PINNED_TEXT_INDEX_LAGGING'] });
    expect(missing.build).toBeDefined();
    expect(await buildPinnedTextRevision(owner, missing.build!, { readBlob: reader({ 'blob-readme': 'alpha\n' }).readBlob, corpus })).toBe('sealed');

    // The same bytes at another path under the same pin: the revision changed, so the sealed revision is not served.
    const renamed = corpusOf([file('docs/README.md', 'blob-readme')]);
    const changed = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, renamed));
    expect(changed.coverage).toBe('unavailable');

    // The sealed revision's members are intersected with the reader's own corpus: a path that moved is dropped.
    const found = await owner.transaction('snapshot', async transaction => await readPinnedTextIn(transaction, SCOPE, 'alpha', 10, corpus));
    expect(found.coverage).toBe('complete');
    const publication = pinnedTextPublicationOf(missing.build!);
    expect(await pinnedTextIndex.search(owner, publication, 'alpha', 10)).toMatchObject({ total: 1 });
  } finally { await owner.close(); }
}, 120_000);

test('the revision is the same input, and a changed policy or pin is a different revision', () => {
  const pinnedFiles = (commit: string) => [{ uid: 'uid:README.md', repository: 'shop', commit, path: 'README.md', blob: 'blob-readme' }] as const;
  const snapshot = (exclusions: readonly string[], text: string) => pinnedTextSourceRevision(
    [{ repository: 'shop', commit: 'commit-a' }], `${text}\nexclude=${exclusions.join(',')}`, pinnedFiles('commit-a'));
  expect(snapshot(POLICY.exclusions, POLICY.text)).toBe(snapshot(POLICY.exclusions, POLICY.text));
  expect(snapshot([...POLICY.exclusions, 'vendor'], POLICY.text)).not.toBe(snapshot(POLICY.exclusions, POLICY.text));
  expect(snapshot(POLICY.exclusions, `${POLICY.text}\nmax-bytes=2048`)).not.toBe(snapshot(POLICY.exclusions, POLICY.text));
  expect(pinnedTextSourceRevision([{ repository: 'shop', commit: 'commit-b' }], POLICY.text, pinnedFiles('commit-b')))
    .not.toBe(pinnedTextSourceRevision([{ repository: 'shop', commit: 'commit-a' }], POLICY.text, pinnedFiles('commit-a')));
});


test('buildPinnedTextRevision refuses to seal an incomplete corpus initially or mid-build', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const complete = corpusOf([file('README.md', 'blob-one')]);
    const job = await plan(owner, complete);

    // Case 1: corpus already incomplete when build begins -> stale, seals nothing and writes no publication.
    const incompleteCorpus: PinnedTextCorpusSource = async (tx, repos) => ({ ...(await complete(tx, repos)), incomplete: true });
    const first = reader({ 'blob-one': 'alpha\n' });
    expect(await buildPinnedTextRevision(owner, job, { readBlob: first.readBlob, corpus: incompleteCorpus })).toBe('stale');
    expect(await publicationCount(owner, job.revision)).toBe(0);
    expect(await owner.transaction('snapshot', tx => pinnedTextIndex.stateIn(tx, pinnedTextPublicationOf(job)))).toBe('absent');

    // Case 2: corpus becomes incomplete while blobs are being read -> single check after read returns stale, publication stays absent.
    const midComplete = corpusOf([file('README.md', 'blob-two')]);
    const midJob = await plan(owner, midComplete);
    let blobRead = false;
    let midCorpusCalls = 0;
    const flippingCorpus: PinnedTextCorpusSource = async (tx, repos) => {
      midCorpusCalls += 1;
      const base = await midComplete(tx, repos);
      return blobRead ? { ...base, incomplete: true } : base;
    };
    const second = reader({ 'blob-two': 'alpha\n' });
    expect(await buildPinnedTextRevision(owner, midJob, {
      readBlob: async ask => {
        const answer = await second.readBlob(ask);
        blobRead = true;
        return answer;
      },
      corpus: flippingCorpus,
    })).toBe('stale');
    expect(midCorpusCalls).toBe(1);
    expect(second.reads).toEqual(['blob-two']);
    expect(await publicationCount(owner, midJob.revision)).toBe(0);
    expect(await owner.transaction('snapshot', tx => pinnedTextIndex.stateIn(tx, pinnedTextPublicationOf(midJob)))).toBe('absent');
  } finally { await owner.close(); }
}, 120_000);


interface CounterSample {
  readonly corpusCalls: number;
  readonly reads: readonly string[];
  readonly statements: number;
  readonly rows: number;
  readonly bySpan: ReadonlyMap<string, number>;
}

/** Measures repeat ready-index builds and small-edit builds over a real PostgreSQL graph with `unaffectedCount` unrelated published generations/records. */
async function measureRealCorpusBuild(
  folder: string, productName: string, validated: ValidatedManifests,
  contract: ReturnType<typeof withManifestContract>, unaffectedCount: number,
): Promise<{
  readonly readyRepeat: CounterSample;
  readonly smallEdit: CounterSample;
  readonly repeatAfterEdit: CounterSample;
  readonly singleCorpusWalk: { readonly statements: number; readonly rows: number };
}> {
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    await publishValidatedManifests(owner, validated, contract);
    const prod = { producer: 'git', producerVersion: '1' };
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      const dirVertices = Array.from({ length: unaffectedCount }, (_, i) => ({
        kind: 'code.directory',
        key: { path: `pkg-${i}` },
        keyEdges: { 'code.directory-repository': { kind: 'code.repository', key: { name: 'shop' } } },
        values: { path: `pkg-${i}` },
        ...prod,
      }));
      const dirEdges = Array.from({ length: unaffectedCount }, (_, i) => ({
        kind: 'code.directory-repository',
        from: { kind: 'code.directory', key: { path: `pkg-${i}` }, keyEdges: { 'code.directory-repository': { kind: 'code.repository', key: { name: 'shop' } } } },
        to: { kind: 'code.repository', key: { name: 'shop' } },
        ...prod,
      }));
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'shop' }, values: { name: 'shop' }, ...prod },
          { kind: 'code.commit', key: { hash: 'commit-1' }, values: { hash: 'commit-1' }, ...prod },
          { kind: 'code.file', key: { path: 'README.md' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'shop' } } }, values: { path: 'README.md', mode: '100644', blob: 'blob-readme-1', form: 'text', bytes: 15 }, ...prod },
          { kind: 'code.file', key: { path: 'src/app.ts' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'shop' } } }, values: { path: 'src/app.ts', mode: '100644', blob: 'blob-app-1', form: 'text', bytes: 30 }, ...prod },
          ...dirVertices,
        ],
        edges: [
          { kind: 'code.as-is', from: { kind: 'code.repository', key: { name: 'shop' } }, to: { kind: 'code.commit', key: { hash: 'commit-1' } }, values: {}, ...prod },
          { kind: 'code.file-repository', from: { kind: 'code.file', key: { path: 'README.md' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'shop' } } } }, to: { kind: 'code.repository', key: { name: 'shop' } }, values: {}, ...prod },
          { kind: 'code.file-repository', from: { kind: 'code.file', key: { path: 'src/app.ts' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'shop' } } } }, to: { kind: 'code.repository', key: { name: 'shop' } }, values: {}, ...prod },
          ...dirEdges,
        ],
        removals: [],
      });

      await createRunIn(tx, { runId: 'run-1', product: productName, at: 1 });
      await advanceRunIn(tx, { runId: 'run-1', event: { type: 'plan', at: 2, configuration: 'cfg-1' } });
      await advanceRunIn(tx, { runId: 'run-1', event: { type: 'start', at: 3, stages: 1 } });
      const runUid = (await readRunGraphUidIn(tx, 'run-1'))!;
      const writeUnit = async (unitName: string, scope: string, generation: number) => {
        const uid = newUid();
        await putFillVertexIn(tx, 'system.unit', uid, {
          unit_name: unitName, product_name: productName, stage_name: 'plugin-turns', scope, generation,
          state: 'published', inputs_digest: `d-${generation}`, fence: 0, attempt: 0, retries_left: 0,
          retry_at: null, replacement_generation: null, skipped_because: null, published_at: 4 + generation,
          stale_at: null, updated_at: 4 + generation, outcome: 'completed', end_state: 'complete', problems: 0,
        }, [fillEdge('system.unit-run', 'system.unit', uid, 'system.run', runUid)]);
      };
      await writeUnit('plugin-turns/code.repository', 'code.repository', 1);
      await writeUnit('plugin-turns/code.file', 'code.file', 1);
      for (let i = 1; i <= unaffectedCount; i += 1) {
        await writeUnit(`plugin-turns/code.directory:pkg-${i}`, 'code.directory', i);
      }
      await advanceRunIn(tx, { runId: 'run-1', event: { type: 'complete', at: 100, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
    });

    for (let i = 1; i <= unaffectedCount; i += 1) {
      const pub = { domain: 'fill:fixture', pins: `shop=hist-${i}`, sourceRevision: `rev-hist-${i}`, requestedAt: new Date(1000 + i) };
      await pinnedTextIndex.stage(owner, pub, [{ uid: `uid:hist-${i}`, commit: `hist-${i}`, path: 'README.md', repository: 'shop', omission: 'PINNED_TEXT_POLICY_EXCLUDED' }]);
      await pinnedTextIndex.seal(owner, pub);
    }

    const scope: PinnedTextScope = {
      domain: 'fill:fixture', product: folder, roots: { shop: join(folder, 'repos/shop') }, repositories: ['shop'],
    };
    const res1 = await owner.transaction('snapshot', tx => resolvePinnedText(tx, scope));
    expect(res1.build).toBeDefined();
    expect(await buildPinnedTextRevision(owner, res1.build!, {
      readBlob: reader({ 'blob-readme-1': 'initial readme\n', 'blob-app-1': 'export const tokenBefore = 1;\n' }).readBlob,
    })).toBe('sealed');

    const tally = countStatements(owner);
    let corpusCalls = 0;
    const countedCorpus: PinnedTextCorpusSource = async (tx, repos) => {
      corpusCalls += 1;
      return await graphPinnedTextCorpus(tx, repos);
    };

    corpusCalls = 0;
    tally.reset();
    const readyReader = reader({});
    expect(await buildPinnedTextRevision(owner, res1.build!, { readBlob: readyReader.readBlob, corpus: countedCorpus })).toBe('sealed');
    const readyRepeat: CounterSample = {
      corpusCalls, reads: [...readyReader.reads], statements: tally.statements, rows: tally.rows, bySpan: tally.bySpan(),
    };

    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'code.commit', key: { hash: 'commit-2' }, values: { hash: 'commit-2' }, ...prod },
          { kind: 'code.file', key: { path: 'src/app.ts' }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'shop' } } }, values: { path: 'src/app.ts', mode: '100644', blob: 'blob-app-2', form: 'text', bytes: 36 }, ...prod },
        ],
        edges: [
          { kind: 'code.as-is', from: { kind: 'code.repository', key: { name: 'shop' } }, to: { kind: 'code.commit', key: { hash: 'commit-2' } }, values: {}, ...prod },
        ],
        removals: [],
        edgeRemovals: [
          { kind: 'code.as-is', from: { kind: 'code.repository', key: { name: 'shop' } }, to: { kind: 'code.commit', key: { hash: 'commit-1' } }, ...prod },
        ],
      });
    });

    const res2 = await owner.transaction('snapshot', tx => resolvePinnedText(tx, scope));
    expect(res2.build).toBeDefined();

    tally.reset();
    await owner.transaction('snapshot', tx => graphPinnedTextCorpus(tx, ['shop']));
    const singleCorpusWalk = { statements: tally.statements, rows: tally.rows };

    corpusCalls = 0;
    tally.reset();
    const editReader = reader({ 'blob-app-2': 'export const uniqueEditedToken = 42;\n' });
    expect(await buildPinnedTextRevision(owner, res2.build!, { readBlob: editReader.readBlob, corpus: countedCorpus })).toBe('sealed');
    const smallEdit: CounterSample = {
      corpusCalls, reads: [...editReader.reads], statements: tally.statements, rows: tally.rows, bySpan: tally.bySpan(),
    };

    const found = await owner.transaction('snapshot', async tx => {
      const resolved = await resolvePinnedText(tx, scope);
      return await readResolvedPinnedText(tx, resolved, 'uniqueEditedToken', 10);
    });
    expect(found.coverage).toBe('complete');
    expect(found.total).toBe(1);
    expect(found.matches.map(match => match.path)).toEqual(['src/app.ts']);

    corpusCalls = 0;
    tally.reset();
    const repeatReader = reader({});
    expect(await buildPinnedTextRevision(owner, res2.build!, { readBlob: repeatReader.readBlob, corpus: countedCorpus })).toBe('sealed');
    const repeatAfterEdit: CounterSample = {
      corpusCalls, reads: [...repeatReader.reads], statements: tally.statements, rows: tally.rows, bySpan: tally.bySpan(),
    };

    return { readyRepeat, smallEdit, repeatAfterEdit, singleCorpusWalk };
  } finally { await owner.close(); }
}

test('ready repeat skips corpus (0 calls) and a small edit runs 1 corpus walk without growing on unaffected published generations', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-pinned-counters-'));
  const productName = 'pinned-counters';
  try {
    mkdirSync(join(folder, 'repos/shop'), { recursive: true });
    writeFileSync(join(folder, 'workspace.yaml'), `schemaVersion: 1\nid: 8a1c6f2e-4f2b-4b8a-9f7e-1a2b3c4d5e6f\nname: ${productName}\nrepos:\n  - name: shop\n    url: file://${join(folder, 'repos/shop')}\n`);
    seedRepositoryPlugins(folder);
    restrictRepositoryDeclarations(folder);
    execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });

    const validated = validateProductManifests(folder);
    if (!validated.ok || validated.value === undefined) throw new Error('invalid fixture manifest');
    const contract = withManifestContract(graphContractOf(validated.value.manifest));

    const small = await measureRealCorpusBuild(folder, productName, validated.value, contract, 2);
    const large = await measureRealCorpusBuild(folder, productName, validated.value, contract, 20);

    for (const sample of [small, large]) {
      expect(sample.readyRepeat.corpusCalls).toBe(0);
      expect(sample.readyRepeat.reads).toEqual([]);
      expect(sample.readyRepeat.statements).toBe(1);
      expect(sample.readyRepeat.rows).toBe(1);
      expect(Object.fromEntries(sample.readyRepeat.bySpan)).toEqual({ 'db.pinned-text.state': 1 });

      expect(sample.repeatAfterEdit.corpusCalls).toBe(0);
      expect(sample.repeatAfterEdit.reads).toEqual([]);
      expect(sample.repeatAfterEdit.statements).toBe(1);
      expect(sample.repeatAfterEdit.rows).toBe(1);

      expect(sample.smallEdit.corpusCalls).toBe(1);
      expect(sample.smallEdit.reads).toEqual(['blob-app-2']);
      expect(sample.smallEdit.statements).toBeLessThan(sample.singleCorpusWalk.statements * 2);
      expect(sample.smallEdit.rows).toBeLessThan(sample.singleCorpusWalk.rows * 2);
    }

    // Growing unaffected published generations/records from 2 to 20 adds neither extra SQL statements nor extra rows.
    expect(large.smallEdit.statements).toBe(small.smallEdit.statements);
    expect(large.smallEdit.rows).toBe(small.smallEdit.rows);
    console.log('PINNED_TEXT_AFTER', JSON.stringify({
      small: {
        readyRepeat: { corpusCalls: small.readyRepeat.corpusCalls, statements: small.readyRepeat.statements, rows: small.readyRepeat.rows },
        smallEdit: { corpusCalls: small.smallEdit.corpusCalls, statements: small.smallEdit.statements, rows: small.smallEdit.rows, singleCorpusWalk: small.singleCorpusWalk, bySpan: Object.fromEntries(small.smallEdit.bySpan) },
      },
      large: {
        readyRepeat: { corpusCalls: large.readyRepeat.corpusCalls, statements: large.readyRepeat.statements, rows: large.readyRepeat.rows },
        smallEdit: { corpusCalls: large.smallEdit.corpusCalls, statements: large.smallEdit.statements, rows: large.smallEdit.rows, singleCorpusWalk: large.singleCorpusWalk, bySpan: Object.fromEntries(large.smallEdit.bySpan) },
      },
    }));
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 120_000);