/**
 * A writer's compatible retractions travel together (ALX-3169).
 *
 * A final reconcile hands the writer a batch of groups whose retirements it already classified, and one group can
 * withdraw several fields of one subject or a set of edges at once. The audit found the paths that took the batch
 * apart again: the selected-field withdrawal re-entered the assertion writer once per property, and every edge
 * removal resolved its two ends with a read of its own. The cases below hold the writer to the batch it was given:
 * the statements it sends do not follow the number of properties or the number of edges, while the answers and the
 * refusals stay exactly the ones the one-at-a-time path gave.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { generatedTableName, type GraphContract, type VertexDraft } from '../src/graph/contract.js';
import type { OuterTransaction } from '../src/history-types.js';
import { bindWriteCapability, publishGraphDrafts, requireWriteCapability } from '../src/graph/write.js';
import { countStatements } from './sql-statements.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

const graph: GraphContract = {
  vertex: [{
    name: 'fixture.term', table: generatedTableName('fixture.term', 'vertex'), key: ['name'],
    fields: [
      { name: 'name', type: 'text' },
      { name: 'definition', type: 'text', nullable: true },
      { name: 'aliases', type: 'text', nullable: true },
      { name: 'example', type: 'text', nullable: true },
      { name: 'note', type: 'text', nullable: true },
    ],
    capability: 'fixture',
  }],
  edge: [{
    name: 'fixture.links', from: ['fixture.term'], to: ['fixture.term'], repeats: false,
    cardinality: { from: 'many', to: 'many' },
    labels: { en: { out: 'links to', in: 'linked from' }, ru: { out: 'ссылается', in: 'ссылка из' } },
    fields: [], capability: 'fixture',
  }],
  dictionary: [],
};
const FIELDS = ['definition', 'aliases', 'example', 'note'] as const;
const ref = (name: string) => ({ kind: 'fixture.term', key: { name } });
const term = (name: string): VertexDraft => ({
  ...ref(name), values: { definition: 'one', aliases: 'all', example: 'this', note: 'kept' },
  producer: 'untrusted-string', producerVersion: '1',
});
const link = (from: string, to: string) => ({ kind: 'fixture.links', from: ref(from), to: ref(to), producer: 'untrusted-string', producerVersion: '1' });

let owner: DatabaseOwner;
beforeAll(async () => {
  owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, graph);
    await publishGraphDrafts(tx, graph, {
      vertices: ['t1', 't2', 't3', 't4', 't5'].map(term),
      edges: [link('t1', 't2'), link('t2', 't3'), link('t1', 't3')],
      removals: [],
    });
  });
}, 60_000);
afterAll(async () => { await owner?.close(); });

/** The statements and their spans the work below sent, counted after the fixture's own binding is out of the way. */
async function measure(work: (tx: OuterTransaction) => Promise<void>): Promise<{ statements: number; spans: Map<string, number> }> {
  const tally = countStatements(owner);
  let sent = 0;
  let spans = new Map<string, number>();
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, graph);
    tally.reset();
    await work(tx);
    sent = tally.statements;
    spans = new Map(tally.bySpan());
  });
  return { statements: sent, spans };
}

/** The fields the selected-field withdrawals reached, by subject name. */
async function retracted(): Promise<string[]> {
  return await owner.transaction('snapshot', async tx =>
    (await loadAssertions(tx, 'vertex', 'fixture.term', [...FIELDS]))
      .filter(row => row.operation === 'retract')
      .flatMap(row => row.subject.type === 'vertex' ? [row.property] : []));
}

test('a selected-field withdrawal of four properties admits them in one batch, as it admits one', async () => {
  const one = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], removals: [{ ...ref('t1'), producer: 'fixture', selectedFields: ['definition'] }] });
  })).statements;
  const four = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], removals: [{ ...ref('t2'), producer: 'fixture', selectedFields: [...FIELDS] }] });
  })).statements;
  // The four-withdrawal is one admission of four retractions, so it sends the statements the single field sends. A
  // path that opens the writer per property answers four times the one-field number, which is what this case refuses.
  expect(four).toBe(one);
  expect((await retracted()).length).toBe(5);
});

test('two subjects whose fields one group withdraws share one admission, and each keeps its own fields', async () => {
  const one = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], removals: [{ ...ref('t3'), producer: 'fixture', selectedFields: ['definition', 'note'] }] });
  })).statements;
  const two = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], removals: [
      { ...ref('t4'), producer: 'fixture', selectedFields: ['definition', 'note'] },
      { ...ref('t5'), producer: 'fixture', selectedFields: ['definition', 'note'] },
    ] });
  })).statements;
  // Two admissions of a two-field withdrawal cost what one admission of the same withdrawal costs.
  expect(two).toBe(one);
});

test('an out-of-scope selected field is refused in the batch exactly as it is alone', async () => {
  const otherSource = '019a0000-0000-7000-8000-000000000004';
  const refused = async (drafts: readonly { name: string; fields: readonly string[] }[], scoped = true): Promise<string> => {
    let message = '';
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, graph);
      // A source whose scope is somebody else's may retract only what hangs under that scope.
      if (scoped) bindWriteCapability(tx, { ...requireWriteCapability(tx), scope: otherSource });
      try {
        await publishGraphDrafts(tx, graph, { vertices: [], removals: drafts.map(draft => ({ ...ref(draft.name), producer: 'fixture', selectedFields: [...draft.fields] })) });
      } catch (error) { message = (error as Error).message; }
    });
    return message;
  };
  const one = await refused([{ name: 't1', fields: ['definition'] }]);
  const many = await refused([{ name: 't1', fields: ['definition', 'note'] }]);
  expect(one).toContain('SOURCE_FORBIDDEN');
  expect(many).toBe(one);
  // A batch that names a missing subject is refused by the endpoint read, in the same words as the single draft.
  const withoutUid = (message: string) => message.replace(/ [0-9a-f-]{36}$/, '');
  const missing = await refused([{ name: 'absent', fields: ['definition'] }], false);
  const missingBesideAnother = await refused([{ name: 'absent', fields: ['definition'] }, { name: 't1', fields: ['note'] }], false);
  expect(missing).toContain('MISSING_ENDPOINT fixture.term');
  expect(withoutUid(missingBesideAnother)).toBe(withoutUid(missing));
});

test('a group\'s edge removals resolve their ends in one read, whatever the number of edges', async () => {
  const removal = (from: string, to: string) => ({ kind: 'fixture.links', from: ref(from), to: ref(to), producer: 'fixture' });
  const one = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], edgeRemovals: [removal('t1', 't2')], removals: [] });
  })).spans;
  const three = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { vertices: [], edgeRemovals: [removal('t1', 't2'), removal('t2', 't3'), removal('t1', 't3')], removals: [] });
  })).spans;
  // The two ends of every removal are resolved by the one locked read: an endpoint read per edge is exactly the
  // per-item resolution this case refuses.
  expect(one.get('graph.write.endpointBatch') ?? 0).toBe(1);
  expect(three.get('graph.write.endpoint') ?? 0).toBe(0);
  expect(three.get('graph.write.endpointBatch') ?? 0).toBe(1);
  const inactive = await owner.transaction('snapshot', async tx =>
    (await tx.query<{ uid: string }>(`SELECT e.uid::text AS uid FROM edge e JOIN entity k ON k.id=e.entity_id WHERE k.name='fixture.links' AND NOT graph_edge_active(e.id,k.name,1)`)).rows);
  expect(inactive).toHaveLength(3);
});

test('a denied field is reported before a later selected-field endpoint is missing', async () => {
  await expect(owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, graph);
    const binding = requireWriteCapability(tx);
    bindWriteCapability(tx, { ...binding, permissions: [
      { kind: 'fixture.term', properties: ['note'], assert: true, retractOwn: true },
    ] });
    await publishGraphDrafts(tx, graph, { vertices: [], removals: [
      { ...ref('t1'), producer: 'fixture', selectedFields: ['definition'] },
      { ...ref('absent'), producer: 'fixture', selectedFields: ['note'] },
    ] });
  })).rejects.toThrow('FORBIDDEN_SOURCE: fixture.term.definition');
});

test('the complete structural UID lookup stays constant for one or three edges', async () => {
  const resolved = await owner.run(tx => tx.query<{ uid: string; name: string }>(
    "SELECT n.uid::text, n.key->>'name' AS name FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='fixture.term'",
  ));
  const uids = new Map(resolved.rows.map(row => [row.name, row.uid]));
  const refByUid = (name: string) => ({ kind: 'fixture.term', key: {}, uid: uids.get(name)! });
  const drafts = {
    vertices: [], removals: [],
    edgeRemovals: [['t1', 't2'], ['t2', 't3'], ['t1', 't3']].map(([from, to]) => ({
      kind: 'fixture.links', from: refByUid(from!), to: refByUid(to!), producer: 'fixture',
    })),
  };
  // Withdraw the streams before measuring so the complete call includes only resolution and stream probes.
  await measure(async tx => { await publishGraphDrafts(tx, graph, drafts); });
  const one = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, { ...drafts, edgeRemovals: drafts.edgeRemovals.slice(0, 1) });
  })).statements;
  const three = (await measure(async tx => {
    await publishGraphDrafts(tx, graph, drafts);
  })).statements;
  // Stored keys and parents, locked endpoints, and edge identities each cost one statement.
  // The remaining statement per edge probes its stream.
  expect([one, three]).toEqual([4, 6]);
});
