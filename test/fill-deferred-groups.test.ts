/**
 * One final `facts.apply` batch, two atomic groups, two answers (decision 0027, PR B of ALX-2101): the safe group is
 * written and answered `applied`, the sibling whose parent still holds a `restrict` child is answered `deferred` with
 * the typed blockers and nothing of it is written. The turn's completion confirms exactly the groups it deferred, and
 * the same dependency written as an immediate operation — no `reconciliation: 'final'` — still refuses the whole
 * batch, so no product fill defers without the barrier that finishes it.
 *
 * The cases run the real plugin turn over a real operation host: the batch, its receipt, the completion and the
 * confirmed set are the writer's own rows, never a fixture's recollection of them.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { bindWriteCapability, publishGraphDrafts, type WriteCapability } from '../src/graph/write.js';
import { createOperationHost, initializeOperationScope } from '../src/graph/operation-host.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { readKindAssertions } from '../src/graph/records.js';
import { newUid } from '../src/graph/uid.js';
import { assertUniqueGroupKeys, runPluginTurn, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { closureOf } from '../src/plugin/closure.js';
import type { PluginFactsGroup } from '../src/plugin/protocol.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { ProducerOutcomeDraft } from '../src/fill/producer-outcomes.js';

const PLUGIN = 'deferred-probe';
const UNIT = `${PLUGIN}:item`;
const declaration = { name: PLUGIN, version: '1.0.0', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
const labels = { en: { out: 'holds', in: 'held by' }, ru: { out: 'держит', in: 'принадлежит' } };
/**
 * `item` is the unit's own kind, `hub` its key-edge parent, and `leaf` a kind whose own key edge declares
 * `on-parent-delete: restrict`: the retired parent a reconciliation can only defer is an `item` a `leaf` holds.
 * `stamp` is immutable evidence — its content is the fact, never something its producer holds up to date.
 */
const contract: GraphContract = {
  vertex: [
    { name: 'hub', table: generatedTableName('hub', 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' }], capability: PLUGIN },
    { name: 'item', table: generatedTableName('item', 'vertex'), key: ['name'], keyEdges: [{ role: 'hub', edge: 'item-hub', direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'name', type: 'text' }, { name: 'text', type: 'text' }], capability: PLUGIN },
    { name: 'leaf', table: generatedTableName('leaf', 'vertex'), key: ['name'], keyEdges: [{ role: 'item', edge: 'leaf-item', direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'name', type: 'text' }], capability: PLUGIN },
    { name: 'stamp', table: generatedTableName('stamp', 'vertex'), key: ['hash'], fields: [{ name: 'hash', type: 'text' }], evidence: { immutable: true }, capability: PLUGIN },
  ],
  edge: [
    { name: 'item-hub', table: generatedTableName('item-hub', 'edge'), from: ['item'], to: ['hub'], repeats: false, cardinality: { from: 'many', to: 'one' }, labels, fields: [], capability: PLUGIN },
    { name: 'leaf-item', table: generatedTableName('leaf-item', 'edge'), from: ['leaf'], to: ['item'], repeats: false, cardinality: { from: 'many', to: 'one' }, labels, fields: [], capability: PLUGIN },
    { name: 'item-stamp', table: generatedTableName('item-stamp', 'edge'), from: ['item'], to: ['stamp'], repeats: true, cardinality: { from: 'many', to: 'many' }, labels, fields: [], capability: PLUGIN },
  ],
  dictionary: [],
};
/** The store's contract: the product's kinds with the manifest kinds a completion writes its applicability under. */
const storeContract = withManifestContract(contract);

const field = (name: string, required: boolean, meaning = `the ${name}`) => ({ name, type: 'text' as const, meaning, example: name, required });
const outputs = {
  vertices: [
    { kind: 'hub', key: ['name'], fields: [field('name', true)] },
    { kind: 'item', key: ['name'], keyEdges: [{ role: 'hub', edge: 'item-hub', direction: 'from' as const, onDelete: 'restrict' as const }], fields: [field('name', true), field('text', false)] },
    { kind: 'leaf', key: ['name'], keyEdges: [{ role: 'item', edge: 'leaf-item', direction: 'from' as const, onDelete: 'restrict' as const }], fields: [field('name', true)] },
    { kind: 'stamp', key: ['hash'], fields: [field('hash', true)], evidence: { immutable: true as const } },
  ],
  edges: [
    { kind: 'item-hub', from: 'item', to: 'hub', cardinality: { from: 'many' as const, to: 'one' as const }, labels, fields: [] },
    { kind: 'leaf-item', from: 'leaf', to: 'item', cardinality: { from: 'many' as const, to: 'one' as const }, labels, fields: [] },
    { kind: 'item-stamp', from: 'item', to: 'stamp', cardinality: { from: 'many' as const, to: 'many' as const }, labels, fields: [] },
  ],
};
const hubRef = (name: string) => ({ kind: 'hub', key: { name } });
const itemRef = (name: string, hub: string) => ({ kind: 'item', key: { name }, keyEdges: { hub: hubRef(hub) } });
const leafRef = (name: string, item: string) => ({ kind: 'leaf', key: { name }, keyEdges: { item: itemRef(item, 'main') } });
const stampRef = (hash: string) => ({ kind: 'stamp', key: { hash } });
const producer = { producer: PLUGIN, producerVersion: '1.0.0' };

interface World {
  readonly owner: DatabaseOwner;
  readonly runUid: string;
  readonly unitUid: string;
  readonly capability: WriteCapability;
  readonly host: ReturnType<typeof createOperationHost>;
  readonly wiring: PluginTurnWiring;
  readonly folder: string;
  readonly close: () => Promise<void>;
}

/**
 * One plugin turn's world: a claimed queue attempt, a running run and unit in the store, the operation host that
 * writes under this attempt, and the plugin the turn runs — its answer is the case's picture of what it extracted.
 */
async function world(produced: unknown, options: { readonly final?: boolean; readonly end?: unknown; readonly times?: number; readonly beforeFinal?: (groups: PluginFactsGroup[]) => Promise<void>; readonly onFinalRefusal?: (error: unknown) => Promise<void> } = {}): Promise<World> {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-deferred-'));
  const owner = await createTestDatabaseOwner({ graphContract: storeContract });
  const queue = await createPgBossQueue({ owner, supervise: false });
  await prepareQueueSchema(owner, { declarations: [declaration] });
  await queue.declare(declaration);
  await queue.enqueue({ queue: declaration.name, data: { unitId: UNIT, generation: 1 } });
  const [job] = await queue.claim({ queue: declaration.name });
  const installed = await owner.transaction('write', async tx => await startupBinding(tx, storeContract, PLUGIN, [...contract.vertex, ...contract.edge].map(kind => ({ kind: kind.name, properties: ['*'], assert: true, retractOwn: true }))));
  const runUid = newUid(), unitUid = newUid();
  await owner.transaction('write', async tx => await initializeOperationScope(tx, installed.contract, installed.binding, runUid, unitUid));
  const host = createOperationHost({ owner, queue, job: job!, contract: installed.contract, capability: installed.binding, runUid, unitUid });
  // The catalogue's manifest kinds: the applicability a produced kind states cites the declaration it was filled
  // under, so the kinds this product declares stand as `manifest.kind` rows before any turn runs.
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, storeContract);
    await publishGraphDrafts(tx, storeContract, { vertices: contract.vertex.map(kind => ({ kind: 'manifest.kind', key: { name: kind.name }, values: { declaration: '{}' }, producer: 'fixture-host', producerVersion: '1' })), removals: [] });
  });
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name: PLUGIN, version: '1.0.0', entry: 'main.ts', runtime: { name: 'bun', version: Bun.version }, produces: [{ kind: 'item', fields: '*' }] }));
  writeFileSync(join(folder, 'contract.json'), JSON.stringify({ id: PLUGIN, version: '1.0.0', outputs, rights: { network: 'none', graph: true, graphReads: ['ownFacts'] } }));
  writeFileSync(join(folder, 'main.ts'), `import { definePlugin } from 'madarch-plugin-sdk';
await definePlugin({ name: '${PLUGIN}', version: '1.0.0', graph: true, graphReads: ['ownFacts'], ${options.final === false ? '' : 'finalReconciliation: true, '}contract: ${JSON.stringify(outputs)},
  async extract() { return ${JSON.stringify(produced)}; } });`);
  const closure = closureOf(folder);
  const plugin = { id: PLUGIN, version: '1.0.0', path: '.', inputs: [], outputs: ['item'], closure: [], declaration: JSON.parse(JSON.stringify({ name: PLUGIN, version: '1.0.0', produces: [{ kind: 'item', fields: '*' }] })), contract: outputs, line: 1 };
  const kind = (name: string, line: number, extra: Record<string, unknown> = {}) => ({ name, source: 'graph', fields: contract.vertex.find(one => one.name === name)!.fields.map(one => ({ name: one.name, type: one.type })), relations: [], title: 'name', line, ...extra });
  const wiring = {
    sourceUid: installed.binding.sourceUid,
    // The soak of a real attempt: `times` calls the SAME request twice, as a retry after a lost response does, and the
    // second must answer the standing receipt.
    executeOperation: (() => { let moved = false; return async (_unit: string, key: string, request: unknown, apply: (tx: import('../src/history-types.js').OuterTransaction) => Promise<unknown>, preconditions?: unknown) => {
      const request_ = { key, request, ...(preconditions === undefined ? {} : { preconditions }) } as never;
      // The graph may move between the reconciliation's read and its final batch: the hook runs there, once.
      if (options.beforeFinal !== undefined && (request as { reconciliation?: string }).reconciliation === 'final' && !moved) { moved = true; await options.beforeFinal((request as { groups: PluginFactsGroup[] }).groups); }
      const first = await host.execute(request_, apply as never).catch(async error => {
        if ((request as { reconciliation?: string }).reconciliation === 'final') await options.onFinalRefusal?.(error);
        throw error;
      });
      if ((options.times ?? 1) > 1) return await host.execute(request_, apply as never);
      return first;
    }; })(),
    productFolder: folder,
    owner,
    snapshots: { pins: async () => [] },
    contract: storeContract,
    // The host's own signal: a run whose plan holds the finalizing barrier. A case that asks what an immediate pass
    // does turns it off, and the SDK then never asks for `reconciliation: 'final'` (ALX-2108).
    finalReconciliation: options.final !== false,
    releaseHashes: [closure.hash],
    unconfined: true,
    manifest: { file: join(folder, 'kinds.yaml'), kinds: new Map([
      ['hub', kind('hub', 1)],
      ['item', kind('item', 2, { keyEdges: [{ role: 'hub', edge: 'item-hub', direction: 'from', onDelete: 'restrict' }] })],
      ['leaf', kind('leaf', 3, { keyEdges: [{ role: 'item', edge: 'leaf-item', direction: 'from', onDelete: 'restrict' }] })],
      ['stamp', kind('stamp', 4)],
    ]), plugins: new Map([[PLUGIN, plugin]]) },
    locks: new Map([[PLUGIN, { id: PLUGIN, version: '1.0.0', closure: closure.hash }]]),
  } as unknown as PluginTurnWiring;
  return {
    owner, runUid, unitUid, capability: installed.binding, host, wiring, folder,
    close: async () => { await queue.stop(); await owner.close(); rmSync(folder, { recursive: true, force: true }); },
  };
}

/** The facts the turn's own producer stated before it ran, as its reconciliation reads them back. */
async function seed(opened: World, drafts: { readonly vertices?: readonly Record<string, unknown>[]; readonly edges?: readonly Record<string, unknown>[] }): Promise<void> {
  const binding = await opened.owner.transaction('write', async tx => await startupBinding(tx, storeContract, PLUGIN, [...contract.vertex, ...contract.edge].map(kind => ({ kind: kind.name, properties: ['*'], assert: true, retractOwn: true }))));
  await opened.owner.transaction('write', async tx => {
    bindWriteCapability(tx, binding.binding);
    await publishGraphDrafts(tx, storeContract, { vertices: (drafts.vertices ?? []) as never, edges: (drafts.edges ?? []) as never, removals: [] });
  });
}

/** Runs the turn, then records its completion the way an attempt's end does, and answers what it said it deferred. */
async function turn(opened: World, id = UNIT): Promise<ProducerOutcomeDraft> {
  let outcome: ProducerOutcomeDraft | undefined;
  await runPluginTurn(opened.wiring, id, value => { outcome = value; });
  expect(outcome).toBeDefined();
  // The attempt's own completion: the host writes `system.unit.confirmed_deferred` only for a clean, complete answer.
  await opened.host.execute({ key: 'outcome', request: { end: 'turn' }, completion: { unitState: 'published', outcome: outcome!, enqueue: [] } } as never, async () => undefined);
  return outcome!;
}

async function active(owner: DatabaseOwner, kind: string, key: { readonly name?: string; readonly hash?: string }): Promise<boolean> {
  const [field, value] = Object.entries(key)[0]!;
  return (await owner.run(tx => tx.query<{ active: boolean }>(`SELECT graph_vertex_active(n.id, $1::text, 1) AS active
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 AND n.key->>$2::text=$3::text`, [kind, field, value]))).rows[0]?.active ?? false;
}

async function edgeActive(owner: DatabaseOwner, kind: string, from: { readonly name: string }): Promise<boolean[]> {
  return await owner.run(tx => tx.query<{ active: boolean }>(`SELECT graph_edge_active(e.id,$1::text,1) AS active FROM edge e JOIN entity k ON k.id=e.entity_id
    WHERE k.name=$1 AND e.from_node=(SELECT n.id FROM node n JOIN entity fk ON fk.id=n.entity_id WHERE fk.name='item' AND n.key->>'name'=$2) ORDER BY e.id`, [kind, from.name])).then(rows => rows.rows.map(row => row.active));
}

/** The one final batch the turn asked under this key, with the answers it recorded. */
async function finalBatch(owner: DatabaseOwner, unitUid: string): Promise<{ readonly key: string; readonly groups: readonly { readonly key: string; readonly status: string; readonly blockers?: readonly unknown[]; readonly written?: number }[] }> {
  const receipts = await owner.transaction('snapshot', async tx => await readKindAssertions(tx, 'vertex', 'system.operation', ['key', 'result'], { subjectUids: await receiptUidsOf(tx, unitUid) }));
  const batch = receipts.find(row => String(row.values['key'] ?? '').startsWith('reconcile-final-'));
  if (batch === undefined) throw new Error('the turn recorded no final batch');
  const result = JSON.parse(String(batch.values['result'])) as { groups: readonly { readonly key: string; readonly status: string; readonly blockers?: readonly unknown[] }[] };
  return { key: String(batch.values['key']), groups: result.groups };
}

async function receiptUidsOf(tx: import('../src/history-types.js').OuterTransaction, unitUid: string): Promise<readonly string[]> {
  return (await tx.query<{ uid: string }>(`SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id
    WHERE k.name='system.operation' AND EXISTS(SELECT 1 FROM edge e JOIN entity ek ON ek.id=e.entity_id
      WHERE ek.name='system.operation-unit' AND e.from_node=n.id AND e.to_node=(SELECT id FROM node WHERE uid=$1::uuid)) ORDER BY n.uid::text`, [unitUid])).rows.map(row => row.uid);
}

test('one final batch applies the safe group and defers the group a restrict child still holds', async () => {
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      // 'anchored' is held by a leaf: its retirement is the group the writer can only defer.
      { ...itemRef('anchored', 'main'), values: { text: 'one' }, ...producer },
      { ...leafRef('child', 'anchored'), ...producer },
      // 'loose' is held by nothing: its retirement is the safe sibling of the same batch.
      { ...itemRef('loose', 'main'), values: { text: 'two' }, ...producer },
    ] });

    const outcome = await turn(opened);
    // The answer names only what it deferred, and never counts a deferred fact as retired.
    expect(outcome.deferred).toHaveLength(1);
    expect(outcome.deferred![0]!.groupKey).toMatch(/^group-/u);

    const batch = await finalBatch(opened.owner, opened.unitUid);
    expect(batch.key.startsWith('reconcile-final-')).toBe(true);
    expect(batch.groups.map(group => group.status)).toEqual(['deferred', 'applied']);
    const deferred = batch.groups.find(group => group.status === 'deferred')!;
    expect(deferred.key).toBe(outcome.deferred![0]!.groupKey);
    expect(deferred.blockers).toEqual([{ subject: { kind: 'item', key: { name: 'anchored' }, keyEdges: { hub: hubRef('main') } }, role: 'item', edge: 'leaf-item', child: 'leaf', reason: 'restrict' }]);
    const applied = batch.groups.find(group => group.status === 'applied')!;
    expect(applied.written).toBeGreaterThan(0);

    // The safe group is written, the deferred group is untouched: the item a leaf holds still stands, its leaf too.
    expect(await active(opened.owner, 'item', { name: 'loose' })).toBe(false);
    expect(await active(opened.owner, 'item', { name: 'anchored' })).toBe(true);
    expect(await active(opened.owner, 'leaf', { name: 'child' })).toBe(true);

    // The clean, complete completion confirms the deferred set: the operation key and the group it left.
    const unit = (await opened.owner.transaction('snapshot', async tx => await readKindAssertions(tx, 'vertex', 'system.unit', ['confirmed_deferred'], { subjectUids: [opened.unitUid] })))[0]!;
    expect(JSON.parse(String(unit.values['confirmed_deferred']))).toEqual([{ operationKey: batch.key, groupKey: deferred.key }]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('the same dependency written immediately still refuses the whole batch, never defers it', async () => {
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } }, { final: false });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      { ...itemRef('anchored', 'main'), values: { text: 'one' }, ...producer },
      { ...leafRef('child', 'anchored'), ...producer },
      { ...itemRef('loose', 'main'), values: { text: 'two' }, ...producer },
    ] });
    // No `reconciliation: 'final'`: the established reconcile pass writes one immediate operation, and the writer's
    // own refusal of the restricted retirement fails the turn. Nothing of the batch is applied, the safe sibling
    // included — a deferral is the final variant's answer alone.
    await expect(runPluginTurn(opened.wiring, UNIT, () => undefined)).rejects.toThrow(/PARENT_DELETE_RESTRICTED leaf\.item/u);
    expect(await active(opened.owner, 'item', { name: 'loose' })).toBe(true);
    expect(await active(opened.owner, 'item', { name: 'anchored' })).toBe(true);
    expect(await active(opened.owner, 'leaf', { name: 'child' })).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('an immutable kind is no retirement candidate while its own stale edge retracts', async () => {
  const opened = await world({ vertices: [{ ...itemRef('kept', 'main'), values: { text: 'one' } }], edges: [], end: { state: 'complete' } });
  try {
    await seed(opened, {
      vertices: [{ ...hubRef('main'), ...producer }, { ...itemRef('kept', 'main'), values: { text: 'one' }, ...producer }, { ...stampRef('c0ffee'), ...producer }],
      edges: [{ kind: 'item-stamp', from: itemRef('kept', 'main'), to: stampRef('c0ffee'), ...producer }],
    });
    // The turn alone: this case asks what its reconciliation planned, not what an attempt's completion recorded.
    await runPluginTurn(opened.wiring, UNIT, () => undefined);
    // The stamp is evidence by its content: a stale one is not a fact the producer holds up to date, so it stands.
    expect(await active(opened.owner, 'stamp', { hash: 'c0ffee' })).toBe(true);
    // Its own stale edge is a relation of this source and retracts normally.
    expect(await edgeActive(opened.owner, 'item-stamp', { name: 'kept' })).toEqual([false]);
  } finally {
    await opened.close();
  }
}, 60_000);

test('only a clean, complete answer confirms a deferred set: a partial one and a problem-bearing one confirm nothing', async () => {
  const ref = { operationKey: 'reconcile-final-abc', groupKey: 'group-def' };
  // The writer's own gate, whatever an answer named: a partial answer and an answer with problems are no clean
  // answer, and the deferred set they name is confirmed for no barrier to replay. An attempt is one completion, so
  // each answer stands in its own attempt.
  for (const [end, problems, confirmed] of [['partial', 0, false], ['complete', 2, false], ['complete', 0, true]] as const) {
    const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } });
    try {
      await opened.host.execute({ key: `outcome-${end}-${String(problems)}`, request: { end }, completion: { unitState: 'published', enqueue: [], outcome: {
        plugin: PLUGIN, kind: 'item', producerVersion: '1.0.0', outcome: 'completed', produced: 0, end, problems, deferred: [ref],
      } } } as never, async () => undefined);
      const unit = (await opened.owner.transaction('snapshot', async tx => await readKindAssertions(tx, 'vertex', 'system.unit', ['confirmed_deferred'], { subjectUids: [opened.unitUid] })))[0]!;
      if (confirmed) expect(JSON.parse(String(unit.values['confirmed_deferred']))).toEqual([ref]);
      else expect(unit.values['confirmed_deferred']).toBeUndefined();
    } finally {
      await opened.close();
    }
  }
}, 60_000);

test('an identical resubmission answers the standing receipt, never an empty answer', async () => {
  // The second call of the SAME request is answered by the receipt the first wrote, and the host never runs the
  // callback again: the turn must read that authoritative answer, or a one-group batch serializes `[null]` and its
  // deferred group is counted as written (ALX-2107).
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } }, { times: 2 });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      { ...itemRef('anchored', 'main'), values: { text: 'one' }, ...producer },
      { ...leafRef('child', 'anchored'), ...producer },
    ] });
    const outcome = await turn(opened);
    expect(outcome.deferred).toHaveLength(1);
    expect(outcome.deferred![0]!.groupKey).toMatch(/^group-/u);
    const batch = await finalBatch(opened.owner, opened.unitUid);
    expect(batch.groups).toHaveLength(1);
    expect(batch.groups[0]!.status).toBe('deferred');
    // The thought-through consequence: the held item was never retired and its leaf still holds it.
    expect(await active(opened.owner, 'item', { name: 'anchored' })).toBe(true);
    expect(await active(opened.owner, 'leaf', { name: 'child' })).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a fresh attempt that meets a committed all-deferred receipt confirms the groups the receipt holds', async () => {
  // The first attempt commits its batch and dies before its completion: the receipt stands and the unit is not
  // published. A second attempt of the same generation sends the identical request, the host answers the standing
  // receipt without running the callback, and the attempt must read THAT answer as its own confirmation — otherwise the
  // clean answer's deferred reference is refused as unverified and the group the graph already holds is never finished
  // (ALX-2113).
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      { ...itemRef('anchored', 'main'), values: { text: 'one' }, ...producer },
      { ...leafRef('child', 'anchored'), ...producer },
    ] });
    // The first attempt: the batch is deferred whole, nothing of it is written, and the attempt never completes.
    await runPluginTurn(opened.wiring, UNIT, () => undefined);
    const batch = await finalBatch(opened.owner, opened.unitUid);
    expect(batch.groups.map((group) => group.status)).toEqual(['deferred']);
    // The second attempt's own command is answered by the standing receipt, and its completion confirms exactly what
    // that receipt recorded deferred: one attempt, one confirmed set, and the group the barrier will replay.
    const outcome = await turn(opened);
    expect(outcome.deferred).toEqual([{ operationKey: batch.key, groupKey: batch.groups[0]!.key }]);
    const unit = (await opened.owner.transaction('snapshot', async (tx) => await readKindAssertions(tx, 'vertex', 'system.unit', ['confirmed_deferred'], { subjectUids: [opened.unitUid] })))[0]!;
    expect(JSON.parse(String(unit.values['confirmed_deferred']))).toEqual([{ operationKey: batch.key, groupKey: batch.groups[0]!.key }]);
    const receipts = await finalBatch(opened.owner, opened.unitUid);
    expect(receipts.key).toBe(batch.key);
    // The deferred retirement was never made: its leaf still holds the item.
    expect(await active(opened.owner, 'item', { name: 'anchored' })).toBe(true);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a batch that rolls back confirms no deferred group, even where one was answered deferred first', async () => {
  // The answer asks for a fact the graph cannot hold — an item whose hub does not exist — beside the retirement the
  // writer can only defer. The creation group is admitted first, the writer refuses it, and the whole batch rolls back:
  // the deferral this attempt answered is never confirmed, so no barrier is ever promised a receipt that stands
  // (ALX-2107).
  const opened = await world({ vertices: [{ kind: 'item', key: { name: 'orphan' }, keyEdges: { hub: hubRef('nowhere') } }], edges: [], end: { state: 'complete' } });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      { ...itemRef('anchored', 'main'), values: { text: 'one' }, ...producer },
      { ...leafRef('child', 'anchored'), ...producer },
    ] });
    await expect(runPluginTurn(opened.wiring, UNIT, () => undefined)).rejects.toThrow(/REQUIRED_PARENT item\.hub/u);
    const unit = (await opened.owner.transaction('snapshot', async tx => await readKindAssertions(tx, 'vertex', 'system.unit', ['confirmed_deferred'], { subjectUids: [opened.unitUid] })))[0]!;
    expect(unit?.values['confirmed_deferred']).toBeUndefined();
    expect(await active(opened.owner, 'item', { name: 'anchored' })).toBe(true);
    expect(await active(opened.owner, 'item', { name: 'orphan' })).toBe(false);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a batch of independent groups retires every one of them and defers none', async () => {
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } });
  try {
    // Twenty of the producer's own items, each its own atomic group, none held by anything. The batch's own read
    // budget — one endpoint, one adjacency and one stream read for the whole batch — is asserted of the check itself
    // in `test/graph-blocked-retirements.test.ts`; this case is the outcome the writer and the plugin see.
    const vertices: Record<string, unknown>[] = [{ ...hubRef('main'), ...producer }];
    for (let index = 0; index < 20; index += 1) vertices.push({ ...itemRef(`loose-${String(index).padStart(2, '0')}`, 'main'), values: { text: `t${String(index)}` }, ...producer });
    await seed(opened, { vertices });
    const outcome = await turn(opened);
    expect(outcome.deferred ?? []).toEqual([]);
    const batch = await finalBatch(opened.owner, opened.unitUid);
    expect(batch.groups).toHaveLength(20);
    expect(batch.groups.every(group => group.status === 'applied')).toBe(true);
    expect(await active(opened.owner, 'item', { name: 'loose-00' })).toBe(false);
    expect(await active(opened.owner, 'item', { name: 'loose-19' })).toBe(false);
  } finally {
    await opened.close();
  }
}, 60_000);

test('a final batch that names one group key twice is refused at admission', () => {
  // A duplicate canonical key lets a safe group overwrite a blocked sibling's answer, so the host refuses the whole
  // batch before anything is classified (ALX-2107).
  expect(() => assertUniqueGroupKeys([{ key: 'group-a' }, { key: 'group-b' }, { key: 'group-a' }], 'src/fill/plugin-turns.ts:1')).toThrow(/DUPLICATE_GROUP_KEY the final batch names the group key group-a twice/u);
  expect(() => assertUniqueGroupKeys([{ key: 'group-a' }, { key: 'group-b' }], 'src/fill/plugin-turns.ts:1')).not.toThrow();
});

test('a final batch rolls back when a retirement changes a later group\'s incident-edge revision', async () => {
  const refusals: unknown[] = [];
  const afterRefusal: { vertex: boolean; edge: boolean[] }[] = [];
  const opened = await world({ vertices: [], edges: [], end: { state: 'complete' } }, {
    beforeFinal: async ([first, second]) => {
      const retired = first!.operation.removals![0]!;
      const position = await opened.owner.run(async tx => (await tx.query<{ sequence: string }>(`
        SELECT max(a.recorded_sequence)::text AS sequence
        FROM edge e JOIN entity kind ON kind.id=e.entity_id
        JOIN node child ON child.id=e.from_node
        JOIN assertion_edge_subject subject ON subject.edge_id=e.id
        JOIN assertion a ON a.assertion_id=subject.assertion_id
        WHERE kind.name='item-hub' AND child.key->>'name'=$1
      `, [retired.key['name']])).rows[0]!.sequence);
      // The real applyFinal callback sees the same group objects the host records. Add a term for an edge
      // the first group changes implicitly, without naming it in its write drafts.
      expect(first!.operation.edgeRemovals ?? []).toEqual([]);
      second!.preconditions = [...(second!.preconditions ?? []), {
        subject: { sort: 'edge', kind: 'item-hub', from: itemRef(String(retired.key['name']), 'main'), to: hubRef('main') },
        recordedSequence: position,
      }];
    },
    onFinalRefusal: async error => {
      refusals.push(error);
      // The SDK may replan and resubmit. Read the committed graph before it receives this refusal.
      for (const name of ['first', 'second']) {
        afterRefusal.push({
          vertex: await active(opened.owner, 'item', { name }),
          edge: await edgeActive(opened.owner, 'item-hub', { name }),
        });
      }
    },
  });
  try {
    await seed(opened, { vertices: [
      { ...hubRef('main'), ...producer },
      { ...itemRef('first', 'main'), values: { text: 'one' }, ...producer },
      { ...itemRef('second', 'main'), values: { text: 'two' }, ...producer },
    ] });
    await runPluginTurn(opened.wiring, UNIT, () => undefined);
    expect(refusals.map(error => (error as Error).message)).toEqual([expect.stringMatching(/REVISION_CONFLICT item-hub/u)]);
    expect(afterRefusal).toEqual([{ vertex: true, edge: [true] }, { vertex: true, edge: [true] }]);
  } finally {
    await opened.close();
  }
}, 60_000);
