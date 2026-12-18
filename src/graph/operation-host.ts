/** Immediate checked writes and graph receipts, decision 0039 item 24. */
import { AGENT_USAGE, AGENT_USAGE_RUN, AGENT_USAGE_UNIT, bookkeepingKindNames, CHANGE_HISTORY_START, CHANGE_HISTORY_VERSION } from './system-contract.js';
import { publishAgentJournal, publishAgentJournalAttempt, publishAgentQuestion, installsAgentQuestions, type AgentQuestionReason, type AgentQuestionScope, type TextQuestionResult, type AgentJournalAttemptDraft, type AgentJournalEntry } from './agent-journal.js';
// The journal's kind names and grant are contract data (madarch-56a80): reading them at this module's own
// initialization must not reach the journal's writer and the fill it pulls in.
import { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_PERMISSIONS } from './agent-journal-contract.js';
import { publishAgentUsage, type AgentUsageRecord } from './agent-usage.js';
import { assertOutcomeApplicability, type ApplicabilitySnapshot } from './applicability.js';
import {withFillStateIn,readRunGraphUidIn,readUnitGraphUidIn,readUnitGenerationIn,readUnitIn,edgeRowsIn,readNodeIdIn,readRecordsIn,fillStateSelection,type GraphWriteContext} from './fill-state.js';
import {SQL_TRANSACTION_KINDS} from '../sql-driver.js';
import {readConfirmedDeferredIn} from './fill-orchestration.js';
import {readSealedParentsIn} from './fill-orchestration.js';
import {startupBinding} from './manifest-publication.js';
import type { DatabaseOwner } from '../adapters/database-owner.js';
import type { OuterTransaction } from '../history-types.js';
import { byCodePoint } from '../model/order.js';
import { canonicalJsonDigest } from '../model/canonical.js';
import { log } from '../obs/log.js';
import { withSpan } from '../obs/trace.js';
import { assertionValueTableName, type GraphContract } from './contract.js';
import { loadAssertionsBatch } from './assertion-read.js';
import { readKindsAssertions } from './records.js';
import { acquireGraphWriteLock, admitRetirements, bindWriteCapability, blockedRetirements, bootstrapWriteIdentity, canonicalJson, publishGraphDrafts, subjectUid, writeAssertion, writeAssertions, type WriteCapability, type WriteSubject } from './write.js';
import { AGENT_RETIREMENTS_GROUP, recordedOperationDrafts } from './graph-writes.js';
import { newUid } from './uid.js';
import { reconcileDisputes } from './disputes.js';
import { readProducerOutcomesIn } from './producer-outcomes.js';
import { producerClean } from '../fill/producer-outcomes.js';
import type { ClaimedJob, EnqueueRequest, QueueService } from '../fill/queue.js';

/**
 * Where this module's own failures stand: its source path, never the path of the file the engine was
 * bundled into (madarch-64o5.200). `import.meta.url` is `/$bunfs/root/<binary>` in a packaged binary,
 * and that location reaches a reader as the head of a run's failure detail.
 */
const WHERE = 'src/graph/operation-host.ts';

/** A fenced operation cannot write after its queue attempt loses authority. */
export class AttemptStaleError extends Error {}
/**
 * One precondition of an operation (0039 item 24): a subject's graph revision as a person's read answered it, named by
 * uid, or this source's stream position for a subject a plugin's reconcile named by identity. A subject precondition
 * with no sequence states that this source never asserted the subject.
 */
export type OperationPrecondition =
  | { readonly uid: string; readonly recordedSequence: string }
  | { readonly subject: WriteSubject; readonly recordedSequence?: string };
/** A read decided this operation from a sequence the graph no longer holds: the producer rereads and replans. */
class RevisionConflictError extends Error { readonly code = 'REVISION_CONFLICT'; }
export interface OperationRequest {
  readonly key: string;
  readonly request: unknown;
  /** Set by the host only for a new agent submit_result receipt. */
  readonly agentSubmission?: true;
  readonly preconditions?: readonly OperationPrecondition[];
  readonly completion?: {readonly unitState?:'retry_wait'; readonly output:object; readonly enqueue:readonly EnqueueRequest[];readonly outcome?:import('../fill/producer-outcomes.js').ProducerOutcomeDraft};
}
export interface OperationReceiptRequest {
  readonly request: OperationRequest['request'];
  readonly preconditions: NonNullable<OperationRequest['preconditions']>;
  readonly completion: NonNullable<OperationRequest['completion']> | null;
}
export function canonicalOperationRequest(request: OperationRequest): string {
  const receipt: OperationReceiptRequest = { request: request.request, preconditions: request.preconditions ?? [], completion: request.completion ?? null };
  return canonicalJson({ ...receipt, completion: receipt.completion === null ? null : {
    ...receipt.completion,
    enqueue: receipt.completion.enqueue.map(({ startAfter, ...enqueue }) => ({ ...enqueue, ...(startAfter === undefined ? {} : { startAfter: startAfter.toISOString() }) })),
  } });
}
export interface OperationHostOptions {
  readonly owner:DatabaseOwner; readonly queue:QueueService; readonly job:ClaimedJob;
  readonly contract:GraphContract; readonly capability:WriteCapability;
  readonly runUid:string; readonly unitUid:string; readonly context?:number;
  /** Scheduler identity resolved from the claim, independent of anything in the request body. */
  readonly fillScope?: { readonly runId: string; readonly unitId: string; readonly generation: number };
  readonly applicability?: ApplicabilitySnapshot;
}
export interface OperationWriteContext extends GraphWriteContext { readonly binding:WriteCapability; readonly runUid:string;
  /**
   * One group's terms, checked under this operation's own lock and before it writes a fact (ALX-2107). The immediate
   * variant's terms are checked before the callback runs; the final variant asks per group, so a group decided from a
   * stale read fails the revision check before it can apply or be deferred.
   */
  checkPreconditions(preconditions: readonly OperationPrecondition[]): Promise<void>;
  /**
   * The terms of a whole final batch, read once (ALX-3169): the final variants of an operation ask every group at
   * once, so one read answers them and only a group whose subject an earlier group wrote is re-read. The answers and
   * refusals are exactly the ones `checkPreconditions` gives group by group. Each check rebinds the producer's own
   * grant, as `checkPreconditions` does.
   */
  beginPreconditions(groups: readonly (readonly OperationPrecondition[])[]): Promise<PreconditionBatch>;
}
export interface OperationHost {
  fail(reason:string,apply?:(tx:OuterTransaction,context:OperationWriteContext)=>Promise<void>):Promise<boolean>;
  execute<Result>(request:OperationRequest,apply:(tx:OuterTransaction,context:OperationWriteContext)=>Promise<Result>):Promise<Result>;
  openAgentQuestion(targetUid: string, reason: AgentQuestionReason, questionScope: AgentQuestionScope): Promise<string | undefined>;
  openTextQuestion(targetUid: string, text: string, questionScope: AgentQuestionScope): Promise<TextQuestionResult | undefined>;
  writeAgentUsage(records: readonly AgentUsageRecord[]): Promise<void>;
  /**
   * The turn's normalized journal, as a best effort of its own (madarch-47vw.1, rule 3): it is admitted only while the
   * claim still holds the unit, and a lost claim or a refused write leaves the unit's facts, counters, outcome and loop
   * breaker exactly as they stood. The caller's own turn never fails on it.
   */
  writeAgentJournal(journal: { readonly entries: readonly AgentJournalEntry[]; readonly dropped: number }): Promise<void>;
}

const usagePermissions = [AGENT_USAGE, AGENT_USAGE_RUN, AGENT_USAGE_UNIT].map(kind => ({
  kind, properties: ['*'], assert: true, retractOwn: true,
}));
const systemPermissions = [
  ...['system.run','system.unit'].map(kind=>({kind,properties:Object.keys({committed_operations:true,last_progress:true,reason:true,outcome:true,produced_kind:true,producer:true,produced:true,producer_version:true,end_state:true,problems:true,confirmed_deferred:true,plan_scope:true,$exists:true}),assert:true,retractOwn:true})),
  ...['system.operation','system.operation-unit','system.operation-author','system.kind-applicability','system.applicability-kind','system.applicability-product'].map(kind=>({kind,properties:['*'],assert:true,retractOwn:true})),
  ...AGENT_JOURNAL_PERMISSIONS,
];
function trusted(binding:WriteCapability,operationUid:string,unitUid:string):WriteCapability {
  return {...binding,operationUid,unitUid,permissions:[...binding.permissions,...systemPermissions]};
}
async function node(tx:OuterTransaction,uid:string):Promise<string> {
  return await withSpan('graph.operation.node', {}, async () => {
    const row=(await tx.query<{id:string}>('SELECT id::text AS id FROM node WHERE uid=$1::uuid',[uid])).rows[0];
    if(!row)throw new Error(`${WHERE}:38: TARGET_MISSING ${uid}`);
    return row.id;
  });
}
async function selectedFieldBatch(tx:OuterTransaction,requests:readonly {kind:string;id:string;properties:readonly string[]}[],context:number):Promise<Record<string,unknown>[]> {
  const batches=await loadAssertionsBatch(tx,requests.map(({kind,id,properties})=>({sort:'vertex' as const,kind,properties,subjectIds:[Number(id)]})),{...fillStateSelection,contexts:[context]});
  return batches.map(rows=>Object.fromEntries(rows.filter(row=>row.selected).map(row=>[row.property,row.value])));
}
async function selectedFields(tx:OuterTransaction,kind:string,uid:string,properties:readonly string[],context:number):Promise<Record<string,unknown>> {
  return await withSpan('graph.operation.selected', {}, async () => (await selectedFieldBatch(tx,[{kind,id:await node(tx,uid),properties}],context))[0]!);
}
async function selected(tx:OuterTransaction,kind:string,uid:string,property:string,context:number):Promise<unknown> {
  return (await selectedFields(tx,kind,uid,[property],context))[property];
}
async function set(tx:OuterTransaction,contract:GraphContract,kind:string,uid:string,property:string,value:unknown,context:number):Promise<string> {
  return await writeAssertion(tx,contract,{sort:'vertex',kind,subjectId:await node(tx,uid),property,operation:'assert',value},context);
}
/** Only the handler calls this when admitting a run/unit, not a producer RPC. */
export async function initializeOperationScope(tx:OuterTransaction,contract:GraphContract,binding:WriteCapability,runUid:string,unitUid:string,context=1):Promise<void> {
  await withSpan('fill.operation.scope',{},async()=>{
    await acquireGraphWriteLock(tx);
    for(const [kind,uid] of [['system.operation',binding.operationUid],['system.run',runUid],['system.unit',unitUid]] as const) await bootstrapWriteIdentity(tx,kind,uid,binding.productUid,context);
    bindWriteCapability(tx,trusted(binding,binding.operationUid,unitUid));
    const identities=(await tx.query<{id:string;uid:string}>('SELECT id::text,uid::text FROM node WHERE uid=ANY($1::uuid[])',[[runUid,unitUid]])).rows;
    const ids=new Map(identities.map(row=>[row.uid,row.id]));
    await withFillStateIn(tx,contract,{operationUid:binding.operationUid,unitUid},async()=>{
      const runState=await selected(tx,'system.run',runUid,'state',context);
      await writeAssertions(tx,contract,[
        {sort:'vertex',kind:'system.run',subjectId:ids.get(runUid)!,property:'$exists',operation:'assert',value:true},
        {sort:'vertex',kind:'system.unit',subjectId:ids.get(unitUid)!,property:'$exists',operation:'assert',value:true},
        ...(runState===undefined?[{sort:'vertex' as const,kind:'system.run',subjectId:ids.get(runUid)!,property:'state',operation:'assert' as const,value:'running'}]:[]),
        {sort:'vertex',kind:'system.unit',subjectId:ids.get(unitUid)!,property:'state',operation:'assert',value:'running'},
      ],context);
    },context);
    await writeAssertions(tx,contract,[
      {sort:'vertex',kind:'system.unit',subjectId:ids.get(unitUid)!,property:'committed_operations',operation:'assert',value:0},
      {sort:'vertex',kind:'system.unit',subjectId:ids.get(unitUid)!,property:'last_progress',operation:'assert',value:'admitted'},
    ],context);
  });
}
/** Resolve persisted UUIDv7 run/unit graph identities. The legacy scheduler names are lookup properties, never identity keys. */
export async function resolveOperationScope(tx:OuterTransaction,contract:GraphContract,binding:WriteCapability,input:{runId:string;unitId:string;generation:number;scope?:string;parentUids?:readonly string[]},context=1):Promise<{runUid:string;unitUid:string}> {
  return await withSpan('graph.operation.scope.resolve', {}, async () => {
    await acquireGraphWriteLock(tx);
    const runKey=canonicalJson([binding.productUid,input.runId]);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[runKey]);
    const oldRun=await readRunGraphUidIn(tx,input.runId),oldUnit=await readUnitGraphUidIn(tx,input.unitId,input.generation);
    const runUid=oldRun??newUid(),unitUid=oldUnit??newUid();
    if(!oldUnit){
      await initializeOperationScope(tx,contract,binding,runUid,unitUid,context);
      await withFillStateIn(tx,contract,{operationUid:binding.operationUid,unitUid},async()=>{
        const identities=(await tx.query<{id:string;uid:string}>('SELECT id::text,uid::text FROM node WHERE uid=ANY($1::uuid[])',[[runUid,unitUid]])).rows;
        const ids=new Map(identities.map(row=>[row.uid,row.id]));
        await writeAssertions(tx,contract,[
          {sort:'vertex',kind:'system.run',subjectId:ids.get(runUid)!,property:'run_name',operation:'assert',value:input.runId},
          ...Object.entries({unit_name:input.unitId,generation:input.generation,...(input.scope===undefined?{}:{scope:input.scope})}).map(([property,value])=>({sort:'vertex' as const,kind:'system.unit',subjectId:ids.get(unitUid)!,property,operation:'assert' as const,value})),
        ],context);
        await publishGraphDrafts(tx,contract,{vertices:[],removals:[],edges:[{kind:'system.unit-run',from:{kind:'system.unit',uid:unitUid,key:{}},to:{kind:'system.run',uid:runUid,key:{}},producer:binding.sourceUid,producerVersion:binding.contractVersion??'system'}]},context);
        },context);
    }
    if((input.parentUids?.length??0)>0)await withFillStateIn(tx,contract,{operationUid:binding.operationUid,unitUid},async()=>{
      for(const parentUid of input.parentUids??[])await publishGraphDrafts(tx,contract,{vertices:[],removals:[],edges:[{kind:'system.unit-parent',from:{kind:'system.unit',uid:unitUid,key:{}},to:{kind:'system.unit',uid:parentUid,key:{}},discriminator:unitUid,producer:binding.sourceUid,producerVersion:binding.contractVersion}]},context);
    },context);
    return {runUid,unitUid};
  });
}
/** State changes serialize with writes on the run row; accepted facts stay visible. */
/** The run states the graph's read model records beside the fill's own rows: a run that ended with what it had is no cancellation. */
export type OperationRunState = 'running' | 'paused' | 'completed_partial' | 'cancelled';

export async function changeOperationRunState(tx:OuterTransaction,contract:GraphContract,binding:WriteCapability,runUid:string,state:OperationRunState,context=1):Promise<void> {
  await withSpan('fill.operation.run-state',{},async()=>{
    await acquireGraphWriteLock(tx);
    await tx.query('SELECT id FROM node WHERE uid=$1::uuid FOR UPDATE',[runUid]);
    await withFillStateIn(tx,contract,{operationUid:binding.operationUid,unitUid:binding.unitUid},async()=>{
      await set(tx,contract,'system.run',runUid,'state',state,context);
    },context);
  });
}
export async function setProductOperationRunState(owner:DatabaseOwner,contract:GraphContract,runId:string,state:OperationRunState,transaction?:OuterTransaction):Promise<void>{
  return await withSpan('graph.operation.run-state.product', {}, async () => {
   const apply=async(tx:OuterTransaction)=>{
    await acquireGraphWriteLock(tx);
    const rows=(await tx.query<{id:string;uid:string}>(`SELECT n.id::text,n.uid::text FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.run' ORDER BY n.uid`)).rows;
    for(const row of rows){
     if(await selected(tx,'system.run',row.uid,'run_name',1)!==runId)continue;
     const {binding}=await startupBinding(tx,contract,'engine-control',[]);
     await changeOperationRunState(tx,contract,binding,row.uid,state);
    }
    if (!transaction) await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
   };
   if(transaction)await apply(transaction);else await owner.transaction('write',apply);
  });
}

export async function operationReceipt(tx:OuterTransaction,_contract:GraphContract,unitUid:string,key:string,context=1):Promise<{uid:string;canonicalRequest:string;digest:string;result:string|undefined}|undefined>{
  return await withSpan('graph.operation.receipt', {}, async () => {
    const receipt=(await tx.query<{uid:string}>(`SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id JOIN edge e ON e.from_node=n.id JOIN entity ek ON ek.id=e.entity_id JOIN node u ON u.id=e.to_node WHERE k.name='system.operation' AND ek.name='system.operation-unit' AND u.uid=$1::uuid AND n.id IN (SELECT attachment_edge.to_node FROM assertion a JOIN assertion_vertex_subject attachment ON attachment.assertion_id=a.assertion_id JOIN edge attachment_edge ON attachment_edge.id=attachment.subject_edge_id JOIN "${assertionValueTableName('system.operation','vertex','key')}" v ON v.assertion_id=a.assertion_id WHERE a.property='key' AND v.value=$2)`,[unitUid,key])).rows[0];
    if(!receipt)return undefined;
    const fields=await selectedFields(tx,'system.operation',receipt.uid,['canonical_request','digest','result'],context);
    return {uid:receipt.uid,canonicalRequest:fields.canonical_request as string,digest:fields.digest as string,result:fields.result as string|undefined};
  });
}

/** One recorded receipt's body as its reader holds it: the request as written and the answer as recorded. */
function recordedJson(text:string):unknown{
 if(text==='')return undefined;
 try{return JSON.parse(text);}catch{return undefined;}
}
/** What one operation body states as facts: its asserted vertices and edges, never the retirements it also names. */
function bodyFacts(operation:{readonly vertices?:unknown;readonly edges?:unknown}):number{
 return (Array.isArray(operation.vertices)?operation.vertices.length:0)+(Array.isArray(operation.edges)?operation.edges.length:0);
}
/**
 * What one receipt admitted, counted the way the turn counts its own answer: a plain batch by its body, a final batch
 * only by the groups its recorded answer marked `applied`. A group a barrier deferred wrote nothing, so it is no fact.
 */
function receiptFacts(request:string,result:string):number{
 const asked=recordedJson(request) as {readonly request?:unknown}|undefined;
 const body=asked?.request;
 if(body===null||typeof body!=='object')return 0;
 if(Object.hasOwn(body,'submission')){
  const answer=recordedJson(result) as {readonly acceptedFacts?:unknown}|undefined;
  return typeof answer?.acceptedFacts==='number' ? answer.acceptedFacts : 0;
 }
 const held=body as {readonly vertices?:unknown;readonly edges?:unknown;readonly groups?:unknown};
 if(!Array.isArray(held.groups))return bodyFacts(held);
 const applied=new Set<string>();
 const answer=recordedJson(result) as {readonly groups?:unknown}|undefined;
 if(Array.isArray(answer?.groups))for(const group of answer.groups){
  const one=group as {readonly key?:unknown;readonly status?:unknown};
  if(typeof one.key==='string'&&one.status==='applied')applied.add(one.key);
 }
 let facts=0;
 for(const group of held.groups){
  const one=group as {readonly key?:unknown;readonly operation?:unknown};
  if(typeof one.key!=='string'||!applied.has(one.key)||one.operation===null||typeof one.operation!=='object')continue;
  facts+=bodyFacts(one.operation as {readonly vertices?:unknown;readonly edges?:unknown});
 }
 return facts;
}
/**
 * How many facts this unit's generation already admitted (madarch-47vw.11), counted from the receipts its own
 * `system.operation-unit` links hold.
 *
 * A fact and the receipt that admitted it are one transaction: a turn that wrote its answer and ended before it could
 * state the unit's outcome leaves the receipts behind, and a later attempt of the same generation reads the graph's own
 * facts, writes no delta and would otherwise report nothing — the CI flake that lost `produced=2603` for `Files`. The
 * count is the one the turn itself keeps, asserted vertices and edges, never the writer's `written` (which counts
 * retirements as well) and never the number of operations; every receipt is counted once, whichever attempt of the
 * generation admitted it, and a final batch counts only the groups its answer marked `applied`. The read is one
 * snapshot for the whole generation, with batched reads for its receipt links and records.
 */
export async function readUnitOperationFacts(owner:DatabaseOwner,unitUid:string):Promise<number>{
 return await owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>await countUnitOperationFacts(tx,unitUid));
}
async function unitOperationReceipts(tx: OuterTransaction, unitUid: string) {
  const unit = await readNodeIdIn(tx, unitUid);
  if (unit === undefined) return [];
  const links = await edgeRowsIn(tx, 'system.operation-unit', 'to', [unit]);
  return await readRecordsIn(tx, 'vertex', 'system.operation', ['canonical_request', 'result'], links.map(link => link.from));
}

/** The addressed generation's submission requests and answers in one read snapshot. */
export async function readUnitSubmissionReceipts(owner: DatabaseOwner, unitUid: string) {
  return await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, tx => readUnitSubmissionReceiptsIn(tx, unitUid));
}

export async function readUnitSubmissionReceiptsIn(tx: OuterTransaction, unitUid: string) {
  return (await unitOperationReceipts(tx, unitUid)).flatMap(receipt => {
      const canonical = recordedJson(String(receipt.values['canonical_request'] ?? '')) as { request?: unknown } | undefined;
      const request = canonical?.request;
      if (request === null || typeof request !== 'object' || !Object.hasOwn(request, 'submission')) return [];
      return [{ request, answer: recordedJson(String(receipt.values['result'] ?? '')) }];
    });
}

/** The writer assigns a confirmation order only to an agent submission's receipt. */
export async function readConfirmedSubmissionUidsIn(tx: OuterTransaction, operationUids: readonly string[]): Promise<ReadonlySet<string>> {
  const [operations] = await readKindsAssertions(tx, [
    { sort: 'vertex', kind: 'system.operation', fields: ['result'], subjectUids: operationUids },
  ], fillStateSelection, 'values');
  return new Set(operations!.flatMap(({ uid, values }) => {
    const answer = recordedJson(String(values['result'] ?? '')) as { confirmationOrder?: unknown } | undefined;
    const order = answer?.confirmationOrder;
    return typeof order === 'number' && Number.isSafeInteger(order) && order > 0 ? [uid] : [];
  }));
}

/** The generation's receipts, counted in the caller's snapshot: the count one read above serves a whole turn. */
async function countUnitOperationFacts(tx:OuterTransaction,unitUid:string):Promise<number>{
 return await withSpan('graph.operation.facts',{},async()=>{
  const receipts=await unitOperationReceipts(tx,unitUid);
  let facts=0;
  for(const receipt of receipts)facts+=receiptFacts(String(receipt.values['canonical_request']??''),String(receipt.values['result']??''));
  return facts;
 });
}

interface OperationPreflight {
  readonly runId:string|null; readonly unitId:string|null;
  readonly principalKind:string|null; readonly locked:readonly {id:string;uid:string}[];
  readonly coveredStarts:number;
}

/**
 * The last recorded sequence of a subject set (0039 item 24), named by subject uid: the whole subject stream a person's
 * read states, or — with a source — that source's own statements, which is what a plugin's reconcile was decided from. A
 * retraction is a statement of the stream, so a withdrawn subject has a sequence too; a subject with no statement has 0.
 */
async function subjectStreamRevisions(tx:OuterTransaction,uids:readonly string[],sourceUid?:string):Promise<Map<string,string>>{
 if(uids.length===0)return new Map();
 return await withSpan('graph.operation.subject-revisions',{},async()=>{
 const array=sourceUid===undefined?'$1':'$2';
 const sourceCtes=sourceUid===undefined?'':`,
    source_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.assertion-source' AND sort='edge'),
    source_target AS MATERIALIZED (SELECT id FROM node WHERE uid=$1::uuid)`;
 const sourceFilter=sourceUid===undefined?'':`
    CROSS JOIN LATERAL (
      SELECT 1 AS ok
      FROM edge source
      WHERE source.entity_id=(SELECT id FROM source_kind)
        AND source.from_node=subject_rows.assertion_id
        AND source.to_node=(SELECT id FROM source_target)
      LIMIT 1
    ) matched`;
 const rows=(await tx.query<{uid:string;revision:string}>(`WITH
    subject_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.assertion-subject' AND sort='edge')${sourceCtes},
    subject_rows AS MATERIALIZED (
      SELECT n.uid AS subject_uid,av.assertion_id
      FROM node n
      CROSS JOIN LATERAL (
        SELECT attachment.id
        FROM edge attachment
        WHERE attachment.to_node=n.id AND attachment.entity_id=(SELECT id FROM subject_kind)
        OFFSET 0
      ) att
      CROSS JOIN LATERAL (
        SELECT avs.assertion_id
        FROM assertion_vertex_subject avs
        WHERE avs.subject_edge_id=att.id
        OFFSET 0
      ) av
      WHERE n.uid=ANY(${array}::uuid[])
      UNION ALL
      SELECT e.uid AS subject_uid,aes.assertion_id
      FROM edge e
      CROSS JOIN LATERAL (
        SELECT s.assertion_id
        FROM assertion_edge_subject s
        WHERE s.edge_id=e.id
        OFFSET 0
      ) aes
      WHERE e.uid=ANY(${array}::uuid[])
    )
    SELECT subject_rows.subject_uid::text AS uid,${sourceUid===undefined?'coalesce(max(a.recorded_sequence),0)':'max(a.recorded_sequence)'}::text AS revision
    FROM subject_rows${sourceFilter}
    CROSS JOIN LATERAL (
      SELECT assertion.recorded_sequence
      FROM assertion
      WHERE assertion.assertion_id=subject_rows.assertion_id
      OFFSET 0
    ) a
    GROUP BY subject_rows.subject_uid`,sourceUid===undefined?[uids]:[sourceUid,uids])).rows;
 return new Map(rows.map(row=>[row.uid,String(row.revision)]));
 });
}

/** The subjects the graph holds, locked in uid order (0039 item 24): a subject nothing holds yet has nothing to lock. */
async function heldSubjects(tx:OuterTransaction,uids:readonly string[]):Promise<{nodes:Set<string>;edges:Set<string>}>{
 return await withSpan('graph.operation.subject-locks',{},async()=>{
 const ordered=[...new Set(uids)].sort(byCodePoint);
 const nodes=new Set<string>(),edges=new Set<string>();
 if(ordered.length===0)return {nodes,edges};
 for(const row of (await tx.query<{uid:string}>('SELECT uid::text AS uid FROM node WHERE uid=ANY($1::uuid[]) ORDER BY uid::text COLLATE "C" FOR UPDATE',[ordered])).rows)nodes.add(row.uid);
 for(const row of (await tx.query<{uid:string}>('SELECT uid::text AS uid FROM edge WHERE uid=ANY($1::uuid[]) ORDER BY uid::text COLLATE "C" FOR UPDATE',[ordered])).rows)edges.add(row.uid);
 return {nodes,edges};
 });
}

/**
 * A group's terms, as its own conditions name them: the subjects a uid precondition states and the subjects this
 * source's stream is asked about. Naming them derives identities and reads nothing.
 */
interface NamedPreconditions {
  readonly stated: Map<string, string>;
  readonly own: Map<string, { subject: WriteSubject; expected: string | undefined }>;
}
async function namePreconditions(tx:OuterTransaction,options:OperationHostOptions,preconditions:readonly OperationPrecondition[],context:number):Promise<NamedPreconditions>{
 // Identity is derived from the authenticated capability, and the operation's own bind follows every check.
 bindWriteCapability(tx,options.capability);
 const stated=new Map<string,string>(),own=new Map<string,{subject:WriteSubject;expected:string|undefined}>();
 for(const condition of preconditions){
  if('uid' in condition){stated.set(condition.uid,condition.recordedSequence);continue;}
  const uid=await subjectUid(tx,options.contract,condition.subject,context);
  if(own.has(uid))throw new Error(`${WHERE}:92: MALFORMED_PRECONDITION repeated subject ${uid}`);
  own.set(uid,{subject:condition.subject,expected:condition.recordedSequence});
 }
 return {stated,own};
}
/** The revision state one read answers, held against a group's named subjects in the order the group states them. */
interface PreconditionState {
  readonly held: { nodes: Set<string>; edges: Set<string> };
  readonly stated: ReadonlyMap<string, string>;
  readonly own: ReadonlyMap<string, string>;
}
function verifyPreconditions(named:NamedPreconditions,state:PreconditionState):void{
 for(const [uid,expected] of named.stated){
  if(!state.held.nodes.has(uid)&&!state.held.edges.has(uid))throw new Error(`${WHERE}:92: TARGET_MISSING revision ${uid}`);
  if((state.stated.get(uid)??'0')!==expected)throw new RevisionConflictError(`${WHERE}:92: REVISION_CONFLICT ${uid}`);
 }
 for(const [uid,{subject,expected}] of named.own){
  if((state.own.get(uid)??'0')!==(expected??'0'))throw new RevisionConflictError(`${WHERE}:92: REVISION_CONFLICT ${subject.kind} ${uid}`);
 }
}
/**
 * Refuse an operation whose read is stale (0039 item 24). A uid precondition names a subject's whole graph revision, as
 * a person's read states it; a subject precondition names this source's stream position for a subject a plugin's
 * reconcile addressed by identity, so another source's statement on the same subject never makes it stale.
 */
async function checkPreconditions(tx:OuterTransaction,options:OperationHostOptions,preconditions:readonly OperationPrecondition[],context:number):Promise<void>{
 if(preconditions.length===0)return;
 const named=await namePreconditions(tx,options,preconditions,context);
 const state=await readPreconditionState(tx,options,named);
 verifyPreconditions(named,state);
}
/** One locked read of every subject the named terms ask about, in this snapshot. */
async function readPreconditionState(tx:OuterTransaction,options:OperationHostOptions,named:Readonly<NamedPreconditions>):Promise<PreconditionState>{
 const stated=[...named.stated.keys()],own=[...named.own.keys()];
 if(stated.length===0&&own.length===0)return {held:{nodes:new Set(),edges:new Set()},stated:new Map(),own:new Map()};
 const held=await heldSubjects(tx,[...new Set([...stated,...own])]);
 return {
  held,
  stated: stated.length===0?new Map():await subjectStreamRevisions(tx,stated),
  own: own.length===0?new Map():await subjectStreamRevisions(tx,own,options.capability.sourceUid),
 };
}
/**
 * The terms of a whole final batch, read once (ALX-3169).
 *
 * A final reconcile hands the writer every group of the batch at once, and the groups it will write are independent:
 * a group whose terms a person's read decided names subjects no other group of the batch states. Reading those terms
 * group by group sent the same three statements per group. This batch answers them from one read of every subject the
 * batch names, and re-reads a group of its own when an earlier group wrote one of its subjects — which is what asking
 * group by group after each write answers, and the reason a later group decided from a stale read still refuses.
 */
export interface PreconditionBatch {
  /** Answers one group's terms, from the batch read or — when an earlier group wrote one of its subjects — from its own. */
  check(preconditions: readonly OperationPrecondition[]): Promise<void>;
  /** What an applied group wrote, so a later group naming one of these subjects is re-read. */
  wrote(subjects: Iterable<string>): void;
  /** A group whose writes could not be named: every later group is re-read, so no term is answered from a guess. */
  wroteUnnamed(): void;
}
async function preconditionBatch(tx:OuterTransaction,options:OperationHostOptions,groups:readonly (readonly OperationPrecondition[])[],context:number):Promise<PreconditionBatch>{
 const named=await Promise.allSettled(groups.map(group=>namePreconditions(tx,options,group,context)));
 const answered=new Map(groups.map((group,index)=>[group,named[index]!]));
 const stated=new Map<string,string>(),own=new Map<string,{subject:WriteSubject;expected:string|undefined}>();
 for(const result of named){
  if(result.status==='rejected')continue;
  for(const [uid,expected] of result.value.stated)stated.set(uid,expected);
  for(const [uid,subject] of result.value.own)own.set(uid,subject);
 }
 const state=await readPreconditionState(tx,options,{stated,own});
 const written=new Set<string>();
 let unnamed=false;
 return {
  check:async(preconditions)=>{
   if(preconditions.length===0)return;
   const prepared=answered.get(preconditions);
   if(prepared?.status==='rejected')throw prepared.reason;
   if(prepared===undefined){await checkPreconditions(tx,options,preconditions,context);return;}
   const own=prepared.value;
   const subjects=[...own.stated.keys(),...own.own.keys()];
   if(unnamed||subjects.some(uid=>written.has(uid))){await checkPreconditions(tx,options,preconditions,context);return;}
   verifyPreconditions(own,state);
  },
  wrote:(subjects)=>{for(const uid of subjects)written.add(uid);},
  wroteUnnamed:()=>{unnamed=true;},
 };
}
async function operationPreflight(tx:OuterTransaction,options:OperationHostOptions,checkChangeHistory=false):Promise<OperationPreflight>{
  return await withSpan('graph.operation.preflight',{},async()=>{
  const uids=[...new Set([options.runUid,options.unitUid])].sort(byCodePoint);
  // The existing machine journal records one start per attempt, including retries and split continuations.
  // A legacy start anywhere in the generation invalidates the proof, even when its final attempt used this version.
  const coveredStarts = checkChangeHistory ? `(
    SELECT CASE WHEN bool_and(coalesce(cause.value=$6,false)) THEN count(*)::int ELSE 0 END
    FROM edge transition
    JOIN edge subject ON subject.to_node=transition.from_node
    JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=subject.id
    JOIN "${assertionValueTableName('system.fill-transition','vertex','event')}" event ON event.assertion_id=attachment.assertion_id AND event.value='start'
    LEFT JOIN LATERAL (
      SELECT cause.value
      FROM edge cause_subject
      JOIN assertion_vertex_subject cause_attachment ON cause_attachment.subject_edge_id=cause_subject.id
      JOIN "${assertionValueTableName('system.fill-transition','vertex','cause')}" cause ON cause.assertion_id=cause_attachment.assertion_id
      WHERE cause_subject.to_node=transition.from_node
    ) cause ON true
    WHERE transition.to_node=(SELECT id::bigint FROM identities WHERE uid=$4::uuid)
      AND transition.entity_id=(SELECT id FROM entity WHERE name='system.fill-transition-subject')
      AND EXISTS (
        SELECT 1 FROM edge owner
        WHERE owner.from_node=transition.to_node
          AND owner.to_node=(SELECT id::bigint FROM identities WHERE uid=$3::uuid)
          AND owner.entity_id=(SELECT id FROM entity WHERE name='system.unit-run')
      )
  )` : '0';
  const row=(await tx.query<{run_id:string|null;unit_id:string|null;principal_kind:string|null;locked:{id:string;uid:string}[];covered_starts:number}>(`WITH identities AS MATERIALIZED (
    SELECT n.id::text AS id,n.uid,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[])
  ), locked AS MATERIALIZED (
    SELECT n.id::text AS id,n.uid::text AS uid FROM node n WHERE n.uid=ANY($2::uuid[]) ORDER BY n.uid::text COLLATE "C" FOR UPDATE OF n
  ) SELECT (SELECT id FROM identities WHERE uid=$3::uuid) AS run_id,
    (SELECT id FROM identities WHERE uid=$4::uuid) AS unit_id,
    (SELECT kind FROM identities WHERE uid=$5::uuid) AS principal_kind,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'uid',uid)),'[]'::jsonb) FROM locked) AS locked,
    ${coveredStarts} AS covered_starts`,[[...uids,options.capability.principalUid],uids,options.runUid,options.unitUid,options.capability.principalUid,...(checkChangeHistory?[CHANGE_HISTORY_START]:[])])).rows[0]!;
  return {runId:row.run_id,unitId:row.unit_id,principalKind:row.principal_kind,locked:row.locked,coveredStarts:row.covered_starts};
  });
}

/**
 * What one callback of an admitted operation runs with: its contract, the operation and unit it writes under, and the
 * check of one group's terms under the same lock. Asking for the terms rebinds the producer's own grant afterwards, so
 * the facts that follow a check write under this operation's bookkeeping grant exactly as they did before it.
 */
function writeContext(tx:OuterTransaction,options:OperationHostOptions,operationUid:string,context:number):OperationWriteContext {
  return {contract:options.contract,operationUid,runUid:options.runUid,unitUid:options.unitUid,binding:trusted(options.capability,operationUid,options.unitUid),
    checkPreconditions:async(preconditions)=>{
      await checkPreconditions(tx,options,preconditions,context);
      bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));
    },
    beginPreconditions:async(groups)=>{
      const batch=await preconditionBatch(tx,options,groups,context);
      bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));
      return {
        check:async(preconditions)=>{await batch.check(preconditions);bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));},
        wrote:batch.wrote,
        wroteUnnamed:batch.wroteUnnamed,
      };
    }};
}

export function createOperationHost(options:OperationHostOptions):OperationHost {
  const context=options.context??1;
  async function admitQuestion<Result>(
    questionScope: AgentQuestionScope,
    publish: (tx: OuterTransaction, binding: WriteCapability, attempt: AgentJournalAttemptDraft) => Promise<Result | undefined>,
  ): Promise<Result | undefined> {
    if (!installsAgentQuestions(options.contract, questionScope.kind, questionScope.textField)) return undefined;
    return await options.owner.transaction('write', async tx => {
      await acquireGraphWriteLock(tx);
      if (!await options.queue.isActive(options.job, tx)) throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE open question`);
      const scope = await operationPreflight(tx, options);
      if (scope.runId === null || scope.unitId === null) return undefined;
      const [run, unit] = await selectedFieldBatch(tx, [
        { kind: 'system.run', id: scope.runId, properties: ['state', 'run_name'] },
        { kind: 'system.unit', id: scope.unitId, properties: ['state', 'generation', 'unit_name'] },
      ], context);
      if (run!.state !== 'running' || unit!.state !== 'running') return undefined;
      const binding = { ...options.capability, unitUid: options.unitUid, permissions: AGENT_JOURNAL_PERMISSIONS };
      bindWriteCapability(tx, binding);
      const result = await publish(tx, binding, {
        attempt: { unitGeneration: Number(unit!.generation ?? 0), job: options.job.id, jobAttempt: options.job.attempt },
        scope: { unitUid: options.unitUid, unitName: String(unit!.unit_name),
          ...(typeof run!.run_name === 'string' ? { runName: run!.run_name } : {}) },
      });
      if (result === undefined) return undefined;
      await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
      if (!await options.queue.fence(options.job, tx)) throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE open question`);
      return result;
    });
  }
  return {
  async writeAgentUsage(records) {
    await withSpan('fill.agent-usage.publish', { 'madarch.unit': options.unitUid }, async () => {
      await options.owner.transaction('write', async tx => {
        await acquireGraphWriteLock(tx);
        if (!await options.queue.isActive(options.job, tx)) throw new AttemptStaleError(`${WHERE}:301: ATTEMPT_STALE agent usage ${options.unitUid}`);
        const scope = await operationPreflight(tx, options);
        if (scope.runId === null || scope.unitId === null) throw new Error(`${WHERE}:303: TARGET_MISSING agent usage run ${options.runUid} unit ${options.unitUid}`);
        const [run, unit] = await selectedFieldBatch(tx, [
          { kind: 'system.run', id: scope.runId, properties: ['state'] },
          { kind: 'system.unit', id: scope.unitId, properties: ['state'] },
        ], context);
        const live = run!.state === 'running' && unit!.state === 'running';
        const finishing = ['running', 'pausing', 'paused', 'cancelling', 'cancelled'].includes(String(run!.state))
          && ['running', 'cancelled'].includes(String(unit!.state));
        const drafts = records.filter(record => live || (finishing && record.final === true));
        if (drafts.length === 0) return;
        const binding = { ...options.capability, unitUid: options.unitUid, permissions: usagePermissions };
        bindWriteCapability(tx, binding);
        await publishAgentUsage(tx, options.contract, binding, drafts.map(record => ({
          record, runUid: options.runUid, unitUid: options.unitUid,
        })));
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        if (!await options.queue.fence(options.job, tx)) throw new AttemptStaleError(`${WHERE}:319: ATTEMPT_STALE agent usage ${options.unitUid}`);
      });
    });
  },
  openAgentQuestion(targetUid, reason, scope) {
    return admitQuestion(scope, (tx, binding, attempt) =>
      publishAgentQuestion(tx, options.contract, binding, attempt, { targetUid, reason, scope }));
  },
  openTextQuestion(targetUid, text, scope) {
    return admitQuestion(scope, (tx, binding, attempt) =>
      publishAgentQuestion(tx, options.contract, binding, attempt, { targetUid, text, scope }));
  },
  async writeAgentJournal(journal) {
    if (journal.entries.length === 0 && journal.dropped === 0) return;
    await withSpan('fill.agent-journal.publish', { 'madarch.unit': options.unitUid, 'madarch.entries': journal.entries.length }, async () => {
      try {
        await options.owner.transaction('write', async tx => {
          await acquireGraphWriteLock(tx);
          // The attempt must still be the one holding the unit: a lost claim writes no journal and is told nothing, because
          // the turn it belonged to is over and its own outcome is already decided elsewhere.
          if (!await options.queue.isActive(options.job, tx)) return;
          const scope = await operationPreflight(tx, options);
          if (scope.runId === null || scope.unitId === null) return;
          const [run, unit] = await selectedFieldBatch(tx, [
            { kind: 'system.run', id: scope.runId, properties: ['run_name'] },
            { kind: 'system.unit', id: scope.unitId, properties: ['generation', 'unit_name'] },
          ], context);
          const binding = { ...options.capability, unitUid: options.unitUid, permissions: AGENT_JOURNAL_PERMISSIONS };
          bindWriteCapability(tx, binding);
          await publishAgentJournal(tx, options.contract, binding, {
            attempt: { unitGeneration: Number(unit!.generation ?? 0), job: options.job.id, jobAttempt: options.job.attempt },
            scope: { unitUid: options.unitUid, unitName: String(unit!.unit_name),
              ...(typeof run!.run_name === 'string' ? { runName: run!.run_name } : {}), dropped: journal.dropped },
            entries: journal.entries,
          });
          await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
          if (!await options.queue.fence(options.job, tx)) throw new AttemptStaleError(`${WHERE}:340: ATTEMPT_STALE agent journal ${options.unitUid}`);
        });
      } catch (error) {
        log.warn('agent journal publication rolled back', {
          file: WHERE, unit: options.unitUid, cause: error instanceof AttemptStaleError ? 'claim-lost' : 'write-failed',
        });
      }
    });
  },
  fail:async(reason,apply)=>await withSpan('fill.operation.failure',{'madarch.unit':options.unitUid},async()=>await options.owner.transaction('write',async tx=>{
    await acquireGraphWriteLock(tx);
    if(!await options.queue.isActive(options.job,tx))return false;
    await tx.query('SELECT id FROM node WHERE uid=ANY($1::uuid[]) ORDER BY uid::text COLLATE "C" FOR UPDATE',[[options.runUid,options.unitUid].sort(byCodePoint)]);
    const operationUid=newUid();
    await bootstrapWriteIdentity(tx,'system.operation',operationUid,options.capability.productUid,context);
    bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));
    const principal=(await tx.query<{kind:string}>(`SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid`,[options.capability.principalUid])).rows[0];
    if(!principal)throw new Error(`${WHERE}:120: TARGET_MISSING principal ${options.capability.principalUid}`);
    // The operation's own record and its two links enter as one admission, not a statement each.
    await publishGraphDrafts(tx,options.contract,{vertices:[{kind:'system.operation',uid:operationUid,key:{},values:{},producer:options.capability.sourceUid,producerVersion:options.capability.contractVersion}],removals:[],edges:[{kind:'system.operation-unit',from:{kind:'system.operation',uid:operationUid,key:{}},to:{kind:'system.unit',uid:options.unitUid,key:{}},producer:options.capability.sourceUid,producerVersion:options.capability.contractVersion},{kind:'system.operation-author',from:{kind:'system.operation',uid:operationUid,key:{}},to:{kind:principal.kind,uid:options.capability.principalUid,key:{}},producer:options.capability.sourceUid,producerVersion:options.capability.contractVersion}]},context);
    if(apply){await apply(tx,writeContext(tx,options,operationUid,context));bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));}
    else {
      await withFillStateIn(tx,options.contract,{operationUid,unitUid:options.unitUid},async()=>{
        await set(tx,options.contract,'system.unit',options.unitUid,'state','failed',context);
      },context);
    }
    await set(tx,options.contract,'system.unit',options.unitUid,'reason',reason,context);
    const fields = await selectedFields(tx,'system.unit',options.unitUid,['produced_kind','producer','plan_scope','scope'],context);
    const producedKind = fields.produced_kind;
    const producer = fields.producer;
    if (typeof producedKind === 'string' && typeof producer === 'string') {
      const evidenceUid = await set(tx,options.contract,'system.unit',options.unitUid,'outcome','failed',context);
      await assertOutcomeApplicability(tx,options.contract,{kind:producedKind,plugin:producer,outcome:'failed',produced:0,reason},evidenceUid,String(fields.plan_scope ?? fields.scope ?? options.unitUid), options.applicability);
    }
    await set(tx,options.contract,'system.unit',options.unitUid,'last_progress',reason,context);
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    if(!await options.queue.fence(options.job,tx))throw new AttemptStaleError(`${WHERE}:169: ATTEMPT_STALE failure`);
    await options.queue.fail(options.job.queue,options.job,reason,tx);
    return true;
  })),execute:async<Result>(request:OperationRequest,apply:(tx:OuterTransaction,context:OperationWriteContext)=>Promise<Result>):Promise<Result>=> {
    return await withSpan('fill.operation',{'madarch.unit':options.unitUid,'madarch.attempt':options.job.attempt},async()=> {
      const canonical=canonicalOperationRequest(request);
      const digest=canonicalJsonDigest({canonical});
      const completion = request.completion;
      const settledOperation = { unitUid: options.unitUid, key: request.key };
      const completionOutput = completion === undefined ? undefined : { ...completion.output, operationReceipt: settledOperation };
      return await options.owner.transaction('write',async tx=>{
        await acquireGraphWriteLock(tx);
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[canonicalJson([options.unitUid,request.key])]);
        const active = await options.queue.isActive(options.job, tx);
        const completed = !active && completion !== undefined && await options.queue.isCompleted(options.job, tx, settledOperation);
        if (!active && !completed) throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE before receipt lookup`);
        const scope = options.fillScope;
        if (scope !== undefined && (request.agentSubmission || completed)) {
          const current = await readUnitIn(tx, scope.unitId);
          if (current?.generation !== scope.generation || current.runId !== scope.runId ||
              (current.state === 'stale' || current.state === 'cancelled')) {
            throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE unit generation before receipt lookup`);
          }
        }
        const receipt=await operationReceipt(tx,options.contract,options.unitUid,request.key,context);
        if(receipt){
          if(receipt.canonicalRequest!==canonical||receipt.digest!==digest)throw new Error(`${WHERE}:81: IDEMPOTENCY_CONFLICT ${request.key}`);
          if (active) {
            if (!await options.queue.fence(options.job, tx)) throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE during receipt replay`);
            if (completion !== undefined && !await options.queue.complete(options.job.queue, options.job, completionOutput, tx)) {
              throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE completion`);
            }
          }
          return (receipt.result === undefined ? undefined : JSON.parse(receipt.result)) as Result;
        }
        if (!active) throw new AttemptStaleError(`${WHERE}: ATTEMPT_STALE completion has no receipt`);
        const completesGeneration = context === 1 && request.key === 'complete' &&
          request.completion !== undefined && request.completion.unitState === undefined;
        const preflight=await operationPreflight(tx,options,completesGeneration);
        // The states this operation may write are read as one batch, and only they: the counter it raises and the
        // scope an outcome is cited from are read after `apply`, which may state both itself (madarch-64o5.176).
        const fields=await selectedFieldBatch(tx,[{kind:'system.run',id:preflight.runId??'0',properties:request.agentSubmission ? ['state','run_name'] : ['state']},{kind:'system.unit',id:preflight.unitId??'0',properties:request.agentSubmission ? ['state','generation','unit_name'] : ['state']}],context);
        const uids=[...new Set([options.runUid,options.unitUid])].sort(byCodePoint);
        const runState=fields[0]!.state,unitState=fields[1]!.state;
        if(preflight.locked.length!==uids.length || runState!=='running' || unitState!=='running')throw new Error(`${WHERE}:87: RUN_NOT_WRITABLE run ${String(runState)} unit ${String(unitState)}`);
        await checkPreconditions(tx,options,request.preconditions??[],context);
        const operationUid=newUid();
        await bootstrapWriteIdentity(tx,'system.operation',operationUid,options.capability.productUid,context);
        bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));
        const principal=preflight.principalKind===null?undefined:{kind:preflight.principalKind};
        if(!principal)throw new Error(`${WHERE}:116: TARGET_MISSING principal ${options.capability.principalUid}`);
        // The operation and its two links are stated before anything writes under it: a producer inside `apply`
        // may name this operation (a mention of the operation it writes under) and the validator reads that
        // target as active then, not only after the receipt arrives. One admission carries the three.
        const source = { producer: options.capability.sourceUid, producerVersion: options.capability.contractVersion };
        const operation = { kind: 'system.operation', uid: operationUid, key: {} };
        await publishGraphDrafts(tx, options.contract, {
          vertices: [{ ...operation, ...source, values: {} }],
          edges: [
            { kind: 'system.operation-unit', from: operation, to: { kind: 'system.unit', uid: options.unitUid, key: {} }, ...source },
            { kind: 'system.operation-author', from: operation, to: { kind: principal.kind, uid: options.capability.principalUid, key: {} }, ...source },
          ],
          removals: [],
        }, context);
        if (request.agentSubmission) {
          await publishAgentJournalAttempt(tx, options.contract, trusted(options.capability, operationUid, options.unitUid), {
            attempt: { unitGeneration: Number(fields[1]!.generation ?? 0), job: options.job.id, jobAttempt: options.job.attempt },
            scope: { unitUid: options.unitUid, unitName: String(fields[1]!.unit_name),
              ...(typeof fields[0]!.run_name === 'string' ? { runName: fields[0]!.run_name } : {}) },
            operationUid,
          });
        }
        const result=await apply(tx,writeContext(tx,options,operationUid,context));
        bindWriteCapability(tx,trusted(options.capability,operationUid,options.unitUid));
        // What `apply` stated is what the receipt completes: the raised counter and the scope an outcome is cited
        // from are read now, both in one batch, so a producer's own write of either is accounted for.
        const unitFields = ['committed_operations','plan_scope','scope'];
        if (completesGeneration) unitFields.push('attempt');
        const measured=(await selectedFieldBatch(tx,[{kind:'system.unit',id:preflight.unitId!,properties:unitFields}],context))[0]!;
        // Reconciliation can retract a public edge under this operation's lineage.
        if (completesGeneration) await reconcileDisputes(tx,options.contract);
        const count=Number(measured.committed_operations??0);
        const confirmedResult = request.agentSubmission && result !== null && typeof result === 'object' && !Array.isArray(result)
          ? { ...result, confirmationOrder: count + 1 }
          : result;
        const recordedResult = preflight.coveredStarts > 0 && measured.attempt === preflight.coveredStarts &&
          typeof result === 'object' && result !== null &&
          !await hasPublicEdgeWrites(tx, preflight.unitId!, options.contract)
          ? { ...confirmedResult, changeHistoryVersion: CHANGE_HISTORY_VERSION }
          : confirmedResult;
        const canonicalResult = recordedResult === undefined ? undefined : canonicalJson(recordedResult);
        const outcome=request.completion?.outcome;
        await publishGraphDrafts(tx,options.contract,{vertices:[
          {kind:'system.operation',uid:operationUid,key:{},values:{key:request.key,canonical_request:canonical,digest,...(canonicalResult === undefined ? {} : {result:canonicalResult})},producer:options.capability.sourceUid,producerVersion:options.capability.contractVersion??'system'},
          {kind:'system.unit',uid:options.unitUid,key:{},values:{committed_operations:count+1,last_progress:request.key},producer:options.capability.sourceUid,producerVersion:options.capability.contractVersion??'system'},
        ],removals:[]},context);
        if (!completesGeneration) await reconcileDisputes(tx,options.contract);
        if(request.completion){
          await withFillStateIn(tx,options.contract,{operationUid,unitUid:options.unitUid},async()=>{
            await set(tx,options.contract,'system.unit',options.unitUid,'state',request.completion!.unitState??'published',context);
          },context);
          if(outcome) {
            // What the attempt made of the unit is one admission of its own: every field it states enters together,
            // and the outcome's assertion is the evidence the applicability mark cites.
            // The turn's own terminal state and the places it could not read are recorded with its outcome: a finalizer
            // reads them instead of inferring completeness from the reason's words (decision 0027, the stage barrier).
            const values = {produced_kind:outcome.kind,producer:outcome.plugin,outcome:outcome.outcome,produced:outcome.produced,...(outcome.end===undefined?{}:{end_state:outcome.end}),...(outcome.problems===undefined?{}:{problems:outcome.problems}),...(outcome.reason===undefined?{}:{reason:outcome.reason}),...(outcome.producerVersion===undefined?{}:{producer_version:outcome.producerVersion}),...(outcome.deferred===undefined||outcome.deferred.length===0||outcome.end!=='complete'||(outcome.problems??0)!==0?{}:{confirmed_deferred:JSON.stringify([...outcome.deferred].sort((left,right)=>byCodePoint(left.operationKey,right.operationKey)||byCodePoint(left.groupKey,right.groupKey)))})};
            const inputs = Object.entries(values).map(([property,value]) => ({sort:'vertex' as const,kind:'system.unit',subjectId:preflight.unitId!,property,operation:'assert' as const,value}));
            const assertionUids = await writeAssertions(tx,options.contract,inputs,context);
            await assertOutcomeApplicability(tx,options.contract,outcome,Object.fromEntries(inputs.map((input,index)=>[input.property,assertionUids[index]])).outcome!,String(measured.plan_scope ?? measured.scope ?? options.unitUid), options.applicability);
          }
        }
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        // All graph writes remain provisional until authority is locked through commit.
        if(!await options.queue.fence(options.job,tx))throw new AttemptStaleError(`${WHERE}:106: ATTEMPT_STALE publication`);
        if(request.completion){
          if(!await options.queue.complete(options.job.queue,options.job,completionOutput,tx))throw new AttemptStaleError(`${WHERE}:106: ATTEMPT_STALE completion`);
          for(const enqueue of request.completion.enqueue)await options.queue.enqueue({...enqueue,transaction:tx});
        }
        return recordedResult;
      });
    });
  }};
}

/** History v1 projects vertices. Check every edge assertion attributed to the generation, including earlier attempts. */
async function hasPublicEdgeWrites(tx: OuterTransaction, unitNode: string, contract: GraphContract): Promise<boolean> {
  return await withSpan('graph.operation.public-edge-writes', {}, async () => {
    const { rows } = await tx.query<{ written: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM edge attribution
        JOIN assertion statement ON statement.assertion_id=attribution.from_node AND statement.context_id=1
        JOIN assertion_edge_subject attachment ON attachment.assertion_id=statement.assertion_id
        JOIN edge subject ON subject.id=attachment.edge_id
        JOIN entity kind ON kind.id=subject.entity_id
        WHERE attribution.to_node=$1::bigint
          AND attribution.entity_id=(SELECT id FROM entity WHERE name='system.assertion-unit')
          AND kind.name NOT LIKE 'system.%' AND NOT (kind.name=ANY($2::text[]))
      ) AS written`, [unitNode, bookkeepingKindNames(contract)]);
    return rows[0]!.written;
  });
}

/** Serialize queue-start metadata with graph writes under the same active attempt. */
export async function fencedAttemptStart<Result>(queue:QueueService,job:ClaimedJob,tx:OuterTransaction,apply:()=>Promise<Result>):Promise<Result>{
 await acquireGraphWriteLock(tx);
 if(!await queue.fence(job,tx))throw new AttemptStaleError(`${WHERE}:190: ATTEMPT_STALE start`);
 return await apply();
}

/**
 * What a finalizing barrier's replay needs beyond the active attempt: the contract, the identity of the
 * barrier's own run and unit, and how to re-derive the ORIGINAL producer's write capability. The
 * capability is a resolver, not a value: it is called inside the replay's own transaction, after the
 * attempt proved current and after an earlier replay answered, so a call that writes nothing — a stale
 * attempt, an idempotent retry — resolves nothing and commits no grant of its own. The barrier's own
 * capability is never handed over, so a replay can write nothing the original producer's declaration
 * does not grant.
 */
export interface DeferredReplayOptions {
  readonly owner:DatabaseOwner; readonly queue:QueueService;
  /** The barrier's claimed attempt: its lease and its own job payload name the unit generation it runs. */
  readonly job:ClaimedJob;
  readonly contract:GraphContract;
  /** The active barrier's run and unit, by name and generation: its lease, state, completion and receipt are theirs. */
  readonly barrier:{readonly runId:string;readonly unitId:string;readonly generation:number};
  /** The ORIGINAL producer's capability, re-derived from the product's declarations at the pinned revision. */
  readonly capability:(tx:OuterTransaction)=>Promise<WriteCapability>;
  /** The root stage unit ids the barrier's plan waits for (`finalize-retirements`' recorded scope). */
  readonly roots:readonly string[];
  readonly context?:number;
}
/** What a queued unit attempt carries: the unit generation its claim runs. */
export interface DeferredReplayJobData { readonly unitId:string; readonly generation:number }
/** One atomic group as the original receipt recorded it: its body is a graph write, its terms are its preconditions. */
interface DeferredGroupRecord { readonly key:string; readonly operation:import('../plugin/protocol.js').PluginFactsOperation; readonly preconditions?:readonly OperationPrecondition[] }
/** What the final batch recorded about the producer it was admitted for: its plugin, its version and the plan's fields. */
interface RecordedBatchSource {
  readonly source?: import('./graph-writes.js').RecordedOperationSource;
  readonly removals?: import('../plugin/protocol.js').PluginFactsOperation['removals'];
}
interface DeferredGroupAnswer { readonly key:string; readonly status:string }

/** The attempt that wrote one operation, as the relation records it; undefined for an operation older than the journal. */
async function operationAttemptOf(tx:OuterTransaction,operationUid:string):Promise<string|undefined>{
  const row=(await withSpan('graph.agent-journal.attempt', {}, async () => await tx.query<{uid:string}>(`SELECT attempt.uid::text AS uid FROM edge e JOIN node attempt ON attempt.id=e.to_node
    JOIN entity kind ON kind.id=attempt.entity_id
    WHERE kind.name=$1 AND e.entity_id=(SELECT id FROM entity WHERE name=$2) AND e.from_node=(SELECT id FROM node WHERE uid=$3::uuid)`,
    [AGENT_JOURNAL_ATTEMPT,AGENT_JOURNAL_ATTEMPT_OPERATION,operationUid]))).rows[0];
  return row?.uid;
}
/**
 * Replays one atomic group a published producer recorded `deferred` (decision 0027, the stage barrier). The
 * caller hands over a reference only: the group's immutable body and preconditions are read from the original
 * receipt, its producer's capability is re-derived by the caller from the product's declarations, and every
 * authority condition is checked here, under one graph write lock, before a single fact is written:
 *
 * - the ACTIVE attempt is the barrier's own — this job still holds the lease, and the barrier unit standing
 *   `running` carries THIS claim's fence, generation and run — checked before either return path, the standing
 *   receipt's included, so an answer is never given to an attempt that does not own it;
 * - the original unit is published in the SAME run at the referenced generation, with a completion that
 *   succeeded completely and left no place unread — a failed, blocked, partial, abstained or unjoined unit
 *   passes nothing, and neither does an inherited alias of one;
 * - the original unit is one of the roots the barrier's plan waits for, or a leaf whose SEALED join links walk
 *   up to one, every intermediate joined generation on that path published and clean in the same run;
 * - the receipt exists under the original unit and its recorded answer marks this group `deferred`.
 *
 * Nothing is written until all of them hold, and the capability the caller names is resolved only then. The
 * group's body runs under the ORIGINAL producer's grant and nothing more — the host's own bookkeeping rights
 * are not lent to a recorded body — while the replay's receipt, its operation identity and the barrier's
 * counters are written under the host grant. Identity stays separated: the assertion source is the original
 * producer's, while the operation receipt, the lease, the unit's state and its committed-operation count
 * belong to the active barrier. The replay key names the original receipt and group, so a replay after the
 * first returns the standing result without writing again.
 *
 * The attempt-level confirmation of the deferred SET (a receipt of a failed attempt of the same generation is
 * not eligible merely because a later attempt published it) is the completion receipt's own record, added with
 * the group receipts themselves; this seam reads the group's recorded answer and the original unit's terminal
 * outcome, and is the one place that confirmation narrows.
 */
export async function replayDeferredOperation(options:DeferredReplayOptions,ref:import('../fill/stage.js').DeferredOperationRef):Promise<import('../fill/stage.js').ReplayDeferredResult>{
  const context=options.context??1;
  return await withSpan('fill.operation.replay',{'madarch.unit':options.barrier.unitId,'madarch.group':ref.groupKey},async()=>await options.owner.transaction('write',async tx=>{
    await acquireGraphWriteLock(tx);
    // The attempt first: a replay is written by the barrier's active lease and by nothing else, so an expired
    // attempt answers nothing — not even the receipt it wrote before it lost the lease.
    if(!await options.queue.isActive(options.job,tx))throw new AttemptStaleError(`${WHERE}:${REPLAY_LINE.STALE}: ATTEMPT_STALE replay`);
    const cut=options.barrier.unitId.indexOf('/');
    if(cut<=0)throw new Error(`${WHERE}:${REPLAY_LINE.NO_STAGE}: TARGET_MISSING the barrier unit ${options.barrier.unitId} names no stage`);
    const stage=options.barrier.unitId.slice(0,cut);
    // The barrier's own identity, read and never created here: a replay writes on behalf of an attempt that
    // already stands, and a missing identity means the caller's opening is not this attempt.
    const runUid=await readRunGraphUidIn(tx,options.barrier.runId);
    const unitUid=await readUnitGraphUidIn(tx,options.barrier.unitId,options.barrier.generation);
    if(runUid===undefined||unitUid===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.NOT_WRITABLE}: RUN_NOT_WRITABLE the barrier ${options.barrier.unitId} generation ${options.barrier.generation} of run ${options.barrier.runId} stands with no identity`);
    const lockedUids=[runUid,unitUid].sort(byCodePoint);
    const locked=(await tx.query<{id:string;uid:string}>(`SELECT n.id::text AS id,n.uid::text AS uid FROM unnest(ARRAY[$1::uuid,$2::uuid]) held(uid) JOIN node n ON n.uid=held.uid ORDER BY n.uid::text COLLATE "C" FOR UPDATE OF n`,[lockedUids[0]!,lockedUids[1]!])).rows;
    if(locked.length!==2)throw new Error(`${WHERE}:${REPLAY_LINE.NOT_WRITABLE}: RUN_NOT_WRITABLE run ${options.barrier.runId} unit ${options.barrier.unitId} stand with no locked identity`);
    const runNode=Number(locked.find(row=>row.uid===runUid)!.id),barrierNode=Number(locked.find(row=>row.uid===unitUid)!.id);
    const states=await selectedFieldBatch(tx,[{kind:'system.run',id:String(runNode),properties:['state']},{kind:'system.unit',id:String(barrierNode),properties:['state','unit_name','generation','fence']}],context);
    const runState=states[0]!.state,barrier=states[1]!;
    const barrierRunUid=(await edgeRowsIn(tx,'system.unit-run','from',[barrierNode]))[0]?.to;
    if(runState!=='running'||barrier.state!=='running')throw new Error(`${WHERE}:${REPLAY_LINE.NOT_WRITABLE}: RUN_NOT_WRITABLE run ${String(runState)} unit ${String(barrier.state)}`);
    // THIS attempt, not merely an active one: the running generation, its run and the fence the claim took must be
    // the ones this job carries, or another unit's (or another attempt's) claim is asking for a replay it does not own.
    const data=options.job.data as Partial<DeferredReplayJobData>|null|undefined;
    const mismatch=[
      barrierRunUid===undefined?`no run link`:undefined,
      barrierRunUid!==undefined&&barrierRunUid!==runNode?`another run`:undefined,
      data===undefined||data===null?`its job names no unit generation`:undefined,
      data?.unitId!==options.barrier.unitId?`job unit ${String(data?.unitId)}`:undefined,
      data?.generation!==options.barrier.generation?`job generation ${String(data?.generation)}`:undefined,
      String(barrier.unit_name)!==options.barrier.unitId?`persisted unit ${String(barrier.unit_name)}`:undefined,
      Number(barrier.generation)!==options.barrier.generation?`persisted generation ${String(barrier.generation)}`:undefined,
      Number(barrier.fence)!==options.job.attempt?`fence ${String(barrier.fence)}`:undefined,
    ].filter((one):one is string=>one!==undefined);
    if(mismatch.length>0)throw new Error(`${WHERE}:${REPLAY_LINE.ATTEMPT}: ATTEMPT_MISMATCH job attempt ${options.job.attempt} does not run the barrier ${options.barrier.unitId} generation ${options.barrier.generation}: ${mismatch.join('; ')}`);
    // The original unit, as the receipt's generation names it: no lookup by a bare published name.
    const originalUnitUid=await readUnitGraphUidIn(tx,`${stage}/${ref.unitId}`,ref.generation);
    if(originalUnitUid===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.ORIGINAL_MISSING}: TARGET_MISSING unit ${ref.unitId} generation ${ref.generation}`);
    const originalNode=Number(await node(tx,originalUnitUid));
    const ownerRun=(await edgeRowsIn(tx,'system.unit-run','from',[originalNode]))[0];
    if(ownerRun===undefined||Number(ownerRun.to)!==runNode)throw new Error(`${WHERE}:${REPLAY_LINE.FOREIGN_RUN}: SOURCE_FORBIDDEN unit ${ref.unitId} generation ${ref.generation} is not this run's`);
    const original=await selectedFields(tx,'system.unit',originalUnitUid,['unit_name','generation','state'],context);
    if(String(original.unit_name)!==`${stage}/${ref.unitId}`||Number(original.generation)!==ref.generation)throw new Error(`${WHERE}:${REPLAY_LINE.GENERATION}: SOURCE_FORBIDDEN unit ${ref.unitId} generation ${ref.generation} is not the generation named`);
    if(original.state!=='published')throw new Error(`${WHERE}:${REPLAY_LINE.UNPUBLISHED}: SOURCE_FORBIDDEN unit ${ref.unitId} generation ${ref.generation} stands ${String(original.state)}, not published`);
    // A published generation answers through the completion it recorded, never through the words of a reason: a
    // failed, blocked, partial or problem-bearing answer is no clean answer, and neither is the alias an inheritance
    // gives one — an inherited `unchanged` is the original's completion, not a new one.
    const completion=(await readProducerOutcomesIn(tx,{unitId:String(original.unit_name),generation:ref.generation}))
      .find(one=>one.generation===ref.generation&&producerClean(one));
    if(completion===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.UNSUCCESSFUL}: SOURCE_FORBIDDEN unit ${ref.unitId} generation ${ref.generation} recorded no complete, problem-free completion`);
    // The original is a root this barrier waits for, or a leaf whose sealed join links walk up to one.
    const confirmedRoot=await sealedRootOf(tx,{stage,unitId:`${stage}/${ref.unitId}`,generation:ref.generation,roots:options.roots,runId:options.barrier.runId,context});
    if(confirmedRoot===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.NOT_A_ROOT}: SOURCE_FORBIDDEN unit ${ref.unitId} generation ${ref.generation} is no sealed descendant of a root the barrier waits for`);
    const receipt=await operationReceipt(tx,options.contract,originalUnitUid,ref.operationKey,context);
    if(receipt===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.NO_RECEIPT}: TARGET_MISSING receipt ${ref.operationKey} of ${ref.unitId}`);
    // A replay that already stands answers its own receipt: the attempt above is the authority, nothing is resolved
    // for it, and the group is not written again.
    const replayKey=`replay/${receipt.uid}/${ref.groupKey}`;
    const standing=await operationReceipt(tx,options.contract,unitUid,replayKey,context);
    if(standing!==undefined){
      const result=standing.result===undefined?undefined:JSON.parse(standing.result) as {written?:unknown};
      return {status:'existing' as const,written:typeof result?.written==='number'?result.written:0};
    }
    const recorded=JSON.parse(receipt.canonicalRequest) as OperationReceiptRequest;
    const batch=recorded.request as RecordedBatchSource & {groups?:readonly DeferredGroupRecord[]};
    const answers=receipt.result===undefined?undefined:JSON.parse(receipt.result) as {
      groups?:readonly DeferredGroupAnswer[];
      agentRetirements?:import('./graph-writes.js').RecordedOperationSource;
    };
    // A submit_result receipt keeps its original request shape across upgrades and retries. When its
    // answer deferred the vertex retractions, the replay uses that same immutable batch.
    const agentRetirements = ref.groupKey === AGENT_RETIREMENTS_GROUP && (batch.removals?.length ?? 0) > 0 ? answers?.agentRetirements : undefined;
    const group = agentRetirements === undefined ? batch.groups?.find(one=>one.key===ref.groupKey)
      : { key: ref.groupKey, operation: { removals: batch.removals },
          preconditions: recorded.preconditions.filter(condition => 'subject' in condition && condition.subject.sort === 'vertex') };
    if(group===undefined)throw new Error(`${WHERE}:${REPLAY_LINE.NO_GROUP}: TARGET_MISSING group ${ref.groupKey} of receipt ${ref.operationKey}`);
    if(answers?.groups?.find(one=>one.key===ref.groupKey)?.status!=='deferred')throw new Error(`${WHERE}:${REPLAY_LINE.NOT_DEFERRED}: SOURCE_FORBIDDEN group ${ref.groupKey} of receipt ${ref.operationKey} is not recorded deferred`);
    // The confirmed set is the winning attempt's own record: a receipt an earlier, failed attempt of the same generation
    // wrote is not made valid by a later attempt that published, so the reference must be one the recording completion
    // confirmed (ALX-2101, PR A's TODO). A generation that confirmed nothing replays nothing.
    const confirmed=await readConfirmedDeferredIn(tx,`${stage}/${ref.unitId}`,ref.generation);
    if(!confirmed.some(one=>one.operationKey===ref.operationKey&&one.groupKey===ref.groupKey))
      throw new Error(`${WHERE}:${REPLAY_LINE.NOT_CONFIRMED}: SOURCE_FORBIDDEN group ${ref.groupKey} of receipt ${ref.operationKey} was not confirmed by the completion of ${ref.unitId} generation ${ref.generation}`);
    // Everything the reference can be refused for has been answered: only now is the producer's grant re-derived, in
    // this transaction and never in one of its own, so a call that writes nothing leaves the graph as it found it.
    const capability=await options.capability(tx);
    const principal=(await tx.query<{kind:string}>(`SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid`,[capability.principalUid])).rows[0];
    if(!principal)throw new Error(`${WHERE}:${REPLAY_LINE.NO_PRINCIPAL}: TARGET_MISSING principal ${capability.principalUid}`);
    const operationUid=newUid();
    const producerGrant={...capability,operationUid,unitUid};
    // The typed dependency check runs under the producer's own grant before the group is written or its receipt
    // recorded: a retirement a `restrict` role or another source's standing edge still holds answers `blocked` with
    // what holds it, writes nothing, and is not retried in a loop. Only this typed answer defers; a permission,
    // contract, scope or revision refusal stays a refusal.
    bindWriteCapability(tx,producerGrant);
    // The group's own terms come first, under this lock: a group decided from a read the graph has left behind fails its
    // revision check instead of answering `blocked` and being replayed against a newer fact (ALX-2107). Its retirements
    // are then admitted by the writer's own permission rule, and only then classified: a grant the producer lacks is a
    // refusal, never a deferral.
    await checkPreconditions(tx,{owner:options.owner,queue:options.queue,job:options.job,contract:options.contract,capability,runUid,unitUid,context},group.preconditions??[],context);
    bindWriteCapability(tx,producerGrant);
    await admitRetirements(tx,options.contract,group.operation.removals??[],context);
    const blockers=await blockedRetirements(tx,options.contract,group.operation.removals??[],context);
    if(blockers.length>0)return {status:'blocked' as const,blockers};
    // The recorded body is the plugin protocol's own shape, never the writer's drafts: a removal-only receipt names no
    // vertices at all, and its evidence is one object that becomes the writer's array. It is translated across the
    // recorded producer and version together with the plan's own fields, by the same function the initial apply uses
    // (ALX-2107).
    const source=agentRetirements??batch.source;
    if(source===undefined||typeof source.plugin!=='string'||typeof source.version!=='string')
      throw new Error(`${WHERE}:${REPLAY_LINE.NO_SOURCE}: TARGET_MISSING receipt ${ref.operationKey} of ${ref.unitId} records no producer to replay its group under`);
    await bootstrapWriteIdentity(tx,'system.operation',operationUid,capability.productUid,context);
    bindWriteCapability(tx,trusted(capability,operationUid,unitUid));
    // The replayed operation keeps the attempt that wrote the receipt, not the claim replaying it (madarch-47vw.1): a
    // replay is the barrier's own write, so a reader that asks where a fact came from is answered with the attempt that
    // produced it. A receipt whose operation predates the journal answers nothing, and the replay is simply unattributed.
    const originalAttempt=await operationAttemptOf(tx,receipt.uid);
    await publishGraphDrafts(tx,options.contract,{vertices:[
      {kind:'system.operation',uid:operationUid,key:{},values:{},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'},
    ],removals:[],edges:[{kind:'system.operation-unit',from:{kind:'system.operation',uid:operationUid,key:{}},to:{kind:'system.unit',uid:unitUid,key:{}},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'},{kind:'system.operation-author',from:{kind:'system.operation',uid:operationUid,key:{}},to:{kind:principal.kind,uid:capability.principalUid,key:{}},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'},...(originalAttempt===undefined?[]:[{kind:AGENT_JOURNAL_ATTEMPT_OPERATION,from:{kind:'system.operation',uid:operationUid,key:{}},to:{kind:AGENT_JOURNAL_ATTEMPT,uid:originalAttempt,key:{}},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'}])]},context);
    // The recorded body runs under the producer's own grant: the host's bookkeeping rights are not lent to it, so a
    // receipt that named `committed_operations` or any other host property is refused by the writer itself.
    bindWriteCapability(tx,producerGrant);
    const written=await publishGraphDrafts(tx,options.contract,recordedOperationDrafts(group.operation,source),context,{author:`${source.plugin}@${source.version}`});
    bindWriteCapability(tx,trusted(producerGrant,operationUid,unitUid));
    const canonical=canonicalJson({replay:ref});
    const digest=canonicalJsonDigest({canonical});
    const committed=(await selectedFieldBatch(tx,[{kind:'system.unit',id:String(barrierNode),properties:['committed_operations']}],context))[0]!;
    await publishGraphDrafts(tx,options.contract,{vertices:[
      {kind:'system.operation',uid:operationUid,key:{},values:{key:replayKey,canonical_request:canonical,digest,result:canonicalJson({status:'applied',written})},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'},
      {kind:'system.unit',uid:unitUid,key:{},values:{committed_operations:Number(committed.committed_operations??0)+1,last_progress:replayKey},producer:capability.sourceUid,producerVersion:capability.contractVersion??'system'},
    ],removals:[]},context);
    await reconcileDisputes(tx,options.contract);
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    if(!await options.queue.fence(options.job,tx))throw new AttemptStaleError(`${WHERE}:${REPLAY_LINE.FENCE}: ATTEMPT_STALE replay publication`);
    return {status:'applied' as const,written};
  }));
}
/**
 * The root a replayed unit's generation stands under, walking the SEALED join links upward: the unit itself
 * where it is a root, its published and clean joined parent where it is a split child, and so on until a root
 * the barrier waits for answers (decision 0027, the stage barrier). Every intermediate joined generation must
 * be published, complete and clean in the same run — an unfinished or unsealed join confirms nothing — and a
 * walk that visits a generation twice stops instead of looping.
 */
async function sealedRootOf(tx:OuterTransaction,options:{readonly stage:string;readonly unitId:string;readonly generation:number;readonly roots:readonly string[];readonly runId:string;readonly context:number}):Promise<string|undefined>{
  const roots=new Set(options.roots.map(root=>`${options.stage}/${root}`));
  let unitId=options.unitId,generation=options.generation;
  const visited=new Set<string>();
  for(;;){
    if(roots.has(unitId))return unitId;
    const seen=`${unitId}\u0000${generation}`;
    if(visited.has(seen))return undefined;
    visited.add(seen);
    const parents=await readSealedParentsIn(tx,unitId,generation);
    if(parents.length!==1)return undefined;
    const parent=parents[0]!;
    const record=await readUnitGenerationIn(tx,parent.unitId,parent.generation);
    if(record===null||record.state!=='published'||record.runId!==options.runId)return undefined;
    if(!producerClean({outcome:record.outcome??'failed',...(record.end===undefined?{}:{end:record.end}),...(record.problems===undefined?{}:{problems:record.problems})}))return undefined;
    unitId=parent.unitId; generation=parent.generation;
  }
}
/** The lines the replay seam's refusals name, kept in one place so a reader can open each of them. */
const REPLAY_LINE={STALE:200,NOT_WRITABLE:201,NO_STAGE:202,ATTEMPT:203,ORIGINAL_MISSING:204,FOREIGN_RUN:205,GENERATION:206,UNPUBLISHED:207,UNSUCCESSFUL:208,NOT_A_ROOT:209,NO_RECEIPT:210,NO_GROUP:211,NOT_DEFERRED:212,NO_PRINCIPAL:213,FENCE:214,NOT_CONFIRMED:215,NO_SOURCE:216} as const;
