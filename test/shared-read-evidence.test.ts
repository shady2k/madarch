import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharedGraphRead } from '../src/mcp/shared-reads.js';
import type { UnitToolAnswer } from '../src/mcp/types.js';
import type { EvidenceDraft } from '../src/graph/contract.js';
import { sourceSelector } from '../src/mcp/shared-read-data.js';
import { homeKind } from '../src/product/manifest/kinds.js';
import { createDraft } from '../src/product/draft.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { createTestDatabaseOwner, testStoreServer } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const sha256 = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');
const rowContent = (path: string, blob: string) => JSON.stringify([[path, blob]]);
const producer = { producer: 'fixture', producerVersion: '1' };
/** The answer one call settled with, narrowed to the data a test reads. */
const dataOf = (call: UnitToolAnswer) => call.answer as { data?: Record<string, unknown>; error?: { code: string } };

test('read_text on a pinned source cites the admitted text blob and stays honest when none is admitted', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-read-evidence-'));
  let db: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home, name: 'evidence', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const { manifest } = checked.value;
    const declared = writeContractOf(manifest);
    const repository = manifest.semanticBindings?.get('repository');
    const fileKind = manifest.semanticBindings?.get('file')?.kind;
    const blobKind = 'code.blob';
    const kept = new Set([repository?.kind, fileKind, blobKind, homeKind(manifest)?.name]);
    const contract = {
      ...declared,
      vertex: declared.vertex.filter(vertex => kept.has(vertex.name) || vertex.name.startsWith('system.') || vertex.name.startsWith('manifest.')),
      edge: declared.edge.filter(edge => edge.name === 'code.file-repository' || edge.name.startsWith('system.') || edge.name.startsWith('manifest.')),
    };
    if (repository === undefined || fileKind === undefined) throw new Error('Fixture needs the declared repository and file identities');
    await testStoreServer();
    db = await createTestDatabaseOwner({ database: `read_evidence_${process.pid}`, graphContract: contract });
    const catalogue = checked.value.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
    const digests = new Set(catalogue.evidence?.map(entry => entry.target.key.digest));
    await publishValidatedManifests(db, {
      ...checked.value, vertices: [catalogue], edges: [], templates: [], starterValues: [],
      snapshots: checked.value.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    }, contract);

    const readme = 'first\nsecond\nthird\n';
    const digest = sha256(readme);
    const row = rowContent('README.md', 'B1');
    const bigRow = rowContent('big.bin', 'B2');
    const other = 'twin text\n';
    const repositoryRef = { kind: repository.kind, key: { [repository.fields['name'] ?? 'name']: 'fixture' } };
    const role = declared.vertex.find(vertex => vertex.name === fileKind)?.keyEdges?.[0];
    if (role === undefined) throw new Error('Fixture needs the file kind repository key edge');
    const fileOf = (path: string, blob: string, lines: number, evidence?: readonly EvidenceDraft[]) => ({
      kind: fileKind, key: { path }, keyEdges: { [role.role]: repositoryRef },
      ...producer, values: { mode: '100644', blob, lines }, ...(evidence === undefined ? {} : { evidence }),
    });
    const blob = (content: string) => ({ kind: blobKind, key: { digest: sha256(content) }, ...producer, values: { content } });
    const textTarget = { kind: blobKind, key: { digest } };
    const bigRowTarget = { kind: blobKind, key: { digest: sha256(bigRow) } };
    const secondTextTarget = { kind: blobKind, key: { digest: sha256(other) } };
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: repository.kind, key: repositoryRef.key, ...producer, values: { default_branch: 'main' } },
          blob(readme),
          blob(row),
          blob(bigRow),
          blob(other),
          blob('spare\n'),
          fileOf('README.md', 'B1', 3, [{ target: textTarget, locator: { path: 'README.md', commit: '1111111111111111111111111111111111111111' } }]),
          fileOf('big.bin', 'B2', 9000, [{ target: bigRowTarget, locator: { path: 'big.bin', commit: '1111111111111111111111111111111111111111' } }]),
          fileOf('bare.md', 'B4', 2),
          fileOf('twin.md', 'B3', 2, [
            { target: textTarget, locator: { path: 'twin.md' } },
            { target: secondTextTarget, locator: { path: 'twin.md' } },
          ]),
        ],
        edges: [], removals: [],
      });
    });

    const bodies = new Map<string, string>([
      ['README.md', readme],
      ['big.bin', `${'x'.repeat(99)}\n${'y'.repeat(99)}\n`],
      ['bare.md', 'bare\n'],
      ['twin.md', 'twin\n'],
    ]);
    const blobByPath = new Map<string, string>([['README.md', 'B1'], ['big.bin', 'B2'], ['bare.md', 'B4'], ['twin.md', 'B3']]);
    const source = {
      owner: db, folder, publishedPins: false,
      readPinned: async (ask: { repository: string; path: string; blob: string; from: number; to?: number }) => {
        const body = bodies.get(ask.path);
        if (body === undefined || blobByPath.get(ask.path) !== ask.blob) return undefined;
        const lines = body.split('\n');
        if (lines.at(-1) === '') lines.pop();
        const from = ask.from ?? 1;
        const to = Math.min(ask.to ?? lines.length, lines.length);
        const page = lines.slice(from - 1, to);
        const cut = page.join('\n') + (page.length > 0 && to < lines.length ? '\n' : '');
        return { text: cut, lines: lines.length, bytes: Buffer.byteLength(body), binary: false, complete: true, next: null, blob: ask.blob, moved: false };
      },
      onPinnedRead: async () => undefined,
    };
    const read = sharedGraphRead(source);
    const selector = sourceSelector(manifest, fileKind);
    if (selector === undefined) throw new Error('Fixture file kind declares no source selector');
    const ask = (path: string, lines: { lineStart?: number; lineEnd?: number } = {}) =>
      read('read_text', { target: { kind: fileKind, key: { path }, keyEdges: { [role.role]: repositoryRef } }, field: selector, ...lines });

    // The admitted text blob is the citation: the real target, its digest, and the fill's own path and commit.
    const cited = await ask('README.md', { lineStart: 2, lineEnd: 2 });
    expect(cited.isError).toBe(false);
    expect(dataOf(cited).data?.text).toBe('second' + '\n');
    expect(dataOf(cited).data?.evidenceBase).toEqual({
      target: { kind: blobKind, key: { digest } },
      path: 'README.md',
      commit: '1111111111111111111111111111111111111111',
      digest,
    });
    expect(dataOf(cited).data?.['evidenceUnavailable']).toBeUndefined();

    // The oversized file's fill cited its stable tree row, not its text: the text is returned, the citation is refused.
    const oversized = await ask('big.bin', { lineStart: 1, lineEnd: 1 });
    expect(oversized.isError).toBe(false);
    expect(dataOf(oversized).data?.text).toBe('x'.repeat(99) + '' + String.fromCharCode(10));
    expect(dataOf(oversized).data?.evidenceBase).toBeUndefined();
    expect(dataOf(oversized).data?.evidenceUnavailable).toEqual({
      code: 'EVIDENCE_UNRESOLVED',
      fixHint: expect.any(String),
    });

    // A file whose producer stated no evidence names no citation at all.
    const bare = await ask('bare.md', { lineStart: 1, lineEnd: 1 });
    expect(bare.isError).toBe(false);
    expect(dataOf(bare).data?.evidenceBase).toBeUndefined();
    expect(dataOf(bare).data?.evidenceUnavailable).toMatchObject({ code: 'EVIDENCE_UNRESOLVED' });

    // Two admitted text targets for one file are ambiguous; no citation is manufactured.
    const twin = await ask('twin.md', { lineStart: 1, lineEnd: 1 });
    expect(twin.isError).toBe(false);
    expect(dataOf(twin).data?.evidenceBase).toBeUndefined();
    expect(dataOf(twin).data?.evidenceUnavailable).toMatchObject({ code: 'EVIDENCE_UNRESOLVED' });

    // Graph text is not evidence: the honest answer routes the caller to the field's own evidence.
    const graph = await read('read_text', { target: { kind: fileKind, key: { path: 'README.md' }, keyEdges: { [role.role]: repositoryRef } }, field: 'mode' });
    expect(graph.isError).toBe(false);
    expect(dataOf(graph).data?.evidenceBase).toBeUndefined();
    expect(dataOf(graph).data?.evidenceUnavailable).toMatchObject({ code: 'EVIDENCE_UNRESOLVED' });

    // A second fill changes the file: the new blob and the new text blob it admitted are what a read cites, and
    // the old version's evidence never crosses the lines of the new one.
    const edited = 'one\ntwo\nthree\nfour\n';
    const editedDigest = sha256(edited);
    blobByPath.set('README.md', 'B9');
    bodies.set('README.md', edited);
    await db!.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          blob(edited),
          fileOf('README.md', 'B9', 4, [{ target: { kind: blobKind, key: { digest: editedDigest } }, locator: { path: 'README.md', commit: '2222222222222222222222222222222222222222' } }]),
        ],
        edges: [], removals: [],
      });
    });
    const editedRead = await ask('README.md', { lineStart: 4, lineEnd: 4 });
    expect(editedRead.isError).toBe(false);
    expect(dataOf(editedRead).data?.text).toBe('four');
    expect(dataOf(editedRead).data?.evidenceBase).toEqual({
      target: { kind: blobKind, key: { digest: editedDigest } },
      path: 'README.md',
      commit: '2222222222222222222222222222222222222222',
      digest: editedDigest,
    });

    // The citation the read answered stands in the writer: the exact digest and the lines resolve, and a tampered
    // digest is refused, so accepted evidence can be followed to its original lines (contract, delivery R3).
    const citedTarget = dataOf(cited).data?.evidenceBase as { target: { kind: string; key: Record<string, string> }; digest: string };
    const factOf = (digest: string) => ({
      kind: fileKind, key: { path: 'note.md' }, keyEdges: { [role.role]: repositoryRef },
      ...producer, values: { mode: '100644' },
      evidence: [{ target: { kind: citedTarget.target.kind, key: citedTarget.target.key }, locator: { digest, lineStart: 1, lineEnd: 2 } }],
    });
    await db!.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [factOf(citedTarget.digest)], edges: [], removals: [] });
    });
    await expect(db!.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [factOf('0'.repeat(64))], edges: [], removals: [] });
    })).rejects.toThrow();
  } finally {
    await db?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
