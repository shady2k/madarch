import { addressedCheckPlan, type AddressedCheckPlan } from '../model/fill-addressed-check.js';
/** Typed orchestration records in the one graph. */
import { AGENT_RETIREMENTS_GROUP } from './graph-writes.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { OuterTransaction } from '../history-types.js';
import type { FillRun } from '../product/fill-runtime.js';
import { canonicalJsonDigest } from '../model/canonical.js';
import { byCodePoint } from '../model/order.js';
import { raise, here, withLocation } from '../fill/fsm-core.js';
import { withSpan } from '../obs/trace.js';
import { FACT_RANK_FIELDS } from '../fill/facts.js';
import { advanceRun, advanceRunIn, edgeRowsIn, fillStateSelection, readRecordsIn, readRun, readRunGraphUidIn, readRunIn, readRunNodeIn, readUnitGraphUidIn, readUnitsNamedIn, trackedReadDependencyKey, type FillStateDatabase, type FillStateSnapshotDatabase } from './fill-state.js';
import { isFinalUnitState, UNIT_STATES } from '../fill/fsm.js';
import type { RunJobState } from '../fill/queue.js';
import { readKindAssertions as readSelectedKindAssertions, type AssertionRecord } from './records.js';
import { EMPTY_CONTRACT, type GraphContract } from './contract.js';
import { startupBinding } from './manifest-publication.js';
import { bookkeepingKindNames, CHANGE_HISTORY_VERSION, SYSTEM_QUESTION, withAssertionContract } from './system-contract.js';
import { withManifestContract } from './manifest-contract.js';
import { publishGraphDrafts, acquireGraphWriteLock, bindWriteCapability, type WriteCapability } from './write.js';
import { newUid } from './uid.js';
import { activeFillSubjectsSql, assertionSelectionSql, loadAssertionsBatch, selectedVertexValuesSql, type StoredAssertion } from './assertion-read.js';
import { assertionValueTableName } from './contract.js';
import { readProducerOutcomesIn } from './producer-outcomes.js';
import { canonicalAssertionValue, selectAssertions } from './assertion-selection.js';
import { producerClean } from '../fill/producer-outcomes.js';
const contract = withAssertionContract(withManifestContract(EMPTY_CONTRACT));
const transactionBindings=new WeakMap<SqlExecutor,{contract:GraphContract;binding:WriteCapability}>();
async function orchestrationBinding(tx:SqlExecutor):Promise<{contract:GraphContract;binding:WriteCapability}>{
 let held=transactionBindings.get(tx);
 if(!held){held=await startupBinding(tx,contract,'fill-orchestration');transactionBindings.set(tx,held);}
 bindWriteCapability(tx,held.binding);
 return held;
}
export type OrchestratorDatabase = FillStateDatabase;
async function transaction<R>(database:OrchestratorDatabase,kind:'write',work:(tx:OuterTransaction)=>Promise<R>):Promise<R>{
 const site=here();
 return withSpan('graph.orchestration.transaction',{'orchestration.kind':kind},()=>withLocation(site,'orchestration metadata',['node','edge','assertion'],()=>database.transaction(kind,async tx=>{
  if(kind==='write'){
   await acquireGraphWriteLock(tx);
  }
  const result=await work(tx);
  return result;
 })));
}
export async function snapshotTransaction<R>(database:FillStateSnapshotDatabase,work:(tx:OuterTransaction)=>Promise<R>):Promise<R>{
 const site=here();
 return withSpan('graph.orchestration.snapshot',{},()=>withLocation(site,'orchestration metadata',['node','edge','assertion'],()=>database.transaction('snapshot',work)));
}
export function writeOrchestration<R>(database:OrchestratorDatabase,work:(tx:OuterTransaction)=>Promise<R>):Promise<R>{
 return transaction(database,'write',work);
}
export async function createOrchestratorSchema(database: FillStateSnapshotDatabase): Promise<void> {
  return await withSpan('graph.orchestration.schema', {}, async () => {
    await snapshotTransaction(database, async tx => { await tx.query('SELECT 1 FROM assertion LIMIT 0'); });
  });
}
function membershipValue(value: unknown, path: string): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'undefined') return { absent: true };
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? { invalid: 'date' } : value.toISOString();
  if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString('hex') };
  if (Array.isArray(value)) return value.map((entry, index) => membershipValue(entry, `${path}[${index}]`));
  if (typeof value === 'object') {
    const fields = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(fields).sort(byCodePoint)) {
      if (RANK_FIELD_NAMES.has(key)) continue;
      out[key] = membershipValue(fields[key], `${path}.${key}`);
    }
    return out;
  }
  raise(`a read answered ${typeof value} at ${path}, which no membership digest can hold: a query answers rows of plain values, and a value two digests cannot tell apart would hide a read that moved`);
}

/**
 * The fields a fact's own value holds as one measurement of the whole graph
 * rather than as an observation of the node (`FACT_RANK_FIELDS`, madarch-tzte.21.7):
 * the rank stage 5's PageRank measures over a repository. A read that answered
 * one of them is not stale because the measurement moved — the read was about the
 * node, not about the number a later run gave it — so the membership digest
 * leaves these names out, and a re-ranking makes no unit that read a file or a
 * symbol out of date. Only a rank is left out: a module's `members` moves when
 * the tree moves, which is what a read of that module is about. The names come
 * from the schema, so the kinds that declare a rank are the one place that says
 * which names are ranks; the digest sees plain rows and not facts, so it reads
 * the name.
 */
const RANK_FIELD_NAMES: ReadonlySet<string> = new Set(Object.values(FACT_RANK_FIELDS).flatMap((fields) => [...(fields ?? [])]));

/**
 * The digest of one read's answer: the membership of the rows it answered, in a
 * canonical order of its own, so a row added, removed or changed moves it and a
 * graph that answers the same rows in another order does not. An empty answer is
 * the empty list, which is a value of its own — "nothing here yet" is a statement
 * a later read can turn false, and decision 0027 rechecks it like any other.
 */
export function readMembership(rows: readonly unknown[]): string {
  // Each row is serialized into its digest once and the digests decide the order (madarch-tzte.21.11):
  // a read of a whole repository answers tens of thousands of rows, and a comparator that serialized its
  // two sides again on every comparison did it O(n log n) times — gigabytes of transient strings for the
  // modules stage's read of 28 392 symbols — where one pass is a digest per row. The order is the same
  // one the comparator gave (equal digests are equal rows, and a stable sort keeps their order), so a
  // membership recorded before this change still equals the one this computes.
  const members = rows.map((row) => membershipValue(row, 'row'));
  const ordered = members
    .map((row) => ({ row, digest: canonicalJsonDigest(row) }))
    .sort((left, right) => byCodePoint(left.digest, right.digest));
  return canonicalJsonDigest(ordered.map((entry) => entry.row));
}

export interface TrackedRead {
  readonly unitId: string;
  readonly generation: number;
  /** The query's own digest, the row's key: a query is remembered once per generation, whatever it says. */
  readonly queryDigest: string;
  readonly query: string;
  /** The digest of the rows the read answered, empty answers included. */
  readonly membership: string;
  /** How many rows the read answered. */
  readonly members: number;
  readonly seq: number;
  readonly at: number;
}

export interface SealedChild {
  readonly unitId: string;
  readonly generation: number;
  readonly sealedAt: number;
}

/**
 * What one producer group of a run wrote, in entities (madarch-64o5.106): the vertices of its kind the run brought into
 * the graph, and the ones that stood before the run and whose fields the run changed. A re-assertion of values that
 * already stood is neither, so a run over an unchanged kind says it created nothing.
 */
export interface RunEntityCount {
  /** The plugin whose unit wrote the entities: the group's producer. */
  readonly plugin: string;
  readonly kind: string;
  readonly created: number;
  readonly updated: number;
}

/**
 * What the run itself wrote of one kind, in distinct entities (madarch-stm0.12): a vertex that two producers both asserted
 * is one entity of the run, so the total counts it once, where the producer breakdown names it under each producer.
 */
export interface RunEntityKindTotal {
  readonly kind: string;
  readonly created: number;
  readonly updated: number;
}

/** A run's entity counts: what each producer wrote, and the distinct total of each kind (madarch-stm0.12). */
export interface RunEntityCounts {
  readonly producers: readonly RunEntityCount[];
  readonly totals: readonly RunEntityKindTotal[];
}

const NO_ENTITY_COUNTS: RunEntityCounts = { producers: [], totals: [] };

export interface FillEnd {
  readonly runId: string;
  readonly state: string;
  readonly message?: string;
  readonly unread?: readonly { readonly repository: string; readonly path: string; readonly reason: string }[];
}

export interface RunConfigurationRecord {
  readonly runId: string;
  /** The digest `snapshotStageConfigurations` answers for the resolved stages: what the run planned with. */
  readonly digest: string;
  readonly snapshot: RunSnapshot;
  readonly recordedAt: number;
}

export interface RunStageRecord {
  readonly runId: string;
  readonly stageId: string;
  /** When the stage's latest planning attempt stood. */
  readonly plannedAt: number;
  /** How many units the stage's latest attempt named. */
  readonly units: number;
  /**
   * How many publications the run had made when the attempt stood: the
   * watermark a re-planning reads the run's publications against
   * (madarch-tzte.26.3).
   */
  readonly publications: number;
}

export interface UnitPlanRecord {
  readonly unitId: string;
  readonly generation: number;
  readonly runId: string;
  /** The stage the unit belongs to, as the registry names it. */
  readonly stageId: string;
  /** The unit's own id in that stage's plan: the stage's vocabulary, never the store's namespaced id. */
  readonly stageUnitId: string;
  /** What the unit covers, in the graph's own terms, as the plan named it. */
  readonly scope: string;
  readonly addressedCheck?: AddressedCheckPlan;
  /** Where the stage stands in the run's derived order; a lower number plans earlier. */
  readonly stagePosition: number;
  /** Where the stage's own plan named this unit, most important first (the PageRank-like importance). */
  readonly planPosition: number;
  readonly plannedAt: number;
  /**
   * The versions the unit's cache key held when it was planned: the stage's `id@version` and its own prompt,
   * answer-schema and model versions (`stageCacheVersions`), plus the agent input hash where selected. Absent for a plan row a build before this recorded
   * none, which a run reports as an unknown version rather than as an unchanged one.
   */
  readonly cacheVersions?: Readonly<Record<string, string>>;
}

export interface UnitPlanOptions {
  readonly unitId: string;
  readonly generation: number;
  readonly runId: string;
  readonly stageId: string;
  readonly stageUnitId: string;
  readonly scope: string;
  readonly addressedCheck?: AddressedCheckPlan;
  readonly stagePosition: number;
  readonly planPosition: number;
  readonly at: number;
  /** The versions the unit's cache key holds at this planning (`stageCacheVersions`), recorded with the plan. */
  readonly cacheVersions?: Readonly<Record<string, string>>;
  /** The planning owner's lease token; a planning write refuses when it is no longer in force. */
  readonly ownerToken?: string;
  readonly ownerAt?: number;
}

export interface FillProgressEvent {
  readonly runId: string;
  /** The event's own sequence within its run, from 1: a reader follows a run by it. */
  readonly seq: number;
  readonly at: number;
  /** The registry's stage id, or `''` for an event about the run itself. */
  readonly stage: string;
  /** The unit the event is about, or `''` for an event about the run or a stage. */
  readonly unitId: string;
  readonly generation: number | null;
  readonly kind: ProgressKind;
  readonly summary: string;
}
export type RunSnapshot = FillRun["productSnapshot"];
const PROGRESS_KINDS = [
  'run-planned', 'run-started', 'run-blocked', 'run-paused', 'run-resumed', 'run-cancelling', 'run-cancelled',
  'run-completed', 'run-completed-partial', 'run-failed', 'run-replanned', 'run-refused', 'run-plan-bounded', 'run-token-overrun',
  'stage-found-nothing', 'stage-planned', 'kind-abstained',
  'unit-planned', 'unit-admitted', 'unit-leased', 'unit-started', 'unit-read', 'unit-progress', 'unit-drafted', 'unit-validating',
  'unit-published', 'unit-split', 'unit-joined', 'unit-blocked', 'unit-unblocked', 'unit-retried', 'unit-failed',
  'unit-stale', 'unit-inherited', 'unit-cancelled', 'unit-skipped', 'unit-requeued', 'unit-refused', 'run-waiting',
] as const;
export type ProgressKind = (typeof PROGRESS_KINDS)[number];


export const queryDigest = (query: string): string => canonicalJsonDigest({ query });

async function readKindAssertions(tx:SqlExecutor,sort:'vertex'|'edge',kind:string,properties:readonly string[],subjectUids?:readonly string[],subjectIds?:readonly number[]):Promise<AssertionRecord[]>{
  return await withSpan('graph.orchestration.records', {}, async () =>
   readSelectedKindAssertions(tx,sort,kind,properties,{...fillStateSelection,...(subjectUids===undefined?{}:{subjectUids}),...(subjectIds===undefined?{}:{subjectIds})}));
}
const fields: Record<string, readonly string[]> = {
 'system.tracked-read':['query_digest','query','membership','members','seq','at'],
 'system.run-stage':['stage_name','planned_at','units','publications'],
 'system.progress':['seq','at','stage','unit_name','generation','kind','summary'],
 'system.run-target':['role','name','position'],
 'system.unit-cache-version':['name','version'],
 'system.unread':['repository','path','reason'],
 'system.operation':['key','digest','result'],
};
const runFields=['run_name','configuration_digest','configuration_recorded_at','repository','default_branch','commit','registry_hash','target_vertex','target_plugins_only','targets_present','end_state','end_message','end_recorded','control_action','control_at','pause_after_tokens','pause_reason','pause_resume_revision'];
const unitFields=['unit_name','generation','stage_name','plan_stage_name','plan_stage_unit_name','plan_scope','plan_addressed_check','plan_stage_position','plan_position','planned_at','state','outcome','produced','updated_at','published_at'];
async function read(tx:SqlExecutor,kind:string,uid:string):Promise<AssertionRecord|undefined>{
 return (await readKindAssertions(tx,'vertex',kind,kind==='system.run'?runFields:kind==='system.unit'?unitFields:fields[kind]??[],[uid]))[0];
}
async function requiredRun(tx:SqlExecutor,id:string):Promise<string>{
 const uid=await readRunGraphUidIn(tx,id); if(!uid)throw new Error(`${import.meta.path}: required run ${id} is missing`); return uid;
}
async function requiredUnit(tx:SqlExecutor,id:string,generation:number):Promise<string>{
 const uid=await readUnitGraphUidIn(tx,id,generation); if(!uid)raise(`required unit ${id}/${generation} is missing`); return uid;
}
async function write(tx:SqlExecutor,kind:string,uid:string,values:Record<string,unknown>):Promise<void>{
 const {contract,binding}=await orchestrationBinding(tx);
 await publishGraphDrafts(tx,contract,{vertices:[{kind,uid,key:{},values,producer:binding.sourceUid,producerVersion:binding.contractVersion}],removals:[]});
}
async function related(tx:SqlExecutor,kind:string,relation:string,target:string,properties:readonly string[]=fields[kind]??[]):Promise<AssertionRecord[]>{
  return await withSpan('graph.orchestration.related', {}, async () => {
   const candidates=(await tx.query<{id:number}>(`SELECT e.id FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node target ON target.id=e.to_node WHERE k.name=$1 AND target.uid=$2::uuid ORDER BY e.id`,[relation,target])).rows.map(row=>Number(row.id));
   if(candidates.length===0)return [];
   const edges=await readKindAssertions(tx,'edge',relation,[],undefined,candidates);
   const subjects=[...new Set(edges.map(edge=>edge.from!))];
   return readKindAssertions(tx,'vertex',kind,properties,undefined,subjects);
  });
}
async function child(tx:SqlExecutor,kind:string,relation:string,targetKind:string,target:string,values:Record<string,unknown>,uid=newUid()):Promise<string>{
 const {contract,binding}=await orchestrationBinding(tx);
 await publishGraphDrafts(tx,contract,{vertices:[{kind,uid,key:{},values,producer:binding.sourceUid,producerVersion:binding.contractVersion}],removals:[],edges:[{kind:relation,from:{kind,uid,key:{}},to:{kind:targetKind,uid:target,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion}]}); return uid;
}
async function locked(tx:SqlExecutor):Promise<void>{await acquireGraphWriteLock(tx);}

export async function recordUnitReadBatchIn(tx:SqlExecutor,reads:readonly Parameters<typeof recordUnitReadIn>[1][]):Promise<readonly TrackedRead[]>{
 if(!reads.length)return [];
 await locked(tx);
 const first=reads[0]!,uid=await requiredUnit(tx,first.unitId,first.generation);
 const rows=await related(tx,'system.tracked-read','system.tracked-read-unit',uid);
 let seq=Math.max(0,...rows.map(row=>Number(row.values.seq)));
 const identities=new Map(rows.map(row=>[String(row.values.query_digest),row.uid]));
 const out:TrackedRead[]=[];
 for(const options of reads){
  const digest=queryDigest(options.query),membership=options.membership??readMembership(options.rows);
  const selectedSeq=++seq;
  const retained=await child(tx,'system.tracked-read','system.tracked-read-unit','system.unit',uid,{query_digest:digest,query:options.query,membership,members:options.rows.length,seq:selectedSeq,at:options.at,dependency_key:trackedReadDependencyKey(options.query,options.rows.length)},identities.get(digest));
  identities.set(digest,retained);
  out.push({unitId:options.unitId,generation:options.generation,queryDigest:digest,query:options.query,membership,members:options.rows.length,seq:selectedSeq,at:options.at});
 }
 return out;
}
export async function recordUnitReadIn(tx:SqlExecutor,options:{readonly unitId:string;readonly generation:number;readonly query:string;readonly rows:readonly unknown[];readonly at:number;readonly membership?:string}):Promise<TrackedRead>{
 return (await recordUnitReadBatchIn(tx,[options]))[0]!;
}
export async function recordUnitReads(database:OrchestratorDatabase,reads:readonly Parameters<typeof recordUnitReadIn>[1][]):Promise<readonly TrackedRead[]>{
 if(!reads.length)return [];const first=reads[0]!;
 if(reads.some(row=>row.unitId!==first.unitId||row.generation!==first.generation))throw new Error(`${import.meta.path}: recordUnitReads requires one unit generation`);
 return transaction(database,'write',tx=>recordUnitReadBatchIn(tx,reads));
}
export async function readUnitReadsIn(tx:SqlExecutor,unitId:string,generation:number):Promise<readonly TrackedRead[]>{
 const uid=await readUnitGraphUidIn(tx,unitId,generation);if(!uid)return [];
 return (await related(tx,'system.tracked-read','system.tracked-read-unit',uid)).map(({values:v})=>({unitId,generation,queryDigest:String(v.query_digest),query:String(v.query),membership:String(v.membership),members:Number(v.members),seq:Number(v.seq),at:Number(v.at)})).sort((a,b)=>a.seq-b.seq);
}
export async function readUnitReads(database:FillStateSnapshotDatabase,unitId:string,generation:number):Promise<readonly TrackedRead[]>{return snapshotTransaction(database,tx=>readUnitReadsIn(tx,unitId,generation));}
export async function sealSplitIn(tx:SqlExecutor,options:{readonly parentUnitId:string;readonly parentGeneration:number;readonly children:readonly {readonly unitId:string;readonly generation:number}[];readonly at:number}):Promise<readonly SealedChild[]>{
 await locked(tx);const parent=await requiredUnit(tx,options.parentUnitId,options.parentGeneration);
 const {contract,binding}=await orchestrationBinding(tx);
 for(const item of options.children){const uid=await requiredUnit(tx,item.unitId,item.generation);
 await publishGraphDrafts(tx,contract,{vertices:[],removals:[],edges:[{kind:'system.unit-parent',from:{kind:'system.unit',uid,key:{}},to:{kind:'system.unit',uid:parent,key:{}},discriminator:uid,values:{sealed_at:options.at},producer:binding.sourceUid,producerVersion:binding.contractVersion}]});}
 return options.children.map(item=>({...item,sealedAt:options.at}));
}
/** A unit's sealed children (or its parent), from the unit's own `system.unit-parent` edges. */
async function splits(tx:SqlExecutor,unitId:string,generation:number,parents:boolean,includeScope=false):Promise<readonly (SealedChild & {readonly scope?:string})[]>{
 const uid=await readUnitGraphUidIn(tx,unitId,generation);if(!uid)return [];
 const own=await read(tx,'system.unit',uid);if(!own)return [];
 // `system.unit-parent` is written child -> parent: the unit's own end names which way the walk goes.
 const edges=await edgeRowsIn(tx,'system.unit-parent',parents?'from':'to',[own.id]);
 const sealed=new Map((await readRecordsIn(tx,'edge','system.unit-parent',['sealed_at'],edges.map(edge=>edge.id))).map(edge=>[edge.id,edge.values['sealed_at']]));
 const reached=edges.filter(edge=>sealed.get(edge.id)!==undefined);
 const fields=includeScope?['unit_name','generation','plan_scope']:['unit_name','generation'];
 const other=new Map((await readRecordsIn(tx,'vertex','system.unit',fields,reached.map(edge=>parents?edge.to:edge.from))).map(unit=>[unit.id,unit]));
 return reached.map(edge=>{const unit=other.get(parents?edge.to:edge.from);if(!unit)throw new Error(`${import.meta.path}: split endpoint missing`);const scope=unit.values['plan_scope'];return {unitId:String(unit.values['unit_name']),generation:Number(unit.values['generation']),sealedAt:Number(sealed.get(edge.id)),...(typeof scope==='string'?{scope}:{})};}).sort((a,b)=>byCodePoint(a.unitId,b.unitId));
}
export async function readSealedChildrenIn(tx:SqlExecutor,id:string,generation:number):Promise<readonly SealedChild[]>{return splits(tx,id,generation,false);}
export async function readSealedChildren(database:FillStateSnapshotDatabase,id:string,generation:number,includeScope=false):Promise<readonly (SealedChild & {readonly scope?:string})[]>{return snapshotTransaction(database,tx=>splits(tx,id,generation,false,includeScope));}
export async function readSplitParents(database:FillStateSnapshotDatabase,id:string,generation:number):Promise<readonly SealedChild[]>{return snapshotTransaction(database,tx=>splits(tx,id,generation,true));}
/** The sealed parents of one generation, read inside a caller's own transaction: the join links it walks upward. */
export async function readSealedParentsIn(tx:SqlExecutor,id:string,generation:number):Promise<readonly SealedChild[]>{return splits(tx,id,generation,true);}

/** One root generation a barrier confirmed, as the barrier recorded it. */
export interface ConfirmedRoot{readonly unitId:string;readonly generation:number}
/**
 * Records the root generations a finalizing barrier confirmed for its generation (decision 0027). The
 * sweep reads them back: a root that moved on to another generation is work the published barrier never
 * saw, so the barrier runs again instead of standing as done over facts a newer root deferred.
 */
export async function recordConfirmedRootsIn(tx:SqlExecutor,options:{readonly unitId:string;readonly generation:number;readonly roots:readonly ConfirmedRoot[]}):Promise<void>{
 await locked(tx);
 const uid=await requiredUnit(tx,options.unitId,options.generation);
 const current=await read(tx,'system.unit',uid);
 if(current===undefined||Number(current.values['generation'])!==options.generation||current.values['replacement_generation']!=null)throw new Error(`${import.meta.path}: the barrier ${options.unitId} generation ${options.generation} is no longer the one in force`);
 await write(tx,'system.unit',uid,{confirmed_roots:JSON.stringify([...options.roots].sort((left,right)=>byCodePoint(left.unitId,right.unitId)).map(root=>({unitId:root.unitId,generation:root.generation})))});
}
/** One atomic group a unit's winning completion confirmed as deferred, as that completion recorded it. */
export interface ConfirmedDeferred{readonly operationKey:string;readonly groupKey:string}
/** The deferred groups one unit generation confirmed, read inside a caller's own transaction, or none. */
export async function readConfirmedDeferredIn(tx:SqlExecutor,unitId:string,generation:number):Promise<readonly ConfirmedDeferred[]>{
 const uid=await readUnitGraphUidIn(tx,unitId,generation); if(uid===undefined)return [];
 const row=(await readKindAssertions(tx,'vertex','system.unit',['confirmed_deferred'],[uid]))[0];
 return confirmedDeferredOf(row?.values['confirmed_deferred']);
}
/**
 * One identity a recorded body names: its kind, its key, and the whole key-edge chain behind it, digested. A child's
 * identity carries its parents', so `src/main.ts` under `repo-old` and under `repo-new` are two identities and never one
 * (`key` alone is a scalar, and a scalar answers both). `depth` is how far the chain reaches: 0 for a root, one more
 * for every parent.
 */
export interface RecordedIdentity{
 readonly identity:string;
 /** The digests of every identity the chain reaches, nearest parent first, each once. */
 readonly ancestors:readonly string[];
 /** How many key edges the chain walks: 0 for a root identity. */
 readonly depth:number;
}
function recordedIdentity(ref:unknown):RecordedIdentity|undefined{
 if(ref===null||typeof ref!=='object')return undefined;
 const held=ref as {kind?:unknown;key?:unknown;keyEdges?:unknown};
 if(typeof held.kind!=='string'||held.kind===''||held.key===undefined)return undefined;
 const parents:RecordedIdentity[]=[];
 if(held.keyEdges!==null&&typeof held.keyEdges==='object'){
  const edges=held.keyEdges as Record<string,unknown>;
  for(const role of Object.keys(edges).sort(byCodePoint)){const parent=recordedIdentity(edges[role]);if(parent!==undefined)parents.push(parent);}
 }
 // The parents are named in role order, so two readers of one identity build the same digest.
 const identity=canonicalJsonDigest({kind:held.kind,key:held.key,parents:parents.map(parent=>parent.identity)});
 return {identity,ancestors:[...new Set(parents.flatMap(parent=>[parent.identity,...parent.ancestors]))],depth:parents.length===0?0:Math.max(...parents.map(parent=>parent.depth+1))};
}
/** One edge a recorded body retires: its kind and the identities both of its ends stand under. */
export interface RecordedEdgeRetirement{readonly kind:string;readonly ends:readonly string[]}
/** One typed blocker, as the receipt recorded it, with the whole identities its words name. */
export interface RecordedBlocker{readonly reason:string;readonly subject?:RecordedIdentity;readonly counterpart?:RecordedIdentity}
/** What one recorded group asks of the finalizer's order (decision 0027, the stage barrier). */
export interface RecordedGroupOrder{
 /** The whole vertices the group retires. */
 readonly retires:readonly RecordedIdentity[];
 /** The edges the group retires, by kind and by both ends. */
 readonly retiresEdges:readonly RecordedEdgeRetirement[];
 /** The blockers the group's own deferred answer recorded. */
 readonly blockers:readonly RecordedBlocker[];
}
/** One deferred group a finalizing barrier still has to replay: the generation that confirmed it, its receipt and the group. */
export interface OpenDeferredGroup extends ConfirmedDeferred{readonly unitId:string;readonly generation:number}
/**
 * One receipt's recorded bodies and answers, decoded ONCE for every group a reader orders or a finalizer replays
 * (ALX-2113): a receipt of a hundred groups costs one parse, and no group searches the request for its own body.
 */
interface RecordedGroups{
 readonly body:ReadonlyMap<string,import('../plugin/protocol.js').PluginFactsOperation>;
 readonly answer:ReadonlyMap<string,{readonly status:string;readonly blockers:readonly RecordedBlocker[]}>;
}
function parsedJson(text:string):unknown{
 if(text==='')return undefined;
 try{return JSON.parse(text);}catch{return undefined;}
}
function recordedBlocker(value:unknown):RecordedBlocker|undefined{
 if(value===null||typeof value!=='object')return undefined;
 const held=value as {reason?:unknown;subject?:unknown;counterpart?:unknown};
 if(typeof held.reason!=='string')return undefined;
 const subject=recordedIdentity(held.subject),counterpart=recordedIdentity(held.counterpart);
 return {reason:held.reason,...(subject===undefined?{}:{subject}),...(counterpart===undefined?{}:{counterpart})};
}
function recordedGroups(request:string,result:string):RecordedGroups{
 const body=new Map<string,import('../plugin/protocol.js').PluginFactsOperation>(),answer=new Map<string,{readonly status:string;readonly blockers:readonly RecordedBlocker[]}>();
 const asked=parsedJson(request) as {request?:{groups?:unknown;removals?:import('../plugin/protocol.js').PluginFactsOperation['removals']}}|undefined;
 const groups=asked?.request?.groups;
 if(Array.isArray(groups))for(const group of groups){
  const held=group as {key?:unknown;operation?:import('../plugin/protocol.js').PluginFactsOperation};
  if(typeof held.key==='string'&&held.operation!==undefined)body.set(held.key,held.operation);
 }
 const held=parsedJson(result) as {groups?:unknown;agentRetirements?:unknown}|undefined;
 if(held?.agentRetirements!==undefined&&Array.isArray(asked?.request?.removals)){
  body.set(AGENT_RETIREMENTS_GROUP,{removals:asked.request.removals});
 }
 if(Array.isArray(held?.groups))for(const group of held.groups){
  const one=group as {key?:unknown;status?:unknown;blockers?:unknown};
  if(typeof one.key!=='string')continue;
  const blockers=Array.isArray(one.blockers)?one.blockers.flatMap(entry=>{const parsed=recordedBlocker(entry);return parsed===undefined?[]:[parsed];}):[];
  answer.set(one.key,{status:String(one.status??''),blockers});
 }
 return {body,answer};
}
function recordedGroupOrder(receipt:RecordedGroups,groupKey:string):RecordedGroupOrder{
 const operation=receipt.body.get(groupKey),retires:RecordedIdentity[]=[],retiresEdges:RecordedEdgeRetirement[]=[];
 // Every recorded removal retires a whole identity: the wire shape names no selected fields to withdraw.
 for(const removal of operation?.removals??[]){const identity=recordedIdentity(removal);if(identity!==undefined)retires.push(identity);}
 for(const edge of operation?.edgeRemovals??[]){const from=recordedIdentity(edge.from),to=recordedIdentity(edge.to);if(typeof edge.kind==='string'&&from!==undefined&&to!==undefined)retiresEdges.push({kind:edge.kind,ends:[from.identity,to.identity]});}
 return {retires,retiresEdges,blockers:receipt.answer.get(groupKey)?.blockers??[]};
}
/**
 * Whether the group `before` must be replayed before the group `after`: the one dependency graph a finalizer's order
 * stands on, built from the whole identities the bodies retire and from the blockers their own answers recorded
 * (ALX-2113). Two relationships hold a retirement:
 *
 * - a `restrict` child still standing under a vertex, which any group that retires an identity UNDER that vertex frees —
 *   the child's chain carries its parent's identity, so the relationship is read from the identities and never guessed
 *   from a depth;
 * - another source's ordinary edge between two vertices, whose OTHER end the recorded blocker names: the group that
 *   retires that end, or the edge itself, is what frees the subject. Two sources may each defer a shallow retirement
 *   that only the other's group frees, which no rank of depth can order.
 */
function freesRetirement(before:RecordedGroupOrder,after:RecordedGroupOrder):boolean{
 for(const blocker of after.blockers){
  if(blocker.reason==='restrict'){
   const subject=blocker.subject;
   if(subject===undefined)continue;
   if(before.retires.some(one=>one.identity!==subject.identity&&one.ancestors.includes(subject.identity)))return true;
   continue;
  }
  if(blocker.reason!=='dependency')continue;
  const other=blocker.counterpart;
  if(other===undefined)continue;
  if(before.retires.some(one=>one.identity===other.identity))return true;
  if(before.retiresEdges.some(edge=>edge.ends.includes(other.identity)))return true;
 }
 return false;
}
/** One receipt as a finalizer's reader holds it: the recorded request and the recorded answer, both as written. */
export interface RecordedReceiptText{readonly request:string;readonly result:string}
/**
 * The order a barrier replays its open groups in: the dependency graph first, then, among the groups nothing holds, the
 * independent edge retirements before every vertex retirement, the deepest identity before the shallow, and the reader's
 * code-point order last — so the answer is one deterministic order, and no group is split or reordered inside.
 *
 * Each receipt is decoded ONCE, however many of its groups are open (ALX-2113): the caller hands the same recorded text
 * object for every group of one receipt, and a receipt of a hundred groups costs one parse.
 */
export function orderDeferredGroups(entries:readonly {readonly group:OpenDeferredGroup;readonly receipt:RecordedReceiptText}[]):readonly OpenDeferredGroup[]{
 const decoded=new Map<RecordedReceiptText,RecordedGroups>();
 const held=entries.map(entry=>{
  let receipt=decoded.get(entry.receipt);
  if(receipt===undefined){receipt=recordedGroups(entry.receipt.request,entry.receipt.result);decoded.set(entry.receipt,receipt);}
  const order=recordedGroupOrder(receipt,entry.group.groupKey);
  return {...order,group:entry.group,depth:order.retires.length===0?-1:Math.max(...order.retires.map(one=>one.depth)),removesVertices:order.retires.length>0};
 });
 return replayOrder(held);
}
function replayOrder(entries:readonly (RecordedGroupOrder&{readonly group:OpenDeferredGroup;readonly depth:number;readonly removesVertices:boolean})[]):readonly OpenDeferredGroup[]{
 const compare=(left:typeof entries[number],right:typeof entries[number]):number=>Number(left.removesVertices)-Number(right.removesVertices)
  ||right.depth-left.depth
  ||byCodePoint(left.group.unitId,right.group.unitId)
  ||left.group.generation-right.group.generation
  ||byCodePoint(left.group.operationKey,right.group.operationKey)
  ||byCodePoint(left.group.groupKey,right.group.groupKey);
 const successors=entries.map(()=>new Set<number>()),held=entries.map(()=>0);
 for(const [x,left] of entries.entries())for(const [y,right] of entries.entries()){
  if(x===y||successors[x]!.has(y)||!freesRetirement(left,right))continue;
  successors[x]!.add(y);held[y]!+=1;
 }
 const ordered:OpenDeferredGroup[]=[],taken=new Set<number>();
 while(ordered.length<entries.length){
  let next=-1;
  for(const [index,entry] of entries.entries()){
   if(taken.has(index)||held[index]!>0)continue;
   if(next<0||compare(entry,entries[next]!)<0)next=index;
  }
  if(next<0){
   // A cycle no order can answer: the remaining groups keep the deterministic order and the writer answers each one's
   // own terms, so a barrier refuses them by name instead of silently leaving one out (ALX-2113).
   for(const [index,entry] of entries.entries())if(!taken.has(index)){ordered.push(entry.group);taken.add(index);}
   break;
  }
  ordered.push(entries[next]!.group);taken.add(next);
  for(const successor of successors[next]!)held[successor]!-=1;
 }
 return ordered;
}
/**
 * The deferred groups still OPEN for a finalizing barrier: every group a root generation the barrier waits for — or a
 * generation a SEALED join chain reaches from one — confirmed in its own clean completion, that no
 * `replay/<receipt>/<group>` receipt under the barrier has replayed yet. A closed group is the replay's own record, so
 * a barrier that already finished a group never meets it again.
 *
 * The reads are batched, and none of them is a graph walk: one read per split depth for the join links of a level, one
 * batched read of the reached generations' confirmed sets, and one receipt read per generation (its own operations,
 * and the barrier's replays once). A generation with a hundred deferred groups costs the same reads as one with a
 * single group. The answer is in code-point order — unit, then receipt, then group.
 */
export async function readOpenDeferredIn(tx:SqlExecutor,options:{readonly runId:string;readonly unitId:string;readonly generation:number;readonly roots:readonly ConfirmedRoot[]}):Promise<readonly OpenDeferredGroup[]>{
 return await withSpan('graph.deferred.open',{'madarch.deferred.roots':options.roots.length},async()=>{
  const reached=new Map<string,{uid:string;unitId:string;generation:number}>();
  let frontier:{id:number;uid:string;unitId:string;generation:number}[]=[];
  // The roots the barrier waits for, matched in ONE read of the unit records this store holds — never a lookup and a
  // record read per root (ALX-2107). The records carry the node id and uid the walk needs, and the reader matches them
  // against the plan's own (name, generation) pairs and nothing else.
  const roots=[...options.roots].sort((left,right)=>byCodePoint(left.unitId,right.unitId)||left.generation-right.generation);
  if(roots.length===0)return [];
  const wanted=new Set(roots.map(root=>`${root.unitId}\u0000${root.generation}`));
  for(const row of await readKindAssertions(tx,'vertex','system.unit',['unit_name','generation'])){
   const unitId=String(row.values['unit_name']??''),generation=Number(row.values['generation']);
   if(!wanted.has(`${unitId}\u0000${generation}`))continue;
   reached.set(row.uid,{uid:row.uid,unitId,generation});
   frontier.push({id:Number(row.id),uid:row.uid,unitId,generation});
  }
  if(reached.size===0)return [];
  // The split descendants, one level per batched read: a `system.unit-parent` edge is child -> parent, and only a link
  // the join sealed at a moment carries the child into what this barrier covers. The walk stops when a level reaches
  // nothing it has not reached, so a link that points back changes no answer.
  for(;;){
   const links=await edgeRowsIn(tx,'system.unit-parent','to',frontier.map(one=>one.id));
   if(links.length===0)break;
   const sealed=new Set((await readRecordsIn(tx,'edge','system.unit-parent',['sealed_at'],links.map(link=>link.id))).filter(link=>link.values['sealed_at']!==undefined).map(link=>String(link.id)));
   const childIds=[...new Set(links.filter(link=>sealed.has(String(link.id))).map(link=>link.from))].filter(id=>!frontier.some(one=>one.id===id));
   if(childIds.length===0)break;
   const uids=new Map((await withSpan('graph.deferred.childNodes',{'db.system':'postgres'},async()=>await tx.query<{id:string;uid:string}>('SELECT id::text AS id,uid::text AS uid FROM node WHERE id=ANY($1::bigint[])',[childIds]))).rows.map(row=>[Number(row.id),row.uid]));
   const held=await readRecordsIn(tx,'vertex','system.unit',['unit_name','generation'],childIds);
   frontier=[];
   for(const row of held){
    const unitId=String(row.values['unit_name']??''),generation=Number(row.values['generation']),uid=uids.get(Number(row.id));
    if(uid===undefined||unitId.length===0||!Number.isFinite(generation)||reached.has(uid))continue;
    reached.set(uid,{uid,unitId,generation});
    frontier.push({id:Number(row.id),uid,unitId,generation});
   }
  }
  if(reached.size===0)return [];
  // Only this run's own generations answer: a published unit of ANOTHER run that happens to hold the same name is no
  // work of this barrier (the same rule its readiness follows). One edge read over the reached units decides it.
  const runUid=await readRunGraphUidIn(tx,options.runId);
  if(runUid===undefined)return [];
  const runNode=await read(tx,'system.run',runUid);
  if(runNode===undefined)return [];
  const nodes=new Map((await tx.query<{id:string;uid:string}>('SELECT id::text AS id,uid::text AS uid FROM node WHERE uid=ANY($1::uuid[])',[[...reached.keys()]])).rows.map(row=>[Number(row.id),row.uid]));
  const owned=new Set((await edgeRowsIn(tx,'system.unit-run','from',[...nodes.keys()])).filter(link=>link.to===Number(runNode.id)).map(link=>nodes.get(link.from)));
  const units=[...reached.values()].filter(one=>owned.has(one.uid)).sort((left,right)=>byCodePoint(left.unitId,right.unitId)||left.generation-right.generation);
  if(units.length===0)return [];
  const confirmed=await readKindAssertions(tx,'vertex','system.unit',['confirmed_deferred'],units.map(one=>one.uid));
  const sets=new Map(confirmed.map(row=>[String(row.uid),confirmedDeferredOf(row.values['confirmed_deferred'])]));
  // The replays the barrier holds: each names the original receipt and the group it closed.
  const barrierUid=await readUnitGraphUidIn(tx,options.unitId,options.generation);
  const replayed=new Set<string>();
  if(barrierUid!==undefined)for(const receipt of await related(tx,'system.operation','system.operation-unit',barrierUid,['key'])){
   const key=String(receipt.values['key']??'');
   if(!key.startsWith('replay/'))continue;
   const cut=key.indexOf('/','replay/'.length);
   if(cut<0)continue;
   replayed.add(`${key.slice('replay/'.length,cut)}\u0000${key.slice(cut+1)}`);
  }
  // Every reached generation's receipts in ONE read of their links and their keys, never one read per unit: a
  // generation with a hundred deferred groups costs the same as one with a single group (ALX-2107).
  const nodeIdOf=new Map([...nodes].map(([id,uid])=>[uid,id]));
  const unitNodes=units.map(unit=>[unit.uid,nodeIdOf.get(unit.uid)!] as const);
  const links=await edgeRowsIn(tx,'system.operation-unit','to',unitNodes.map(([,id])=>id));
  const receipts=links.length===0?[]:await readRecordsIn(tx,'vertex','system.operation',['key','canonical_request','result'],[...new Set(links.map(link=>Number(link.from)))]);
  const keyOf=new Map(receipts.map(receipt=>[Number(receipt.id),{key:String(receipt.values['key']??''),uid:receipt.uid}]));
  /** Each receipt's recorded text, one object per receipt: what the order decodes once for all of its groups (ALX-2113). */
  const textOf=new Map<string,RecordedReceiptText>(receipts.map(receipt=>[receipt.uid,{request:String(receipt.values['canonical_request']??''),result:String(receipt.values['result']??'')}] as const));
  const receiptsOfUnit=new Map<number,Map<string,string>>();
  for(const link of links){
   const receipt=keyOf.get(Number(link.from));
   if(receipt===undefined)continue;
   const held=receiptsOfUnit.get(Number(link.to))??new Map<string,string>();
   held.set(receipt.key,receipt.uid);
   receiptsOfUnit.set(Number(link.to),held);
  }
  const cut=options.unitId.indexOf('/');
  const stage=cut>0?options.unitId.slice(0,cut):undefined;
  const open:{readonly group:OpenDeferredGroup;readonly receipt:RecordedReceiptText}[]=[];
  for(const unit of units){
   const refs=sets.get(unit.uid)??[];
   if(refs.length===0)continue;
   const unitReceipts=receiptsOfUnit.get(nodeIdOf.get(unit.uid)!)??new Map<string,string>();
   for(const ref of refs){
    const receiptUid=unitReceipts.get(ref.operationKey);
    if(receiptUid===undefined)continue;
    if(replayed.has(`${receiptUid}\u0000${ref.groupKey}`))continue;
    // The reference a replay seam takes is the STAGE's own vocabulary: the barrier prepends the stage when it resolves
    // the original generation, so a reader that hands over `plugin-turns/disk:code.repository` sends it to a unit that
    // does not exist (ALX-2107).
    const unitId=stage!==undefined&&unit.unitId.startsWith(`${stage}/`)?unit.unitId.slice(stage.length+1):unit.unitId;
    open.push({group:{unitId,generation:unit.generation,operationKey:ref.operationKey,groupKey:ref.groupKey},receipt:textOf.get(receiptUid)??{request:'',result:''}});
   }
  }
  // The order is the reader's own answer, never the stage's: the bodies and the recorded blockers are decoded once per
  // receipt here, so the dependency graph costs one pass over the receipts already in hand (ALX-2113).
  return orderDeferredGroups(open);
 });
}
/** The same answer, read from a snapshot of the store: what a barrier that writes nothing asks for. */
export async function readOpenDeferred(database:FillStateSnapshotDatabase,options:{readonly runId:string;readonly unitId:string;readonly generation:number;readonly roots:readonly ConfirmedRoot[]}):Promise<readonly OpenDeferredGroup[]>{return snapshotTransaction(database,async tx=>await readOpenDeferredIn(tx,options));}

/**
/**
 * What one root generation still owes the finalizer of its own run: the groups the generation — or a leaf a join sealed
 * under it — confirmed and no replay closed, and whether a finalizing barrier of that run named THIS generation and
 * completed cleanly.
 *
 * A root that answers with no open group is settled work — the barrier either had nothing to finish for it or finished it
 * — and a root whose barrier never named it, failed or answered partly is not. This is the read a barrier's readiness
 * makes of a root that ended `partial` (it passes where it owes nothing, ALX-2023's owner rule). The read a run makes
 * before it inherits a published generation into a later one (ALX-2108) asks the open set alone: a publication that
 * confirmed nothing owes no barrier, so the recording run's own barrier outcome does not force the work again
 * (madarch-aljjs). Both ask for MANY roots at once (ALX-2113): every read below is batched over the whole set, and a
 * run's completion is read once per barrier generation, never once per candidate root.
 */
export interface DeferredSettlement{
 /** The groups the generation, or a sealed descendant of it, confirmed and no replay closed, in code-point order. */
 readonly open:readonly ConfirmedDeferred[];
 /** Whether a barrier of the producing run named this exact root generation and completed cleanly. */
 readonly finalized:boolean;
}
/** The key one settlement is answered under: the generation's own name and number. */
export const deferredSettlementKey=(unitId:string,generation:number):string=>`${unitId}\u0000${generation}`;
const settlementKey=deferredSettlementKey;
/** One generation a settlement was asked for, with the root it descends from and the run that recorded it. */
interface SettlementUnit{id:number;uid:string;unitId:string;generation:number;root:string;runNode?:number;runId?:string}
/** One finalizing barrier a run planned: the generation in force and the roots that generation named. */
interface SettlementBarrier{readonly unitId:string;readonly generation:number;readonly roots:readonly ConfirmedRoot[]}
export async function readDeferredSettlementsIn(tx:SqlExecutor,targets:readonly ConfirmedRoot[]):Promise<ReadonlyMap<string,DeferredSettlement>>{
 return await withSpan('graph.deferred.settlements',{'madarch.deferred.targets':targets.length},async()=>settlementsIn(tx,targets));
}
async function settlementsIn(tx:SqlExecutor,targets:readonly ConfirmedRoot[]):Promise<ReadonlyMap<string,DeferredSettlement>>{
 const answer=new Map<string,DeferredSettlement>(),wanted=new Map<string,ConfirmedRoot>();
 for(const target of targets){const key=settlementKey(target.unitId,target.generation);wanted.set(key,target);if(!answer.has(key))answer.set(key,{open:[],finalized:false});}
 if(wanted.size===0)return answer;
 // The generations themselves, in the ONE pass over the unit names the open walk makes: a settlement reads its units by
 // (name, generation) and never a whole run to find them (ALX-2107, ALX-2113).
 const reached=new Map<string,SettlementUnit>(),byId=new Map<number,SettlementUnit>();
 for(const row of await readKindAssertions(tx,'vertex','system.unit',['unit_name','generation'])){
  const unitId=String(row.values['unit_name']??''),generation=Number(row.values['generation']),key=settlementKey(unitId,generation);
  if(!wanted.has(key)||reached.has(row.uid))continue;
  const one:SettlementUnit={id:Number(row.id),uid:row.uid,unitId,generation,root:key};
  reached.set(one.uid,one);byId.set(one.id,one);
 }
 if(reached.size===0)return answer;
 // The run each generation belongs to: one edge read, one run read.
 const owner=new Map<number,number>();
 for(const link of await edgeRowsIn(tx,'system.unit-run','from',[...byId.keys()]))if(!owner.has(link.from))owner.set(link.from,link.to);
 const runRows=owner.size===0?[]:await readRecordsIn(tx,'vertex','system.run',['run_name'],[...new Set(owner.values())]);
 const runOf=new Map(runRows.map(row=>[Number(row.id),String(row.values['run_name']??'')]));
 for(const one of reached.values()){const run=owner.get(one.id);const name=run===undefined?undefined:runOf.get(run);if(run!==undefined&&name!==undefined){one.runNode=run;one.runId=name;}}
 // The sealed descendants of the SAME run, one level per batched read: a leaf a join sealed under a root answers with
 // that root's settlement, and a link into another run's unit is no descent of this one (ALX-2113).
 let frontier=[...reached.values()];
 for(;;){
  const links=await edgeRowsIn(tx,'system.unit-parent','to',frontier.map(one=>one.id));
  if(links.length===0)break;
  const sealed=new Set((await readRecordsIn(tx,'edge','system.unit-parent',['sealed_at'],links.map(link=>link.id))).filter(link=>link.values['sealed_at']!==undefined).map(link=>String(link.id)));
  const parentOf=new Map(frontier.map(one=>[one.id,one] as const));
  const childIds=[...new Set(links.filter(link=>sealed.has(String(link.id))&&parentOf.has(link.to)).map(link=>link.from))].filter(id=>!byId.has(id));
  if(childIds.length===0)break;
  const childOwner=new Map<number,number>();
  for(const link of await edgeRowsIn(tx,'system.unit-run','from',childIds))if(!childOwner.has(link.from))childOwner.set(link.from,link.to);
  const uids=new Map((await withSpan('graph.deferred.childNodes',{'db.system':'postgres'},async()=>await tx.query<{id:string;uid:string}>('SELECT id::text AS id,uid::text AS uid FROM node WHERE id=ANY($1::bigint[])',[childIds]))).rows.map(row=>[Number(row.id),row.uid]));
  const records=await readRecordsIn(tx,'vertex','system.unit',['unit_name','generation'],childIds);
  frontier=[];
  for(const row of records){
   const uid=uids.get(Number(row.id)),link=links.find(one=>one.from===Number(row.id)&&sealed.has(String(one.id)));
   if(uid===undefined||link===undefined||reached.has(uid))continue;
   const parent=parentOf.get(link.to)!,run=childOwner.get(Number(row.id));
   if(run===undefined||run!==parent.runNode)continue;
   const one:SettlementUnit={id:Number(row.id),uid,unitId:String(row.values['unit_name']??''),generation:Number(row.values['generation']),root:parent.root,...(parent.runNode===undefined?{}:{runNode:parent.runNode}),...(parent.runId===undefined?{}:{runId:parent.runId})};
   reached.set(uid,one);byId.set(one.id,one);frontier.push(one);
  }
 }
 // The confirmed sets of every reached generation, and its receipts' keys, in two reads over the whole set.
 const confirmed=new Map((await readKindAssertions(tx,'vertex','system.unit',['confirmed_deferred'],[...reached.keys()])).map(row=>[row.uid,confirmedDeferredOf(row.values['confirmed_deferred'])]));
 const nodeLinks=await edgeRowsIn(tx,'system.operation-unit','to',[...byId.keys()]);
 const nodeOperations=nodeLinks.length===0?[]:await readRecordsIn(tx,'vertex','system.operation',['key'],[...new Set(nodeLinks.map(link=>Number(link.from)))]);
 const operationOf=new Map(nodeOperations.map(row=>[Number(row.id),{key:String(row.values['key']??''),uid:row.uid}]));
 const receiptsOf=new Map<string,Map<string,string>>();
 for(const link of nodeLinks){
  const operation=operationOf.get(Number(link.from)),unit=byId.get(Number(link.to));
  if(operation===undefined||unit===undefined)continue;
  const held=receiptsOf.get(unit.uid)??new Map<string,string>();
  held.set(operation.key,operation.uid);
  receiptsOf.set(unit.uid,held);
 }
 // The runs' finalizing barriers and the replays they hold: the barrier's own receipts name the original receipt and
 // group a replay closed, so a closed group is closed for every root of that run.
 const runNodes=[...new Set([...reached.values()].flatMap(one=>one.runNode===undefined?[]:[one.runNode]))];
 const barriers=new Map<number,SettlementBarrier[]>(),closed=new Set<string>();
 if(runNodes.length>0){
  const runUnits=await edgeRowsIn(tx,'system.unit-run','to',runNodes);
  const runOfUnit=new Map<number,number>();
  for(const link of runUnits)if(!runOfUnit.has(link.from))runOfUnit.set(link.from,link.to);
  const unitRows=runUnits.length===0?[]:await readRecordsIn(tx,'vertex','system.unit',['unit_name','generation','confirmed_roots'],[...new Set(runUnits.map(link=>link.from))]);
  const barrierRows=unitRows.filter(row=>String(row.values['unit_name']??'').endsWith('/finalize-retirements'));
  for(const row of barrierRows){
   const run=runOfUnit.get(Number(row.id));
   if(run===undefined)continue;
   const held=barriers.get(run)??[];
   held.push({unitId:String(row.values['unit_name']??''),generation:Number(row.values['generation']),roots:confirmedRootsOf(row.values['confirmed_roots'])});
   barriers.set(run,held);
  }
  const replayLinks=barrierRows.length===0?[]:await edgeRowsIn(tx,'system.operation-unit','to',barrierRows.map(row=>row.id));
  const replayRows=replayLinks.length===0?[]:await readRecordsIn(tx,'vertex','system.operation',['key'],[...new Set(replayLinks.map(link=>Number(link.from)))]);
  const replayOf=new Map(replayRows.map(row=>[Number(row.id),String(row.values['key']??'')]));
  for(const link of replayLinks){
   const key=replayOf.get(Number(link.from));
   if(key===undefined||!key.startsWith('replay/'))continue;
   const cut=key.indexOf('/','replay/'.length);
   if(cut<0)continue;
   closed.add(`${key.slice('replay/'.length,cut)}\u0000${key.slice(cut+1)}`);
  }
 }
 // The barrier's OWN completion, generation by generation: a clean outcome of a generation the sweep replaced never
 // settles the root a newer generation failed over (ALX-2113), so the outcome is read for the generation in force.
 const clean=new Set<string>();
 for(const [runNode,rows] of barriers)for(const barrier of rows){
  const outcomes=await readProducerOutcomesIn(tx,{unitId:barrier.unitId,generation:barrier.generation});
  if(outcomes.some(outcome=>outcome.unitId===barrier.unitId&&outcome.generation===barrier.generation&&producerClean({outcome:outcome.outcome,...(outcome.end===undefined?{}:{end:outcome.end}),...(outcome.problems===undefined?{}:{problems:outcome.problems})})))clean.add(`${runNode}\u0000${barrier.unitId}\u0000${barrier.generation}`);
 }
 for(const target of wanted.values()){
  const key=settlementKey(target.unitId,target.generation),open:ConfirmedDeferred[]=[];
  let root:SettlementUnit|undefined;
  for(const unit of reached.values()){
   if(unit.root!==key)continue;
   root=root??unit;
   const held=receiptsOf.get(unit.uid);
   for(const ref of confirmed.get(unit.uid)??[]){
    const receiptUid=held?.get(ref.operationKey);
    if(receiptUid!==undefined&&closed.has(`${receiptUid}\u0000${ref.groupKey}`))continue;
    open.push(ref);
   }
  }
  if(root===undefined)continue;
  const runNode=root.runNode;
  const finalized=runNode!==undefined&&(barriers.get(runNode)??[]).some(barrier=>clean.has(`${runNode}\u0000${barrier.unitId}\u0000${barrier.generation}`)
   &&barrier.roots.some(named=>named.unitId===target.unitId&&named.generation===target.generation));
  answer.set(key,{open:open.sort((left,right)=>byCodePoint(left.operationKey,right.operationKey)||byCodePoint(left.groupKey,right.groupKey)),finalized});
 }
 return answer;
}
export async function readDeferredSettlements(database:FillStateSnapshotDatabase,targets:readonly ConfirmedRoot[]):Promise<ReadonlyMap<string,DeferredSettlement>>{return snapshotTransaction(database,async tx=>await readDeferredSettlementsIn(tx,targets));}
/**
 * The generation each named unit stands on now, and what its publication settled, in ONE snapshot of the store: what a
 * planning wave asks before it inherits anything, so a wave of many candidates pays one settlement read (ALX-2113).
 */
export async function readPublishedSettlements(database:FillStateSnapshotDatabase,unitIds:readonly string[]):Promise<ReadonlyMap<string,{readonly generation:number;readonly settlement:DeferredSettlement}>>{
 return await snapshotTransaction(database,async tx=>{
  const units=await readUnitsNamedIn(tx,unitIds);
  if(units.length===0)return new Map();
  const settlements=await readDeferredSettlementsIn(tx,units.map(unit=>({unitId:unit.unitId,generation:unit.generation})));
  return new Map(units.map(unit=>[unit.unitId,{generation:unit.generation,settlement:settlements.get(settlementKey(unit.unitId,unit.generation))??{open:[],finalized:false}}] as const));
 });
}
export async function readDeferredSettlement(database:FillStateSnapshotDatabase,options:{readonly unitId:string;readonly generation:number}):Promise<DeferredSettlement>{return (await readDeferredSettlements(database,[options])).get(settlementKey(options.unitId,options.generation))??{open:[],finalized:false};}
/** The canonical form of a confirmed set: code-point order by receipt, then group. */
function confirmedDeferredOf(value:unknown):readonly ConfirmedDeferred[]{
 const held:unknown[]=typeof value==='string'?(()=>{try{const parsed:unknown=JSON.parse(value);return Array.isArray(parsed)?parsed:[];}catch{return [];}})():[];
 const groups:ConfirmedDeferred[]=[];
 for(const entry of held){
  const one=entry as {operationKey?:unknown;groupKey?:unknown};
  if(typeof one?.operationKey!=='string'||typeof one.groupKey!=='string')return [];
  groups.push({operationKey:one.operationKey,groupKey:one.groupKey});
 }
 return [...groups].sort((left,right)=>byCodePoint(left.operationKey,right.operationKey)||byCodePoint(left.groupKey,right.groupKey));
}
/** The root generations one barrier generation confirmed, or none where it recorded no such set. */
export async function readConfirmedRoots(database:FillStateSnapshotDatabase,unitId:string,generation:number):Promise<readonly ConfirmedRoot[]>{return snapshotTransaction(database,async tx=>{
 const uid=await readUnitGraphUidIn(tx,unitId,generation); if(uid===undefined)return [];
 const row=(await readKindAssertions(tx,'vertex','system.unit',['confirmed_roots'],[uid]))[0];
 return confirmedRootsOf(row?.values['confirmed_roots']);
});}
/** A recorded set, read strictly: a store that holds something else says the barrier confirmed nothing usable. */
function confirmedRootsOf(value:unknown):readonly ConfirmedRoot[]{
 if(typeof value!=='string')return [];
 let parsed:unknown;
 try{parsed=JSON.parse(value);}catch{return [];}
 if(!Array.isArray(parsed))return [];
 const roots:ConfirmedRoot[]=[];
 for(const entry of parsed){
  const held=entry as {unitId?:unknown;generation?:unknown};
  if(typeof held.unitId!=='string'||typeof held.generation!=='number')return [];
  roots.push({unitId:held.unitId,generation:held.generation});
 }
 return roots;
}
export async function writeFillEnd(database:OrchestratorDatabase,end:FillEnd):Promise<void>{await transaction(database,'write',async tx=>{
 await locked(tx);const uid=await requiredRun(tx,end.runId);
 // A run that ended with what it had keeps that end (review ALX-2214): the executor that finishes after the partial press
 // records its own `failed`, and a late terminal end must never replace the answer the person's command gave.
 const standing=await read(tx,'system.run',uid);
 if(standing?.values.end_recorded===true&&String(standing.values.end_state)==='completed_partial'&&end.state!=='completed_partial')return;
 await write(tx,'system.run',uid,{end_recorded:true,end_state:end.state,end_message:end.message??''});
 const previous=await related(tx,'system.unread','system.unread-run',uid),{contract,binding}=await orchestrationBinding(tx);
 await publishGraphDrafts(tx,contract,{vertices:[],removals:previous.map(row=>({kind:'system.unread',uid:row.uid,key:{},producer:binding.sourceUid}))});
 for(const row of end.unread??[])await child(tx,'system.unread','system.unread-run','system.run',uid,{repository:row.repository,path:row.path,reason:row.reason});
});}
/**
 * Writes a run's end only when it holds none: the first end a run writes is its answer, and a caller that finishes a run
 * after another did — recovery racing the run's own completion — never replaces it (ALX-2024, ALX-2026 finding 4). The
 * read of `end_recorded` and the write share one write-locked transaction, so of two callers exactly one wins.
 */
export async function writeFillEndIfAbsent(database:OrchestratorDatabase,end:FillEnd,eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<boolean>{return await writeFillEndWhere(database,end,held=>held?.values.end_recorded!==true,eligible);}
/** A cancellation may replace the intermediate end of a paused run, but never another terminal result. */
export async function writeCancelledEndIfUnfinished(database:OrchestratorDatabase,end:FillEnd,eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<boolean>{return await writeFillEndIfPausedOrAbsent(database,end,eligible);}

/**
 * The end an attempt writes over the intermediate end a pause left: the run a pause left standing takes the answer of
 * the attempt that carries it on — a resume's own end, a finish with what was published — and no other terminal end is
 * ever replaced.
 */
export async function writeFillEndIfPausedOrAbsent(database:OrchestratorDatabase,end:FillEnd,eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<boolean>{return await writeFillEndWhere(database,end,held=>held?.values.end_recorded!==true||String(held.values.end_state)==='paused',eligible);}
async function writeFillEndWhere(database:OrchestratorDatabase,end:FillEnd,mayWrite:(held:AssertionRecord|undefined)=>boolean,eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<boolean>{return await transaction(database,'write',async tx=>{
 await locked(tx);const uid=await requiredRun(tx,end.runId);const held=await read(tx,'system.run',uid);
 if(!mayWrite(held)||(eligible!==undefined&&!(await eligible(tx))))return false;
 await write(tx,'system.run',uid,{end_recorded:true,end_state:end.state,end_message:end.message??''});
 const previous=await related(tx,'system.unread','system.unread-run',uid),{contract,binding}=await orchestrationBinding(tx);
 await publishGraphDrafts(tx,contract,{vertices:[],removals:previous.map(row=>({kind:'system.unread',uid:row.uid,key:{},producer:binding.sourceUid}))});
 for(const row of end.unread??[])await child(tx,'system.unread','system.unread-run','system.run',uid,{repository:row.repository,path:row.path,reason:row.reason});
 return true;
});}
/**
 * Settles a run that failed before its host began (ALX-464): only a run still `created` — never an existing active or
 * terminal one — reaches `failed`, and its cause stands in the run's end, which a press's page and `madarch trace` read.
 */
export async function failRequestedFill(database:FillStateDatabase,runId:string,message:string):Promise<boolean>{
  const run=await readRun(database,runId);
  if(run?.state!=='created')return false;
  const failed=await advanceRun(database,{runId,expectedState:'created',event:{type:'fail',at:Date.now(),cause:'initialization-failed',detail:message}});
  if(!failed.ok)return false;
  await writeFillEnd(database,{runId,state:'failed',message});
  return true;
}
export async function readFillEnd(database:FillStateSnapshotDatabase,runId:string):Promise<FillEnd|null>{return snapshotTransaction(database,async tx=>{
 const uid=await readRunGraphUidIn(tx,runId);if(!uid)return null;
 const [run]=await readKindAssertions(tx,'vertex','system.run',['end_recorded','end_state','end_message'],[uid]);
 if(!run?.values.end_recorded)return null;
 const unread=(await related(tx,'system.unread','system.unread-run',uid)).map(row=>({repository:String(row.values.repository),path:String(row.values.path),reason:String(row.values.reason)}));
 return {runId,state:String(run.values.end_state),...(run.values.end_message?{message:String(run.values.end_message)}:{}),...(unread.length?{unread}:{})};
});}
/**
 * The bounds one run was pressed with, and what its planning did with them (madarch-huq3.2): the press's own hard limit on
 * the units the run plans and the attempts one generation of a unit gets. A run whose plan stopped at the bound records the
 * units it left out, so no reader mistakes the smaller result for a whole one.
 */
export interface RunBounds {
  /** The most units the run plans, every stage together; null when the press named none. */
  readonly maxUnits: number | null;
  /** The attempts one generation of a unit gets, as the run applied them; null for a run that recorded none. */
  readonly retries: number | null;
  /** The units the run planned, the ones it inherited included, across every planning epoch. */
  readonly plannedUnits: number;
  /** The units the plan stopped short of because of `maxUnits`: the record of what the bound left out. */
  readonly leftOutUnits: number;
}

/** One run's bounds: what its press named and what its planning did with them. */
export async function readRunBounds(database:FillStateSnapshotDatabase,runId:string):Promise<RunBounds>{
 return await snapshotTransaction(database,async tx=>await readRunBoundsIn(tx,runId));
}

/** One run's bounds inside the caller's own transaction. */
export async function readRunBoundsIn(tx:SqlExecutor,runId:string):Promise<RunBounds>{
 const uid=await readRunGraphUidIn(tx,runId);
 if(uid===undefined)return {maxUnits:null,retries:null,plannedUnits:0,leftOutUnits:0};
 const [row]=await readKindAssertions(tx,'vertex','system.run',['max_units','retries_per_generation','planned_units','left_out_units'],[uid]);
 const count=(value:unknown):number=>value==null?0:Number(value);
 return {maxUnits:row?.values.max_units==null?null:Number(row.values.max_units),retries:row?.values.retries_per_generation==null?null:Number(row.values.retries_per_generation),plannedUnits:count(row?.values.planned_units),leftOutUnits:count(row?.values.left_out_units)};
}

/** Writes one run's bounds inside the caller's own transaction: the press's limit and what planning made of it. */
export async function recordRunBoundsIn(tx:SqlExecutor,request:RunBounds & {readonly runId:string}):Promise<void>{
 await locked(tx);const uid=await requiredRun(tx,request.runId);
 await write(tx,'system.run',uid,{max_units:request.maxUnits,retries_per_generation:request.retries,planned_units:request.plannedUnits,left_out_units:request.leftOutUnits});
}

/** The optional pause a run takes after a spend, as the run's own record states it (owner's decision, 2026-11-30). */
export interface RunPauseSetting {
  /** The spend the run pauses after, or null when it takes no pause. */
  readonly afterTokens: number | null;
  /** Why the run is paused, when it is: the soft budget's own words, never a person's Stop. */
  readonly reason: string | null;
  /**
   * The revision of the run a resume was applied against, or null: a resume click that arrives twice — a duplicate press,
   * a retried job — is answered by the record instead of adding the same budget twice (owner's decision, 2026-11-30).
   */
  readonly resumeRevision: number | null;
}

/** One run's pause setting: the threshold, the reason and the applied resume revision, read from the run's own record. */
export async function readRunPauseSetting(database:FillStateSnapshotDatabase,runId:string):Promise<RunPauseSetting>{
 return await snapshotTransaction(database,async tx=>await readRunPauseSettingIn(tx,runId));
}

/** One run's pause setting inside the caller's own transaction: the resume writes and reads it under one fence. */
export async function readRunPauseSettingIn(tx:SqlExecutor,runId:string):Promise<RunPauseSetting>{
 const uid=await readRunGraphUidIn(tx,runId);
 const identity=uid===undefined?undefined:await runIdentityByUid(tx,uid);
 if(identity===undefined)return {afterTokens:null,reason:null,resumeRevision:null};
 const [row]=await readSelectedKindAssertions(tx,'vertex','system.run',['pause_after_tokens','pause_reason','pause_resume_revision'],{...fillStateSelection,identities:[identity]});
 const after=row?.values.pause_after_tokens,reason=row?.values.pause_reason,resumed=row?.values.pause_resume_revision;
 return {afterTokens:after==null?null:Number(after),reason:reason==null?null:String(reason),resumeRevision:resumed==null?null:Number(resumed)};
}

async function runIdentityByUid(tx:SqlExecutor,uid:string) {
 return await withSpan('graph.orchestration.runIdentity',{'db.system':'postgres'},async()=>{
  const {rows}=await tx.query<{id:string;uid:string;key:Record<string,unknown>}>(`SELECT id::text AS id,uid::text AS uid,key FROM node WHERE uid=$1::uuid`,[uid]);
  const row=rows[0];
  return row===undefined?undefined:{...row,id:Number(row.id)};
 });
}

/**
 * Writes the run's pause setting: the threshold at which a fill pauses, or null to switch it off, the reason the run
 * paused and the revision a resume was applied against. The write shares the run's write lock with the graph, so a
 * threshold never lands beside a run that ended.
 */
export async function recordRunPauseSetting(database:OrchestratorDatabase,request:RunPauseSettingWrite):Promise<void>{await transaction(database,'write',async tx=>await recordRunPauseSettingIn(tx,request));}

/** The pause setting one write states. */
export interface RunPauseSettingWrite {
  readonly runId: string;
  readonly afterTokens: number | null;
  readonly reason?: string | null;
  readonly resumeRevision?: number | null;
}

/** Writes one run's pause setting inside the caller's own transaction. */
export async function recordRunPauseSettingIn(tx:SqlExecutor,request:RunPauseSettingWrite):Promise<void>{
 await locked(tx);const uid=await requiredRun(tx,request.runId);
 // The applied resume revision is written only when this write states one (review ALX-2214): the next pause's setting must
 // not clear it, because the record of which click was applied is what refuses a delayed duplicate of an older click.
 await write(tx,'system.run',uid,{pause_after_tokens:request.afterTokens,pause_reason:request.reason??null,...(request.resumeRevision===undefined?{}:{pause_resume_revision:request.resumeRevision})});
}

/**
 * Asks one run to pause or stop by writing the control the run's holder reads before its next step. `whileStates` makes
 * the write conditional on the run still standing in a state the action can end: that state and the write share one
 * write-locked transaction, so a run that ended since the caller chose it takes no control (ALX-2160).
 */
export async function askRunControl(database:OrchestratorDatabase,request:{readonly runId:string;readonly action:'pause'|'stop';readonly at:number;readonly whileStates?:readonly string[]}):Promise<boolean>{return await transaction(database,'write',async tx=>{
 await locked(tx);const uid=await requiredRun(tx,request.runId);
 if(request.whileStates!==undefined){const held=await readRunIn(tx,request.runId);if(held===null||!request.whileStates.includes(held.state))return false;}
 if(request.action==='pause'&&(await read(tx,'system.run',uid))?.values.control_action==='stop')return false;
 await write(tx,'system.run',uid,{control_action:request.action,control_at:request.at});return true;});}

/** Decide under the graph lock whether to save Stop for a worker or cancel here. */
export async function askRunStop(database:OrchestratorDatabase,request:{
 readonly runId:string;readonly at:number;readonly whileStates:readonly string[];readonly cause:string;readonly orphanAfterMs:number;
 readonly queueState?:(tx:OuterTransaction,unitIds:readonly string[])=>Promise<RunJobState>;
}):Promise<'asked'|'unavailable'|'cancel'|'cancel-paused'|null>{return await transaction(database,'write',async tx=>{
 await locked(tx);const uid=await readRunGraphUidIn(tx,request.runId);
 if(uid===undefined)return null;
 const run=await readRunIn(tx,request.runId);
 if(run===null||!request.whileStates.includes(run.state))return null;
 // A paused run no longer polls. Record its cancellation intent here, just as for an abandoned run.
 if (run.state !== 'paused') {
  let queueState:RunJobState|undefined;
  let unavailable=request.queueState===undefined;
  const readQueue=request.queueState;
  if(readQueue!==undefined){
   const units=await runUnits(tx,request.runId);
   const unitIds=units.filter(unit=>!isFinalUnitState(String(unit.values.state))).map(unit=>String(unit.values.unit_name));
   // A PostgreSQL statement error aborts the subtransaction, not the write-locked transaction that saves Stop.
   queueState=await withSpan('graph.stop.queue-read',{},async()=>{
    await tx.query('SAVEPOINT stop_queue_read');
    try{return await readQueue(tx,unitIds);}
    catch{await tx.query('ROLLBACK TO SAVEPOINT stop_queue_read');unavailable=true;return undefined;}
    finally{await tx.query('RELEASE SAVEPOINT stop_queue_read');}
   });
   const savedStop=(await read(tx,'system.run',uid))?.values.control_action==='stop';
   if(queueState==='absent'&&(run.state!=='cancelling'||savedStop)){
    // Without a recorded queue job the run may be a direct fill, still planning or between units.
    let last=run.updatedAt;
    for(const unit of units)last=Math.max(last,Number(unit.values.updated_at));
    if(request.at-last>=request.orphanAfterMs){
     for(const event of await related(tx,'system.progress','system.progress-run',uid,['at']))last=Math.max(last,Number(event.values.at));
    }
    if(request.at-last<request.orphanAfterMs)queueState=undefined;
   }
  }
  if(queueState===undefined||queueState==='unfinished'){
   if (!unavailable && run.state !== 'cancelling') {
    const intent = await advanceRunIn(tx,{runId:request.runId,event:{type:'cancel',at:request.at,cause:request.cause}});
    if (!intent.ok) return null;
    await appendProgressIn(tx,{runId:request.runId,at:request.at,stage:'',unitId:'',generation:null,kind:'run-cancelling',summary:`the run is cancelling: ${request.cause}`});
   }
   await write(tx,'system.run',uid,{control_action:'stop',control_at:request.at});
   return unavailable?'unavailable':'asked';
  }
 }
 if(run.state!=='cancelling'){
  const cancelled=await advanceRunIn(tx,{runId:request.runId,event:{type:'cancel',at:request.at,cause:request.cause}});
  if(!cancelled.ok)return null;
  await appendProgressIn(tx,{runId:request.runId,at:request.at,stage:'',unitId:'',generation:null,kind:'run-cancelling',summary:`the run is cancelling: ${request.cause}`});
 }
 return run.state==='paused'?'cancel-paused':'cancel';
});}
/**
 * One run's saved control, read without taking it (ALX-2172): the reader that holds the run takes the control on the run's
 * own state machine and clears it only once that has happened, so a stop pressed before the run's service was ready is not
 * lost between the read and the transition.
 */
export async function peekRunControl(database:FillStateSnapshotDatabase,runId:string):Promise<'pause'|'stop'|null>{return snapshotTransaction(database,async tx=>{
 const uid=await readRunGraphUidIn(tx,runId);if(!uid)return null;const row=await read(tx,'system.run',uid),action=row?.values.control_action;
 return action==='pause'||action==='stop'?action:null;
});}
/** Clears only the control the caller consumed, never a Stop that superseded a Pause. */
export async function clearRunControl(database:OrchestratorDatabase,runId:string,action:'pause'|'stop',eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<void>{await transaction(database,'write',async tx=>await clearRunControlIn(tx,runId,action,eligible));}

/** Clears one run's consumed control inside the caller's own transaction (a resume takes the pause it answers). */
export async function clearRunControlIn(tx:OuterTransaction,runId:string,action:'pause'|'stop',eligible?:(tx:OuterTransaction)=>Promise<boolean>):Promise<void>{
 await locked(tx);const uid=await readRunGraphUidIn(tx,runId);
 if(uid===undefined||(await read(tx,'system.run',uid))?.values.control_action!==action||(eligible!==undefined&&!(await eligible(tx))))return;
 await write(tx,'system.run',uid,{control_action:''});
}

async function configurationIn(tx:SqlExecutor,runId:string,batchTargets=false):Promise<RunConfigurationRecord|null>{
 const uid=await readRunGraphUidIn(tx,runId);if(!uid)return null;
 const identity=await runIdentityByUid(tx,uid);if(identity===undefined)return null;
 const [run]=await readSelectedKindAssertions(tx,'vertex','system.run',[
  'configuration_digest','configuration_recorded_at','repository','default_branch','commit','registry_hash',
  'target_vertex','target_plugins_only','targets_present',
 ],{...fillStateSelection,identities:[identity]});
 const v=run?.values;if(!v||v.configuration_digest===undefined)return null;
 const params: unknown[] = [identity.id];
 const param = (value: unknown) => `$${params.push(value)}`;
 const active = activeFillSubjectsSql('edge', 'system.run-target-run', 'SELECT id FROM links', 1);
 const properties = ['$exists','role','name','position'];
 const selected = selectedVertexValuesSql('system.run-target', properties,
   'SELECT id FROM target_ids ORDER BY id', param, fillStateSelection);
 const dense = batchTargets ? selectedVertexValuesSql('system.run-target', properties,
   { ids: '(SELECT ids FROM target_scope)::bigint[]' }, param, fillStateSelection) : undefined;
 const scope = dense === undefined ? '' : `, target_scope AS MATERIALIZED (
     SELECT ARRAY(SELECT id FROM target_ids) AS ids
   ), density AS MATERIALIZED (
     SELECT cardinality(ids)>=128 AND NOT EXISTS (
       SELECT 1 FROM node WHERE entity_id=(SELECT id FROM entity WHERE name='system.run-target')
       OFFSET 2 * cardinality(ids) LIMIT 1
     ) AS dense FROM target_scope
   )`;
 const values = dense === undefined ? selected : `
   SELECT id,properties FROM (${selected}) sparse WHERE NOT (SELECT dense FROM density)
   UNION ALL
   SELECT id,properties FROM (${dense}) batched WHERE (SELECT dense FROM density)`;
 const {rows:targets}=await withSpan('graph.orchestration.configurationTargets',{},()=>tx.query<{values: Record<string, unknown>}>(`
   WITH links AS MATERIALIZED (
     SELECT id,from_node FROM edge WHERE to_node=$1::bigint
       AND entity_id=(SELECT id FROM entity WHERE name='system.run-target-run')
   ), active AS MATERIALIZED (${active}), target_ids AS MATERIALIZED (
     SELECT DISTINCT from_node AS id FROM links JOIN active USING(id)
   )${scope}
   SELECT properties AS values FROM (${values}) target
   WHERE properties->'$exists'='true'::jsonb ORDER BY id`,params));
 const names=(role:string)=>targets.filter(row=>row.values.role===role).sort((a,b)=>Number(a.values.position)-Number(b.values.position)).map(row=>String(row.values.name));
 // The press the run was asked with (review ALX-2214): one row holds it as JSON, so a resume continues the same agent,
 // model, language and cap instead of today's settings. A row that does not read is no press, never a refused run.
 const stepPlanRow=targets.find(row=>row.values.role==='steps');
 const stepPlan=stepPlanRow===undefined?undefined:JSON.parse(String(stepPlanRow.values.name)) as RunSnapshot['stepPlan'];
 const executorsRow=targets.find(row=>row.values.role==='executors');
 const pluginExecutors=executorsRow===undefined?undefined:JSON.parse(String(executorsRow.values.name)) as RunSnapshot['pluginExecutors'];
 const pressRow=targets.find(row=>row.values.role==='press');
 let press: RunSnapshot['press'];
 if(pressRow!==undefined){try{const parsed=JSON.parse(String(pressRow.values.name)) as RunSnapshot['press'];if(parsed!==null&&typeof parsed==='object')press=parsed;}catch{press=undefined;}}
 return {runId,digest:String(v.configuration_digest),recordedAt:Number(v.configuration_recorded_at),snapshot:{repository:String(v.repository),defaultBranch:String(v.default_branch),commit:String(v.commit),registryHash:String(v.registry_hash),...(v.targets_present?{targets:{kinds:names('kind'),...(v.target_vertex?{vertex:String(v.target_vertex)}:{}),...(targets.some(row=>row.values.role==='requested')?{requested:names('requested')}:{}),...(v.target_plugins_only===undefined?{}:{pluginsOnly:Boolean(v.target_plugins_only)})}}:{}),...(press===undefined?{}:{press}),...(stepPlan===undefined?{}:{stepPlan}),...(pluginExecutors===undefined?{}:{pluginExecutors})}};
}
export async function recordRunConfigurationIn(tx:SqlExecutor,options:{readonly runId:string;readonly digest:string;readonly snapshot:RunSnapshot;readonly at:number;readonly ownerToken?:string;readonly ownerAt?:number}):Promise<RunConfigurationRecord>{
 await locked(tx);const existing=await configurationIn(tx,options.runId);if(existing)return existing;
 const uid=await requiredRun(tx,options.runId),s=options.snapshot;
 await write(tx,'system.run',uid,{configuration_digest:options.digest,configuration_recorded_at:options.at,repository:s.repository,default_branch:s.defaultBranch,commit:s.commit,registry_hash:s.registryHash,targets_present:s.targets!==undefined,...(s.targets?{target_vertex:s.targets.vertex??'',...(s.targets.pluginsOnly===undefined?{}:{target_plugins_only:s.targets.pluginsOnly})}:{})});
 for(const [role,names] of [['kind',s.targets?.kinds??[]],['requested',s.targets?.requested??[]]] as const)for(const [position,name] of names.entries())await child(tx,'system.run-target','system.run-target-run','system.run',uid,{role,name,position});
 // The press is one row of its own (review ALX-2214): what a resume must keep of the run it continues.
 if(s.stepPlan!==undefined)await child(tx,'system.run-target','system.run-target-run','system.run',uid,{role:'steps',name:JSON.stringify(s.stepPlan),position:0});
 if(s.pluginExecutors!==undefined)await child(tx,'system.run-target','system.run-target-run','system.run',uid,{role:'executors',name:JSON.stringify(s.pluginExecutors),position:0});
 if(s.press!==undefined)await child(tx,'system.run-target','system.run-target-run','system.run',uid,{role:'press',name:JSON.stringify(s.press),position:0});
 return {runId:options.runId,digest:options.digest,snapshot:s,recordedAt:options.at};
}
export async function readRunConfiguration(database:FillStateSnapshotDatabase,runId:string,batchTargets=false):Promise<RunConfigurationRecord|null>{return snapshotTransaction(database,tx=>configurationIn(tx,runId,batchTargets));}
export async function recordRunStagePlannedIn(tx:SqlExecutor,options:{readonly runId:string;readonly stageId:string;readonly units:number;readonly publications:number;readonly at:number;readonly ownerToken?:string;readonly ownerAt?:number}):Promise<RunStageRecord>{
 await locked(tx);const uid=await requiredRun(tx,options.runId),rows=await related(tx,'system.run-stage','system.run-stage-run',uid);
 await child(tx,'system.run-stage','system.run-stage-run','system.run',uid,{stage_name:options.stageId,planned_at:options.at,units:options.units,publications:options.publications},rows.find(row=>row.values.stage_name===options.stageId)?.uid);
 return {runId:options.runId,stageId:options.stageId,plannedAt:options.at,units:options.units,publications:options.publications};
}
async function runStagePlansIn(tx:SqlExecutor,runId:string):Promise<readonly RunStageRecord[]>{
 const uid=await readRunGraphUidIn(tx,runId);if(!uid)return [];
 return (await related(tx,'system.run-stage','system.run-stage-run',uid)).map(row=>({runId,stageId:String(row.values.stage_name),plannedAt:Number(row.values.planned_at),units:Number(row.values.units),publications:Number(row.values.publications)})).sort((a,b)=>byCodePoint(a.stageId,b.stageId));
}
/** A run's own `system.unit-run` edges name its units. Reuse the active run record when the caller already holds it. */
async function runUnits(tx:SqlExecutor,runId:string,properties:readonly string[]=unitFields,knownRun?:AssertionRecord):Promise<AssertionRecord[]>{
 const run=knownRun??await readRunNodeIn(tx,runId);if(!run)return [];
 return await readRecordsIn(tx,'vertex','system.unit',properties,(await edgeRowsIn(tx,'system.unit-run','to',[run.id])).map(edge=>edge.from));
}
/** The complete operation of each published unit, in the same edge order the detailed read uses. */
async function completedOperations(tx: SqlExecutor, units: readonly AssertionRecord[], properties: readonly string[], includeStale = false) {
 const links=await edgeRowsIn(tx,'system.operation-unit','to',units.filter(unit=>
  unit.values['state']==='published'||(includeStale&&unit.values['state']==='stale')).map(unit=>unit.id));
 const operations=await readRecordsIn(tx,'vertex','system.operation',properties,links.map(link=>link.from));
 const completed=new Map(operations.filter(operation=>operation.values['key']==='complete').map(operation=>[operation.id,operation]));
 const byUnit=new Map<number,AssertionRecord>();
 for(const link of links){
  const operation=completed.get(link.from);
  if(operation!==undefined&&!byUnit.has(link.to))byUnit.set(link.to,operation);
 }
 return byUnit;
}
/** Stages of the run's published units, using the same completions as the detailed read. */
async function publicationStages(tx: SqlExecutor, runId: string): Promise<string[]> {
  const units = await runUnits(tx, runId, ['state', 'stage_name']);
  const completed = await completedOperations(tx, units, ['key']);
  return units.filter(unit => completed.has(unit.id)).map(unit => String(unit.values.stage_name));
}
export async function readRunPlanningSnapshot(database:FillStateSnapshotDatabase,runId:string){
 return snapshotTransaction(database,async tx=>{
  const attempts=await runStagePlansIn(tx,runId);
  const published=await publicationStages(tx,runId);
  const groups=new Map<string,number>();
  for(const stageId of published)groups.set(stageId,(groups.get(stageId)??0)+1);
  return {attempts,stages:[...groups].sort(([a],[b])=>byCodePoint(a,b)).map(([stageId,publications])=>({stageId,publications})),publications:published.length};
 });
}
export async function readRunPublicationCount(database:FillStateSnapshotDatabase,runId:string):Promise<number>{return snapshotTransaction(database,async tx=>(await publicationStages(tx,runId)).length);}

const noPublishedFacts = { entities: 0, relations: 0, facts: 0 };

/**
 * Count the run's committed public subjects through assertion lineage. A batch binds its assertions to its unit
 * in the write transaction. Joining those unit identities includes open and superseded generations, and a distinct
 * subject count handles repeat assertions, shards and their join without using their reported output sizes.
 */
async function runPublishedFactsIn(tx: SqlExecutor, runNode: number, unitIds: readonly number[]) {
  const { rows: [counts] } = await withSpan('graph.orchestration.runPublishedFacts', { 'db.system': 'postgres' }, () =>
    tx.query<{ entities: string; relations: string }>(`
    WITH run_start AS (
      SELECT min(a.recorded_sequence) AS sequence
      FROM edge subject
      JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
      JOIN assertion a ON a.assertion_id=attachment.assertion_id
      WHERE subject.to_node=$1::bigint
        AND subject.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
    ), written AS MATERIALIZED (
      SELECT DISTINCT a.assertion_id
      FROM unnest($2::bigint[]) AS units(id)
      CROSS JOIN LATERAL (
        SELECT from_node FROM edge WHERE to_node=units.id
          AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-unit') OFFSET 0
      ) lineage
      CROSS JOIN LATERAL (
        SELECT assertion_id FROM assertion WHERE assertion_id=lineage.from_node
          AND recorded_sequence >= (SELECT sequence FROM run_start)
          AND context_id=1 AND operation='assert' OFFSET 0
      ) a
    )
    SELECT (
      SELECT count(DISTINCT target.id)
      FROM written
      CROSS JOIN LATERAL (
        SELECT subject.to_node FROM assertion_vertex_subject attachment
        JOIN edge subject ON subject.id=attachment.subject_edge_id
        WHERE attachment.assertion_id=written.assertion_id OFFSET 0
      ) subject
      JOIN node target ON target.id=subject.to_node
      JOIN entity kind ON kind.id=target.entity_id
      WHERE kind.name NOT LIKE 'system.%' AND NOT (kind.name=ANY($3::text[]))
    )::text AS entities, (
      SELECT count(DISTINCT target.id)
      FROM written
      CROSS JOIN LATERAL (
        SELECT edge_id FROM assertion_edge_subject WHERE assertion_id=written.assertion_id OFFSET 0
      ) attachment
      JOIN edge target ON target.id=attachment.edge_id
      JOIN entity kind ON kind.id=target.entity_id
      WHERE kind.name NOT LIKE 'system.%' AND NOT (kind.name=ANY($3::text[]))
    )::text AS relations`, [runNode, unitIds, bookkeepingKindNames()]));
  const entities = Number(counts!.entities);
  const relations = Number(counts!.relations);
  return { entities, relations, facts: entities + relations };
}

export async function readRunPublicationTotals(database: FillStateSnapshotDatabase, runId: string) {
  return snapshotTransaction(database, async (tx) => {
    const run = await readRunNodeIn(tx, runId);
    if (run === undefined) return { units: 0, ...noPublishedFacts };
    const units = await runUnits(tx, runId, ['state'], run);
    if (units.length === 0) return { units: 0, ...noPublishedFacts };
    const completed = await completedOperations(tx, units, ['key']);
    return { units: completed.size, ...await runPublishedFactsIn(tx, run.id, units.map(unit => unit.id)) };
  });
}

/** Count each run's states and publications in SQL, including superseded generations. */
export async function readRunListFacts(database: FillStateSnapshotDatabase, runId: string) {
  return snapshotTransaction(database, async (tx) => {
    const run = await readRunNodeIn(tx, runId);
    const unitIds = run === undefined ? [] : (await edgeRowsIn(tx, 'system.unit-run', 'to', [run.id])).map(edge => edge.from);
    if (run === undefined || unitIds.length === 0) return { units: [], publications: { units: 0, ...noPublishedFacts } };
    const params: unknown[] = [unitIds];
    const param = (value: unknown) => { params.push(value); return `$${params.length}`; };
    const units = selectedVertexValuesSql('system.unit', ['$exists', 'state', 'planned_at', 'plan_stage_unit_name'], 'SELECT DISTINCT unnest($1::bigint[]) AS id ORDER BY id', param, fillStateSelection);
    const operations = selectedVertexValuesSql('system.operation', ['$exists', 'key'], 'SELECT DISTINCT operation_id AS id FROM links ORDER BY id', param, fillStateSelection);
    const { rows } = await withSpan('graph.orchestration.runListFacts', { 'db.system': 'postgres' }, () =>
      tx.query<{ state: string | null; group_id: string | null; uid: string; count: string; published: string }>(`
      WITH units AS MATERIALIZED (
        SELECT id, properties->>'state' AS state,
          CASE WHEN properties ? 'planned_at' THEN coalesce(properties->>'plan_stage_unit_name', 'undefined') END AS group_id
        FROM (${units}) selected WHERE properties->'$exists'='true'::jsonb
      ), links AS MATERIALIZED (
        SELECT units.id AS unit_id, operation.from_node AS operation_id
        FROM units CROSS JOIN LATERAL (
          SELECT from_node FROM edge WHERE to_node=units.id
            AND entity_id=(SELECT id FROM entity WHERE name='system.operation-unit') OFFSET 0
        ) operation
        WHERE units.state='published' AND EXISTS (
          -- The current-value selection below still decides whether this completion key stands.
          SELECT 1 FROM edge subject
          JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
          JOIN "${assertionValueTableName('system.operation', 'vertex', 'key')}" key USING (assertion_id)
          WHERE subject.to_node=operation.from_node
            AND subject.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') AND key.value='complete'
        )
      ), completions AS MATERIALIZED (
        SELECT id FROM (${operations}) operation
        WHERE operation.properties->'$exists'='true'::jsonb AND operation.properties->>'key'='complete'
      ), published AS (
        SELECT DISTINCT links.unit_id FROM links JOIN completions ON completions.id=links.operation_id
      )
      SELECT units.state, units.group_id, min(node.uid::text) AS uid, count(*)::text AS count,
        count(published.unit_id)::text AS published
      FROM units JOIN node ON node.id=units.id LEFT JOIN published ON published.unit_id=units.id
      GROUP BY units.state, units.group_id`, params));
    return {
      units: rows.map(row => {
        const state = UNIT_STATES.find(state => state === row.state);
        if (state === undefined) raise(`graph system.unit, vertex ${row.uid}: unknown state ${String(row.state ?? undefined)}`);
        return { state, group: row.group_id ?? undefined, count: Number(row.count) };
      }),
      publications: { units: rows.reduce((sum, row) => sum + Number(row.published), 0), ...await runPublishedFactsIn(tx, run.id, unitIds) },
    };
  });
}
/**
 * The plugin and the kind one unit fills, from its own name and its plan's. A unit's name is the stage's path and the
 * plan's unit id (`plugin-turns/disk:code.file`), and the plan records that id whole in `plan_stage_unit_name`; the
 * stage's prefix is therefore cut from the name and never a `lastIndexOf('/')`, because a plan's unit id names a file
 * (`...@docs/domains/one.md`).
 */
function stageUnitPartsOf(values:Readonly<Record<string,unknown>>):{readonly plugin:string;readonly kind:string}|undefined{
 const name=String(values['unit_name']??''),stage=String(values['stage_name']??''),planned=values['plan_stage_unit_name'],prefix=`${stage}/`;
 const stageUnitId=typeof planned==='string'&&planned!==''?planned:stage!==''&&name.startsWith(prefix)?name.slice(prefix.length):name;
 const colon=stageUnitId.indexOf(':');
 if(colon<=0)return undefined;
 const kind=(stageUnitId.slice(colon+1).split('@')[0]??'').split('#')[0]??'';
 return kind===''?undefined:{plugin:stageUnitId.slice(0,colon),kind};
}
/**
 * What a run wrote, entity by entity, per producer group and in each kind's distinct total (madarch-64o5.106,
 * madarch-stm0.12). The graph links every assertion a unit's operation wrote to that unit (`system.assertion-unit`, the
 * lineage the plugin host binds), so a vertex of the kind the unit fills is the run's own work: one whose first existence
 * assertion comes at or after the run's own first assertion is created, and one that stood before it and that the run
 * asserted anew is updated. A repeat of values that already stand is neither: the writer reuses the standing assertion,
 * which was recorded before the run's line, and the lineage the unit binds then names that older assertion rather than the
 * run's own work.
 *
 * The producer rows name an entity under each producer that wrote it, because a files plugin and a Git plugin both assert
 * the same file: their rows add to more than the run wrote, and the kind's total counts the entity once. Each kind's
 * total is therefore a count of the distinct vertices, never the sum of the producer rows.
 *
 * The boundary is the run's own line in the store, the database's `recorded_sequence`, never a window of the host's
 * clock: a live run reads the groups that have finished already, and no rounding of milliseconds or step of the clock
 * can drop a record the run wrote.
 *
 * One statement reads the whole run: its cost is the assertions the run's units wrote, never the size of the store, and
 * no query is spent per entity.
 */
export async function readRunEntityCounts(database:FillStateSnapshotDatabase,runId:string):Promise<RunEntityCounts>{
 return await snapshotTransaction(database,async tx=>{
  const run=await readRunNodeIn(tx,runId);
  if(run===undefined)return NO_ENTITY_COUNTS;
  const units=(await runUnits(tx,runId,unitFields,run)).flatMap(record=>{
   const parts=stageUnitPartsOf(record.values);
   return parts===undefined?[]:[{uid:record.uid,plugin:parts.plugin,kind:parts.kind}];
  });
  if(units.length===0)return NO_ENTITY_COUNTS;
  const rows=await withSpan('graph.orchestration.entity-counts',{'db.system':'postgres'},async()=>await tx.query<{kind:string;plugin:string|null;created:string;updated:string}>(`WITH held AS (
     SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(unit_uid uuid,plugin text,kind text)
    ), run_line AS (
     SELECT min(line.recorded_sequence) AS seq
     FROM node run_node
     JOIN edge subject ON subject.to_node=run_node.id
     JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
     JOIN assertion line ON line.assertion_id=attachment.assertion_id
     WHERE run_node.uid=$2::uuid
    ), touched AS (
     SELECT held.plugin,held.kind,subject.to_node AS entity
     FROM held
     JOIN node u ON u.uid=held.unit_uid
     JOIN edge lineage ON lineage.to_node=u.id
     JOIN entity lineage_kind ON lineage_kind.id=lineage.entity_id AND lineage_kind.name='system.assertion-unit'
     JOIN assertion a ON a.assertion_id=lineage.from_node
     JOIN assertion_vertex_subject attachment ON attachment.assertion_id=a.assertion_id
     JOIN edge subject ON subject.id=attachment.subject_edge_id
     JOIN node target ON target.id=subject.to_node
     JOIN entity target_kind ON target_kind.id=target.entity_id
     WHERE target_kind.name=held.kind
      AND a.recorded_sequence>=(SELECT seq FROM run_line)
     GROUP BY held.plugin,held.kind,subject.to_node
    ), started AS (
     SELECT touched.plugin,touched.kind,touched.entity,min(a.recorded_sequence) AS began
     FROM touched
     JOIN edge subject ON subject.to_node=touched.entity
     JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
     JOIN assertion a ON a.assertion_id=attachment.assertion_id AND a.property='$exists' AND a.operation='assert'
     GROUP BY touched.plugin,touched.kind,touched.entity
    )
    SELECT kind,plugin,count(DISTINCT entity) FILTER (WHERE began>=(SELECT seq FROM run_line))::text AS created,
      count(DISTINCT entity) FILTER (WHERE began<(SELECT seq FROM run_line))::text AS updated
    FROM started GROUP BY GROUPING SETS ((kind,plugin),(kind)) ORDER BY kind COLLATE "C",plugin COLLATE "C"`,[JSON.stringify(units.map(unit=>({unit_uid:unit.uid,plugin:unit.plugin,kind:unit.kind}))),run.uid]));
  const producers:RunEntityCount[]=[],totals:RunEntityKindTotal[]=[];
  for(const row of rows.rows){
   const counted={created:Number(row.created),updated:Number(row.updated)};
   if(row.plugin===null)totals.push({kind:row.kind,...counted});else producers.push({plugin:row.plugin,kind:row.kind,...counted});
  }
  return {producers,totals};
 });
}
interface StepChangeCandidate {
  readonly kind: string;
  readonly subject: string;
  readonly vertexUid: string;
  readonly unitId: string;
  readonly generation: number;
  readonly operationUid: string;
  readonly first: string;
  readonly last: string;
  readonly at: string;
  readonly assertionUid: string;
  readonly retirementUid: string | null;
  readonly properties: readonly string[];
}

export interface RunStepChange {
  readonly type: 'created' | 'updated' | 'retired';
  readonly change: {
    readonly kind: string;
    readonly vertexUid: string;
    readonly journal: { readonly runId: string; readonly unitId: string; readonly generation: number; readonly operationUid: string; readonly assertionUid: string };
  };
}

interface StepChangeUnit {
  readonly unitId: string;
  readonly generation: number;
}

export interface StepChangeHistory {
  readonly changes: readonly RunStepChange[];
  readonly units: readonly (StepChangeUnit & {
    readonly complete: boolean;
    readonly children: readonly StepChangeUnit[];
  })[];
}

function hasCompleteChangeHistory(result: unknown): boolean {
  if (typeof result !== 'string') return false;
  try {
    return JSON.parse(result)?.changeHistoryVersion === CHANGE_HISTORY_VERSION;
  } catch {
    return false;
  }
}

export function stepChangeUnitKey(unit: StepChangeUnit): string {
  return JSON.stringify([unit.unitId, unit.generation]);
}

/** Follow only the unit generations sealed with this root. */
export function traceStepChangeUnits(history: ReadonlyMap<string, StepChangeHistory['units'][number]>, root: StepChangeUnit) {
  const pending = [root];
  const keys = new Set<string>();
  let complete = true;
  while (pending.length > 0) {
    const key = stepChangeUnitKey(pending.pop()!);
    if (keys.has(key)) continue;
    keys.add(key);
    const unit = history.get(key);
    complete &&= unit?.complete === true;
    for (const child of unit?.children ?? []) pending.push(child);
  }
  return { keys, complete };
}

/** Read the completion evidence and public vertex changes from the same committed snapshot. */
export async function readRunStepHistory(
  database: FillStateSnapshotDatabase,
  runId: string,
  root?: StepChangeUnit,
  previous?: { readonly stamp: string; readonly changes: readonly RunStepChange[] },
): Promise<StepChangeHistory> {
  return snapshotTransaction(database, async tx => {
    const run = await readRunNodeIn(tx, runId);
    if (run === undefined) return { units: [], changes: [] };
    const own = await runUnits(tx, runId, ['unit_name', 'generation', 'state'], run);
    if (own.length === 0) return { units: [], changes: [] };
    const units = own.map(unit => ({
      uid: unit.uid, name: String(unit.values.unit_name), generation: Number(unit.values.generation),
    }));
    const completions = await completedOperations(tx, own, ['key', 'result'], true);
    const unitsByNode = new Map(own.map((unit, index) => [unit.id, units[index]!]));
    const links = (await edgeRowsIn(tx, 'system.unit-parent', 'to', own.map(unit => unit.id)))
      .filter(link => unitsByNode.has(link.from));
    const sealed = new Set((await readRecordsIn(tx, 'edge', 'system.unit-parent', ['sealed_at'], links.map(link => link.id)))
      .filter(link => link.values.sealed_at !== undefined).map(link => link.id));
    const children = new Map<number, StepChangeUnit[]>();
    for (const link of links) {
      if (!sealed.has(link.id)) continue;
      const unit = unitsByNode.get(link.from)!;
      const held = children.get(link.to) ?? [];
      held.push({ unitId: unit.name, generation: unit.generation });
      children.set(link.to, held);
    }
    const history = own.map((unit, index) => ({
      unitId: units[index]!.name, generation: units[index]!.generation,
      complete: hasCompleteChangeHistory(completions.get(unit.id)?.values.result),
      children: children.get(unit.id) ?? [],
    }));
    const keys = root === undefined ? undefined
      : traceStepChangeUnits(new Map(history.map(unit => [stepChangeUnitKey(unit), unit])), root).keys;
    const selectedUnits = keys === undefined ? units
      : units.filter(unit => keys.has(stepChangeUnitKey({ unitId: unit.name, generation: unit.generation })));
    if (selectedUnits.length === 0) return { units: history, changes: [] };
    const incremental = root === undefined && previous !== undefined && previous.stamp !== '-';
    const baseChanges = incremental ? previous.changes : [];
    const params: unknown[] = [JSON.stringify(selectedUnits), bookkeepingKindNames().filter(kind => kind !== SYSTEM_QUESTION)];
    if (incremental) params.push(previous.stamp);
    const { rows } = await withSpan('graph.orchestration.step-changes', {}, () => tx.query<StepChangeCandidate>(`WITH held AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(uid uuid,name text,generation int)
    ), written AS (
      SELECT held.name,held.generation,kind.name AS kind,target.id AS subject,target.uid::text AS vertex_uid,
        operation.uid AS operation_uid,statement.uid::text AS assertion_uid,a.property,a.operation,a.recorded_sequence,a.recorded_at
      FROM held
      JOIN node unit ON unit.uid=held.uid
      JOIN edge receipt ON receipt.to_node=unit.id AND receipt.entity_id=(SELECT id FROM entity WHERE name='system.operation-unit')
      JOIN node operation ON operation.id=receipt.from_node
      JOIN edge lineage ON lineage.to_node=operation.id AND lineage.entity_id=(SELECT id FROM entity WHERE name='system.assertion-operation')
      JOIN assertion a ON a.assertion_id=lineage.from_node
      JOIN edge attribution ON attribution.from_node=a.assertion_id AND attribution.to_node=unit.id
        AND attribution.entity_id=(SELECT id FROM entity WHERE name='system.assertion-unit')
      JOIN node statement ON statement.id=a.assertion_id
      JOIN assertion_vertex_subject attachment ON attachment.assertion_id=a.assertion_id
      JOIN edge subject ON subject.id=attachment.subject_edge_id
      JOIN node target ON target.id=subject.to_node
      JOIN entity kind ON kind.id=target.entity_id
      WHERE a.context_id=1 AND kind.name NOT LIKE 'system.%' AND NOT (kind.name=ANY($2::text[]))
        ${incremental ? 'AND a.recorded_sequence>$3::bigint' : ''}
        AND NOT EXISTS (SELECT 1 FROM edge earlier WHERE earlier.from_node=a.assertion_id
          AND earlier.entity_id=lineage.entity_id AND earlier.id<lineage.id)
    )
    SELECT kind,subject::text AS subject,vertex_uid AS "vertexUid",name AS "unitId",generation,
      operation_uid::text AS "operationUid",min(recorded_sequence)::text AS first,max(recorded_sequence)::text AS last,
      max(recorded_at)::text AS at,(array_agg(assertion_uid ORDER BY recorded_sequence DESC))[1] AS "assertionUid",
      (array_agg(assertion_uid ORDER BY recorded_sequence DESC) FILTER (WHERE property='$exists' AND operation='retract'))[1] AS "retirementUid",
      array_agg(DISTINCT property) AS properties
    FROM written GROUP BY kind,subject,vertex_uid,name,generation,operation_uid
    ORDER BY min(recorded_sequence), name COLLATE "C", generation, operation_uid, subject`, params));
    if (rows.length === 0) return { units: history, changes: [...baseChanges] };

    // Load only `$exists` first so created and retired vertices never pull full property payloads (blobs, text) into memory.
    const existenceScope = new Map<string, Set<number>>();
    for (const row of rows) {
      let ids = existenceScope.get(row.kind);
      if (ids === undefined) { ids = new Set<number>(); existenceScope.set(row.kind, ids); }
      ids.add(Number(row.subject));
    }
    const existenceHistories = new Map<number, StoredAssertion[]>();
    const existenceLoaded = await loadAssertionsBatch(tx, [...existenceScope].map(([kind, ids]) => ({
      sort: 'vertex', kind, subjectIds: [...ids], properties: ['$exists'],
    })), undefined, 'values');
    for (const assertion of existenceLoaded.flat()) {
      if (assertion.language !== null) continue;
      const list = existenceHistories.get(assertion.subjectId);
      if (list === undefined) existenceHistories.set(assertion.subjectId, [assertion]);
      else list.push(assertion);
    }

    const valueAt = (history: readonly StoredAssertion[], at: string, seq: string) => selectAssertions(history, {
      validAt: at, recordedAt: at, contexts: [1], contextRecordedThrough: { 1: seq },
    }).selected?.value;

    const classified: ({ readonly kind: 'resolved'; readonly type: RunStepChange['type']; readonly row: StepChangeCandidate }
      | { readonly kind: 'check-update'; readonly row: StepChangeCandidate; readonly before: string })[] = [];
    const updateScope = new Map<string, { ids: Set<number>; properties: Set<string> }>();
    for (const row of rows) {
      const subjectId = Number(row.subject);
      const existence = existenceHistories.get(subjectId);
      if (existence === undefined) continue;
      const before = (BigInt(row.first) - 1n).toString();
      const wasActive = valueAt(existence, row.at, before) === true;
      const isActive = valueAt(existence, row.at, row.last) === true;
      if (wasActive && !isActive && row.retirementUid !== null) {
        classified.push({ kind: 'resolved', type: 'retired', row });
      } else if (!wasActive && isActive) {
        classified.push({ kind: 'resolved', type: 'created', row });
      } else if (wasActive && isActive) {
        const nonExistence = row.properties.filter(property => property !== '$exists');
        if (nonExistence.length === 0) continue;
        let scope = updateScope.get(row.kind);
        if (scope === undefined) { scope = { ids: new Set<number>(), properties: new Set<string>() }; updateScope.set(row.kind, scope); }
        scope.ids.add(subjectId);
        for (const property of nonExistence) scope.properties.add(property);
        classified.push({ kind: 'check-update', row, before });
      }
    }

    const propertyHistories = new Map<number, Map<string, StoredAssertion[]>>();
    if (updateScope.size > 0) {
      const loaded = await loadAssertionsBatch(tx, [...updateScope].map(([kind, scope]) => ({
        sort: 'vertex', kind, subjectIds: [...scope.ids], properties: [...scope.properties],
      })), undefined, 'values');
      for (const assertion of loaded.flat()) {
        const fields = propertyHistories.get(assertion.subjectId) ?? new Map<string, StoredAssertion[]>();
        const slot = JSON.stringify([assertion.property, assertion.language]);
        const list = fields.get(slot) ?? [];
        list.push(assertion);
        fields.set(slot, list);
        propertyHistories.set(assertion.subjectId, fields);
      }
    }

    const valueKey = (value: unknown) => value === undefined ? undefined : canonicalAssertionValue(value);
    const changes: RunStepChange[] = [];
    for (const entry of classified) {
      const { row } = entry;
      let type: RunStepChange['type'];
      if (entry.kind === 'resolved') {
        type = entry.type;
      } else {
        const fields = propertyHistories.get(Number(row.subject));
        if (fields === undefined || ![...fields.values()].some(fieldHistory =>
          fieldHistory[0]!.property !== '$exists' && row.properties.includes(fieldHistory[0]!.property) &&
          valueKey(valueAt(fieldHistory, row.at, entry.before)) !== valueKey(valueAt(fieldHistory, row.at, row.last)))) {
          continue;
        }
        type = 'updated';
      }
      changes.push({ type, change: {
        kind: row.kind, vertexUid: row.vertexUid,
        journal: { runId, unitId: row.unitId, generation: row.generation, operationUid: row.operationUid,
          assertionUid: type === 'retired' ? row.retirementUid! : row.assertionUid },
      } });
    }
    return { units: history, changes: incremental ? [...baseChanges, ...changes] : changes };
  });
}

function readAddressedCheck(value: unknown): { addressedCheck?: AddressedCheckPlan } {
  return typeof value === 'string' ? { addressedCheck: addressedCheckPlan.parse(JSON.parse(value)) } : {};
}

export async function recordAddressedCheckIn(tx: SqlExecutor, unitId: string, generation: number, check: AddressedCheckPlan): Promise<void> {
  await locked(tx);
  const uid = await requiredUnit(tx, unitId, generation);
  await write(tx, 'system.unit', uid, { plan_addressed_check: JSON.stringify(check) });
}

export async function unitPlanIn(tx:SqlExecutor,unitId:string,generation:number):Promise<UnitPlanRecord|null>{
 const uid=await readUnitGraphUidIn(tx,unitId,generation);if(!uid)return null;
 const unit=await read(tx,'system.unit',uid),v=unit?.values;if(!v||v.planned_at===undefined)return null;
 const versions=await related(tx,'system.unit-cache-version','system.unit-cache-version-unit',uid);
 const edge=(await edgeRowsIn(tx,'system.unit-run','from',[unit!.id]))[0];
 const run=edge===undefined?undefined:(await readRecordsIn(tx,'vertex','system.run',['run_name'],[edge.to]))[0];
 if(!run)throw new Error(`${import.meta.path}: planned unit ${unitId}/${generation} has no run`);
 return {unitId,generation,runId:String(run.values.run_name),stageId:String(v.plan_stage_name),stageUnitId:String(v.plan_stage_unit_name),scope:String(v.plan_scope),...readAddressedCheck(v.plan_addressed_check),stagePosition:Number(v.plan_stage_position),planPosition:Number(v.plan_position),plannedAt:Number(v.planned_at),...(versions.length?{cacheVersions:Object.fromEntries(versions.map(row=>[String(row.values.name),String(row.values.version)]))}:{})};
}
export async function recordUnitPlanIn(tx:SqlExecutor,options:UnitPlanOptions):Promise<UnitPlanRecord>{
 await locked(tx);const uid=await requiredUnit(tx,options.unitId,options.generation);
 const vertices:import('./contract.js').VertexDraft[]=[{kind:'system.unit',uid,key:{},values:{plan_stage_name:options.stageId,plan_stage_unit_name:options.stageUnitId,plan_scope:options.scope,plan_stage_position:options.stagePosition,plan_position:options.planPosition,planned_at:options.at,...(options.addressedCheck === undefined ? {} : { plan_addressed_check: JSON.stringify(options.addressedCheck) })},producer:'fill-orchestration',producerVersion:'1'}];
 const versions=await related(tx,'system.unit-cache-version','system.unit-cache-version-unit',uid);
 const {contract,binding}=await orchestrationBinding(tx);
 const edges:import('./contract.js').EdgeDraft[]=[];
 for(const [name,version] of Object.entries(options.cacheVersions??{})){
  const childUid=versions.find(row=>row.values.name===name)?.uid??newUid();
  vertices.push({kind:'system.unit-cache-version',uid:childUid,key:{},values:{name,version},producer:binding.sourceUid,producerVersion:binding.contractVersion});
  edges.push({kind:'system.unit-cache-version-unit',from:{kind:'system.unit-cache-version',uid:childUid,key:{}},to:{kind:'system.unit',uid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion});
 }
 await publishGraphDrafts(tx,contract,{vertices,edges,removals:versions.filter(row=>!(String(row.values.name) in (options.cacheVersions??{}))).map(row=>({kind:'system.unit-cache-version',uid:row.uid,key:{},producer:binding.sourceUid}))});
 return {...options,plannedAt:options.at};
}
export async function readUnitPlan(database:FillStateSnapshotDatabase,unitId:string,generation:number):Promise<UnitPlanRecord|null>{return snapshotTransaction(database,tx=>unitPlanIn(tx,unitId,generation));}
async function readUnitPlansIn(
  tx: SqlExecutor,
  targets: readonly { readonly unitId: string; readonly generation: number }[],
): Promise<readonly (UnitPlanRecord | null)[]> {
  if (targets.length === 0) return [];
  const unitNameTable = assertionValueTableName('system.unit', 'vertex', 'unit_name');
  const generationTable = assertionValueTableName('system.unit', 'vertex', 'generation');
  const held = await tx.query<{ id: string; uid: string; key: Record<string, unknown> }>(
    `SELECT DISTINCT n.id::text AS id, n.uid::text AS uid, n.key
     FROM unnest($1::text[], $2::integer[]) AS req(unit_name, generation)
     JOIN "${unitNameTable}" uv ON uv.value = req.unit_name
     JOIN assertion_vertex_subject us ON us.assertion_id = uv.assertion_id
     JOIN edge ue ON ue.id = us.subject_edge_id
     JOIN node n ON n.id = ue.to_node
     WHERE EXISTS (
       SELECT 1
       FROM "${generationTable}" gv
       JOIN assertion_vertex_subject gs ON gs.assertion_id = gv.assertion_id
       JOIN edge ge ON ge.id = gs.subject_edge_id
       WHERE ge.to_node = n.id AND gv.value = req.generation
     )`,
    [targets.map(target => target.unitId), targets.map(target => target.generation)],
  );
  if (held.rows.length === 0) return targets.map(() => null);
  const identities = held.rows.map(row => ({ id: Number(row.id), uid: row.uid, key: row.key }));
  const units = await withSpan('graph.orchestration.records', {}, async () =>
    readSelectedKindAssertions(tx, 'vertex', 'system.unit', [
      'unit_name', 'generation', 'plan_stage_name', 'plan_stage_unit_name', 'plan_scope',
      'plan_addressed_check', 'plan_stage_position', 'plan_position', 'planned_at',
    ], { ...fillStateSelection, identities }),
  );
  const planned = units.filter(row => row.values.planned_at !== undefined);
  if (planned.length === 0) return targets.map(() => null);
  const plannedIds = planned.map(row => row.id);
  const runEdges = await edgeRowsIn(tx, 'system.unit-run', 'from', plannedIds);
  const runByUnit = new Map<number, number>();
  for (const edge of runEdges) if (!runByUnit.has(edge.from)) runByUnit.set(edge.from, edge.to);
  const runIds = [...new Set(runByUnit.values())];
  const runs = runIds.length === 0 ? [] : await readRecordsIn(tx, 'vertex', 'system.run', ['run_name'], runIds);
  const runNameById = new Map(runs.map(row => [row.id, String(row.values.run_name)]));
  const links = await edgeRowsIn(tx, 'system.unit-cache-version-unit', 'to', plannedIds);
  const active = links.length === 0 ? [] : await readKindAssertions(tx, 'edge', 'system.unit-cache-version-unit', [], undefined, links.map(link => link.id));
  const versions = active.length === 0 ? [] : await readKindAssertions(tx, 'vertex', 'system.unit-cache-version', fields['system.unit-cache-version']!, undefined, [...new Set(active.map(link => link.from!))]);
  const byId = new Map(versions.map(row => [row.id, row]));
  const byUnit = new Map<number, Record<string, string>>();
  for (const link of active) {
    const version = byId.get(link.from!);
    if (version) {
      let heldVersions = byUnit.get(link.to!);
      if (!heldVersions) { heldVersions = {}; byUnit.set(link.to!, heldVersions); }
      heldVersions[String(version.values.name)] = String(version.values.version);
    }
  }
  const byTarget = new Map<string, UnitPlanRecord>();
  for (const row of planned) {
    const v = row.values;
    const unitId = String(v.unit_name);
    const generation = Number(v.generation);
    const runNodeId = runByUnit.get(row.id);
    const runId = runNodeId === undefined ? undefined : runNameById.get(runNodeId);
    if (runId === undefined) throw new Error(`${import.meta.path}: planned unit ${unitId}/${generation} has no run`);
    const cacheVersions = byUnit.get(row.id);
    byTarget.set(`${unitId}\u0000${String(generation)}`, {
      unitId,
      generation,
      runId,
      stageId: String(v.plan_stage_name),
      stageUnitId: String(v.plan_stage_unit_name),
      scope: String(v.plan_scope),
      ...readAddressedCheck(v.plan_addressed_check),
      stagePosition: Number(v.plan_stage_position),
      planPosition: Number(v.plan_position),
      plannedAt: Number(v.planned_at),
      ...(cacheVersions ? { cacheVersions } : {}),
    });
  }
  return targets.map(target => byTarget.get(`${target.unitId}\u0000${String(target.generation)}`) ?? null);
}
/** Batch-read plan rows for explicit `(unitId, generation)` targets in one snapshot transaction. */
export async function readUnitPlans(
  database: FillStateSnapshotDatabase,
  targets: readonly { readonly unitId: string; readonly generation: number }[],
): Promise<readonly (UnitPlanRecord | null)[]> {
  if (targets.length === 0) return [];
  return await snapshotTransaction(database, tx => readUnitPlansIn(tx, targets));
}
export async function readRunPlans(database:FillStateSnapshotDatabase,runId:string,options:{readonly history?:boolean}={}):Promise<readonly UnitPlanRecord[]>{return snapshotTransaction(database,tx=>readRunPlansIn(tx,runId,options));}
export async function readRunPlansIn(tx:SqlExecutor,runId:string,options:{readonly history?:boolean}={},currentUnits?:readonly AssertionRecord[]):Promise<readonly UnitPlanRecord[]>{
  const units=currentUnits??await runUnits(tx,runId);
  const replaced=currentUnits!==undefined||options.history||units.length===0?new Set<number>():new Set((await edgeRowsIn(tx,'system.unit-replacement','from',units.map(row=>row.id))).map(edge=>edge.from));
  const current=units.filter(row=>!replaced.has(row.id));
  if(!options.history){
   const names=new Set<string>();
   for(const row of current){const name=String(row.values.unit_name);if(names.has(name))raise(`graph system.unit: ambiguous generation of ${name}`);names.add(name);}
  }
  const planned=current.filter(row=>row.values.planned_at!==undefined);
  if(planned.length===0)return [];
  const links=await edgeRowsIn(tx,'system.unit-cache-version-unit','to',planned.map(row=>row.id));
  const active=links.length===0?[]:await readKindAssertions(tx,'edge','system.unit-cache-version-unit',[],undefined,links.map(link=>link.id));
  const versions=active.length===0?[]:await readKindAssertions(tx,'vertex','system.unit-cache-version',fields['system.unit-cache-version']!,undefined,[...new Set(active.map(link=>link.from!))]);
  const byId=new Map(versions.map(row=>[row.id,row]));
  const byUnit=new Map<number,Record<string,string>>();
  for(const link of active){const version=byId.get(link.from!);if(version){let held=byUnit.get(link.to!);if(!held){held={};byUnit.set(link.to!,held);}held[String(version.values.name)]=String(version.values.version);}}
  return planned.map(row=>{
   const v=row.values,cacheVersions=byUnit.get(row.id);
   return {unitId:String(v.unit_name),generation:Number(v.generation),runId,stageId:String(v.plan_stage_name),stageUnitId:String(v.plan_stage_unit_name),scope:String(v.plan_scope),...readAddressedCheck(v.plan_addressed_check),stagePosition:Number(v.plan_stage_position),planPosition:Number(v.plan_position),plannedAt:Number(v.planned_at),...(cacheVersions?{cacheVersions}:{})};
  }).sort((a,b)=>byCodePoint(a.unitId,b.unitId));
 }
export async function appendProgressIn(tx:SqlExecutor,event:Omit<FillProgressEvent,'seq'>):Promise<FillProgressEvent>{
 return (await appendProgressBatchIn(tx,[event]))[0]!;
}
export async function appendProgress(database:OrchestratorDatabase,event:Omit<FillProgressEvent,'seq'>):Promise<FillProgressEvent>{
 return (await appendProgresses(database,[event]))[0]!;
}
export async function appendProgressBatchIn(tx:SqlExecutor,events:readonly Omit<FillProgressEvent,'seq'>[]):Promise<readonly FillProgressEvent[]>{
 await locked(tx);
 if(!events.length)return [];
 if(events.some(event=>event.runId!==events[0]!.runId))throw new Error(`${import.meta.path}: appendProgressBatchIn requires one run`);
 const first=events[0]!,uid=await requiredRun(tx,first.runId);
 const parameters:unknown[]=[uid];
 const parameter=(value:unknown):string=>{parameters.push(value);return `$${parameters.length}`;};
 const selected=assertionSelectionSql(`SELECT 0 AS request_index,p.id AS subject_id,p.id AS original_subject_id,
   an.uid::text AS id,a.property,a.context_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_at,a.recorded_sequence::text,v.value,
   (SELECT lineage.to_node::text FROM edge lineage JOIN entity lk ON lk.id=lineage.entity_id WHERE lineage.from_node=a.assertion_id AND lk.name='system.assertion-source') AS source
   FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node r ON r.id=e.to_node JOIN node p ON p.id=e.from_node
   JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id IN (SELECT id FROM edge WHERE to_node=p.id)
   JOIN assertion a ON a.assertion_id=attachment.assertion_id JOIN node an ON an.id=a.assertion_id
   JOIN "${assertionValueTableName('system.progress','vertex','seq')}" v ON v.assertion_id=a.assertion_id
   WHERE k.name='system.progress-run' AND r.uid=$1::uuid AND a.property='seq'`,fillStateSelection,parameter);
 const last=await withSpan('graph.progress.sequence', {}, async () => await tx.query<{seq:number}>(`SELECT value AS seq FROM (${selected}) selected WHERE selected ORDER BY value DESC LIMIT 1`,parameters));
 let seq=Number(last.rows[0]?.seq??0);
 const {contract,binding}=await orchestrationBinding(tx);
 const vertices:import('./contract.js').VertexDraft[]=[],edges:import('./contract.js').EdgeDraft[]=[];
 const unitUids=new Map<string,string>(),out:FillProgressEvent[]=[];
 for(const event of events){
  const progressUid=newUid(),selectedSeq=++seq;
  vertices.push({kind:'system.progress',uid:progressUid,key:{},values:{seq:selectedSeq,at:event.at,stage:event.stage,unit_name:event.unitId,generation:event.generation??0,kind:event.kind,summary:event.summary},producer:binding.sourceUid,producerVersion:binding.contractVersion});
  const from={kind:'system.progress',uid:progressUid,key:{}};
  edges.push({kind:'system.progress-run',from,to:{kind:'system.run',uid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion});
  if(event.unitId&&event.generation!==null){
   const key=JSON.stringify([event.unitId,event.generation]);
   let unitUid=unitUids.get(key);
   if(unitUid===undefined){unitUid=await requiredUnit(tx,event.unitId,event.generation);unitUids.set(key,unitUid);}
   edges.push({kind:'system.progress-unit',from,to:{kind:'system.unit',uid:unitUid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion});
  }
  out.push({...event,seq:selectedSeq});
 }
 await publishGraphDrafts(tx,contract,{vertices,edges,removals:[]});
 return out;
}
export async function appendProgresses(database:OrchestratorDatabase,events:readonly Omit<FillProgressEvent,'seq'>[]):Promise<readonly FillProgressEvent[]>{
 if(!events.length)return [];if(events.some(event=>event.runId!==events[0]!.runId))throw new Error(`${import.meta.path}: appendProgresses requires one run`);
 return transaction(database,'write',tx=>appendProgressBatchIn(tx,events));
}
/** Read notice payloads and the cursor past visible events, optionally beginning at the store revision a reader opened. */
export async function readProgressNotices(
  database: FillStateSnapshotDatabase, runId: string, sinceSeq: number, afterStamp?: string,
): Promise<{
  readonly last: number;
  readonly events: readonly Pick<FillProgressEvent, 'seq' | 'unitId' | 'summary'>[];
}> {
  return await snapshotTransaction(database, async tx => {
    const uid = await readRunGraphUidIn(tx, runId);
    if (uid === undefined) return {last: sinceSeq, events: []};
    const matches = await progressSubjectsAfter(tx, uid, sinceSeq, afterStamp);
    const latest = matches[0];
    if (latest === undefined) return {last: sinceSeq, events: []};

    const selection = {...fillStateSelection, includeEvidence: false};
    const [tip] = await readSelectedKindAssertions(tx, 'vertex', 'system.progress', ['seq'], {...selection, subjectIds: [latest.id]});
    // Verify the historical upper bound against the effective stream before advancing the cursor.
    const atTip = tip?.values.seq === latest.seq;
    const last = atTip ? latest.seq : (await readSelectedKindAssertions(
      tx, 'vertex', 'system.progress', ['seq'], {...selection, subjectIds: matches.map(row => row.id)},
    )).reduce((max, row) => Math.max(max, Number(row.values.seq)), sinceSeq);
    const params: unknown[] = [matches.map(row => row.id)];
    const param = (value: unknown) => `$${params.push(value)}`;
    const kindTable = assertionValueTableName('system.progress', 'vertex', 'kind');
    // Check the typed kind through each candidate's attachment before selecting its effective payload.
    const published = `
      SELECT candidate.id FROM unnest($1::bigint[]) candidate(id)
      CROSS JOIN LATERAL (
        SELECT 1 FROM edge subject
        JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
        JOIN "${kindTable}" kind USING (assertion_id)
        WHERE subject.to_node=candidate.id
          AND subject.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
          AND kind.value='unit-published'
        LIMIT 1
      ) publication`;
    const selected = selectedVertexValuesSql('system.progress', ['$exists', 'seq', 'kind', 'unit_name', 'summary'],
      published, param, fillStateSelection);
    const result = await withSpan('graph.progress.notices', {}, () => tx.query<{ properties: Record<string, unknown> }>(`
      SELECT properties FROM (${selected}) events
      WHERE properties->'$exists'='true'::jsonb AND properties->>'kind'='unit-published'
      ORDER BY (properties->>'seq')::int`, params));
    return {last, events: result.rows.map(({properties}) =>
      ({seq: Number(properties.seq), unitId: String(properties.unit_name), summary: String(properties.summary)}))};
  });
}
export async function readProgress(database:FillStateSnapshotDatabase,runId:string,options:{readonly limit?:number;readonly sinceSeq?:number}={}):Promise<readonly FillProgressEvent[]>{return snapshotTransaction(database,async tx=>{
 const uid=await readRunGraphUidIn(tx,runId);if(!uid)return [];
 // A reader that holds a cursor asks for the events after it (ALX-2181): the journal is filtered by the stored sequence
 // before any of it is read, so the cost of one notice is the events it is about, never the run's whole history.
 const after=options.sinceSeq===undefined?undefined:(await progressSubjectsAfter(tx,uid,options.sinceSeq)).map(row=>row.id);
 if(after!==undefined&&after.length===0)return [];
 const events=(after===undefined?await related(tx,'system.progress','system.progress-run',uid):await readKindAssertions(tx,'vertex','system.progress',fields['system.progress']!,undefined,after)).map(({values:v}):FillProgressEvent=>({runId,seq:Number(v.seq),at:Number(v.at),stage:String(v.stage),unitId:String(v.unit_name),generation:Number(v.generation)||null,kind:v.kind as ProgressKind,summary:String(v.summary)})).sort((a,b)=>a.seq-b.seq);
 return options.limit===undefined?events:events.slice(Math.max(0,events.length-options.limit));
});}
/**
 * The progress vertices of one run whose committed sequence stands after a cursor: one statement over the run's own
 * edges and the assertion that carries each event's `seq`, so the journal of a long run is never read to skip it.
 */
async function progressSubjectsAfter(tx:SqlExecutor,runUid:string,sinceSeq:number,afterStamp?:string):Promise<readonly {id:number;seq:number}[]>{
 const table=assertionValueTableName('system.progress','vertex','seq');
 const rows=await withSpan('graph.progress.after',{},async()=>(await tx.query<{id:string;seq:number}>(`SELECT e.from_node::text AS id,max(property.value) AS seq
   FROM node target
   CROSS JOIN LATERAL (
     SELECT from_node FROM edge WHERE to_node=target.id
       AND entity_id=(SELECT id FROM entity WHERE name='system.progress-run') OFFSET 0
   ) e
   CROSS JOIN LATERAL (
     SELECT v.value FROM edge subject
     JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
     JOIN "${table}" v USING (assertion_id)
     ${afterStamp === undefined ? '' : 'JOIN assertion a USING (assertion_id)'}
     WHERE subject.to_node=e.from_node
       AND subject.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
       AND v.value>$2::bigint
     ${afterStamp === undefined ? '' : 'GROUP BY v.value HAVING min(a.recorded_sequence)>$3::bigint'}
     OFFSET 0
   ) property
   WHERE target.uid=$1::uuid
   GROUP BY e.from_node ORDER BY seq DESC, e.from_node`,[runUid,String(Math.trunc(sinceSeq)),
    ...(afterStamp === undefined ? [] : [afterStamp === '-' ? '0' : afterStamp])])).rows);
 return rows.map(({id,seq})=>({id:Number(id),seq}));
}

export async function recordInheritedUnitIn(tx:SqlExecutor,options:{readonly runId:string;readonly unitId:string;readonly generation:number}):Promise<void>{

  await locked(tx);
  const runUid=await requiredRun(tx,options.runId),unitUid=await requiredUnit(tx,options.unitId,options.generation);
  if((await read(tx,'system.unit',unitUid))?.values.state!=='published')raise(`cannot inherit unpublished unit ${options.unitId}/${options.generation}`);
  const {contract,binding}=await orchestrationBinding(tx);
  await publishGraphDrafts(tx,contract,{vertices:[],removals:[],edges:[{kind:'system.run-inherited-unit',discriminator:unitUid,from:{kind:'system.run',uid:runUid,key:{}},to:{kind:'system.unit',uid:unitUid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion}]});
}

/** Records the succeeded run whose full coverage a proven no-op run inherits without per-unit writes. */
export async function recordRunBaselineIn(tx:SqlExecutor,options:{readonly runId:string;readonly baselineRunId:string}):Promise<void>{
  await locked(tx);
  const uid=await requiredRun(tx,options.runId);
  await child(tx,"system.run-target","system.run-target-run","system.run",uid,{role:"baseline-run",name:options.baselineRunId,position:0});
}

/** Records multiple inherited published generations for one run in a single publication call. */
export async function recordInheritedUnitsBatchIn(tx:SqlExecutor,options:{readonly runId:string;readonly units:readonly {readonly unitId:string;readonly generation:number}[]}):Promise<void>{
  if(options.units.length===0)return;
  await locked(tx);
  const runUid=await requiredRun(tx,options.runId);
  const {contract,binding}=await orchestrationBinding(tx);
  const edges=[];
  for(const item of options.units){
    const unitUid=await requiredUnit(tx,item.unitId,item.generation);
    if((await read(tx,"system.unit",unitUid))?.values.state!=="published")raise(`cannot inherit unpublished unit ${item.unitId}/${item.generation}`);
    edges.push({kind:"system.run-inherited-unit",discriminator:unitUid,from:{kind:"system.run",uid:runUid,key:{}},to:{kind:"system.unit",uid:unitUid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion});
  }
  await publishGraphDrafts(tx,contract,{vertices:[],removals:[],edges});
}
