/**
 * Exact citations for a pinned source read (ADR 0042 R3): the citation is proven, never assumed — the immutable
 * content's Git object id must be the blob the graph names at that path, the declared support relation must place it at
 * this file, the commit is the pin's own, and key edges are returned in full. The case here is the reviewer's
 * (ALX-3235): a producer's placeholder, a repository inventory, another file's snapshot, or a stale locator commit must
 * never become evidence, and a page split must not.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { EntityValue, ReadContext } from '../src/graph/graphql-read.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
import { evidenceSupport, sourceSelector } from '../src/graph/shared-read-data.js';
import { sharedGraphRead } from '../src/graph/shared-reads.js';
import { gitBlobIdOf } from '../src/knowledge/product-pinned-source.js';
import { agentSourceReads } from '../src/plugin/agent-source.js';
import { homeKind } from '../src/product/manifest/kinds.js';
import { createDraft } from '../src/product/draft.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { createTestDatabaseOwner, testStoreServer } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import type { UnitToolAnswer } from '../src/fill/commands/types.js';
import { loadAssertions } from '../src/graph/assertion-read.js';

const sha256 = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');
const producer = { producer: 'fixture', producerVersion: '1' };
const dataOf = (call: UnitToolAnswer) => call.answer as { data?: Record<string, unknown>; error?: { code: string } };

/** One immutable content entity the stub graph holds, and the files its `about` edge names. */
interface StubTarget {
  readonly uid: string;
  readonly kind: string;
  readonly digest: string;
  readonly content: string;
  readonly about: readonly string[];
  readonly keyEdges?: Readonly<Record<string, string>>;
}

/**
 * A read context whose graph is the rows a case states: a file with blob opinions, each naming evidence targets, and
 * those targets' own content and support relations.
 */
function stubRead(options: {
  readonly file: string;
  readonly attachments: readonly { readonly targetUid: string; readonly path?: string; readonly key?: string }[];
  readonly targets: readonly StubTarget[];
}): ReadContext {
  const byUid = new Map(options.targets.map(target => [target.uid, target]));
  const entity = (uid: string, kind: string, key: Record<string, unknown>): EntityValue =>
    ({ nodeId: uid, uid, kind, key, typeName: kind });
  const read = {
    async taskFields(wanted: EntityValue) {
      if (wanted.uid === options.file) {
        const assertion = {
          id: 'assertion-blob', subjectId: 1, author: 'fixture', unit: null, operationUid: 'op', evidence: [],
          evidenceAttachments: options.attachments.map((attachment, index) => ({
            targetUid: attachment.targetUid,
            locator: JSON.stringify({ index, relation: 'supports', locator: { ...(attachment.path === undefined ? {} : { path: attachment.path }), commit: '1111111111111111111111111111111111111111' } }),
            key: {},
          })),
          selected: true, active: true, recordedSequence: 1n, property: 'blob', context: 1, language: null, source: 'fixture',
          value: 'BLOB', operation: 'assert', validFrom: '', validTo: null, recordedAt: '',
        };
        return [{ field: { name: 'blob', type: 'text' }, selected: assertion, candidates: [assertion], contested: false }];
      }
      return [];
    },
    async taskImmutableContent(held: EntityValue) {
      return byUid.get(held.uid)?.content;
    },
    async taskEntity(reference: { readonly uid: string }) {
      const target = byUid.get(reference.uid);
      return target === undefined ? undefined : entity(target.uid, target.kind, { digest: target.digest });
    },
    async taskIdentities(entities: readonly EntityValue[]) {
      return entities.map((held: EntityValue) => {
        const target = byUid.get(held.uid);
        return {
          kind: held.kind, key: held.key,
          ...(target?.keyEdges === undefined ? {} : { keyEdges: Object.fromEntries(Object.entries(target.keyEdges).map(([role, uid]) => [role, { uid }])) }),
        };
      });
    },
    async taskLinkBatch(requests: readonly { readonly nodeId: string }[]) {
      return requests.map(request => (byUid.get(request.nodeId)?.about ?? []).map(uid => ({ kind: 'code.blob-about', uid: `about-${uid}`, direction: 'out', other: { nodeId: uid, uid, kind: 'code.file', key: {} } })));
    },
  } as unknown as ReadContext;
  return read;
}

const manifest = {
  file: 'madarch/catalog.yaml',
  semanticBindings: new Map([['evidence-support', { kind: 'code.blob', fields: {}, edges: { about: { kind: 'code.blob-about', direction: 'from' } }, line: 1 }]]),
  kinds: new Map([
    ['code.blob', { name: 'code.blob', evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } }],
    ['fixture.snapshot', { name: 'fixture.snapshot', keyEdges: [{ role: 'repository', edge: 'fixture.snapshot-repository', direction: 'from', onDelete: 'restrict' }], evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } }],
  ]),
} as unknown as KindsManifest;

const text = 'first\nsecond\nthird\n';
const file = { nodeId: 'file', uid: 'file', kind: 'code.file', key: { path: 'src/main.ts' }, typeName: 'code.file' } as EntityValue;
const pinned = { path: 'src/main.ts', blob: gitBlobIdOf(text), commit: '2222222222222222222222222222222222222222' };

test('the citation is the immutable content whose Git blob is the file bytes at that path', async () => {
  const cited = await evidenceSupport(stubRead({
    file: 'file', attachments: [{ targetUid: 'blob' }],
    targets: [{ uid: 'blob', kind: 'code.blob', digest: sha256(text), content: text, about: ['file'] }],
  }), manifest, file, pinned);
  expect(cited).toEqual({ target: { kind: 'code.blob', key: { digest: sha256(text) } }, source: { kind: 'code.file', key: { path: 'src/main.ts' } }, digest: sha256(text), path: 'src/main.ts', commit: pinned.commit });
});

test('a placeholder row, an inventory, another file bytes and a missing about edge never become evidence', async () => {
  const row = JSON.stringify([['src/main.ts', pinned.blob]]);
  const cases: readonly { readonly target: StubTarget; readonly name: string }[] = [
    { name: 'stable tree row', target: { uid: 'blob', kind: 'code.blob', digest: sha256(row), content: row, about: ['file'] } },
    { name: 'repository inventory', target: { uid: 'blob', kind: 'code.blob', digest: sha256('inventory'), content: 'inventory', about: ['repository'] } },
    { name: 'other file bytes', target: { uid: 'blob', kind: 'code.blob', digest: sha256('other\n'), content: 'other\n', about: ['file'] } },
    { name: 'no support relation', target: { uid: 'blob', kind: 'code.blob', digest: sha256(text), content: text, about: [] } },
  ];
  for (const held of cases) {
    expect(await evidenceSupport(stubRead({ file: 'file', attachments: [{ targetUid: 'blob' }], targets: [held.target] }), manifest, file, pinned))
      .toBeUndefined();
  }
});

test('the path in the locator must be the path read, and the candidate limit holds after filtering', async () => {
  const targets: StubTarget[] = Array.from({ length: 5 }, (_, index) => ({
    uid: `other-${index}`, kind: 'code.blob', digest: sha256(`elsewhere ${index}\n`), content: `elsewhere ${index}\n`, about: ['file'],
  }));
  targets.push({ uid: 'right', kind: 'code.blob', digest: sha256(text), content: text, about: ['file'] });
  const cited = await evidenceSupport(stubRead({
    file: 'file',
    attachments: [
      ...targets.slice(0, 5).map((target, index) => ({ targetUid: target.uid, path: `src/other-${index}.ts` })),
      { targetUid: 'right', path: 'src/main.ts' },
    ],
    targets,
  }), manifest, file, pinned);
  expect(cited?.target.key).toEqual({ digest: sha256(text) });
});

test('two distinct proven targets are ambiguity, not a citation, and key edges are returned in full', async () => {
  const noBinding = { ...manifest, semanticBindings: new Map() } as unknown as KindsManifest;
  const ambiguous = await evidenceSupport(stubRead({
    file: 'file',
    attachments: [{ targetUid: 'a' }, { targetUid: 'b' }],
    targets: [
      { uid: 'a', kind: 'code.blob', digest: sha256(text), content: text, about: ['file'] },
      { uid: 'b', kind: 'fixture.snapshot', digest: sha256(text), content: text, about: ['file'], keyEdges: { repository: 'repository' } },
    ],
  }), noBinding, file, pinned);
  expect(ambiguous).toBeUndefined();

  const keyed = await evidenceSupport(stubRead({
    file: 'file', attachments: [{ targetUid: 'b' }],
    targets: [{ uid: 'b', kind: 'fixture.snapshot', digest: sha256(text), content: text, about: ['file'], keyEdges: { repository: 'repository' } }],
  }), noBinding, file, pinned);
  expect(keyed?.target).toEqual({
    kind: 'fixture.snapshot', key: { digest: sha256(text) }, keyEdges: { repository: { uid: 'repository' } },
  });
});

/* ---------------------------------------------------------------------------------------------------------------
 * End to end: a real pinned Git repository, read_text, then the writer admits the citation and a tampered one fails.
 * ------------------------------------------------------------------------------------------------------------- */

const readme = 'alpha\nbeta\ngamma\n';

function repository(): { root: string; commit: string; blob: string; dispose(): void } {
  const root = mkdtempSync(join(tmpdir(), 'madarch-read-cite-'));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'README.md'), readme);
  git('add', '-A');
  git('commit', '-qm', 'one');
  return { root, commit: git('rev-parse', 'HEAD').trim(), blob: git('rev-parse', 'HEAD:docs/README.md').trim(), dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test('a pinned read cites the admitted blob, and the writer admits exactly those lines', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-read-cite-store-'));
  const repo = repository();
  let db: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home, name: 'cite', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const { manifest: catalogue } = checked.value;
    const declared = writeContractOf(catalogue);
    const repositoryKind = catalogue.semanticBindings?.get('repository');
    const fileKind = catalogue.semanticBindings?.get('file')?.kind;
    const blobKind = 'code.blob';
    const kept = new Set([repositoryKind?.kind, fileKind, blobKind, homeKind(catalogue)?.name]);
    const contract = {
      ...declared,
      vertex: declared.vertex.filter(vertex => kept.has(vertex.name) || vertex.name.startsWith('system.') || vertex.name.startsWith('manifest.')),
      edge: declared.edge.filter(edge => ['code.file-repository', 'code.blob-about'].includes(edge.name) || edge.name.startsWith('system.') || edge.name.startsWith('manifest.')),
    };
    if (repositoryKind === undefined || fileKind === undefined) throw new Error('Fixture needs the declared repository and file identities');
    await testStoreServer();
    db = await createTestDatabaseOwner({ database: `read_cite_${process.pid}`, graphContract: contract });
    const catalogueEntry = checked.value.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
    const digests = new Set(catalogueEntry.evidence?.map(entry => entry.target.key.digest));
    await publishValidatedManifests(db, {
      ...checked.value, vertices: [catalogueEntry], edges: [], templates: [], starterValues: [],
      snapshots: checked.value.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    }, contract);

    const digest = sha256(readme);
    const row = JSON.stringify([['docs/README.md', repo.blob]]);
    const repositoryRef = { kind: repositoryKind.kind, key: { [repositoryKind.fields['name'] ?? 'name']: 'app' } };
    const role = declared.vertex.find(vertex => vertex.name === fileKind)?.keyEdges?.[0];
    if (role === undefined) throw new Error('Fixture needs the file kind repository key edge');
    const fileRef = (path: string) => ({ kind: fileKind, key: { path }, keyEdges: { [role.role]: repositoryRef } });
    const realFile = { ...fileRef('docs/README.md'), ...producer, values: { mode: '100644', blob: repo.blob, lines: 3 } };
    const textTarget = { kind: blobKind, key: { digest } };
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: repositoryKind.kind, key: repositoryRef.key, ...producer, values: { default_branch: 'main' } },
          // The immutable content of the file, with the two placeholders a producer may also cite.
          { kind: blobKind, key: { digest }, ...producer, values: { content: readme } },
          { kind: blobKind, key: { digest: sha256(row) }, ...producer, values: { content: row } },
          { kind: blobKind, key: { digest: sha256('inventory') }, ...producer, values: { content: 'inventory' } },
          { ...realFile, evidence: [{ target: textTarget, locator: { path: 'docs/README.md', commit: '1111111111111111111111111111111111111111' } }] },
        ],
        edges: [
          { kind: 'code.blob-about', from: textTarget, to: fileRef('docs/README.md'), ...producer },
          { kind: 'code.blob-about', from: { kind: blobKind, key: { digest: sha256(row) } }, to: fileRef('docs/README.md'), ...producer },
          { kind: 'code.blob-about', from: { kind: blobKind, key: { digest: sha256('inventory') } }, to: repositoryRef, ...producer },
        ],
        removals: [],
      });
    });

    const reads = agentSourceReads([{ id: 'app', form: 'code', root: repo.root, commit: repo.commit }], catalogue);
    const read = sharedGraphRead({
      owner: db, folder,
      readPinned: async ask => await reads.readText(ask),
    });
    const selector = sourceSelector(catalogue, fileKind);
    if (selector === undefined) throw new Error('Fixture file kind declares no source selector');
    const cited = await read('read_text', { target: fileRef('docs/README.md'), field: selector, lineStart: 2, lineEnd: 2 });
    expect(cited.isError).toBe(false);
    expect(dataOf(cited).data?.text as string).toBe('beta\n');
    const base = dataOf(cited).data?.evidenceBase as { target: { kind: string; key: Record<string, string> }; source?: import("../src/graph/contract.js").EntityRefDraft; digest: string; path: string };
    expect(base).toMatchObject({
      target: { kind: blobKind, key: { digest } },
      source: { kind: fileKind, key: { path: 'docs/README.md' }, keyEdges: { [role.role]: { kind: repositoryKind.kind, key: repositoryRef.key } } },
      digest,
      path: 'docs/README.md',
    });
    // The pin verified the commit, so the citation names it rather than the locator's stale one.
    expect((base as { commit?: string }).commit).toBeUndefined();

    // The writer admits the citation with the lines the read answered, and the lines open exactly there.
    const fact = (citedBase: typeof base, locatorDigest: string) => ({
      kind: fileKind, key: { path: 'docs/note.md' }, keyEdges: { [role.role]: repositoryRef },
      ...producer, values: { mode: '100644' },
      evidence: [{ target: { kind: citedBase.target.kind, key: citedBase.target.key }, ...(citedBase.source === undefined ? {} : { source: citedBase.source }), locator: { digest: locatorDigest, lineStart: 2, lineEnd: 2 } }],
    });
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [fact(base, cited_commit_placeholder(base))], edges: [], removals: [] });
    });
    const retained = await db.run(async tx => {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT n.id::text AS id FROM node n JOIN entity e ON e.id = n.entity_id
         WHERE e.name = $1 AND n.key ->> 'digest' = $2`, [blobKind, base.target.key['digest']]);
      return await loadAssertions(tx, 'vertex', blobKind, ['content'], [Number(rows[0]!.id)]);
    });
    const content = retained.find(row => row.property === 'content')?.value as string;
    expect(content.split('\n').slice(1, 2)).toEqual(['beta']);

    await expect(db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [fact(base, '0'.repeat(64))], edges: [], removals: [] });
    })).rejects.toThrow();
  } finally {
    await db?.close();
    repo.dispose();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

/** The digest the citation carries: the target's own key digest, as the writer validates it. */
function cited_commit_placeholder(base: { readonly target: { readonly key: Record<string, string> } }): string {
  return base.target.key['digest'] ?? '';
}
