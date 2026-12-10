import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { createDraft } from '../src/product/draft.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { reconcileDisputes } from '../src/graph/disputes.js';
import { pinContext } from '../src/graph/context.js';
import { byCodePoint } from '../src/model/order.js';
import { newUid } from '../src/graph/uid.js';
import { sharedGraphRead } from '../src/mcp/shared-reads.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const kindName = (index: number) => `sample.kind-${String(index).padStart(3, '0')}`;
const producer = { producer: 'fixture', producerVersion: '1' };

test('sparse catalogue reads are scoped, counted by visible canonical entity and paged in code-point order', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-sparse-mcp-'));
  let db: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home, name: 'sparse', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    const kinds = Object.fromEntries(Array.from({ length: 504 }, (_, index) => [kindName(index), {
      source: 'graph', origin: 'person', title: 'name', key: ['name'],
      fields: [
        { name: 'name', type: 'text', producers: ['person'] },
        { name: 'summary', type: 'text', nullable: true, producers: ['person'] },
      ],
    }]));
    writeFolderManifest(folder, stringify({ kinds }));
    rmSync(join(folder, 'templates'), { recursive: true, force: true });
    const checked = validateProductManifests(folder);
    if (!checked.ok) {
      const first = checked.findings[0]!;
      throw new Error(`${first.file}:${first.line}: ${first.message}`);
    }
    if (checked.value === undefined) throw new Error('Sparse fixture has no catalogue');
    const { manifest } = checked.value;
    expect(manifest.kinds.size).toBeGreaterThanOrEqual(504);
    const declared = writeContractOf(manifest);
    const kind = kindName(0);
    // Only one of the synthetic kinds has stored subjects. Leave the other
    // types in the published catalogue to exercise sparse discovery and reads.
    const contract = { ...declared, vertex: declared.vertex.filter(vertex =>
      !vertex.name.startsWith('sample.kind-') || vertex.name === kind) };
    db = await createTestDatabaseOwner({ graphContract: contract });
    // The readers consume a published catalogue and selected graph facts.
    // Templates and the standalone catalogue pages play no part in this fixture.
    const catalogue = checked.value.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
    const digests = new Set(catalogue.evidence?.map(entry => entry.target.key.digest));
    const publication = {
      ...checked.value, vertices: [catalogue], edges: [], templates: [], starterValues: [],
      snapshots: checked.value.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    };
    await publishValidatedManifests(db, publication, contract);

    const ref = (name: string) => ({ kind, key: { name } });
    const survivor = ref('kept');
    const loser = ref('merged-away');
    const retired = ref('retired');
    const hidden = ref('hidden');
    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [survivor, loser, retired].map(target => ({ ...target, ...producer, lang: 'en', values: { summary: 'Literal %Needle' } })),
        edges: [], removals: [],
      });
      const branch = Number(await pinContext(tx, '1', 'private-fixture'));
      await bindTestWriteCapability(tx, contract, newUid(), branch);
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...hidden, ...producer, lang: 'en', values: { summary: 'Literal %Needle' } }], edges: [], removals: [],
      }, branch);
    });
    const read = sharedGraphRead({ owner: db, folder });
    const ask = async (name: string, input: unknown) => {
      const started = performance.now();
      const result = await read(name, input);
      console.info('504-kind read', { name, ms: Math.round(performance.now() - started) });
      // Decode exactly the JSON value an MCP client sees.
      const encoded = JSON.stringify(result.answer);
      expect(Buffer.byteLength(encoded)).toBeLessThanOrEqual(8_192);
      return { ...JSON.parse(encoded), isError: result.isError };
    };
    const summary = await ask('graph_overview', {});
    expect(summary.data.kinds).toContainEqual(expect.objectContaining({ kind, count: 3 }));
    expect(summary.data.kinds.every((item: { count: number }) => item.count > 0)).toBe(true);
    const clipped = await ask('read_text', { target: survivor, field: 'summary', lineEnd: 120 });
    expect(clipped.data).toMatchObject({ range: { lineStart: 1, lineEnd: 1 }, text: 'Literal %Needle' });
    expect(clipped._meta.nextCursor).toBeUndefined();
    const pastEnd = await ask('read_text', { target: survivor, field: 'summary', lineStart: 2 });
    expect(pastEnd.error).toMatchObject({ code: 'RANGE_INVALID', path: '/lineStart' });
    const start = await ask('graph_overview', { includeEmpty: true, limit: 2 });
    const names = graphContractOf(manifest).vertex.map(vertex => vertex.name).sort(byCodePoint);
    expect(start.data.kinds.map(({ kind }: { kind: string }) => kind)).toEqual(names.slice(0, 2));
    expect(start.data.kinds).toContainEqual(expect.objectContaining({ kind, count: 3 }));
    const following = await ask('graph_overview', { includeEmpty: true, limit: 2, cursor: start._meta.nextCursor });
    expect(following.data.kinds.map(({ kind }: { kind: string }) => kind)).toEqual(names.slice(2, 4));
    const search = await ask('search_entities', { query: '%needle', limit: 1 });
    expect(search.data.total).toBe(3);
    expect(search.data.hits[0].match).toMatchObject({ field: 'summary', preview: 'Literal %Needle', assertionUid: expect.any(String) });

    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      const merge = { kind: 'system.merge', uid: newUid(), key: {} };
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...merge, ...producer, values: { state: 'ACTIVE', reason: 'Same fixture entity' } }],
        edges: [
          ...[survivor, loser].map(to => ({ kind: 'system.merge-member', from: merge, to, ...producer })),
          { kind: 'system.merge-survivor', from: merge, to: survivor, ...producer },
        ],
        removals: [{ ...retired, producer: producer.producer }],
      });
    });
    const state = await ask('graph_overview', { kinds: [kind, kindName(1)] });
    expect(state.data.kinds.map(({ count }: { count: number }) => count)).toEqual([1, 0]);
    const targets = await ask('get_entities', { targets: [survivor, loser, retired, hidden], include: [] });
    expect(targets.data.entities).toMatchObject([{ index: 0 }]);
    expect(targets.data.missing).toMatchObject([1, 2, 3].map(index => ({ index, error: { code: 'TARGET_UNAVAILABLE' } })));

    await db.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract, newUid());
      await publishGraphDrafts(tx, contract, {
        vertices: [{ ...survivor, ...producer, lang: 'en', values: { summary: 'Different opinion' } }], removals: [],
      });
      await reconcileDisputes(tx, contract);
    });
    const disputed = await ask('get_entities', { targets: [survivor], include: ['fields', 'opinions'] });
    expect(disputed.data.entities[0].fields).toContainEqual({ field: 'summary', state: 'disputed' });
    const opinions = disputed.data.entities[0].opinions.filter(({ field }: { field: string }) => field === 'summary');
    expect(opinions).toHaveLength(3);
    expect(new Set(opinions.map(({ value }: { value: string }) => value))).toEqual(new Set(['Literal %Needle', 'Different opinion']));
    expect((await ask('read_text', { target: survivor, field: 'summary' })).error.code).toBe('TEXT_CONFLICT');

    const other = createDraft({ home, name: 'separate', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (other.outcome !== 'created') throw new Error(JSON.stringify(other));
    const otherDb = await createTestDatabaseOwner({ graphContract: contract });
    try {
      await publishValidatedManifests(otherDb, { ...publication, folder: other.folder }, contract);
      const otherRead = sharedGraphRead({ owner: otherDb, folder: other.folder });
      expect(await otherRead('get_entities', { targets: [targets.data.entities[0].ref] })).toMatchObject({
        isError: true, answer: { error: { code: 'TARGET_UNAVAILABLE' } },
      });
      expect(await otherRead('graph_overview', { includeEmpty: true, limit: 2, cursor: start._meta.nextCursor })).toMatchObject({
        isError: true, answer: { error: { code: 'CURSOR_INVALID' } },
      });
    } finally {
      await otherDb.close();
    }
  } finally {
    await db?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
