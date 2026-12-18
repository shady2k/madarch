/**
 * A read's continuation follows the product, not the engine's bookkeeping (ALX-3836).
 *
 * A page carries the revision it was read against and is refused as `CURSOR_STALE` when that revision has moved, because
 * the rows after it would come from a projection the cursor was not taken against. What the engine writes about its own
 * work — a run's progress, an attempt's journal, an agent-usage counter's `updated_at` — is no part of that projection:
 * a live fill's own reading lost four of 219 calls exactly there, between two pages of a listing nothing had changed.
 *
 * The cases page a real store's search: one writes the engine's bookkeeping between pages and must continue, one states a
 * product fact between pages and must be refused. The text rows are a fixture's, because the question is which
 * assertions move the revision, not how the pinned index is built.
 */
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDraft } from '../src/product/draft.js';
import { homeKind } from '../src/product/manifest/kinds.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishAgentUsage } from '../src/graph/agent-usage.js';
import { publishGraphDrafts, type GraphDrafts } from '../src/graph/write.js';
import { sharedGraphRead } from '../src/graph/shared-reads.js';
import type { PinnedTextReadMatch } from '../src/knowledge/pinned-text-read.js';
import type { UnitToolAnswer } from '../src/fill/commands/types.js';
import type { GraphContract } from '../src/graph/contract.js';
import { createTestDatabaseOwner, testStoreServer } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const producer = { producer: 'fixture', producerVersion: '1' };

/** Five file paths the fixture's index holds, in the order the search states them. */
const paths = [1, 2, 3, 4, 5].map(index => `docs/readme-${index}.md`);
const matches: readonly PinnedTextReadMatch[] = paths.map((path, index) => ({
  uid: `00000000-0000-4000-8000-00000000000${index + 1}`, path, lineStart: 1, lineEnd: 1, preview: 'readme',
}));

/** The page a search answers, as the cases read it. */
interface Answer {
  readonly data?: { readonly hits: readonly { readonly label: string }[]; readonly total: number; readonly coverage: { readonly sourceText: string } };
  readonly error?: { readonly code: string };
  readonly _meta?: { readonly nextCursor?: string };
}

interface Fixture {
  /** The reader's own path: the fill attempt's read over one product's store. */
  readonly read: (tool: string, input: unknown) => Promise<UnitToolAnswer>;
  /** One write of the product's graph, as a producer of the fixture states it. */
  readonly write: (drafts: GraphDrafts) => Promise<void>;
  /** One turn's spend, as the run states it about itself: the `agent-usage` counter of the run's own telemetry. */
  readonly usage: (runUid: string) => Promise<void>;
  readonly fileKind: string;
  readonly blobKind: string;
  readonly dispose: () => Promise<void>;
}

/** One product of the `everything` template on the run's own PostgreSQL server, its catalogue published. */
async function fixture(): Promise<Fixture> {
  const home = mkdtempSync(join(tmpdir(), 'madarch-read-pages-'));
  let database: Awaited<ReturnType<typeof createTestDatabaseOwner>> | undefined;
  try {
    const draft = createDraft({ home, name: 'pages', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const { folder } = draft;
    const checked = validateProductManifests(folder);
    if (!checked.ok || checked.value === undefined) throw new Error(JSON.stringify(checked));
    const { manifest: catalogue } = checked.value;
    const declared = writeContractOf(catalogue);
    const repositoryKind = catalogue.semanticBindings?.get('repository');
    const fileKind = catalogue.semanticBindings?.get('file')?.kind;
    const blobKind = 'code.blob';
    if (repositoryKind === undefined || fileKind === undefined) throw new Error('The fixture needs the declared repository and file identities');
    // The catalogue's own snapshot and the kinds a read of it resolves, and the engine's kinds beside them: a store of the
    // whole template would publish thousands of declarations no case here reads.
    const kept = new Set([repositoryKind.kind, fileKind, blobKind, homeKind(catalogue)?.name]);
    const contract: GraphContract = {
      ...declared,
      vertex: declared.vertex.filter(vertex => kept.has(vertex.name) || vertex.name.startsWith('system.') || vertex.name.startsWith('manifest.')),
      edge: declared.edge.filter(edge => ['code.file-repository', 'code.blob-about'].includes(edge.name) || edge.name.startsWith('system.') || edge.name.startsWith('manifest.')),
    };
    await testStoreServer();
    database = await createTestDatabaseOwner({ graphContract: contract });
    const catalogueEntry = checked.value.vertices.find(vertex => vertex.kind === 'manifest.catalogue')!;
    const digests = new Set(catalogueEntry.evidence?.map(entry => entry.target.key.digest));
    await publishValidatedManifests(database, {
      ...checked.value, vertices: [catalogueEntry], edges: [], templates: [], starterValues: [],
      snapshots: checked.value.snapshots.filter(snapshot => digests.has(snapshot.key.digest)),
    }, contract);
    const store = database;
    const write: Fixture['write'] = async drafts => await store.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, drafts);
    });
    const usage: Fixture['usage'] = async runUid => await store.transaction('write', async tx => {
      const binding = await bindTestWriteCapability(tx, contract);
      await publishAgentUsage(tx, contract, binding, [{
        runUid,
        record: {
          run: 'run-a', unit: 'run-a/one', plugin: 'agent', pluginVersion: '1', kind: fileKind, field: 'path',
          model: 'model-a', inputTokens: 120, outputTokens: 30, cachedWriteTokens: 0, cachedReadTokens: 0,
          totalTokens: 150, cost: null, turns: 1, reported: true, stopped: null, stoppedScope: null,
          updatedAt: '2026-12-12T17:39:20Z',
        },
      }]);
    });
    const read = sharedGraphRead({
      owner: store, folder,
      // The index's own rows: five files, whatever the page asks of them.
      sourceText: async ask => ({ coverage: 'complete' as const, excludedReasons: [], total: matches.length, matches: matches.slice(0, ask.limit) }),
    });
    return {
      read: async (tool, input) => await read(tool, input), write, usage, fileKind, blobKind,
      dispose: async () => {
        try {
          await store.close();
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    try {
      await database?.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    throw error;
  }
}

/** The page's answer, insisting the read failed for no reason: a refusal here is the defect the case states. */
function page(answer: UnitToolAnswer): Answer {
  const held = answer.answer as unknown as Answer;
  if (held.error !== undefined) throw new Error(`The page was refused: ${JSON.stringify(held.error)}`);
  return held;
}

test('a search continues across the bookkeeping the engine writes between two of its pages', async () => {
  const store = await fixture();
  try {
    const first = page(await store.read('search_entities', { query: 'readme', limit: 2 }));
    expect(first.data!.coverage.sourceText).toBe('complete');
    expect(first.data!.hits).toHaveLength(2);
    const cursor = first._meta!.nextCursor;
    expect(cursor).toBeString();
    // The bookkeeping an active fill writes about itself between the two pages: a run, a unit, the relation between
    // them and one record of the attempt's journal, plus the turn's own `agent-usage` counter below — the assertions
    // the live run's five 409s were made of.
    const run = '00000000-0000-4000-8000-0000000000aa';
    const unit = '00000000-0000-4000-8000-0000000000bb';
    await store.write({
      vertices: [
        { kind: 'system.run', uid: run, key: {}, values: { run_name: 'run-a', state: 'running' }, ...producer },
        { kind: 'system.unit', uid: unit, key: {}, values: { unit_name: 'run-a/one', scope: 'one' }, ...producer },
        { kind: 'system.agent-journal-entry', key: {}, values: { position: 1, kind: 'tool', state: 'completed', tool: 'graph.show', label: 'graph.show' }, ...producer },
      ],
      edges: [{ kind: 'system.unit-run', from: { kind: 'system.unit', uid: unit, key: {} }, to: { kind: 'system.run', uid: run, key: {} }, ...producer }],
      removals: [],
    });
    await store.usage(run);
    const second = page(await store.read('search_entities', { query: 'readme', limit: 2, cursor }));
    const third = page(await store.read('search_entities', { query: 'readme', limit: 2, cursor: second._meta!.nextCursor }));
    // Every row of the listing was read exactly once, in the order the whole search states it.
    expect([...first.data!.hits, ...second.data!.hits, ...third.data!.hits].map(hit => hit.label)).toEqual(paths);
    expect(third.data!.total).toBe(matches.length);
  } finally {
    await store.dispose();
  }
});

test('a statement of the product between two pages still refuses the continuation', async () => {
  const store = await fixture();
  try {
    const first = page(await store.read('search_entities', { query: 'readme', limit: 2 }));
    const cursor = first._meta!.nextCursor;
    expect(cursor).toBeString();
    // The product's own content: a page after it would state rows the cursor was not taken against.
    const content = 'readme changed\n';
    const digest = createHash('sha256').update(content, 'utf8').digest('hex');
    await store.write({ vertices: [{ kind: store.blobKind, key: { digest }, values: { content }, ...producer }], removals: [] });
    const refused = await store.read('search_entities', { query: 'readme', limit: 2, cursor });
    expect((refused.answer as unknown as Answer).error?.code).toBe('CURSOR_STALE');
  } finally {
    await store.dispose();
  }
});
