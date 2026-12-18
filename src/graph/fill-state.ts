/** Fill state machines persisted as typed graph assertions (decision 0039). */
import type { FillAdmission } from '../fill/admission.js';
import { withSpan } from '../obs/trace.js';
import { readRunPlansIn, type UnitPlanRecord } from './fill-orchestration.js';
import { readProducerOutcomesIn } from './producer-outcomes.js';
import type { ProducerRunOutcome } from '../fill/producer-outcomes.js';
import type { DatabaseOwner } from '../adapters/database-owner.js';
import type { SqlExecutor } from '../sql-driver.js';
import { EMPTY_CONTRACT, assertionValueTableName, type EdgeDraft, type EntityRefDraft, type GraphContract } from './contract.js';
import { CHANGE_HISTORY_START, withAssertionContract } from './system-contract.js';
import { withManifestContract } from './manifest-contract.js';
import { startupBinding } from './manifest-publication.js';
import { publishGraphDrafts, acquireGraphWriteLock, bindWriteCapability, boundWriteCapability, unbindWriteCapability, type GraphDrafts, type WriteCapability } from './write.js';
import { newUid } from './uid.js';
import { readKindAssertions as readAssertions, readKindSubjectsByValue, type AssertionRecord, type AssertionRecordSelector } from './records.js';
import { activeFillSubjectsSql, selectedVertexValuesSql } from './assertion-read.js';
import { transactionMemoryIn, type TransactionMemory } from './store-identity.js';
import { byCodePoint } from '../model/order.js';
import { canonicalJson } from '../model/canonical.js';
import { here, raise, withLocation, type Refusal } from '../fill/fsm-core.js';
import { CHAIN_STATES, RUN_STATES, UNIT_STATES, chainMachine, newChainContext, newRunContext, newUnitContext, runMachine, runPhaseOf, isFinalRunPhase, unitMachine } from '../fill/fsm.js';
import type { ChainContext, ChainEvent, ChainState, RunContext, RunEvent, RunState, UnitAdvanceEvent, UnitContext, UnitEvent, UnitState, RunSelection } from '../fill/fsm.js';
import type { ProducerEnd, ProducerOutcome } from '../fill/producer-outcomes.js';

export type FillStateSnapshotDatabase = Pick<DatabaseOwner, 'transaction'>;
export type FillStateDatabase = FillStateSnapshotDatabase & { readonly graphContract: GraphContract };
/** No private state tables: all records live in the ordinary graph. */
export const FILL_STATE_TABLES = ['node', 'edge', 'assertion'] as const;
export const FILL_STORE_STEPS = {
  createUnit: 'fill-store/unit--create-->planned',
  openGeneration: 'fill-store/generation--open-->planned',
  retryGeneration: 'fill-store/generation--retry-->planned',
} as const;
export const RETRYABLE_UNIT_STATES: readonly UnitState[] = ['failed', 'blocked', 'cancelled', 'skipped'];
/** A product's chain of runs as it is persisted. */
export interface ChainRecord {
  readonly product: string;
  readonly state: ChainState;
  readonly context: ChainContext;
  readonly updatedAt: number;
}

/** One fill run as it is persisted. */
export interface RunRecord {
  readonly runId: string;
  readonly product: string;
  readonly state: RunState;
  readonly context: RunContext;
  readonly admission?: FillAdmission;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** One unit's current scheduler generation as it is persisted. */
export interface UnitRecord {
  readonly unitId: string;
  readonly product: string;
  /** The run that planned this generation. */
  readonly runId: string;
  readonly stageId: string;
  readonly scopeKey: string;
  /** The generation in force; older generations stay as their own records. */
  readonly generation: number;
  readonly state: UnitState;
  readonly inputsDigest: string;
  readonly context: UnitContext;
  readonly publishedAt: number | null;
  readonly staleAt: number | null;
  readonly updatedAt: number;
  /** The producer completion's own words: its outcome, how the turn ended, and the places it could not read. */
  readonly outcome?: ProducerOutcome;
  readonly end?: ProducerEnd;
  readonly problems?: number;

}


/** What a step did: the new record and the effects the caller must perform, or why the machine refused it. */
export type StoreStep<Record, State extends string> =
  | { readonly ok: true; readonly record: Record; readonly transition: string; readonly effects: readonly string[] }
  | { readonly ok: false; readonly refusal: Refusal<State>; readonly record: Record };


const contract = withAssertionContract(withManifestContract(EMPTY_CONTRACT));
type Identity = { readonly id: number; readonly uid: string; readonly key: Readonly<Record<string, unknown>>;
  /** An edge subject's own ends and discriminator, as its record holds them. */
  readonly from_node?: number; readonly to_node?: number; readonly discriminator?: string };
/** Fill state follows transaction visibility and recorded sequence, including across a wall-clock correction. */
export const fillStateSelection = { currentStatement: true, currentValues: true, currentFillState: true } satisfies AssertionRecordSelector;
async function readGraphRecords(tx: SqlExecutor, sort: 'vertex' | 'edge', kind: string, fields: readonly string[], subjectUids?: readonly string[]): Promise<AssertionRecord[]> {
  return await withSpan('graph.fill.records', {}, async () => await readAssertions(tx,sort,kind,fields,{...fillStateSelection,...(subjectUids===undefined?{}:{subjectUids})}));
}
/**
 * The records of subjects already named, read without a pass over their kind. A product kind's own properties are
 * disputable, and their read names the contract the reader holds (ALX-3472): a caller that reads one passes it.
 */
export async function readRecordsIn(tx: SqlExecutor, sort: 'vertex' | 'edge', kind: string, fields: readonly string[], ids: readonly number[], contract?: GraphContract): Promise<AssertionRecord[]> {
  if (ids.length === 0) return [];
  return await withSpan('graph.fill.records', {}, async () => {
    const identities: Identity[] = [];
    if (sort === 'vertex') {
      const held = (await tx.query<{id:string;uid:string;key:Record<string,unknown>}>(`SELECT id::text AS id,uid::text AS uid,key FROM node WHERE id=ANY($1::bigint[])`, [ids])).rows;
      for (const row of held) identities.push({ id: Number(row.id), uid: row.uid, key: row.key });
    } else {
      // An edge subject is an `edge` row: `node` holds no row for it, and its ends are its own.
      const held = (await tx.query<{id:string;uid:string;from_node:string;to_node:string;discriminator:string}>(`SELECT id::text AS id,uid::text AS uid,from_node::text AS from_node,to_node::text AS to_node,discriminator FROM edge WHERE id=ANY($1::bigint[])`, [ids])).rows;
      for (const row of held) identities.push({ id: Number(row.id), uid: row.uid, key: {}, from_node: Number(row.from_node), to_node: Number(row.to_node), discriminator: row.discriminator });
    }
    return await readAssertions(tx,sort,kind,fields,{...fillStateSelection,identities, ...(contract === undefined ? {} : { contract })});
  });
}
/**
 * The subjects a lookup field's value names: value table → assertion → subject (decision 0039, item 25), read through
 * the record layer's own walk so the fill answers with the same subjects a page reads.
 */
export async function readSubjectsByValueIn(tx: SqlExecutor, kind: string, field: string, value: unknown): Promise<Identity[]> {
  return await withSpan('graph.fill.lookup', { 'graph.kind': kind }, async () => await readKindSubjectsByValue(tx, kind, field, value));
}
/** The records of a kind whose lookup field states this value, as the field's current stream reads them. */
async function readNamedRecords(tx: SqlExecutor, kind: keyof typeof namedFields, field: string, value: unknown, projection = namedFields[kind]): Promise<AssertionRecord[]> {
  return await withSpan('graph.fill.lookup', {}, async () => {
    const subjects = await readSubjectsByValueIn(tx, kind, field, value);
    if (subjects.length === 0) return [];
    return await readAssertions(tx, 'vertex', kind, projection, { ...fillStateSelection, identities: subjects });
  });
}
/** The node named by a uid, the first step of a read that starts from one node. */
export async function readNodeIdIn(tx: SqlExecutor, uid: string): Promise<number | undefined> {
  return await withSpan('graph.fill.node', {}, async () => {
    const held = (await tx.query<{id:string}>(`SELECT id::text AS id FROM node WHERE uid=$1::uuid`, [uid])).rows[0];
    return held === undefined ? undefined : Number(held.id);
  });
}
/** Unit records by node id, with the fields every unit read holds; no id names every unit (a request without a subject). */
export async function readUnitsIn(tx: SqlExecutor, ids?: readonly number[]): Promise<AssertionRecord[]> {
  return ids === undefined ? await rows(tx, 'unit') : await readRecordsIn(tx, 'vertex', 'system.unit', fields.unit, ids);
}
/** An edge kind's rows met at one end: its own ends, never a pass over the kind. */
export async function edgeRowsIn(tx: SqlExecutor, relation: string, end: 'from' | 'to', ids: readonly number[]): Promise<{ readonly id: number; readonly from: number; readonly to: number }[]> {
  if (ids.length === 0) return [];
  return await withSpan('graph.fill.edges', { 'graph.kind': relation }, async () => {
    // Each id is followed through the end's own index, so the read costs what its ids cost and the planner cannot
    // trade that for a walk whose price follows the store (madarch-64o5.176). A repeated id is one id, as it was
    // for the `=ANY` this replaces.
    const held = await tx.query<{id:string;from_node:string;to_node:string}>(`SELECT e.id::text AS id,e.from_node::text AS from_node,e.to_node::text AS to_node
      FROM unnest(ARRAY(SELECT DISTINCT unnest($2::bigint[]))) held(id) CROSS JOIN LATERAL (SELECT e.id,e.from_node,e.to_node FROM edge e
        WHERE e.${end === 'from' ? 'from_node' : 'to_node'}=held.id AND e.entity_id=(SELECT id FROM entity WHERE name=$1) OFFSET 0) e
      ORDER BY e.id`, [relation, ids]);
    return held.rows.map(row => ({ id: Number(row.id), from: Number(row.from_node), to: Number(row.to_node) }));
  });
}

/** Return only the effective completion values, without assertion lineage or unit history. */
export async function readOutcomeUnitsIn(tx: SqlExecutor, ids: readonly number[]): Promise<Pick<AssertionRecord, 'id' | 'uid' | 'values'>[]> {
  if (ids.length === 0) return [];
  const params: unknown[] = [ids];
  const param = (value: unknown) => `$${params.push(value)}`;
  // A large batch that covers most units can start at the typed tables. A small batch or a long run history uses
  // the subject indexes. The size probe stops as soon as the batch would cover less than half of the units.
  const dense = ids.length >= 128 && (await tx.query<{ fits: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM node WHERE entity_id=(SELECT id FROM entity WHERE name='system.unit')
      OFFSET $1 LIMIT 1
    ) AS fits`, [2 * ids.length])).rows[0]!.fits;
  const selected = selectedVertexValuesSql('system.unit', [
    '$exists', 'unit_name', 'generation', ...fields.unit.slice(16),
  ], dense ? { ids: '$1::bigint[]' } : 'SELECT DISTINCT unnest($1::bigint[]) AS id', param, fillStateSelection);
  const result = await withSpan('graph.fill.outcomes', {}, () => tx.query<{id: string; uid: string; values: Record<string, unknown>}>(`
    SELECT unit.id::text, unit.uid::text, selected.properties AS values
    FROM (${selected}) selected JOIN node unit ON unit.id=selected.id
    WHERE selected.properties->'$exists'='true'::jsonb`, params));
  return result.rows.map(row => ({ ...row, id: Number(row.id) }));
}

const fields = {
  chain: ['product_name', 'state', 'updated_at'],
  run: ['run_name', 'product_name', 'state', 'planning_epoch', 'planning_closed', 'has_selection', 'created_at', 'updated_at', 'pause_after_tokens', 'pause_reason', 'admission_snapshot'],
  unit: ['unit_name', 'product_name', 'stage_name', 'scope', 'generation', 'state', 'inputs_digest', 'fence', 'attempt', 'retries_left', 'retry_at', 'replacement_generation', 'skipped_because', 'published_at', 'stale_at', 'updated_at',
    'produced_kind', 'producer', 'outcome', 'produced', 'reason', 'producer_version', 'end_state', 'problems'],
} as const;
/**
 * What a name states, remembered for as long as the store stands: a run's name, a chain's product
 * and a unit generation name one vertex each, and once a lookup has found it or a write has made
 * it, every later read in this process uses that identity instead of walking the name's value
 * table to it again (madarch-64o5.176). A generation's replacement is written on the record the
 * machine leaves behind, so a remembered generation that is no longer the one in force is seen in
 * the record it reads rather than trusted; a start over replaces the schema, and the store's own
 * token (store-identity.ts) empties what was remembered about it. What one transaction finds or
 * makes is published with that transaction's commit, so a planning that rolled back leaves no
 * generation behind to be answered as standing by the next one.
 */
interface NamedIdentity { readonly id: number; readonly uid: string; readonly generation?: number }
/** The key a remembered identity is held under: one name, and for a unit its generation or the one it stands on. */
const runName = (runId: string): string => `run\u0000${runId}`;
const chainProduct = (product: string): string => `chain\u0000${product}`;
const unitGeneration = (unitId: string, generation: number): string => `unit\u0000${unitId}\u0000${String(generation)}`;
const unitCurrent = (unitId: string): string => `current\u0000${unitId}`;
/** The states a replacement is opened from: a stale generation, and the ones a run may retry. */
const REPLACEABLE_STATES: readonly string[] = [...RETRYABLE_UNIT_STATES, 'stale'];
const rememberedIdentities = new WeakMap<DatabaseOwner, { readonly token: string; readonly value: Map<string, NamedIdentity> }>();
const identityViews = new WeakMap<SqlExecutor, Promise<TransactionMemory<string, NamedIdentity> | undefined>>();
/** This transaction's view of what the process remembers, staged until the transaction commits. */
async function identitiesIn(tx: SqlExecutor): Promise<TransactionMemory<string, NamedIdentity> | undefined> {
  let held = identityViews.get(tx);
  if (held === undefined) {
    held = transactionMemoryIn(tx, rememberedIdentities, () => new Map());
    identityViews.set(tx, held);
  }
  return await held;
}
/** The field list of each kind a name is looked up in, keyed by the contract's kind name. */
const namedFields: Readonly<Record<'system.run' | 'system.unit' | 'system.chain', readonly string[]>> = { 'system.run': fields.run, 'system.unit': fields.unit, 'system.chain': fields.chain };
/** The record the identity names now: its values are read, its identity is not looked up again. */
async function recordOfIdentity(tx: SqlExecutor, kind: 'system.run' | 'system.unit' | 'system.chain', identity: NamedIdentity, projection = namedFields[kind]): Promise<AssertionRecord | undefined> {
  return (await readRecordsIn(tx, 'vertex', kind, projection, [identity.id]))[0];
}
/** Every generation the lookup found is an identity of its own; the name's current one is the row it answered with. */
function rememberUnit(memory: TransactionMemory<string, NamedIdentity> | undefined, unitId: string, rows: readonly AssertionRecord[], current?: AssertionRecord): void {
  if (memory === undefined) return;
  for (const row of rows) memory.set(unitGeneration(unitId, number(row.values['generation'])), { id: row.id, uid: row.uid, generation: number(row.values['generation']) });
  if (current !== undefined) memory.set(unitCurrent(unitId), { id: current.id, uid: current.uid, generation: number(current.values['generation']) });
}
const number = (value: unknown): number => Number(value);
const optionalNumber = (value: unknown): number | null => value == null ? null : number(value);
const text = (value: unknown): string => String(value);
function requireState<State extends string>(states: readonly State[], value: unknown, kind: string, uid: string): State {
  if (!states.includes(value as State)) raise(`graph ${kind}, vertex ${uid}: invalid state ${String(value)}`);
  return value as State;
}
async function run<R>(site: string, database: FillStateDatabase, operation: string, work: (tx: SqlExecutor) => Promise<R>, kind: 'write'): Promise<R> {
  return await withSpan('graph.fillstate.run', { 'fillstate.operation': operation, 'fillstate.kind': kind }, async () =>
    await withLocation(site, operation, FILL_STATE_TABLES, async () => await database.transaction(kind, async tx => {
      if (kind === 'write') {
        await acquireGraphWriteLock(tx);
      }
      const result = await work(tx);
      return result;
    })));
}
async function snapshotRun<R>(site: string, database: FillStateSnapshotDatabase, operation: string, work: (tx: SqlExecutor) => Promise<R>): Promise<R> {
  return await withSpan('graph.fillstate.snapshot', { 'fillstate.operation': operation }, async () =>
    await withLocation(site, operation, FILL_STATE_TABLES, async () => await database.transaction('snapshot', work)));
}
const ref = (kind: string, uid: string): EntityRefDraft => ({ kind, uid, key: {} });
export function fillEdge(kind: string, fromKind: string, from: string, toKind: string, to: string): EdgeDraft {
  return {kind, from: ref(fromKind, from), to: ref(toKind, to), ...(kind === 'system.chain-run' ? {discriminator: to} : {}), producer: 'fill-state', producerVersion: '1'};
}
const transactionBindings=new WeakMap<SqlExecutor,Map<GraphContract,WriteCapability>>();
export interface GraphWriteContext { readonly contract: GraphContract; readonly operationUid: string; readonly unitUid: string; }
/** Machine authority stays with fill-state; an operation supplies only assertion lineage. */
export async function bindFillStateIn(tx: SqlExecutor, declared: GraphContract = contract, context?: Pick<GraphWriteContext,'operationUid'> & {readonly unitUid?:string}, assertionContext = 1): Promise<WriteCapability> {
 let bindings=transactionBindings.get(tx);
 if(!bindings){bindings=new Map();transactionBindings.set(tx,bindings);}
 let binding=bindings.get(declared);
 if(!binding){binding=(await startupBinding(tx,declared,'fill-state',undefined,context?.operationUid)).binding;bindings.set(declared,binding);}
 const held={...binding,context:assertionContext,...(context?{operationUid:context.operationUid,unitUid:context.unitUid}:{})};
 bindWriteCapability(tx,held);
 return held;
}
/** Restore the caller's authority even when a machine write fails. */
export async function withFillStateIn<R>(tx: SqlExecutor, declared: GraphContract, lineage: Pick<GraphWriteContext, 'operationUid'> & { readonly unitUid?: string } | undefined, work: () => Promise<R>, assertionContext = 1): Promise<R> {
  const previous = boundWriteCapability(tx);
  try {
    await bindFillStateIn(tx, declared, lineage, assertionContext);
    return await work();
  } finally {
    if (previous !== undefined) bindWriteCapability(tx, previous);
    else unbindWriteCapability(tx);
  }
}
/** A first machine write can carry its own operation in the admission that opens the binding. */
async function publishFillDraftsIn(tx: SqlExecutor, declared: GraphContract, context: GraphWriteContext | undefined, drafts: GraphDrafts): Promise<void> {
  if (context !== undefined || transactionBindings.get(tx)?.has(declared)) {
    await withFillStateIn(tx, declared, context, async () => {
      await publishGraphDrafts(tx, declared, drafts);
    });
    return;
  }
  const previous = boundWriteCapability(tx);
  try {
    const { binding } = await startupBinding(tx, declared, 'fill-state', undefined, undefined, drafts);
    const bindings = transactionBindings.get(tx) ?? new Map<GraphContract, WriteCapability>();
    bindings.set(declared, binding);
    transactionBindings.set(tx, bindings);
  } finally {
    if (previous !== undefined) bindWriteCapability(tx, previous);
    else unbindWriteCapability(tx);
  }
}
export async function putFillVertexIn(tx: SqlExecutor, kind: string, uid: string, values: Record<string, unknown>, edges: readonly EdgeDraft[] = [], context?: GraphWriteContext): Promise<void> {
  await publishFillDraftsIn(tx, context?.contract ?? contract, context, {
    vertices: [{ kind, key: {}, uid, values, producer: 'fill-state', producerVersion: '1' }], edges, removals: [],
  });
}
async function rows(tx: SqlExecutor, kind: keyof typeof fields, subjectUids?: readonly string[]): Promise<AssertionRecord[]> { return await readGraphRecords(tx, 'vertex', `system.${kind}`, fields[kind],subjectUids); }
/** The run a name states: value → assertions → subject, then the subject's current record (0039.25). */
async function runNode(tx: SqlExecutor, runId: string, projection: readonly string[] = fields.run): Promise<AssertionRecord | undefined> {
  const remembered = await identitiesIn(tx);
  const known = remembered?.get(runName(runId));
  if (known !== undefined) {
    const row = await recordOfIdentity(tx, 'system.run', known, projection);
    if (row !== undefined) return row;
    remembered!.forget(runName(runId));
  }
  const found = (await readNamedRecords(tx, 'system.run', 'run_name', runId, projection)).find(row => row.values['run_name'] === runId);
  if (found !== undefined) remembered?.set(runName(runId), { id: found.id, uid: found.uid });
  return found;
}
/** The unit a name (and optionally a generation) states, in the generation that is not replaced. */
async function unitNode(tx: SqlExecutor, unitId: string, generation?: number): Promise<AssertionRecord | undefined> {
  const remembered = await identitiesIn(tx);
  if (generation !== undefined) {
    // A generation names one vertex for its whole life: the replacement opens another generation, it never renames this one.
    const known = remembered?.get(unitGeneration(unitId, generation));
    if (known !== undefined) {
      const row = await recordOfIdentity(tx, 'system.unit', known);
      if (row !== undefined) return row;
      remembered!.forget(unitGeneration(unitId, generation));
    }
  } else {
    // Two things say whether the generation a name remembered is still the one in force. A replacement
    // writes itself on the generation it replaced (`replacement_generation`), and it is opened only from
    // a state a run gives up on: a generation standing anywhere else cannot have been replaced at all.
    const known = remembered?.get(unitCurrent(unitId));
    if (known !== undefined) {
      const row = await recordOfIdentity(tx, 'system.unit', known);
      if (row !== undefined && number(row.values['generation']) === known.generation && row.values['replacement_generation'] == null
        && !REPLACEABLE_STATES.includes(String(row.values['state']))) return row;
      remembered!.forget(unitCurrent(unitId));
    }
  }
  // The index finds every subject that ever stated the name; only a subject that states it now is that unit.
  const candidates = (await readNamedRecords(tx, 'system.unit', 'unit_name', unitId))
    .filter(row => row.values['unit_name'] === unitId)
    .filter(row => generation === undefined || number(row.values['generation']) === generation);
  // A replacement closes a generation: the link is written once and never withdrawn (`system.unit-replacement`).
  const replaced = generation === undefined && candidates.length > 0
    ? new Set((await edgeRowsIn(tx, 'system.unit-replacement', 'from', candidates.map(row => row.id))).map(edge => edge.from))
    : new Set<number>();
  const current = candidates.filter(row => !replaced.has(row.id));
  if(current.length > 1) raise(`graph system.unit: ambiguous generation of ${unitId}`);
  rememberUnit(remembered, unitId, candidates, generation === undefined ? current[0] : undefined);
  return current[0];
}
/** The run's own record, by its name: what a read that starts from a run begins with. */
export async function readRunNodeIn(tx: SqlExecutor, runId: string): Promise<AssertionRecord | undefined> { return await runNode(tx, runId); }
/** Serialize admission with graph operations before taking the owning run identity lock. */
export async function lockFillScope(tx: SqlExecutor, runId: string): Promise<void> {
  return await withSpan('graph.fill.lock', {}, async () => {
    await acquireGraphWriteLock(tx);
    const uid = await readRunGraphUidIn(tx, runId);
    if (uid === undefined) raise(`graph system.run: no run ${runId}`);
    await tx.query('SELECT id FROM node WHERE uid=$1::uuid FOR UPDATE', [uid]);
  });
}
/** Graph identities for host admission; descriptors never become graph identity keys. */
/** A run's graph identity: a run name names one vertex for its whole life, so a remembered one is the answer. */
export async function readRunGraphUidIn(tx: SqlExecutor, runId: string): Promise<string | undefined> {
  const known = (await identitiesIn(tx))?.get(runName(runId));
  return known !== undefined ? known.uid : (await runNode(tx, runId))?.uid;
}
/** A named generation's graph identity, and for a bare name the generation the store names now. */
export async function readUnitGraphUidIn(tx: SqlExecutor, unitId: string, generation?: number): Promise<string | undefined> {
  // A generation names one vertex for its whole life: a remembered one is the answer. A bare name is
  // answered by the lookup, which reads the record and so sees whether the name still stands on it.
  if (generation !== undefined) {
    const known = (await identitiesIn(tx))?.get(unitGeneration(unitId, generation));
    if (known !== undefined) return known.uid;
  }
  return (await unitNode(tx, unitId, generation))?.uid;
}
function chainRecord(row: AssertionRecord, activeRunId: string | null): ChainRecord {
  return {product: text(row.values['product_name']), state: requireState(CHAIN_STATES, row.values['state'], 'system.chain', row.uid), context: {activeRunId}, updatedAt: number(row.values['updated_at'])};
}
async function readChainIn(tx: SqlExecutor, product: string, includeActiveRun = false): Promise<{
  node: AssertionRecord; record: ChainRecord; activeRun: AssertionRecord | undefined;
} | null> {
  const remembered = await identitiesIn(tx);
  const known = remembered?.get(chainProduct(product));
  const rememberedNode = known === undefined ? undefined : await recordOfIdentity(tx, 'system.chain', known);
  if (known !== undefined && rememberedNode === undefined) remembered!.forget(chainProduct(product));
  const node = rememberedNode ?? (await readNamedRecords(tx, 'system.chain', 'product_name', product)).find(row => row.values['product_name'] === product);
  if (!node) return null;
  if (rememberedNode === undefined) remembered?.set(chainProduct(product), { id: node.id, uid: node.uid });
  // The chain's own edges: the run it follows, and the runs it has made.
  const active = await withSpan('graph.fill.activeRun', {}, async () => {
    const selected = activeFillSubjectsSql('edge', 'system.chain-active-run', 'SELECT id FROM chain_links', 1);
    return (await tx.query<{ to_node: string }>(`WITH chain_links AS MATERIALIZED (
      SELECT e.id,e.to_node FROM edge e WHERE e.from_node=$1::bigint
        AND e.entity_id=(SELECT id FROM entity WHERE name='system.chain-active-run')
    ) SELECT link.to_node::text FROM chain_links link JOIN (${selected}) active USING(id)
      ORDER BY link.id LIMIT 1`, [node.id])).rows[0];
  });
  const readRunState = includeActiveRun && node.values['state'] === 'active';
  const run = active === undefined ? undefined : (await readRecordsIn(
    tx, 'vertex', 'system.run', readRunState ? fields.run : ['run_name'], [Number(active.to_node)],
  ))[0];
  return {node, record: chainRecord(node, run === undefined ? null : text(run.values['run_name'])), activeRun: readRunState ? run : undefined};
}
async function selection(tx: SqlExecutor, run: AssertionRecord): Promise<RunSelection | undefined> {
  if (run.values['has_selection'] !== true) return undefined;
  const edges = await edgeRowsIn(tx, 'system.run-selection-run', 'to', [run.id]);
  if (edges.length === 0) return { selected: [], order: [], groups: [] };
  const params: unknown[] = [edges.map(edge => edge.from), 'system.run-selection'];
  const param = (value: unknown) => `$${params.push(value)}`;
  const selected = selectedVertexValuesSql('system.run-selection', [
    '$exists', 'role', 'position', 'name', 'group_name', 'plugin_name', 'stage_unit_name',
  ], `SELECT id FROM node WHERE id=ANY($1::bigint[])
    AND entity_id=(SELECT id FROM entity WHERE name=$2) ORDER BY id`, param, fillStateSelection);
  const { rows: entries } = await withSpan('graph.fill.selection', {}, () => tx.query<{ values: Record<string, unknown> }>(`
    SELECT properties AS values FROM (${selected}) entry WHERE properties->'$exists'='true'::jsonb
    ORDER BY (properties->>'position')::numeric NULLS FIRST,id`, params));
  return {
    selected: entries.filter(row => row.values['role'] === 'selected').map(row => text(row.values['name'])),
    order: entries.filter(row => row.values['role'] === 'order').map(row => text(row.values['name'])),
    ...(entries.find(row => row.values['role'] === 'vertex') === undefined ? {} : {vertex: text(entries.find(row => row.values['role'] === 'vertex')!.values['name'])}),
    groups: entries.filter(row => row.values['role'] === 'group').map(row => ({kind: text(row.values['name']), group: row.values['group_name'] == null ? null : text(row.values['group_name']), plugin: text(row.values['plugin_name']), stageUnitId: text(row.values['stage_unit_name'])})),
  };
}
async function runRecord(tx: SqlExecutor, row: AssertionRecord, selections = true): Promise<RunRecord> {
  const v = row.values, selected = selections ? await selection(tx, row) : undefined;
  const context: RunContext = {planningEpoch: number(v['planning_epoch']), planningClosed: v['planning_closed'] === true, ...(selected === undefined ? {} : {selection:selected})};
  return {runId: text(v['run_name']), product: text(v['product_name']), state: requireState(RUN_STATES,v['state'],'system.run',row.uid), context, ...(typeof v.admission_snapshot === 'string' ? { admission: JSON.parse(v.admission_snapshot) as FillAdmission } : {}), createdAt:number(v.created_at),updatedAt:number(v['updated_at'])};
}
function decodeUnitRecord(row: AssertionRecord, run: AssertionRecord | undefined): UnitRecord {
  if (!run) raise(`graph system.unit, vertex ${row.uid}: no owning run`);
  const v = row.values, generation = number(v['generation']);
  return {unitId:text(v['unit_name']),product:text(v['product_name']),runId:text(run.values['run_name']),stageId:text(v['stage_name']),scopeKey:text(v.scope),generation,
    state:requireState(UNIT_STATES,v['state'],'system.unit',row.uid),inputsDigest:text(v['inputs_digest']),
    context:{generation,fence:number(v['fence']),attempt:number(v['attempt']),retriesLeft:number(v['retries_left']),retryAt:optionalNumber(v['retry_at']),replacedBy:optionalNumber(v['replacement_generation']),skippedBecause:v['skipped_because']==null?null:text(v['skipped_because'])},
    publishedAt:optionalNumber(v['published_at']),staleAt:optionalNumber(v['stale_at']),updatedAt:number(v['updated_at']),
    ...(v.outcome===undefined?{}:{outcome:text(v.outcome) as ProducerOutcome}),
    ...(v.end_state===undefined?{}:{end:text(v.end_state) as ProducerEnd}),
    ...(v.problems===undefined?{}:{problems:number(v.problems)})};
}
async function unitRecords(tx: SqlExecutor, rows: readonly AssertionRecord[]): Promise<UnitRecord[]> {
  if (rows.length === 0) return [];
  const links = await edgeRowsIn(tx, 'system.unit-run', 'from', rows.map(row => row.id));
  const ownerIds = new Map<number, number>();
  for (const link of links) if (!ownerIds.has(link.from)) ownerIds.set(link.from, link.to);
  const runs = new Map((await readRecordsIn(tx, 'vertex', 'system.run', ['run_name'], [...new Set(ownerIds.values())])).map(run => [run.id, run]));
  return rows.map(row => decodeUnitRecord(row, runs.get(ownerIds.get(row.id)!)));
}
async function unitRecord(tx: SqlExecutor, row: AssertionRecord): Promise<UnitRecord> {
  return (await unitRecords(tx, [row]))[0]!;
}
async function putTransitionIn(tx: SqlExecutor, subjectKind: 'chain' | 'run' | 'unit', uid: string, values: Record<string, unknown>, edges: readonly EdgeDraft[], step: string, from: string, to: string, event: string | { readonly type: string; readonly cause: string }, at: number, fence: number | null = null, context?: GraphWriteContext, edgeRemovals: readonly EdgeDraft[] = []): Promise<void> {
  const id = newUid();
  const occurrence = typeof event === 'string' ? { event } : { event: event.type, cause: event.cause };
  await publishFillDraftsIn(tx, context?.contract ?? contract, context, {
    vertices: [
      {kind: `system.${subjectKind}`, key: {}, uid, values, producer: 'fill-state', producerVersion: '1'},
      {kind: 'system.fill-transition', key: {}, uid: id, values: {step,from_state:from,to_state:to,...occurrence,at,fence}, producer: 'fill-state', producerVersion: '1'},
    ],
    edges: [...edges, fillEdge('system.fill-transition-subject','system.fill-transition',id,`system.${subjectKind}`,uid)],
    edgeRemovals: edgeRemovals.filter(removed => !edges.some(edge => edge.kind === removed.kind && edge.from.uid === removed.from.uid && edge.to.uid === removed.to.uid)), removals: [],
  });
}
function changedValues(previous: Record<string,unknown>, next: Record<string,unknown>): Record<string,unknown> {
  return Object.fromEntries(Object.entries(next).filter(([name,value])=>!Object.is(previous[name],value)));
}
function runValues(state: RunState, context: RunContext, at: number): Record<string,unknown> {
  return {state,planning_epoch:context.planningEpoch,planning_closed:context.planningClosed,updated_at:at};
}
function unitValues(record: UnitRecord): Record<string,unknown> {
  const c = record.context;
  return {unit_name:record.unitId,product_name:record.product,stage_name:record.stageId,scope:record.scopeKey,generation:record.generation,state:record.state,inputs_digest:record.inputsDigest,fence:c.fence,attempt:c.attempt,retries_left:c.retriesLeft,retry_at:c.retryAt,replacement_generation:c.replacedBy,skipped_because:c.skippedBecause??null,published_at:record.publishedAt,stale_at:record.staleAt,updated_at:record.updatedAt};
}
export async function openChainIn(tx: SqlExecutor, options: {readonly product:string;readonly at:number}):Promise<ChainRecord> {
    const old = await readChainIn(tx,options.product); if (old) return old.record;
    await putFillVertexIn(tx,'system.chain',newUid(),{product_name:options.product,state:'idle',updated_at:options.at});
    return {product:options.product,state:'idle',context:newChainContext(),updatedAt:options.at};
}
export async function readChainRecordIn(tx: SqlExecutor, product: string): Promise<ChainRecord | null> { return (await readChainIn(tx, product))?.record ?? null; }
export async function readChain(database: FillStateSnapshotDatabase, product: string): Promise<ChainRecord|null> {return await snapshotRun(here(),database,`readChain(${product})`,async tx => (await readChainIn(tx,product))?.record??null);}
export async function advanceChainIn(tx: SqlExecutor, options:{readonly product:string;readonly event:ChainEvent}):Promise<StoreStep<ChainRecord,ChainState>> {
    const current = await readChainIn(tx,options.product); if (!current) raise(`graph system.chain: no chain for ${options.product}`);
    const step=chainMachine.step(current.record,options.event); if(!step.ok)return {ok:false,record:current.record,refusal:step.refusal} as const;
    const edges: EdgeDraft[] = [], edgeRemovals: EdgeDraft[] = [];
    // The chain's own edges: the run it followed, and the runs it has made.
    for(const held of await edgeRowsIn(tx,'system.chain-active-run','from',[current.node.id])){
      const target=(await readRecordsIn(tx,'vertex','system.run',['run_name'],[held.to]))[0];
      if(target===undefined)raise(`graph system.run: no run at the chain's active edge ${String(held.to)}`);
      edgeRemovals.push(fillEdge('system.chain-active-run','system.chain',current.node.uid,'system.run',target.uid));
    }
    if(step.context.activeRunId!==null){const target=await runNode(tx,step.context.activeRunId);if(!target)raise(`graph system.run: no run ${step.context.activeRunId}`);edges.push(fillEdge('system.chain-active-run','system.chain',current.node.uid,'system.run',target.uid));}
    await putTransitionIn(tx,'chain',current.node.uid,{state:step.state,updated_at:options.event.at},edges,step.transition,current.record.state,step.state,options.event.type,options.event.at,null,undefined,edgeRemovals);
    return {ok:true,record:{...current.record,state:step.state,context:step.context,updatedAt:options.event.at},transition:step.transition,effects:step.effects} as const;
}
interface CreateRunOptions {
  readonly runId: string;
  readonly product: string;
  readonly at: number;
  readonly selection?: RunSelection;
  readonly admission?: FillAdmission;
}

export async function createRunIn(tx: SqlExecutor, options: CreateRunOptions): Promise<RunRecord> {
    if(await runNode(tx,options.runId))raise(`graph system.run: duplicate run ${options.runId}`);
    const uid=newUid(),context={...newRunContext(null),...(options.selection===undefined?{}:{selection:options.selection})};
    let chain=await readChainIn(tx,options.product);
    if(!chain){await putFillVertexIn(tx,'system.chain',newUid(),{product_name:options.product,state:'idle',updated_at:options.at});chain=await readChainIn(tx,options.product);}
    await putFillVertexIn(tx,'system.run',uid,{run_name:options.runId,product_name:options.product,...runValues('created',context,options.at),created_at:options.at,has_selection:options.selection!==undefined,...(options.admission===undefined?{}:{admission_snapshot:JSON.stringify(options.admission)})},[fillEdge('system.chain-run','system.chain',chain!.node.uid,'system.run',uid)]);
    if(options.selection?.vertex!==undefined){const id=newUid();await putFillVertexIn(tx,'system.run-selection',id,{role:'vertex',position:0,name:options.selection.vertex},[fillEdge('system.run-selection-run','system.run-selection',id,'system.run',uid)]);}
    for(const role of ['selected','order','group'] as const){const entries=role==='group'?options.selection?.groups??[]:options.selection?.[role]??[];for(const [position,entry] of entries.entries()){
      const id=newUid();const group=typeof entry==='string'?undefined:entry;
      await putFillVertexIn(tx,'system.run-selection',id,{role,position,name:typeof entry==='string'?entry:entry.kind,group_name:group?.group??null,plugin_name:group?.plugin??null,stage_unit_name:group?.stageUnitId??null},[fillEdge('system.run-selection-run','system.run-selection',id,'system.run',uid)]);
    }}
    return {runId:options.runId,product:options.product,state:'created',context,createdAt:options.at,updatedAt:options.at,...(options.admission===undefined?{}:{admission:options.admission})};
}
export async function createRun(database:FillStateDatabase,options: CreateRunOptions):Promise<RunRecord> {
  return await run(here(),database,`createRun(${options.runId})`,tx => createRunIn(tx,options),'write');
}
export async function readRunIn(tx:SqlExecutor,runId:string):Promise<RunRecord|null>{const row=await runNode(tx,runId);return row?await runRecord(tx,row):null;}
export async function readRun(database:FillStateSnapshotDatabase,runId:string):Promise<RunRecord|null>{return await snapshotRun(here(),database,`readRun(${runId})`,tx=>readRunIn(tx,runId));}
/** The polling view reads only the lifecycle fields of the named run vertex. */
export async function readRunStatus(database: FillStateSnapshotDatabase, product: string, runId: string) {
  return snapshotRun(here(), database, `readRunStatus(${runId})`, async tx => {
    const row = await runNode(tx, runId, ['run_name', 'product_name', 'state', 'created_at', 'updated_at']);
    if (row?.values.product_name !== product) return null;
    const state = requireState(RUN_STATES, row.values.state, 'system.run', row.uid);
    const phase = runPhaseOf(state);
    const revision = number(row.values.updated_at);
    return {
      runId, state, phase, final: isFinalRunPhase(phase), revision,
      startedAt: new Date(number(row.values.created_at)).toISOString(),
      updatedAt: new Date(revision).toISOString(),
    };
  });
}
/**
 * A product's runs, from its chain: the chain names its runs by its own edges (0039.25). One run is read after another —
 * a history of many fills is never a burst of selection reads at once (ALX-2160) — and a caller that needs no run's plan
 * reads none of their selections.
 */
async function productRunEntries(tx: SqlExecutor, product: string, chainNode?: AssertionRecord | null, selections = true): Promise<{ row: AssertionRecord; record: RunRecord }[]> {
  const chain = chainNode === undefined ? (await readNamedRecords(tx, 'system.chain', 'product_name', product)).find(row => row.values['product_name'] === product) : chainNode;
  if (chain == null) return [];
  const edges = await edgeRowsIn(tx, 'system.chain-run', 'from', [chain.id]);
  const runs = await readRecordsIn(tx, 'vertex', 'system.run', fields.run, edges.map(edge => edge.to));
  const remembered = await identitiesIn(tx);
  const entries: { row: AssertionRecord; record: RunRecord }[] = [];
  for (const row of runs.filter(row => row.values['product_name'] === product)) {
    const record = await runRecord(tx, row, selections);
    const name = runName(record.runId);
    if (remembered?.get(name) === undefined) remembered?.set(name, { id: row.id, uid: row.uid });
    entries.push({ row, record });
  }
  return entries;
}
async function productRuns(tx: SqlExecutor, product: string, chainNode?: AssertionRecord | null, selections = true): Promise<RunRecord[]> {
  return (await productRunEntries(tx, product, chainNode, selections)).map(entry => entry.record);
}
const newest=(a:RunRecord,b:RunRecord):number=>b.createdAt-a.createdAt||byCodePoint(b.runId,a.runId);
/** The fill records and their invalidation stamp belong to one committed graph snapshot. */
export async function readProductFillState(database: FillStateSnapshotDatabase, product: string): Promise<{
  readonly stamp: string; readonly chain: ChainRecord | null; readonly runs: readonly RunRecord[];
}> {
  return await snapshotRun(here(), database, `readProductFillState(${product})`, async tx => {
    const stamp = await storeStampIn(tx);
    const chain = await readChainIn(tx, product);
    // No run's selection is read here (ALX-2181): a poll follows the run's state, and the plan a page shows is read from
    // the run it shows, not from every run of the history.
    const runs = (await productRuns(tx, product, chain?.node ?? null, false)).sort(newest);
    return { stamp, chain: chain?.record ?? null, runs };
  });
}
export async function readRuns(database:FillStateSnapshotDatabase,product:string):Promise<readonly RunRecord[]>{return await snapshotRun(here(),database,`readRuns(${product})`,async tx=>(await productRuns(tx,product)).sort(newest));}
/**
 * The run a product's fill state names as its fill: the chain's active run, and the newest run when the chain follows
 * none — the rule `/api/status` has always adopted a run by (ALX-2160). The run page asks the same question of the same
 * store, so the one live trace index is built for the one live run, never one index by each page.
 */
export function storeFillRunOf(snapshot: {readonly chain: ChainRecord | null; readonly runs: readonly RunRecord[]}): RunRecord | null {
  const chain = snapshot.chain;
  if (chain?.state === 'active' && chain.context.activeRunId !== null) return snapshot.runs.find(run => run.runId === chain.context.activeRunId) ?? null;
  return snapshot.runs[0] ?? null;
}
/** The run `storeFillRunOf` names, read without any run's selection: an identity for a live trace, not a plan. */
export async function readStoreFillRun(database:FillStateSnapshotDatabase,product:string):Promise<RunRecord|null>{
  return await snapshotRun(here(),database,`readStoreFillRun(${product})`,async tx=>{
    const chain = await readChainIn(tx, product);
    return storeFillRunOf({chain: chain?.record ?? null, runs: (await productRuns(tx, product, chain?.node ?? null, false)).sort(newest)});
  });
}
export async function readLatestRun(database:FillStateSnapshotDatabase,product:string):Promise<RunRecord|null>{return (await readRuns(database,product))[0]??null;}
/**
 * The run the product's chain follows while it is active, read without any run's record (ALX-2181): a wake names a scope
 * and the page that reads it asks for the run itself, so the wake pays for the chain's one edge and nothing more.
 */
export async function readActiveRunId(database:FillStateSnapshotDatabase,product:string):Promise<string|null>{
  return await snapshotRun(here(),database,`readActiveRunId(${product})`,async tx=>{
    const chain=await readChainIn(tx,product);
    return chain?.record.state==='active'?chain.record.context.activeRunId:null;
  });
}
const LIVE_RUN_STATES: readonly RunState[] = ['created','planning','running','pausing','cancelling'];
/**
 * The live run a fill snapshot already holds (ALX-2211): the newest run a machine is still carrying. A read that has the
 * product's runs in hand answers it from them, never by walking the history a second time and reading every run's plan.
 */
export function liveRunOf(snapshot: {readonly runs: readonly RunRecord[]}): RunRecord | null {
  return snapshot.runs.filter(run => LIVE_RUN_STATES.includes(run.state)).sort(newest)[0] ?? null;
}
/**
 * The product's live run, read on its own: the chain's active run when it names one — one run's record, never the
 * history — and otherwise the newest live run of the chain's runs, read without any run's plan. Its price is the number
 * of runs the chain holds, never the number of selections a history read would fetch (ALX-2211).
 */
export async function readLiveRun(database:FillStateSnapshotDatabase,product:string):Promise<RunRecord|null>{
  return await snapshotRun(here(),database,'readLiveRun',async tx=>{
    const chain = await readChainIn(tx, product, true);
    if (chain === null) return null;
    if (chain.activeRun !== undefined) {
      const run = await runRecord(tx, chain.activeRun, false);
      return LIVE_RUN_STATES.includes(run.state) ? run : null;
    }
    return liveRunOf({runs: await productRuns(tx, product, chain.node, false)});
  });
}
/** Whether a run of this product has ever succeeded: the chain's runs, never every run of the store. */
export async function hasSuccessfulFill(database:FillStateSnapshotDatabase,product:string):Promise<boolean>{return await snapshotRun(here(),database,'hasSuccessfulFill',async tx=>(await productRuns(tx,product)).some(r=>r.state==='succeeded'));}
export async function storeStampIn(tx: SqlExecutor): Promise<string> {
  return await withSpan('graph.fill.stamp', {}, async () => {
    const result = await tx.query<{stamp:string}>("SELECT coalesce(max(recorded_sequence)::text,'-') AS stamp FROM assertion");
    return result.rows[0]?.stamp ?? '-';
  });
}
export async function readStoreStamp(database:FillStateSnapshotDatabase):Promise<string>{return await snapshotRun(here(),database,'readStoreStamp',storeStampIn);}
/** Reuse settlement evidence only while its stamp still holds under the graph write lock. */
export async function lockRunSnapshotIn(tx:SqlExecutor,snapshot:RunStateSnapshot):Promise<boolean>{
  await acquireGraphWriteLock(tx);
  return await storeStampIn(tx)===snapshot.stamp;
}

export async function advanceRunIn(tx:SqlExecutor,options:{readonly runId:string;readonly event:RunEvent;readonly expectedState?:RunState},at=here()):Promise<StoreStep<RunRecord,RunState>>{
    const node=await runNode(tx,options.runId);if(!node)raise(`graph system.run: no run ${options.runId}`);const current=await runRecord(tx,node);
    if(options.expectedState!==undefined&&current.state!==options.expectedState)return {ok:false,record:current,refusal:{code:'fill-run/guard-refused',reason:`${at}: run ${current.runId} is ${current.state}, expected ${options.expectedState}`,state:current.state,event:options.event.type,guard:'expected-state',guards:['expected-state'],transitions:runMachine.from(current.state).filter(t=>t.event===options.event.type).map(t=>t.id)}} as const;
    const step=runMachine.step(current,options.event);if(!step.ok)return {ok:false,record:current,refusal:step.refusal} as const;
    await putTransitionIn(tx,'run',node.uid,changedValues(runValues(current.state,current.context,current.updatedAt),runValues(step.state,step.context,options.event.at)),[],step.transition,current.state,step.state,options.event.type,options.event.at);
    return {ok:true,record:{...current,state:step.state,context:step.context,updatedAt:options.event.at},transition:step.transition,effects:step.effects} as const;
}
export async function advanceRun(database:FillStateDatabase,options:{readonly runId:string;readonly event:RunEvent;readonly expectedState?:RunState}):Promise<StoreStep<RunRecord,RunState>>{
  const at=here();return await run(at,database,`advanceRun(${options.runId})`,tx=>advanceRunIn(tx,options,at),'write');
}

export interface UnitCreateOptions { readonly unitId:string;readonly product:string;readonly runId:string;readonly stageId:string;readonly scopeKey:string;readonly inputsDigest:string;readonly retries:number;readonly at:number; }
export async function createUnitIn(tx:SqlExecutor,options:UnitCreateOptions):Promise<UnitRecord>{
  await acquireGraphWriteLock(tx);
  // Indexed lookup by `unit_name` (value table `<unit_name>_lookup`) instead of scanning every `system.unit` in the store.
  const existing=(await readNamedRecords(tx,'system.unit','unit_name',options.unitId)).filter(r=>r.values['unit_name']===options.unitId&&r.values['product_name']===options.product&&r.values['stage_name']===options.stageId&&r.values['scope']===options.scopeKey).sort((a,b)=>number(b.values['generation'])-number(a.values['generation']))[0];
  if(existing)return await unitRecord(tx,existing);
  const owner=await runNode(tx,options.runId);if(!owner)raise(`graph system.run: no run ${options.runId}`);
  const record:UnitRecord={unitId:options.unitId,product:options.product,runId:options.runId,stageId:options.stageId,scopeKey:options.scopeKey,generation:1,state:'planned',inputsDigest:options.inputsDigest,context:newUnitContext({generation:1,retries:options.retries}),publishedAt:null,staleAt:null,updatedAt:options.at};
  const uid=newUid();await putTransitionIn(tx,'unit',uid,unitValues(record),[fillEdge('system.unit-run','system.unit',uid,'system.run',owner.uid)],FILL_STORE_STEPS.createUnit,'(none)','planned','create',options.at,0);
  (await identitiesIn(tx))?.forget(unitCurrent(options.unitId));return record;
}
export async function readUnitIn(tx:SqlExecutor,unitId:string):Promise<UnitRecord|null>{const node=await unitNode(tx,unitId);return node?await unitRecord(tx,node):null;}
export async function readUnitGenerationIn(tx:SqlExecutor,unitId:string,generation:number):Promise<UnitRecord|null>{const node=await unitNode(tx,unitId,generation);return node?await unitRecord(tx,node):null;}
export async function readUnit(database:FillStateSnapshotDatabase,unitId:string):Promise<UnitRecord|null>{return await snapshotRun(here(),database,`readUnit(${unitId})`,tx=>readUnitIn(tx,unitId));}
async function recordsOfUnits(tx:SqlExecutor,ids:readonly number[],currentOnly:boolean):Promise<UnitRecord[]>{
  const all=await readRecordsIn(tx,'vertex','system.unit',fields.unit,ids);
  // A replacement closes a generation: the link is written once and never withdrawn (`system.unit-replacement`).
  const replaced = currentOnly && all.length > 0 ? new Set((await edgeRowsIn(tx,'system.unit-replacement','from',all.map(row=>row.id))).map(edge=>edge.from)) : new Set<number>();
  return (await unitRecords(tx, all.filter(row=>!replaced.has(row.id)))).sort((a,b)=>byCodePoint(a.unitId,b.unitId)||a.generation-b.generation);
}
/** A run's units, from the run: its own `system.unit-run` edges name them. */
export async function readRunUnitsIn(tx:SqlExecutor,runId:string,currentOnly=true):Promise<readonly UnitRecord[]>{
  const run = await runNode(tx, runId); if (run === undefined) return [];
  return await recordsOfUnits(tx, (await edgeRowsIn(tx,'system.unit-run','to',[run.id])).map(edge=>edge.from), currentOnly);
}
/**
 * The published units a run inherited from earlier runs: the `system.run-inherited-unit` links it holds. A
 * run's own units are its `system.unit-run` edges only, so a reader that must tell a generation this run
 * planned from one it inherited reads both — and never matches an arbitrary published unit by name.
 */
async function runBaselineIdIn(tx: SqlExecutor, runNodeId: number): Promise<string | undefined> {
  const targetIds = (await edgeRowsIn(tx, "system.run-target-run", "to", [runNodeId])).map(edge => edge.from);
  if (targetIds.length === 0) return undefined;
  const rows = await readRecordsIn(tx, "vertex", "system.run-target", ["role", "name"], targetIds);
  const baseline = rows.find(row => row.values["role"] === "baseline-run");
  return baseline === undefined ? undefined : text(baseline.values["name"]);
}

export async function readRunBaselineIdIn(tx: SqlExecutor, runId: string): Promise<string | undefined> {
  const run = await runNode(tx, runId);
  if (run === undefined) return undefined;
  return await runBaselineIdIn(tx, run.id);
}

export async function readRunInheritedUnitsIn(tx:SqlExecutor,runId:string):Promise<readonly UnitRecord[]>{
  const run = await runNode(tx, runId); if (run === undefined) return [];
  const direct = (await edgeRowsIn(tx,"system.run-inherited-unit","from",[run.id])).map(edge=>edge.to);
  if (direct.length > 0) return await recordsOfUnits(tx, direct, false);
  const visited = new Set<string>([runId]);
  let cursor = run;
  for (;;) {
    const baselineRunId = await runBaselineIdIn(tx, cursor.id);
    if (baselineRunId === undefined || visited.has(baselineRunId)) return [];
    visited.add(baselineRunId);
    const baseNode = await runNode(tx, baselineRunId);
    if (baseNode === undefined) return [];
    const ownIds = (await edgeRowsIn(tx, "system.unit-run", "to", [baseNode.id])).map(edge => edge.from);
    const inheritedIds = (await edgeRowsIn(tx, "system.run-inherited-unit", "from", [baseNode.id])).map(edge => edge.to);
    if (ownIds.length > 0 || inheritedIds.length > 0) {
      const [ownUnits, inheritedUnits] = await Promise.all([
        ownIds.length > 0 ? recordsOfUnits(tx, ownIds, false) : Promise.resolve([]),
        inheritedIds.length > 0 ? recordsOfUnits(tx, inheritedIds, false) : Promise.resolve([]),
      ]);
      // Preserve recorded generation identity across subsequent replacements (matching direct inheritance):
      // own units that were published (publishedAt !== null) and all inherited units stay part of completed history;
      // if the baseline run itself replaced an own generation within the same run, keep the highest generation per unit.
      const byUnit = new Map<string, UnitRecord>();
      for (const unit of inheritedUnits) {
        const held = byUnit.get(unit.unitId);
        if (held === undefined || unit.generation > held.generation) byUnit.set(unit.unitId, unit);
      }
      for (const unit of ownUnits) {
        if (unit.publishedAt === null) continue;
        const held = byUnit.get(unit.unitId);
        if (held === undefined || unit.generation > held.generation) byUnit.set(unit.unitId, unit);
      }
      return [...byUnit.values()].sort((a, b) => byCodePoint(a.unitId, b.unitId) || a.generation - b.generation);
    }
    cursor = baseNode;
  }
}
/**
 * The generation in force of each named unit, read in one pass over the names' own lookup values: a
 * reader that knows which units it is about never walks every unit a run holds to find them
 * (`readRunUnitsIn`), and never rescans the name table once per name.
 */
export async function readUnitsNamedIn(tx:SqlExecutor,unitIds:readonly string[]):Promise<readonly UnitRecord[]>{
  const names=[...new Set(unitIds)]; if(names.length===0)return [];
  const table=assertionValueTableName('system.unit','vertex','unit_name');
  const ids=await withSpan('graph.fill.lookup',{'graph.kind':'system.unit'},async()=>(await tx.query<{id:string}>(`SELECT DISTINCT n.id::text AS id FROM "${table}" v
    JOIN assertion_vertex_subject s ON s.assertion_id=v.assertion_id
    JOIN edge e ON e.id=s.subject_edge_id
    JOIN node n ON n.id=e.to_node
    WHERE v.value=ANY($1::text[])`,[names])).rows.map(row=>Number(row.id)));
  return await recordsOfUnits(tx,ids,true);
}
/** A status response reads its run, evidence and chain from one committed snapshot. */
export async function readRunStatusSnapshot(database:FillStateSnapshotDatabase,runId:string,product:string){
 return await snapshotRun(here(),database,`readRunStatusSnapshot(${runId})`,async tx=>{
  const node=await runNode(tx,runId);
  if(node===undefined)return null;
  const all=await readRecordsIn(tx,'vertex','system.unit',fields.unit,(await edgeRowsIn(tx,'system.unit-run','to',[node.id])).map(edge=>edge.from));
  const replaced=new Set((await edgeRowsIn(tx,'system.unit-replacement','from',all.map(row=>row.id))).map(edge=>edge.from));
  const units=(await unitRecords(tx,all.filter(row=>!replaced.has(row.id)))).sort((a,b)=>byCodePoint(a.unitId,b.unitId)||a.generation-b.generation);
  return {run:await runRecord(tx,node),units,producerOutcomes:await readProducerOutcomesIn(tx,{runId},{runNodeId:node.id,units:all}),chain:(await readChainIn(tx,product))?.record??null};
 });
}
/** Follow the sealed edges by node id: an edge names a generation, not the current unit of that name. */
async function waitingChildStatesIn(tx: SqlExecutor, parents: readonly AssertionRecord[], units: readonly AssertionRecord[]): Promise<ReadonlyMap<string, readonly UnitState[]>> {
  const edges = await edgeRowsIn(tx, 'system.unit-parent', 'to', parents.map(row => row.id));
  if (edges.length === 0) return new Map();
  const sealed = new Set((await readRecordsIn(tx, 'edge', 'system.unit-parent', ['sealed_at'], edges.map(edge => edge.id)))
    .filter(edge => edge.values.sealed_at !== undefined).map(edge => edge.id));
  const children = edges.filter(edge => sealed.has(edge.id));
  const unitsById = new Map(units.map(unit => [unit.id, unit]));
  const outsideRun = [...new Set(children.map(edge => edge.from).filter(id => !unitsById.has(id)))];
  for (const unit of await readRecordsIn(tx, 'vertex', 'system.unit', ['state'], outsideRun)) {
    unitsById.set(unit.id, unit);
  }
  const byNode = new Map(parents.map(row => [row.id, [] as UnitState[]]));
  for (const edge of children) {
    const unit = unitsById.get(edge.from);
    if (unit === undefined) raise(`graph system.unit-parent, edge ${edge.id}: sealed child node ${edge.from} is missing`);
    byNode.get(edge.to)!.push(requireState(UNIT_STATES, unit.values.state, 'system.unit', unit.uid));
  }
  return new Map(parents.map(row => [text(row.values.unit_name), byNode.get(row.id)!]));
}

export interface RunStateSnapshot {
  readonly runId: string;
  readonly stamp: string;
  readonly run: RunRecord | null;
  readonly units: readonly UnitRecord[];
  readonly producerOutcomes: readonly ProducerRunOutcome[];
  readonly plans: readonly UnitPlanRecord[];
  /** Exact sealed generations' states, read only for the snapshot the join sweep uses. */
  readonly waitingChildStates?: ReadonlyMap<string, readonly UnitState[]>;
}
/** A pass reuses decoded state only while this committed graph snapshot is unchanged. */
export async function readRunStateSnapshot(database: FillStateSnapshotDatabase, runId: string, options: { readonly previous?: RunStateSnapshot; readonly waitingChildren?: boolean } = {}): Promise<RunStateSnapshot> {
 const { previous, waitingChildren = true } = options;
 return await snapshotRun(here(),database,`readRunStateSnapshot(${runId})`,async tx=>{
  const stamp=await storeStampIn(tx);
  if(previous?.runId===runId&&previous.stamp===stamp&&(!waitingChildren||previous.waitingChildStates!==undefined))return previous;
  const node=await runNode(tx,runId);
  if(node===undefined)return {runId,stamp,run:null,units:[],producerOutcomes:[],plans:[]};
  // Keep all generations for producer completion; only unreplaced generations drive scheduling.
  const all=await readRecordsIn(tx,'vertex','system.unit',[...fields.unit,'plan_stage_name','plan_stage_unit_name','plan_scope','plan_addressed_check','plan_stage_position','plan_position','planned_at'],(await edgeRowsIn(tx,'system.unit-run','to',[node.id])).map(edge=>edge.from));
  const replaced=new Set((await edgeRowsIn(tx,'system.unit-replacement','from',all.map(row=>row.id))).map(edge=>edge.from));
  const current=all.filter(row=>!replaced.has(row.id));
  const units=current.map(row=>decodeUnitRecord(row,node)).sort((a,b)=>byCodePoint(a.unitId,b.unitId)||a.generation-b.generation);
  const waiting = waitingChildren ? { waitingChildStates: await waitingChildStatesIn(tx, current.filter(row => row.values.state === 'waiting_children'), all) } : {};
  return {runId,stamp,run:await runRecord(tx,node),units,producerOutcomes:await readProducerOutcomesIn(tx,{runId},{runNodeId:node.id,units:all}),plans:await readRunPlansIn(tx,runId,{},current),...waiting};
 });
}
export async function readRunUnits(database:FillStateSnapshotDatabase,runId:string):Promise<readonly UnitRecord[]>{return await snapshotRun(here(),database,`readRunUnits(${runId})`,tx=>readRunUnitsIn(tx,runId));}
export async function readRunUnitHistory(database:FillStateSnapshotDatabase,runId:string):Promise<readonly UnitRecord[]>{return await snapshotRun(here(),database,`readRunUnitHistory(${runId})`,tx=>readRunUnitsIn(tx,runId,false));}
/**
 * A product's unreplaced units in one state (optionally scoped to a set of stages), resolved through
 * the standard `system.unit` value tables (`stage_name`, `product_name`, `state`) and excluding
 * `system.unit-replacement` before reading unit fields or runs. Preserves lookup by the unit's stored
 * `product_name`, current-generation selection, snapshot visibility, and code-point + generation order.
 */
export async function readProductUnits(
  database: FillStateSnapshotDatabase,
  options: { readonly product: string; readonly state: UnitState; readonly stages?: readonly string[] },
): Promise<readonly UnitRecord[]> {
  const stageList = options.stages === undefined ? undefined : [...new Set(options.stages)];
  if (stageList !== undefined && stageList.length === 0) return [];
  return await snapshotRun(here(), database, `readProductUnits(${options.product})`, async tx => {
    const productTable = assertionValueTableName('system.unit', 'vertex', 'product_name');
    const stateTable = assertionValueTableName('system.unit', 'vertex', 'state');
    const stageTable = assertionValueTableName('system.unit', 'vertex', 'stage_name');
    const held = await withSpan('graph.fill.lookup', { 'graph.kind': 'system.unit' }, async () =>
      await tx.query<{ id: string; uid: string; key: Record<string, unknown> }>(
        stageList === undefined
          ? `SELECT DISTINCT n.id::text AS id, n.uid::text AS uid, n.key
             FROM "${productTable}" pv
             JOIN assertion_vertex_subject ps ON ps.assertion_id = pv.assertion_id
             JOIN edge pe ON pe.id = ps.subject_edge_id
             JOIN node n ON n.id = pe.to_node
             WHERE pv.value = $1
               AND EXISTS (
                 SELECT 1
                 FROM "${stateTable}" stv
                 JOIN assertion_vertex_subject sts ON sts.assertion_id = stv.assertion_id
                 JOIN edge ste ON ste.id = sts.subject_edge_id
                 WHERE ste.to_node = n.id AND stv.value = $2
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM edge rep
                 WHERE rep.from_node = n.id
                   AND rep.entity_id = (SELECT id FROM entity WHERE name = 'system.unit-replacement')
               )`
          : `SELECT DISTINCT n.id::text AS id, n.uid::text AS uid, n.key
             FROM "${stageTable}" sv
             JOIN assertion_vertex_subject ss ON ss.assertion_id = sv.assertion_id
             JOIN edge se ON se.id = ss.subject_edge_id
             JOIN node n ON n.id = se.to_node
             WHERE sv.value = ANY($3::text[])
               AND EXISTS (
                 SELECT 1
                 FROM "${productTable}" pv
                 JOIN assertion_vertex_subject ps ON ps.assertion_id = pv.assertion_id
                 JOIN edge pe ON pe.id = ps.subject_edge_id
                 WHERE pe.to_node = n.id AND pv.value = $1
               )
               AND EXISTS (
                 SELECT 1
                 FROM "${stateTable}" stv
                 JOIN assertion_vertex_subject sts ON sts.assertion_id = stv.assertion_id
                 JOIN edge ste ON ste.id = sts.subject_edge_id
                 WHERE ste.to_node = n.id AND stv.value = $2
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM edge rep
                 WHERE rep.from_node = n.id
                   AND rep.entity_id = (SELECT id FROM entity WHERE name = 'system.unit-replacement')
               )`,
        stageList === undefined ? [options.product, options.state] : [options.product, options.state, stageList],
      ),
    );
    const current: Identity[] = held.rows.map(row => ({ id: Number(row.id), uid: row.uid, key: row.key }));
    if (current.length === 0) return [];
    const stageSet = stageList === undefined ? undefined : new Set(stageList);
    const matching = (await readAssertions(tx, 'vertex', 'system.unit', fields.unit, { ...fillStateSelection, identities: current }))
      .filter(row =>
        row.values['product_name'] === options.product
        && row.values['state'] === options.state
        && (stageSet === undefined || stageSet.has(text(row.values['stage_name']))),
      );
    return (await unitRecords(tx, matching))
      .sort((a, b) => byCodePoint(a.unitId, b.unitId) || a.generation - b.generation);
  });
}
export async function advanceUnitIn(tx:SqlExecutor,options:{readonly unitId:string;readonly event:UnitAdvanceEvent;readonly actingRunId?:string;readonly trackChangeHistory?:true;readonly hasTrackedReads?:boolean},context?:GraphWriteContext):Promise<StoreStep<UnitRecord,UnitState>>{
  await acquireGraphWriteLock(tx);
  const node=await unitNode(tx,options.unitId);if(!node)raise(`graph system.unit: no unit ${options.unitId}`);
  const current=await unitRecord(tx,node),event=options.event as UnitEvent;
  // A published generation is not an attempt of its run still in flight: it is the immutable record of what that run
  // published, and the invalidate that marks it stale and links its replacement is its only outgoing transition. A run
  // that ended failed or cancelled therefore keeps refusing every execution step of the units it left live, while the
  // invalidate of what it published is the step a run still standing takes, so what it published is not deadlocked on
  // and a run that ended marks nothing stale after its own end either (ALX-2098, madarch-47vw.10).
  const publishedStale=current.state==='published'&&event.type==='invalidate';
  if(event.type!=='cancel'){
    // A publication is invalidated under the run that does it — the run planning the unit, sweeping it or guarding its
    // stage — never under the run that published it, which stands ended by the time another fill replaces it. A step of
    // a generation the run left live stays the run's own to revoke, so an ended run refuses it whatever run asks.
    const askingRunId=publishedStale?(options.actingRunId??current.runId):current.runId;
    const authority=await readRunIn(tx,askingRunId);
    if(authority&&['cancelling','cancelled','failed'].includes(authority.state)){
      if(!publishedStale)return {ok:false,record:current,refusal:{code:'fill-unit/no-transition',reason:`fill-unit: the run of unit "${options.unitId}" generation ${String(current.generation)} is ${authority.state}, which revoked the authority of the units it planned, so "${event.type}" is not taken; the cancel is the step such a run's units take`,state:current.state,event:event.type,guard:null,guards:[],transitions:[]}};
      return {ok:false,record:current,refusal:{code:'fill-unit/no-transition',reason:`fill-unit: the run "${askingRunId}" that would mark unit "${options.unitId}" generation ${String(current.generation)} stale stands ${authority.state}, so "${event.type}" is not taken: a run that ended marks nothing stale and replaces nothing after its own end, and a later run invalidates the publication under itself`,state:current.state,event:event.type,guard:null,guards:[],transitions:[]}};
    }
  }
  const step=unitMachine.step(current,event);if(!step.ok)return {ok:false,record:current,refusal:step.refusal};
  const record:UnitRecord={...current,state:step.state,context:step.context,publishedAt:step.state==='published'?event.at:current.publishedAt,staleAt:step.state==='stale'?event.at:current.staleAt,updatedAt:event.at};
  const occurrence=event.type==='start'&&options.trackChangeHistory ? { type: event.type, cause: CHANGE_HISTORY_START } : event.type;
  const changes = changedValues(unitValues(current), unitValues(record));
  if (step.state === 'published') {
    const hasReads = options.hasTrackedReads ?? (await withSpan('graph.fill.lookup', { 'graph.kind': 'system.tracked-read' }, async () =>
      (await tx.query<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM edge WHERE to_node = $1::bigint AND entity_id = (SELECT id FROM entity WHERE name = $2)) AS ok`,
        [node.id, 'system.tracked-read-unit'],
      )).rows[0]?.ok === true,
    ));
    if (!hasReads) changes['untracked_reads'] = untrackedReadsKey(current.product, current.stageId);
  }
  await putTransitionIn(tx,'unit',node.uid,changes,[],step.transition,current.state,step.state,occurrence,event.at,step.context.fence,context);
  return {ok:true,record,transition:step.transition,effects:step.effects};
}
interface ReplacementOptions {readonly unitId:string;readonly runId:string;readonly inputsDigest:string;readonly retries:number;readonly at:number;}
async function replaceIn(tx:SqlExecutor,options:ReplacementOptions,retry:boolean):Promise<StoreStep<UnitRecord,UnitState>>{
  await acquireGraphWriteLock(tx);
  const node=await unitNode(tx,options.unitId);if(!node)raise(`graph system.unit: no unit ${options.unitId}`);const current=await unitRecord(tx,node);
  if(retry?!RETRYABLE_UNIT_STATES.includes(current.state):current.state!=='stale')return {ok:false,record:current,refusal:{code:retry?'fill-store/unit-not-retryable':'fill-store/unit-not-replaceable',reason:retry?`fill-unit: unit "${current.unitId}" stands ${current.state}; a generation is retried only from ${RETRYABLE_UNIT_STATES.join(', ')}, and a ${current.state} one stays as its record`:`fill-unit: unit "${current.unitId}" is ${current.state}; only a stale generation is replaced, and a ${current.state} one stays as its record`,state:current.state,event:retry?'retry-generation':'open-generation',guard:null,guards:[],transitions:[]}} as const;
  // The generation a replacement opens belongs to the run that opens it, and a run that ended opens nothing: the step
  // that asked for it may have read the generation before its own cancellation landed, so the authority the write
  // stands under is read here, inside the write's own transaction (ALX-2098, madarch-47vw.10).
  const actingRun=await readRunIn(tx,options.runId);
  if(actingRun&&['cancelling','cancelled','failed'].includes(actingRun.state))return {ok:false,record:current,refusal:{code:'fill-unit/no-transition',reason:`fill-unit: the run "${options.runId}" that would open generation ${String(current.generation+1)} of unit "${current.unitId}" stands ${actingRun.state}, so the ${retry?'retry':'replacement'} is not taken: a run that ended plans nothing under itself, and a later run opens the generation over what it left`,state:current.state,event:retry?'retry-generation':'open-generation',guard:null,guards:[],transitions:[]}} as const;
  const generation=current.generation+1;if(!retry&&current.context.replacedBy!==null&&current.context.replacedBy!==generation)raise(`graph system.unit, vertex ${node.uid}: invalid replacement generation ${current.context.replacedBy}`);
  const owner=await runNode(tx,options.runId);if(!owner)raise(`graph system.run: no run ${options.runId}`);
  const record:UnitRecord={...current,runId:options.runId,generation,state:'planned',inputsDigest:options.inputsDigest,context:newUnitContext({generation,retries:options.retries,fence:current.context.fence}),publishedAt:null,staleAt:null,updatedAt:options.at};
  const uid=newUid(),transition=retry?FILL_STORE_STEPS.retryGeneration:FILL_STORE_STEPS.openGeneration;
  await putTransitionIn(tx,'unit',uid,unitValues(record),[fillEdge('system.unit-run','system.unit',uid,'system.run',owner.uid),fillEdge('system.unit-replacement','system.unit',node.uid,'system.unit',uid)],transition,current.state,'planned',retry?'retry-generation':'open-generation',options.at,record.context.fence);
  // The name now stands on the generation this write opened: a remembered one would be the generation it replaced.
  (await identitiesIn(tx))?.forget(unitCurrent(options.unitId));
  return {ok:true,record,transition,effects:[]} as const;
}
export async function replaceStaleGenerationIn(tx:SqlExecutor,options:ReplacementOptions):Promise<StoreStep<UnitRecord,UnitState>>{return await replaceIn(tx,options,false);}
export async function retryGenerationIn(tx:SqlExecutor,options:ReplacementOptions):Promise<StoreStep<UnitRecord,UnitState>>{return await replaceIn(tx,options,true);}

/**
 * Whether the product store holds a fill run where the file kind has not finished cleanly
 * for the latest repository pin update (e.g. stopped, partial, failed, or repository updated without file completion).
 */
export async function readPinnedTextFillIncompleteIn(
  tx: SqlExecutor, product: string, fileKind: string, repositoryKind?: string,
): Promise<boolean> {
 return await withSpan('graph.fill.readPinnedTextFillIncomplete', {}, async () => {
  const hasRun = (await tx.query<{ ok: boolean }>("SELECT exists(SELECT 1 FROM entity WHERE sort='node' AND name='system.run') AS ok")).rows[0]?.ok === true;
  if (!hasRun) return false;
  const chain = await readChainIn(tx, product);
  const entries = (await productRunEntries(tx, product, chain?.node ?? null, false))
    .sort((left, right) => newest(left.record, right.record));
  if (entries.length === 0) return false;

  const isFileUnit = (unit: Pick<UnitRecord, 'unitId' | 'scopeKey'>): boolean =>
    unit.scopeKey === fileKind || unit.unitId.endsWith(`:${fileKind}`) || unit.unitId.includes(`:${fileKind}#`) || unit.unitId.includes(`:${fileKind}@`);
  const isRepoUnit = (unit: Pick<UnitRecord, 'unitId' | 'scopeKey'>): boolean =>
    repositoryKind !== undefined && (unit.scopeKey === repositoryKind || unit.unitId.endsWith(`:${repositoryKind}`) || unit.unitId.includes(`:${repositoryKind}#`) || unit.unitId.includes(`:${repositoryKind}@`));
  const isUnitComplete = (unit: UnitRecord, all: readonly UnitRecord[]): boolean =>
    unit.state === 'published' ||
    (unit.state === 'stale' && all.some(other => other.unitId === unit.unitId && other.generation > unit.generation));

  // Batch-load only file/repository units across the product's run history in constant SQL statements (never one query per run).
  const runIds = entries.map(entry => entry.row.id);
  const scopes = [...new Set([fileKind, ...(repositoryKind === undefined ? [] : [repositoryKind])])];
  const scopeTable = assertionValueTableName('system.unit', 'vertex', 'scope');
  const nameTable = assertionValueTableName('system.unit', 'vertex', 'unit_name');
  const matchedLinks = (await tx.query<{ unit_id: string; run_id: string }>(`
    WITH links AS (
      SELECT from_node AS unit_id, to_node AS run_id
      FROM edge
      WHERE to_node = ANY($1::bigint[])
        AND entity_id = (SELECT id FROM entity WHERE name = 'system.unit-run' AND sort = 'edge')
    )
    SELECT DISTINCT l.unit_id::text AS unit_id, l.run_id::text AS run_id
    FROM links l
    WHERE EXISTS (
      SELECT 1 FROM "${scopeTable}" v
      JOIN assertion_vertex_subject s ON s.assertion_id = v.assertion_id
      JOIN edge se ON se.id = s.subject_edge_id
      WHERE se.to_node = l.unit_id AND v.value = ANY($2::text[])
    ) OR EXISTS (
      SELECT 1 FROM "${nameTable}" v
      JOIN assertion_vertex_subject s ON s.assertion_id = v.assertion_id
      JOIN edge se ON se.id = s.subject_edge_id
      CROSS JOIN unnest($2::text[]) wanted(k)
      WHERE se.to_node = l.unit_id AND (
        v.value = wanted.k
        OR right(v.value, length(wanted.k) + 1) = ':' || wanted.k
        OR strpos(v.value, ':' || wanted.k || '#') > 0
        OR strpos(v.value, ':' || wanted.k || '@') > 0
      )
    )
  `, [runIds, scopes])).rows;

  const uniqueUnitIds = [...new Set(matchedLinks.map(link => Number(link.unit_id)))];
  if (uniqueUnitIds.length === 0) return false;
  const runById = new Map(entries.map(entry => [entry.row.id, entry.row]));
  const rawUnits = await readRecordsIn(tx, 'vertex', 'system.unit', fields.unit, uniqueUnitIds);
  const replaced = rawUnits.length === 0
    ? new Set<number>()
    : new Set((await edgeRowsIn(tx, 'system.unit-replacement', 'from', rawUnits.map(row => row.id))).map(edge => edge.from));
  const unitRunMap = new Map<number, number>();
  for (const link of matchedLinks) {
    const unitId = Number(link.unit_id);
    if (!unitRunMap.has(unitId)) unitRunMap.set(unitId, Number(link.run_id));
  }
  const unitsByRun = new Map<number, UnitRecord[]>();
  for (const row of rawUnits) {
    if (replaced.has(row.id)) continue;
    const ownerId = unitRunMap.get(row.id);
    if (ownerId === undefined) continue;
    const decoded = decodeUnitRecord(row, runById.get(ownerId));
    const list = unitsByRun.get(ownerId) ?? [];
    list.push(decoded);
    unitsByRun.set(ownerId, list);
  }

  for (const entry of entries) {
    const run = entry.record;
    const units = unitsByRun.get(entry.row.id) ?? [];
    const fileUnits = units.filter(isFileUnit);
    const repoPub = repositoryKind !== undefined && units.some(unit => isRepoUnit(unit) && unit.state === 'published');
    if (fileUnits.length === 0 && !repoPub) continue;
    if (fileUnits.some(unit => !isUnitComplete(unit, fileUnits))) return true;
    if (fileUnits.length > 0 && run.state !== 'succeeded' && run.state !== 'running') return true;
    if (repoPub && fileUnits.length === 0) return true;
    // A single-vertex repair of code.file does not establish whole-pin file coverage.
    const vertexScoped = fileUnits.some(unit => unit.unitId.includes('@'))
      || (entry.row.values['has_selection'] === true && (await selection(tx, entry.row))?.vertex !== undefined);
    if (vertexScoped) continue;
    if (fileUnits.length > 0 && (run.state === 'succeeded' || run.state === 'running')) return false;
  }
  return false;
 });
}

/** The most recent run of one product other than `excludeRunId`, or null when none stands. */
export async function readLatestPriorRun(
  database: FillStateSnapshotDatabase,
  product: string,
  excludeRunId: string,
): Promise<RunRecord | null> {
  return await snapshotRun(here(), database, `readLatestPriorRun(${product})`, async tx => {
    const runs = (await productRuns(tx, product)).sort(newest);
    return runs.find(run => run.runId !== excludeRunId) ?? null;
  });
}

/** The earliest recorded_sequence of assertions attached to one run node, or "0" when none stands. */
export async function readRunStartSequence(
  database: FillStateSnapshotDatabase,
  runId: string,
): Promise<string> {
  return await snapshotRun(here(), database, `readRunStartSequence(${runId})`, async tx => {
    const node = await runNode(tx, runId);
    if (node === undefined) return "0";
    const row = await withSpan("graph.fill.sequence", {}, async () =>
      (await tx.query<{ seq: string }>(
        `SELECT coalesce(min(a.recorded_sequence), 0)::text AS seq
         FROM assertion_vertex_subject avs
         JOIN edge e ON e.id = avs.subject_edge_id
         JOIN assertion a ON a.assertion_id = avs.assertion_id
         WHERE e.to_node = $1::bigint`,
        [node.id],
      )).rows[0],
    );
    return row?.seq ?? "0";
  });
}

/**
 * Whether any graph assertion outside the current run opening control records was written after
 * `previousRunId` reached its latest state. Conservative: returns true whenever any doubt exists.
 */
export async function hasGraphMutationSinceRunIn(
  tx: SqlExecutor,
  options: { readonly previousRunId: string; readonly currentRunId: string; readonly product: string },
): Promise<boolean> {
  const prevNode = await runNode(tx, options.previousRunId);
  const currNode = await runNode(tx, options.currentRunId);
  if (prevNode === undefined || currNode === undefined) return true;
  const prevSeqRow = await withSpan("graph.fill.sequence", {}, async () =>
    (await tx.query<{ seq: string }>(
      `SELECT coalesce(max(a.recorded_sequence), 0)::text AS seq
       FROM assertion_vertex_subject avs
       JOIN edge e ON e.id = avs.subject_edge_id
       JOIN assertion a ON a.assertion_id = avs.assertion_id
       WHERE e.to_node = $1::bigint`,
      [prevNode.id],
    )).rows[0],
  );
  const prevSeq = prevSeqRow?.seq ?? "0";
  if (prevSeq === "0") return true;
  const chain = await readChainIn(tx, options.product);
  const chainId = chain?.node.id ?? -1;
  const mutated = await withSpan("graph.fill.mutationCheck", {}, async () =>
    (await tx.query<{ hit: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM assertion a
         JOIN assertion_vertex_subject avs ON avs.assertion_id = a.assertion_id
         JOIN edge se ON se.id = avs.subject_edge_id
         JOIN node n ON n.id = se.to_node
         JOIN entity k ON k.id = n.entity_id
         WHERE a.recorded_sequence > $1::bigint
           AND NOT (
             (k.name = $4 AND n.id = $3::bigint)
             OR (k.name = $5 AND n.id = $2::bigint)
             OR k.name = ANY($6::text[])
           )
       ) OR EXISTS (
         SELECT 1
         FROM assertion a
         JOIN assertion_edge_subject aes ON aes.assertion_id = a.assertion_id
         JOIN edge e ON e.id = aes.edge_id
         JOIN entity k ON k.id = e.entity_id
         WHERE a.recorded_sequence > $1::bigint
           AND NOT (k.name = ANY($7::text[]))
       ) AS hit`,
      [
        prevSeq,
        currNode.id,
        chainId,
        "system.chain",
        "system.run",
        ["system.run-target", "system.progress", "system.fill-transition", "system.operation"],
        [
          "system.run-target-run",
          "system.progress-run",
          "system.fill-transition-subject",
          "system.operation-author",
          "system.operation-unit",
          "system.chain-run",
          "system.chain-active-run",
          "system.run-selection-run",
        ],
      ],
    )).rows[0]?.hit ?? true,
  );
  return Boolean(mutated);
}

const UNRESTRICTED_DEPENDENCY_KEY = "*";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Canonical inverted-index key for one non-empty point read on `(kind, key)`. */
function dependencyTargetKey(kind: string, key: Record<string, unknown>): string {
  return `target:${kind}:${canonicalJson(key)}`;
}

/** Canonical lookup key for a published unit that recorded zero tracked reads. */
function untrackedReadsKey(product: string, stageId: string): string {
  return canonicalJson([product, stageId]);
}

/**
 * Computes the indexed dependency key for a recorded read.
 * Empty reads (`members === 0`), pinned-file `span` reads, multi-target `plugin.values`, and
 * all broad/unparseable reads map to `"*"` so they are always replayed conservatively.
 */
export function trackedReadDependencyKey(query: string, members: number): string {
  if (members === 0) return UNRESTRICTED_DEPENDENCY_KEY;
  if (!query.startsWith("{")) return UNRESTRICTED_DEPENDENCY_KEY;
  let parsed: unknown;
  try { parsed = JSON.parse(query); } catch { return UNRESTRICTED_DEPENDENCY_KEY; }
  if (!isPlainObject(parsed) || parsed["read"] !== "plugin") return UNRESTRICTED_DEPENDENCY_KEY;
  const method = parsed["method"];
  const args = parsed["args"];
  if (!Array.isArray(args)) return UNRESTRICTED_DEPENDENCY_KEY;
  if ((method === "value" || method === "valueWithAssertion") && typeof args[0] === "string" && isPlainObject(args[1])) {
    return dependencyTargetKey(args[0], args[1]);
  }
  if (method === "values" && Array.isArray(args[0]) && args[0].length === 1) {
    const item = args[0][0];
    if (isPlainObject(item) && typeof item["kind"] === "string" && isPlainObject(item["key"])) {
      return dependencyTargetKey(item["kind"], item["key"]);
    }
  }
  return UNRESTRICTED_DEPENDENCY_KEY;
}

/** Non-system graph facts touched (asserted or retracted) after a recorded_sequence watermark. */
export interface GraphDelta {
  readonly hasDomainWrites: boolean;
  readonly vertexTargets: readonly { readonly kind: string; readonly key: Record<string, unknown> }[];
}

/** Reads the exact non-system vertex keys touched since `sinceSequence`. */
export async function readGraphDeltaSince(
  database: FillStateSnapshotDatabase,
  sinceSequence: string,
): Promise<GraphDelta> {
  const seq = sinceSequence === "-" ? "0" : sinceSequence;
  return await snapshotRun(here(), database, `readGraphDeltaSince(${seq})`, async tx => {
    const rows = await withSpan("graph.fill.delta", {}, async () =>
      (await tx.query<{ kind: string; key: Record<string, unknown> }>(
        `WITH recent AS (
           SELECT assertion_id FROM assertion WHERE recorded_sequence > $1::bigint
         ),
         direct_vertices AS (
           SELECT n.id, k.name AS kind, n.key
           FROM recent r
           JOIN assertion_vertex_subject avs ON avs.assertion_id = r.assertion_id
           JOIN edge se ON se.id = avs.subject_edge_id
           JOIN node n ON n.id = se.to_node
           JOIN entity k ON k.id = n.entity_id
           WHERE k.name NOT LIKE $2 AND k.name NOT LIKE $3
         ),
         edge_endpoints AS (
           SELECT n.id, nk.name AS kind, n.key
           FROM recent r
           JOIN assertion_edge_subject aes ON aes.assertion_id = r.assertion_id
           JOIN edge e ON e.id = aes.edge_id
           JOIN entity ek ON ek.id = e.entity_id
           JOIN node n ON n.id IN (e.from_node, e.to_node)
           JOIN entity nk ON nk.id = n.entity_id
           WHERE ek.name NOT LIKE $2 AND ek.name NOT LIKE $3
             AND nk.name NOT LIKE $2 AND nk.name NOT LIKE $3
         )
         SELECT DISTINCT kind, key FROM (
           SELECT kind, key FROM direct_vertices
           UNION ALL
           SELECT kind, key FROM edge_endpoints
         ) touched`,
        [seq, "system.%", "manifest.%"],
      )).rows,
    );
    return {
      hasDomainWrites: rows.length > 0,
      vertexTargets: rows,
    };
  });
}

function buildAffectedProductUnitsSql(options: {
  readonly product: string;
  readonly stages: readonly string[];
  readonly delta: GraphDelta;
}): { readonly sql: string; readonly params: readonly unknown[] } {
  const depKeyTable = assertionValueTableName("system.tracked-read", "vertex", "dependency_key");
  const untrackedTable = assertionValueTableName("system.unit", "vertex", "untracked_reads");
  const wantedDepKeys = [
    UNRESTRICTED_DEPENDENCY_KEY,
    ...new Set(options.delta.vertexTargets.map(target => dependencyTargetKey(target.kind, target.key))),
  ];
  const untrackedKeys = options.stages.map(stageId => untrackedReadsKey(options.product, stageId));
  const sql = `WITH tracked_edge_kind AS MATERIALIZED (
         SELECT id FROM entity WHERE name = $2
       ),
       replacement_edge_kind AS MATERIALIZED (
         SELECT id FROM entity WHERE name = $4
       ),
       matched_read_units AS (
         SELECT DISTINCT re.to_node AS id
         FROM unnest($1::text[]) AS wanted(val)
         JOIN "${depKeyTable}" dv ON dv.value = wanted.val
         JOIN assertion_vertex_subject dvs ON dvs.assertion_id = dv.assertion_id
         JOIN edge de ON de.id = dvs.subject_edge_id
         JOIN edge re ON re.from_node = de.to_node
           AND re.entity_id = (SELECT id FROM tracked_edge_kind)
       ),
       untracked_units AS (
         SELECT DISTINCT ue.to_node AS id
         FROM unnest($3::text[]) AS uw(val)
         JOIN "${untrackedTable}" uv ON uv.value = uw.val
         JOIN assertion_vertex_subject uvs ON uvs.assertion_id = uv.assertion_id
         JOIN edge ue ON ue.id = uvs.subject_edge_id
       ),
       candidate_ids AS MATERIALIZED (
         SELECT id FROM matched_read_units
         UNION
         SELECT id FROM untracked_units
       )
       SELECT n.id::text AS id, n.uid::text AS uid, n.key
       FROM candidate_ids c
       JOIN node n ON n.id = c.id
       WHERE NOT EXISTS (
         SELECT 1 FROM edge rep
         WHERE rep.from_node = n.id
           AND rep.entity_id = (SELECT id FROM replacement_edge_kind)
       )`;
  return {
    sql,
    params: [
      wantedDepKeys,
      "system.tracked-read-unit",
      untrackedKeys,
      "system.unit-replacement",
    ],
  };
}

/**
 * Published generations of `stages` for `product` that can be reached by `delta`:
 * starts from the indexed `dependency_key` lookup (exact delta targets plus `"*"` for empty, span,
 * and broad reads) unioned with the indexed `untracked_reads` lookup (zero-read units), so PostgreSQL
 * processes rows proportional to the delta and unrestricted reads rather than total unaffected consumers.
 * Conservatively falls back to `readProductUnits` on pre-index stores that have tracked reads without
 * indexed `dependency_key` entries.
 */
export async function readAffectedProductUnits(
  database: FillStateSnapshotDatabase,
  options: { readonly product: string; readonly state: UnitState; readonly stages: readonly string[]; readonly delta: GraphDelta },
): Promise<readonly UnitRecord[]> {
  const stageList = [...new Set(options.stages)];
  if (stageList.length === 0) return [];
  const depKeyTable = assertionValueTableName("system.tracked-read", "vertex", "dependency_key");
  const legacyUnindexed = await snapshotRun(here(), database, `checkDepKeyIndex(${options.product})`, async tx => {
    const row = await withSpan("graph.fill.lookup", { "graph.kind": "system.tracked-read" }, async () =>
      (await tx.query<{ fallback: boolean }>(
        `SELECT (
           NOT EXISTS (SELECT 1 FROM "${depKeyTable}" LIMIT 1)
           AND EXISTS (SELECT 1 FROM edge WHERE entity_id = (SELECT id FROM entity WHERE name = $1) LIMIT 1)
         ) AS fallback`,
        ["system.tracked-read-unit"],
      )).rows[0],
    );
    return row?.fallback === true;
  });
  if (legacyUnindexed) {
    return await readProductUnits(database, { product: options.product, state: options.state, stages: stageList });
  }
  const { sql, params } = buildAffectedProductUnitsSql({ ...options, stages: stageList });
  return await snapshotRun(here(), database, `readAffectedProductUnits(${options.product})`, async tx => {
    const held = await withSpan("graph.fill.lookup", { "graph.kind": "system.unit" }, async () =>
      await tx.query<{ id: string; uid: string; key: Record<string, unknown> }>(sql, params),
    );
    const current: Identity[] = held.rows.map(row => ({ id: Number(row.id), uid: row.uid, key: row.key }));
    if (current.length === 0) return [];
    const stageSet = new Set(stageList);
    const matching = (await readAssertions(tx, "vertex", "system.unit", fields.unit, { ...fillStateSelection, identities: current }))
      .filter(row =>
        row.values["product_name"] === options.product
        && row.values["state"] === options.state
        && stageSet.has(text(row.values["stage_name"])),
      );
    return (await unitRecords(tx, matching))
      .sort((a, b) => byCodePoint(a.unitId, b.unitId) || a.generation - b.generation);
  });
}
