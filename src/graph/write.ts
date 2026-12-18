/** The sole graph writer: immutable, typed assertions (0039 items 14,25,26,28). */
import {createHash} from 'node:crypto';
import {CommittedLookups,TransactionLookups} from './immutable-lookups.js';
import type { SqlExecutor } from '../sql-driver.js';
import { withSpan } from '../obs/trace.js';
import { endpointKindNames, assertionValueTableName, graphContractVersion, hasExactKey, type GraphContract, type EntityRefDraft, type KeyValueDraft, type VertexDraft, type VertexRemovalDraft, type EdgeDraft, type EdgeRemovalDraft, type EvidenceDraft, type EvidenceSupportContract, type FieldContract, type VertexContract } from './contract.js';
import { readPublishedEvidenceSupport } from './evidence-support.js';
import { withAssertionContract } from './system-contract.js';
import { isCanonicalUuid, keyUid, newUid } from './uid.js';
import {validateEvidenceLocator} from './evidence-locator.js';
import { validateFieldValue,validateValueContracts } from './value-validation.js';
import { scanMentions } from './mentions.js';
import { canonicalAssertionValue } from './assertion-selection.js';
import { activeFillSubjectsSql } from './assertion-read.js';
import { byCodePoint } from '../model/order.js';
import { GraphRefusal, fieldPath, validateFields } from './validation.js';
import { referencesOf } from './plugin-turns.js';
import { announceGraphChange } from './change-notifications.js';
import { checkWorkRules } from './work-rules.js';
export type {EdgeDraft,EdgeRemovalDraft} from './contract.js';

const WHERE=import.meta.path;
// New assertions default to the transaction start, even if the wall clock moves backward.
const ENDPOINT_VALIDATION_INSTANT='greatest(clock_timestamp(),transaction_timestamp())';
// When a write is accepted: the statement that reads it runs after the graph write lock was taken, even for a transaction
// that opened before the lock's holder. One acceptance instant per transaction, and none of its own clock read: the start
// of the statement that admits it is the moment the writer is actually accepted (0039 §25), and it stays at or after the
// transaction's own start if the wall clock moves backward.
const ACCEPTANCE_INSTANT='greatest(statement_timestamp(),transaction_timestamp())';

const fillControlRelations = new Set([
 'system.agent-journal-attempt-unit', 'system.chain-active-run', 'system.chain-run', 'system.fill-transition-subject', 'system.operation-unit',
 'system.progress-run', 'system.progress-unit', 'system.run-inherited-unit', 'system.run-selection-run',
 'system.run-stage-run', 'system.run-target-run', 'system.tracked-read-unit', 'system.unit-cache-version-unit',
 'system.unit-parent', 'system.unit-replacement', 'system.unit-run', 'system.unread-run',
]);
const fillControlEndpoints = new Set(['system.chain', 'system.operation', 'system.run', 'system.unit']);

/** Immediate fill links follow the live machine state of their control endpoints. */
function isFillControlEndpoint(relation: string, kind: string): boolean {
 return fillControlRelations.has(relation) && fillControlEndpoints.has(kind);
}

interface ActivityTarget { uid: string; kind: string; error?: string; code?: 'REQUIRED_PARENT' | 'MISSING_ENDPOINT'; currentFillState?: boolean; validAt?: string }
const activityKey = (uid: string, currentFillState?: boolean, validAt?: string): string => validAt !== undefined ? `${uid}@${validAt}` : currentFillState ? `fill:${uid}` : uid;

/** A kind whose fields a write may scan for mention tokens, as the writer declares them. */
interface MentionFieldKind {readonly name:string;readonly fields:readonly FieldContract[];readonly evidence?:VertexContract['evidence']}
interface LiteralVertexField {readonly kind:string;readonly name:string}
/**
 * Whether a write reads a field as authored graph prose and so scans it for mention tokens (0039 items 5 and 29, the
 * boundary of `madarch-47vw.9`). Two payloads are not authored prose: immutable evidence content, whose exact bytes
 * its digest answers for, and a field the engine writes (`mentions: false`), whose words are the engine's own — the
 * refusal of an authored mention quotes the reserved token, and recording that quote is not another authored write.
 * A kind the contract does not declare is not exempt: the write refuses it by name and its text is read as prose.
 */
export function fieldScansMentions(kind:MentionFieldKind|undefined,fieldName:string):boolean{
 if(kind===undefined)return true;
 if(kind.fields.some(field=>field.name===fieldName&&field.mentions===false))return false;
 const evidence=kind.evidence;
 return !(evidence?.immutable===true&&evidence.contentField===fieldName);
}

function scansPublishedMentions(kind:MentionFieldKind|undefined,field:string,literal?:LiteralVertexField):boolean{
 return (literal===undefined||literal.kind!==kind?.name||literal.name!==field)&&fieldScansMentions(kind,field);
}

interface ImmutableVertex extends Record<string,unknown> {
 id:string;uid:string;kind:string;key:Record<string,unknown>;scope:string;
 parents:{kind:string;uid:string;edge:string;direction:string}[];
}
interface ImmutableLookups {
 kinds:TransactionLookups<string>;
 vertices:TransactionLookups<ImmutableVertex>;
 values:TransactionLookups<unknown>;
}
// Retain at most eight installations. Content is bounded by both bytes and slots.
const databaseLookups=new Map<string,{kinds:CommittedLookups<string>;vertices:CommittedLookups<ImmutableVertex>;values:CommittedLookups<unknown>}>();
const transactionLookups=new WeakMap<SqlExecutor,Promise<ImmutableLookups>>();
async function immutableLookups(executor:SqlExecutor):Promise<ImmutableLookups>{
 let pending=transactionLookups.get(executor);
 if(pending===undefined){
  pending=withSpan('graph.immutable-lookups',{},async()=>{
   await acquireGraphWriteLock(executor);
   const {identity}=(await executor.query<{identity:string}>(`SELECT jsonb_build_array(
    (SELECT system_identifier::text FROM pg_control_system()),
    (SELECT oid::text FROM pg_database WHERE datname=current_database()),
    'entity'::regclass::oid::text,
    (SELECT jsonb_agg(jsonb_build_array(name,stamp,created_at::text,xmin::text) ORDER BY name COLLATE "C") FROM madarch_meta.schema_stamp WHERE name IN ('one-graph','one-graph-revision','graph-reset'))
   )::text AS identity`)).rows[0]!;
   const shared=databaseLookups.get(identity)??{
    kinds:new CommittedLookups<string>(4096,1024*1024),
    vertices:new CommittedLookups<ImmutableVertex>(100000,32*1024*1024),
    values:new CommittedLookups<unknown>(4096,8*1024*1024)
   };
   databaseLookups.delete(identity);databaseLookups.set(identity,shared);
   if(databaseLookups.size>8)databaseLookups.delete(databaseLookups.keys().next().value!);
   const local={kinds:new TransactionLookups(shared.kinds),vertices:new TransactionLookups(shared.vertices),values:new TransactionLookups(shared.values)};
   executor.afterCommit?.(()=>{local.kinds.publish();local.vertices.publish();local.values.publish();});
   return local;
  });
  transactionLookups.set(executor,pending);
 }
 return pending;
}
const transactionCatalogues=new WeakMap<SqlExecutor,Map<GraphContract,Promise<{entities:Map<string,string>;instant:number;accepted:number}>>>();
async function immutableCatalogue(executor:SqlExecutor,contract:GraphContract):Promise<{entities:Map<string,string>;instant:number;accepted:number}>{
 let held=transactionCatalogues.get(executor);if(held===undefined){held=new Map();transactionCatalogues.set(executor,held);}
 let pending=held.get(contract);if(pending===undefined){pending=withSpan('graph.write.immutableCatalogue',{},async()=>{
 const cache=await immutableLookups(executor);
 const complete=[...contract.vertex.map(kind=>'node:'+kind.name),...contract.edge.map(kind=>'edge:'+kind.name)].every(name=>cache.kinds.has(name));
 const rows=(await executor.query<{id?:string;name?:string;sort?:string;instant:number;accepted:number}>(complete?`SELECT floor(extract(epoch FROM transaction_timestamp())*1000)::bigint AS instant,floor(extract(epoch FROM ${ACCEPTANCE_INSTANT})*1000)::bigint AS accepted`:`WITH clock AS MATERIALIZED (SELECT floor(extract(epoch FROM transaction_timestamp())*1000)::bigint AS instant,floor(extract(epoch FROM ${ACCEPTANCE_INSTANT})*1000)::bigint AS accepted) SELECT e.id::text AS id,e.name,e.sort,clock.instant,clock.accepted FROM entity e CROSS JOIN clock`)).rows;
 for(const row of rows)if(row.id!==undefined)cache.kinds.set(row.sort+':'+row.name,row.id);
 const entities=new Map<string,string>();
 for(const name of [...contract.vertex.map(kind=>'node:'+kind.name),...contract.edge.map(kind=>'edge:'+kind.name)]){const id=cache.kinds.get(name);if(id!==undefined)entities.set(name,id);}
 return {entities,instant:Number(rows[0]!.instant),accepted:Number(rows[0]!.accepted)};
 });held.set(contract,pending);}
 return await pending;
}

/** Serialize graph operations before any identity or queue locks. */
const graphLocks = new WeakMap<SqlExecutor, Promise<unknown>>();
export async function acquireGraphWriteLock(executor:SqlExecutor):Promise<void>{
 let held=graphLocks.get(executor);
 if(held===undefined){held=withSpan('graph.write.acquireGraphWriteLock', { 'db.system': 'postgres' }, async () => await executor.query('SELECT pg_advisory_xact_lock($1::bigint)',[739251902]));graphLocks.set(executor,held);}
 await held;
}
export interface WriteCapability {
  readonly sourceUid:string; readonly principalUid:string; readonly operationUid:string;
  readonly unitUid?:string; readonly productUid:string; readonly context:number; readonly contractVersion:string; readonly scope:string;
  /**
   * The capability the source serves, as its producer names it: a kind that declares a reserved capability is written
   * by the source whose capability it is and by no other. A host source that serves no reserved capability leaves it
   * out, and its grants are the permissions alone.
   */
  readonly capability?:string;
  readonly permissions:readonly {readonly kind:string;readonly properties:readonly string[];readonly assert:boolean;readonly retractOwn:boolean}[];
}
const bindings=new WeakMap<object,WriteCapability>();
/** Only the authenticated host binds this capability after operation fencing. */
export function bindWriteCapability(executor:SqlExecutor,binding:WriteCapability):void {
 if(!Number.isSafeInteger(binding.context)||binding.context<1||!binding.scope||!binding.contractVersion)throw new Error(`${WHERE}:22: SOURCE_FORBIDDEN incomplete authenticated capability`);
 bindings.set(executor,Object.freeze({...binding,permissions:binding.permissions.map(permission=>Object.freeze({...permission,properties:Object.freeze([...permission.properties])}))}));
}
export function unbindWriteCapability(executor:SqlExecutor):void { bindings.delete(executor); }
export function boundWriteCapability(executor:SqlExecutor):WriteCapability | undefined { return bindings.get(executor); }
export function requireWriteCapability(executor:SqlExecutor):WriteCapability {
  const binding=boundWriteCapability(executor);if(binding===undefined) throw new Error(`${WHERE}:24: AUTH_REQUIRED: host-authenticated source capability required`);return binding;
}
function checkBindingRevision(binding:WriteCapability,version:string,context:number):void{
 if(binding.context!==context)throw new Error(`${WHERE}:30: SOURCE_FORBIDDEN context differs from capability`);
 if(binding.contractVersion!==version)throw new Error(`${WHERE}:31: CONTRACT_CONFLICT authenticated contract revision is stale`);
}
interface PreparedContract {readonly contract:GraphContract;readonly version:string}
const preparedContracts=new WeakMap<GraphContract,PreparedContract>();
export function preparePublicationContract(declared:GraphContract):PreparedContract {
 const cached=preparedContracts.get(declared);
 if(cached!==undefined)return cached;
 const contract=structuredClone(withAssertionContract(declared));
 const freeze=(value:unknown):void=>{if(value!==null&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}};
 freeze(contract);
 validateValueContracts(contract);
 const prepared={contract,version:graphContractVersion(contract)};
 preparedContracts.set(declared,prepared);
 preparedContracts.set(contract,prepared);
 return prepared;
}
export function canonicalJson(value:unknown):string{return canonicalAssertionValue(value);}
function comparable(field:FieldContract,value:unknown):unknown{
 if(value==null)return value;
 if(field.type==='bigint')return BigInt(value as string|number|bigint).toString();
 if(field.type==='timestamp')return new Date(String(value)).toISOString();
 return value;
}
export function sameValue(a:unknown,b:unknown):boolean{return canonicalJson(a)===canonicalJson(b);}
/** The capability a contract declares for a kind, and whether it is reserved to the source serving it; absent for a kind the contract does not hold. */
function declaredCapability(contract:GraphContract,kind:string):{capability:string;reserved:boolean}|undefined{
 const held=contract.vertex.find(held=>held.name===kind)??contract.edge.find(held=>held.name===kind);
 return held===undefined?undefined:{capability:held.capability,reserved:held.reservedCapability===true};
}
/** A kind of a reserved capability is stated by the source serving that capability alone, whatever its permissions say. */
function requireCapability(binding:WriteCapability,contract:GraphContract,kind:string):void{
 const declared=declaredCapability(contract,kind);
 if(declared?.reserved!==true||binding.capability===declared.capability)return;
 throw new Error(`${WHERE}:32: CAPABILITY_MISMATCH kind ${kind} declares the reserved capability ${declared.capability}; source ${binding.sourceUid} carries ${binding.capability??'no capability'}`);
}
export class SourceScopeRefusal extends Error {}
function permitted(binding:WriteCapability,contract:GraphContract,kind:string,property:string,retract=false):void {
  requireCapability(binding,contract,kind);
  if(!binding.permissions.some(p=>p.kind===kind&&(p.properties.includes(property)||p.properties.includes('*'))&&(retract?p.retractOwn:p.assert)))
    throw new SourceScopeRefusal(`${WHERE}:30: FORBIDDEN_SOURCE: ${kind}.${property}; create an evidenced question instead of changing another source`);
}
async function entityId(executor:SqlExecutor,kind:string,sort:'node'|'edge'):Promise<string>{
 return await withSpan('graph.write.entityId',{},async()=>{
 const cache=await immutableLookups(executor),key=sort+':'+kind;
 const known=cache.kinds.get(key);if(known!==undefined)return known;
 const row=(await executor.query<{id:string}>(`SELECT id::text AS id FROM entity WHERE name=$1 AND sort=$2`,[kind,sort])).rows[0];
 if(!row)throw new Error(`${WHERE}:35: UNKNOWN_KIND ${kind}`);cache.kinds.set(key,row.id);return row.id;
 });
}
export class UidBirthCollision extends Error {
 constructor(readonly uid: string) { super(`${WHERE}:195: UID_BIRTH_COLLISION ${uid}`); }
}
async function identity(executor:SqlExecutor,kind:string,uid:string,key:Readonly<Record<string,unknown>>,scope:string,context:number,fresh=false):Promise<{nodeId:string;uid:string;created:boolean;revived:boolean}>{
 return await withSpan('graph.write.identity',{},async()=>{
 const cache=await immutableLookups(executor),known=cache.vertices.get(uid);
 if(known!==undefined){
  if(fresh)throw new UidBirthCollision(uid);
  if(known.kind!==kind||!sameValue(known.key,key)||known.scope!==scope)throw new Error(`${WHERE}:42: UID_IDENTITY_CONFLICT ${uid}`);
  const rows=(await executor.query<{id:string;uid:string}>('SELECT id::text,uid::text FROM node WHERE id=$1::bigint FOR UPDATE',[known.id])).rows;
  if(rows.length!==1||rows[0]!.id!==known.id||rows[0]!.uid!==uid)throw new Error(`${WHERE}:111: UID_IDENTITY_CONFLICT cached identity ${uid}`);
  return {nodeId:known.id,uid,created:false,revived:false};
 }
 const kindId=await entityId(executor,kind,'node');
 const made=await executor.query<{id:string;kind:string;key:unknown;scope:string}>(`INSERT INTO node(entity_id,uid,key,identity_scope,context_id) VALUES($1::bigint,$2::uuid,$3::jsonb,$4::uuid,$5) ON CONFLICT (uid) DO NOTHING RETURNING id::text AS id,$6::text AS kind,key,identity_scope::text AS scope`,[kindId,uid,JSON.stringify(key),scope,context,kind]);
 if(fresh&&made.rows.length===0)throw new UidBirthCollision(uid);
 const row=made.rows[0]??(await executor.query<{id:string;kind:string;key:unknown;scope:string}>(`SELECT n.id::text AS id,k.name AS kind,n.key,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid FOR UPDATE OF n`,[uid])).rows[0];
 if(!row||row.kind!==kind||!sameValue(row.key,key)||row.scope!==scope)throw new Error(`${WHERE}:42: UID_IDENTITY_CONFLICT ${uid}`);
 await executor.query('SELECT id FROM node WHERE id=$1::bigint FOR UPDATE',[row.id]);
 if(!cache.vertices.has(uid))cache.vertices.set(uid,{...row,uid,key:row.key as Record<string,unknown>,parents:[]});
 return {nodeId:row.id,uid,created:made.rows.length>0,revived:false};
 });
}
/** Installation declares principal/source/operation identities through this same writer. */
export async function bootstrapWriteIdentity(executor:SqlExecutor,kind:string,uid:string,productUid:string,context=1):Promise<void>{
 await withSpan('graph.identity.bootstrap',{'graph.kind':kind},async()=>{await identity(executor,kind,uid,{},productUid,context);});
}
function validate(field:FieldContract,value:unknown):unknown {
 const valid=value===null ? field.nullable===true : field.type==='text'?typeof value==='string':field.type==='boolean'?typeof value==='boolean':field.type==='integer'?typeof value==='number'&&Number.isInteger(value)&&value>=-2147483648&&value<=2147483647:field.type==='bigint'?(typeof value==='number'&&Number.isSafeInteger(value))||(typeof value==='string'&&(()=>{try{return String(BigInt(value))===value;}catch{return false;}})()):field.type==='timestamp'?typeof value==='string'&&Number.isFinite(Date.parse(value)):field.type==='json'?value!==undefined:false;
 if(!valid)throw new Error(`${WHERE}:52: TYPE_MISMATCH field ${field.name}, expected ${field.type}, value ${JSON.stringify(value)}`);
 if(field.type==='json') canonicalJson(value);
 return value;
}
async function refUid(executor:SqlExecutor,contract:GraphContract,ref:EntityRefDraft,context:number,stack:readonly string[]=[]):Promise<string>{
 return (await declaredReference(executor,contract,ref,context,stack)).uid;
}
export async function declaredReference(executor:SqlExecutor,contract:GraphContract,ref:EntityRefDraft,context:number,stack:readonly string[]=[],binding:Pick<WriteCapability,'scope'|'productUid'>=requireWriteCapability(executor)):Promise<{uid:string;scope:string}> {
 const kind=contract.vertex.find(k=>k.name===ref.kind);if(!kind)throw new Error(`${WHERE}:58: UNKNOWN_KIND ${ref.kind}`);
 if(stack.includes(kind.name))throw new Error(`${WHERE}:59: KEY_EDGE_CYCLE ${kind.name}`);
 const pairs:string[]=[];
 for(const name of Object.keys(ref.key))if(!kind.key.includes(name))throw new Error(`${WHERE}:62: UNKNOWN_KEY ${kind.name}.${name}`);
 for(const role of Object.keys(ref.keyEdges??{}))if(!kind.keyEdges?.some(edge=>edge.role===role))throw new Error(`${WHERE}:62: UNKNOWN_KEY_EDGE_ROLE ${kind.name}.${role}`);
 for(const role of kind.keyEdges??[]){
  const parent=ref.keyEdges?.[role.role];
  if(!parent)throw Object.assign(new Error(`${WHERE}:61: REQUIRED_PARENT ${kind.name}.${role.role}`), { code: 'REQUIRED_PARENT' });
  const parentKind=parent.uid===undefined?undefined:contract.vertex.find(vertex=>vertex.name===parent.kind);
  const hasNaturalKey=parentKind!==undefined&&(parentKind.key.length>0||(parentKind.keyEdges?.length??0)>0);
  const resolved=hasNaturalKey?await storedReference(executor,contract,parent):parent;
  pairs.push(role.role,(await declaredReference(executor,contract,resolved,context,[...stack,kind.name],binding)).uid);
 }
 const values=kind.key.map(name=>{const field=kind.fields.find(f=>f.name===name);if(!field)throw new Error(`${WHERE}:63: INVALID_KEY ${kind.name}.${name}`);validateFieldValue(contract,field,ref.key[name]);validate(field,ref.key[name]);validateFieldValue(contract,field,ref.key[name]);return canonicalJson(ref.key[name]);});
 const scope=kind.identity?.namespace??(pairs.length===2?pairs[1]!:pairs.length?keyUid('madarch.parent-scope',pairs):binding.productUid);
 if(kind.identity&&(pairs.length>0||!sameValue(kind.identity.origin,kind.key)))throw new Error(`${WHERE}:67: INVALID_IDENTITY_SCOPE: shared origin must be exactly the declared root key`);
 const expected=kind.key.length||pairs.length?keyUid(kind.contractUid??keyUid('madarch.catalogue.kind',[kind.name]),[scope,...pairs,...values]):ref.uid??newUid();
 if(binding.scope!==binding.productUid&&binding.scope!==expected&&!pairs.includes(binding.scope))throw new Error(`${WHERE}:80: SOURCE_FORBIDDEN identity outside authenticated scope`);
 if(ref.uid!==undefined&&ref.uid!==expected)throw new Error(`${WHERE}:66: UID_IDENTITY_CONFLICT ${ref.uid}`);
 return {uid:expected,scope};
}
async function storedReference(executor:SqlExecutor,contract:GraphContract,ref:EntityRefDraft,visited:readonly string[]=[]):Promise<EntityRefDraft>{
 if(ref.uid===undefined||Object.keys(ref.key).length>0||ref.keyEdges!==undefined)return ref;
 const kind=contract.vertex.find(vertex=>vertex.name===ref.kind);if(!kind)throw new Error(`${WHERE}:74: UNKNOWN_KIND ${ref.kind}`);
 if(visited.includes(ref.uid))throw new Error(`${WHERE}:74: KEY_EDGE_CYCLE ${ref.kind}`);
 const held=(await withSpan('graph.write.storedReference', { 'db.system': 'postgres' }, async () => await executor.query<{id:string;kind:string;key:EntityRefDraft['key']}>(`SELECT n.id::text,k.name AS kind,n.key FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid`,[ref.uid]))).rows[0];
 if(!held||held.kind!==ref.kind)throw new Error(`${WHERE}:74: MISSING_ENDPOINT ${ref.kind} ${ref.uid}`);
 // A retained UID still addresses its immutable vertex after a key-contract change.
 // The deferred guard checks a legacy vertex whenever an assertion is written on it.
 if(!hasExactKey(kind.key,held.key))return ref;
 const keyEdges:Record<string,EntityRefDraft>={};
 for(const role of kind.keyEdges??[]){
  const from=role.direction==='from'?'from_node':'to_node';const to=role.direction==='from'?'to_node':'from_node';
  const parents=(await withSpan('graph.write.storedReference', { 'db.system': 'postgres' }, async () => await executor.query<{uid:string;kind:string}>(`SELECT parent.uid::text,pk.name AS kind FROM edge e JOIN entity ek ON ek.id=e.entity_id JOIN node parent ON parent.id=e.${to} JOIN entity pk ON pk.id=parent.entity_id WHERE e.${from}=$1::bigint AND ek.name=$2`,[held.id,role.edge]))).rows;
  if(parents.length!==1)throw Object.assign(new Error(`${WHERE}:74: REQUIRED_PARENT ${ref.kind}.${role.role}`), { code: 'REQUIRED_PARENT' });
  keyEdges[role.role]=await storedReference(executor,contract,{kind:parents[0]!.kind,key:{},uid:parents[0]!.uid},[...visited,ref.uid]);
 }
 return {...ref,key:held.key,...(Object.keys(keyEdges).length?{keyEdges}:{} )};
}
async function storedEndpointUid(executor:SqlExecutor,contract:GraphContract,resolved:EntityRefDraft,context:number):Promise<string>{
 const kind=contract.vertex.find(vertex=>vertex.name===resolved.kind)!;
 return namedByUid(resolved)&&kind.key.length>0 ? resolved.uid! : await refUid(executor,contract,resolved,context);
}
async function endpoint(executor:SqlExecutor,contract:GraphContract,ref:EntityRefDraft,context:number,currentFillState=false):Promise<{id:string;uid:string}>{
 const resolved=await storedReference(executor,contract,ref);
 const uid=await storedEndpointUid(executor,contract,resolved,context);
 const row=(await withSpan('graph.write.endpoint', { 'db.system': 'postgres' }, async () => await executor.query<{id:string;kind:string;context:string}>(`SELECT n.id::text AS id,k.name AS kind,n.context_id::text AS context FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid FOR UPDATE OF n`,[uid]))).rows[0];
 if(!row||row.kind!==ref.kind)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${ref.kind} ${uid}`);
 if(namedByUid(resolved)&&contract.vertex.find(kind=>kind.name===ref.kind)!.key.length>0)
  await requireAssertionScope(executor,contract,requireWriteCapability(executor),{sort:'vertex',subjectId:row.id},context);
 const selected = currentFillState ? activeFillSubjectsSql('vertex',ref.kind,'SELECT $1::bigint AS id',context)
  : `SELECT 1 FROM graph_vertex_active_ids_batch($2,$3::bigint,ARRAY[$1::bigint],${ENDPOINT_VALIDATION_INSTANT},NULL::bigint) active(id) WHERE active.id=$1::bigint`;
 if(!(await withSpan('graph.write.endpoint', { 'db.system': 'postgres' }, async () => await executor.query<{active:boolean}>(
  `SELECT EXISTS(${selected}) AS active`,currentFillState?[row.id]:[row.id,ref.kind,context]))).rows[0]?.active)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${ref.kind} ${uid}`);
 return {id:row.id,uid};
}
/** Resolves a declared identity without creating it. */
export async function resolveEntityRef(executor:SqlExecutor,contract:GraphContract,ref:EntityRefDraft,context=1):Promise<{id:string;uid:string}>{
 return await withSpan('graph.identity.resolve',{'graph.kind':ref.kind},()=>endpoint(executor,withAssertionContract(contract),ref,context));
}
/** Resolves a phase's endpoints in one locked read; it never creates or revives identities. */
export async function resolveEntityRefs(executor:SqlExecutor,declared:GraphContract,refs:readonly EntityRefDraft[],context=1):Promise<{id:string;uid:string}[]> {
 return await withSpan('graph.identity.resolveBatch',{'graph.references':refs.length},async()=>{
  if(refs.length===0)return [];
  const resolved=await readEndpoints(executor,withAssertionContract(declared),refs,context);
  return resolved.map(ref=>{
   if('error' in ref)throw ref.error;
   if(!ref.active)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${ref.kind} ${ref.uid}`);
   return {id:ref.id,uid:ref.uid};
  });
 });
}

interface RemovalEndpoint extends Record<string, unknown> {id:string;uid:string;kind:string;active:boolean}
function storedKeyRoles(contract:GraphContract):{kind:string;edge:string;direction:string}[]{
 return contract.vertex.flatMap(kind=>(kind.keyEdges??[]).map(role=>({kind:kind.name,edge:role.edge,direction:role.direction})));
}

/** Read the stored keys and their parent identities for all requested UIDs in one snapshot. */
async function readStoredReferenceNodes(executor:SqlExecutor,uids:readonly string[],keyRoles:ReturnType<typeof storedKeyRoles>):Promise<BatchNode[]>{
 return (await withSpan('graph.write.storedReferenceBatch',{'db.system':'postgres'},()=>executor.query<BatchNode>(`WITH RECURSIVE roles AS MATERIALIZED (
  SELECT DISTINCT kind,edge,direction FROM jsonb_to_recordset($2::jsonb) role(kind text,edge text,direction text)
 ), wanted(uid) AS (
  SELECT unnest($1::uuid[]) UNION
  SELECT parent.uid FROM wanted w CROSS JOIN LATERAL (SELECT child.* FROM node child WHERE child.uid=w.uid OFFSET 0) child JOIN entity ck ON ck.id=child.entity_id
  JOIN roles role ON role.kind=ck.name
  JOIN entity ek ON ek.name=role.edge AND ek.sort='edge'
  CROSS JOIN LATERAL (
   SELECT e.to_node AS id FROM edge e WHERE role.direction='from' AND e.entity_id=ek.id AND e.from_node=child.id
   UNION ALL
   SELECT e.from_node AS id FROM edge e WHERE role.direction='to' AND e.entity_id=ek.id AND e.to_node=child.id
  ) link JOIN node parent ON parent.id=link.id
 ) SELECT n.id::text,n.uid::text,k.name AS kind,n.key,n.identity_scope::text AS scope,
 coalesce((SELECT jsonb_agg(jsonb_build_object('kind',pk.name,'uid',parent.uid,'edge',role.edge,'direction',role.direction))
 FROM roles role
 JOIN entity ek ON ek.name=role.edge AND ek.sort='edge'
 CROSS JOIN LATERAL (
  SELECT e.to_node AS id FROM edge e WHERE role.direction='from' AND e.entity_id=ek.id AND e.from_node=n.id
  UNION ALL
  SELECT e.from_node AS id FROM edge e WHERE role.direction='to' AND e.entity_id=ek.id AND e.to_node=n.id
 ) link JOIN node parent ON parent.id=link.id JOIN entity pk ON pk.id=parent.entity_id
 WHERE role.kind=k.name),'[]'::jsonb) AS parents
 FROM wanted w CROSS JOIN LATERAL (SELECT n.* FROM node n WHERE n.uid=w.uid OFFSET 0) n JOIN entity k ON k.id=n.entity_id`,[uids,JSON.stringify(keyRoles)]))).rows;
}

function resolveStoredReference(contract:GraphContract,nodes:ReadonlyMap<string,BatchNode>,ref:EntityRefDraft,visited:readonly string[]=[]):EntityRefDraft{
  if(!namedByUid(ref))return ref;
  const uid=ref.uid!;
  const kind=contract.vertex.find(vertex=>vertex.name===ref.kind);
  if(!kind)throw new Error(`${WHERE}:74: UNKNOWN_KIND ${ref.kind}`);
  if(visited.includes(uid))throw new Error(`${WHERE}:74: KEY_EDGE_CYCLE ${ref.kind}`);
  const held=nodes.get(uid);if(!held||held.kind!==ref.kind)throw new Error(`${WHERE}:74: MISSING_ENDPOINT ${ref.kind} ${uid}`);
  if(!hasExactKey(kind.key,held.key))return ref;
  const keyEdges:Record<string,EntityRefDraft>={};
  for(const role of kind.keyEdges??[]){const parents=held.parents.filter(parent=>parent.edge===role.edge&&parent.direction===role.direction);if(parents.length!==1)throw Object.assign(new Error(`${WHERE}:74: REQUIRED_PARENT ${ref.kind}.${role.role}`), { code: 'REQUIRED_PARENT' });const parent=parents[0]!;keyEdges[role.role]=resolveStoredReference(contract,nodes,{kind:parent.kind,uid:parent.uid,key:{}},[...visited,uid]);}
  return {...ref,key:held.key as EntityRefDraft['key'],...(Object.keys(keyEdges).length?{keyEdges}:{})};
}

/**
 * The subjects a batch of references names, resolved in one locked read: one answer per reference, **in its own
 * position**. A reference the writer refuses an identity for keeps its place too, so the caller pairs every answer with
 * the draft it asked about and reads the first refusal exactly where it stands (ALX-3169).
 */
async function readEndpoints(executor:SqlExecutor,contract:GraphContract,refs:readonly EntityRefDraft[],context:number):Promise<(RemovalEndpoint|{error:unknown})[]>{
  // PostgreSQL also accepts noncanonical UUID spellings. Keep those on the individual path, where
  // an invalid spelling cannot prevent an earlier draft from reporting its own refusal.
  const batchable=(ref:EntityRefDraft)=>namedByUid(ref)&&isCanonicalUuid(ref.uid!);
  const uids=[...new Set(refs.filter(batchable).map(ref=>ref.uid!))];
  const nodes=new Map((uids.length===0?[]:await readStoredReferenceNodes(executor,uids,storedKeyRoles(contract))).map(node=>[node.uid,node]));
  const named:({kind:string;uid:string;legacy:boolean}|{error:unknown})[]=[];
  for(const ref of refs){
   try {
    const resolved=batchable(ref)?resolveStoredReference(contract,nodes,ref):await storedReference(executor,contract,ref);
    named.push({kind:ref.kind,uid:await storedEndpointUid(executor,contract,resolved,context),
      legacy:namedByUid(resolved)&&contract.vertex.find(kind=>kind.name===ref.kind)!.key.length>0});
   } catch(error) { named.push({error}); }
  }
  const requested=named.filter((one):one is {kind:string;uid:string;legacy:boolean}=>!('error' in one));
  const rows=requested.length===0?[]:(await withSpan('graph.write.endpointBatch',{'db.system':'postgres'},()=>executor.query<RemovalEndpoint&{requested:string}>(`WITH locked AS MATERIALIZED (
   SELECT n.id,n.uid,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id
   WHERE n.uid IN (SELECT value::uuid FROM unnest($1::text[]) input(value)) ORDER BY n.id FOR UPDATE OF n
  ), kinds AS MATERIALIZED (
   SELECT kind,array_agg(id) AS ids FROM locked GROUP BY kind
  ), validation_time AS MATERIALIZED (
   SELECT ${ENDPOINT_VALIDATION_INSTANT} AS instant
  ), active AS MATERIALIZED (
   SELECT selected.id FROM kinds CROSS JOIN validation_time
   CROSS JOIN LATERAL graph_vertex_active_ids_batch(kinds.kind,$2::bigint,kinds.ids,validation_time.instant,NULL::bigint) selected(id)
  ) SELECT locked.id::text,uid::text,input.value AS requested,kind,active.id IS NOT NULL AS active
    FROM locked JOIN unnest($1::text[]) input(value) ON locked.uid=input.value::uuid LEFT JOIN active USING(id)`,[[...new Set(requested.map(ref=>ref.uid))],context]))).rows;
  const held=new Map(rows.map(row=>[row.requested,row]));
  const resolved:(RemovalEndpoint|{error:unknown})[]=[];
  for(const one of named){
   try {
    if('error' in one)throw one.error;
    const row=held.get(one.uid);
    if(!row||row.kind!==one.kind)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${one.kind} ${one.uid}`);
    if(one.legacy)await requireAssertionScope(executor,contract,requireWriteCapability(executor),{sort:'vertex',subjectId:row.id},context);
    resolved.push({id:row.id,uid:one.uid,kind:row.kind,active:row.active});
   } catch(error){resolved.push({error});}
  }
  return resolved;
}
/**
 * The edges a group's removals name, from one locked read of their ends and one lookup of the edges (ALX-3169): a
 * group's removals are one structural question, so the statements do not follow the number of edges. A fill-control end
 * keeps its own read, because its activity is the fill's current state rather than the graph's. A reference the writer
 * refuses keeps its draft's place, so the first refusal is the one the one-at-a-time path named.
 */
async function resolveEdgeRemovals(executor:SqlExecutor,contract:GraphContract,removals:readonly EdgeRemovalDraft[],context:number):Promise<({id:string}|undefined)[]>{
 const batch:EntityRefDraft[]=[];
 const positions=removals.map(draft=>{
  const positionOf=(side:'from'|'to'):number|undefined=>{
   if(isFillControlEndpoint(draft.kind,draft[side].kind))return undefined;
   return batch.push(draft[side])-1;
  };
  return {from:positionOf('from'),to:positionOf('to')};
 });
 const resolved=await readEndpoints(executor,contract,batch,context);
 const endOf=async(index:number,side:'from'|'to'):Promise<{id:string}>=>{
  const position=positions[index]![side];
  if(position===undefined)return await endpoint(executor,contract,removals[index]![side],context,true);
  const answer=resolved[position]!;
  if('error' in answer)throw answer.error;
  if(!answer.active)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${answer.kind} ${answer.uid}`);
  return answer;
 };
 const wanted:{ord:number;kind:string;f:string;t:string;discriminator:string}[]=[];
 for(const [index,draft] of removals.entries()){
  const from=await endOf(index,'from');const to=await endOf(index,'to');
  wanted.push({ord:index,kind:draft.kind,f:from.id,t:to.id,discriminator:draft.discriminator??''});
 }
 if(wanted.length===0)return [];
 const found=(await withSpan('graph.write.edgeRemovalBatch',{'db.system':'postgres'},()=>executor.query<{ord:number;id:string}>(`SELECT wanted.ord,e.id::text AS id FROM jsonb_to_recordset($1::jsonb) wanted(ord int,kind text,f bigint,t bigint,discriminator text) JOIN entity k ON k.name=wanted.kind AND k.sort='edge' JOIN edge e ON e.entity_id=k.id AND e.from_node=wanted.f AND e.to_node=wanted.t AND e.discriminator=wanted.discriminator AND e.context_id=$2::bigint`,[JSON.stringify(wanted),context]))).rows;
 const byOrd=new Map(found.map(row=>[Number(row.ord),{id:row.id}]));
 return removals.map((_draft,index)=>byOrd.get(index));
}
export async function ensureVertex(executor:SqlExecutor,declared:GraphContract,draft:Pick<VertexDraft,'kind'|'key'|'keyEdges'|'uid'>,context=1,intent:'ensure'|'birth'='ensure'):Promise<{nodeId:string;uid:string;created:boolean;revived:boolean}>{
 const prepared=preparePublicationContract(declared);
 return await ensureCheckedVertex(executor,prepared,draft,context,intent==='birth');
}
async function ensureCheckedVertex(executor:SqlExecutor,prepared:PreparedContract,draft:Pick<VertexDraft,'kind'|'key'|'keyEdges'|'uid'>,context:number,fresh:boolean):Promise<{nodeId:string;uid:string;created:boolean;revived:boolean}>{
 return await withSpan('graph.vertex.ensure',{'graph.kind':draft.kind},async()=>{
 const {contract,version}=prepared;const binding=requireWriteCapability(executor);checkBindingRevision(binding,version,context);const kind=contract.vertex.find(k=>k.name===draft.kind);if(!kind)throw new Error(`${WHERE}:79: UNKNOWN_KIND ${draft.kind}`);
 permitted(binding,contract,kind.name,'$exists');
 if(fresh&&(draft.uid===undefined||!isCanonicalUuid(draft.uid)||kind.key.length>0||(kind.keyEdges?.length??0)>0||kind.identity!==undefined))throw new Error(`${WHERE}:417: INVALID_UID_BIRTH ${draft.kind}: birth requires a canonical UID and a keyless kind`);
 const uid=await refUid(executor,contract,draft,context);const key:Record<string,unknown>={};
 for(const name of kind.key){const field=kind.fields.find(f=>f.name===name)!;key[name]=validate(field,draft.key[name]);validateFieldValue(contract,field,key[name]);}
 const keyEdges=await Promise.all((kind.keyEdges??[]).map(async role=>({role,parent:await endpoint(executor,contract,draft.keyEdges![role.role]!,context)})));
 const made=await identity(executor,kind.name,uid,key,kind.identity?.namespace??(keyEdges.length===1?keyEdges[0]!.parent.uid:keyEdges.length?keyUid('madarch.parent-scope',keyEdges.flatMap(edge=>[edge.role.role,edge.parent.uid])):binding.productUid),context,fresh);
 for(const {role,parent} of keyEdges){const edge=contract.edge.find(e=>e.name===role.edge);if(!edge)throw new Error(`${WHERE}:85: UNKNOWN_KEY_EDGE ${role.edge}`);const from=role.direction==='from'?made.nodeId:parent.id;const to=role.direction==='from'?parent.id:made.nodeId;await putEdge(executor,edge.name,from,to,'',context);}
 const cache=await immutableLookups(executor),node=cache.vertices.get(uid)!;
 cache.vertices.set(uid,{...node,parents:keyEdges.map(({role,parent})=>({kind:draft.keyEdges![role.role]!.kind,uid:parent.uid,edge:role.edge,direction:role.direction}))});
 return made;
 });
}
/**
 * One subject an operation's preconditions name (0039 item 24): a vertex by kind and natural key, or an edge by kind and
 * ends. The plugin addresses subjects this way and never by uid (0035, item 3), and the writer derives the uid the graph
 * holds from the identity alone.
 */
export type WriteSubject =
  | { readonly sort: 'vertex'; readonly kind: string; readonly key: Readonly<Record<string, KeyValueDraft>>; readonly keyEdges?: Readonly<Record<string, EntityRefDraft>> }
  | { readonly sort: 'edge'; readonly kind: string; readonly from: EntityRefDraft; readonly to: EntityRefDraft; readonly discriminator?: string };

/** The uid the graph derives for a subject, whether or not it holds it yet: identity is the name, never a created id. */
export async function subjectUid(executor:SqlExecutor,declared:GraphContract,subject:WriteSubject,context=1):Promise<string>{
 return await withSpan('graph.subject.uid',{'graph.kind':subject.kind},async()=>{
  const {contract}=preparePublicationContract(declared);
  const refUidOf=async(ref:EntityRefDraft):Promise<string>=>await refUid(executor,contract,ref,context);
  if(subject.sort==='vertex')return await refUidOf({kind:subject.kind,key:subject.key,...(subject.keyEdges===undefined?{}:{keyEdges:subject.keyEdges})});
  return edgeUid(subject.kind,await refUidOf(subject.from),await refUidOf(subject.to),subject.discriminator??'');
 });
}

/** A trusted host births its lineage trio only after all three identities can be named. */
function edgeUid(kind:string,fromUid:string,toUid:string,discriminator:string):string{return keyUid(keyUid('madarch.catalogue.kind',[kind]),[fromUid,toUid,discriminator]);}
async function putEdge(executor:SqlExecutor,kind:string,from:string,to:string,discriminator:string,context:number):Promise<string>{
 return await withSpan('graph.write.putEdge',{},async()=>{
 const kindId=await entityId(executor,kind,'edge');
 const nodes=new Map<string,string>();
 const missing=[...new Set([from,to])].filter(id=>!nodes.has(id));
 if(missing.length)for(const row of (await executor.query<{id:string;uid:string}>(`SELECT id::text AS id,uid::text AS uid FROM node WHERE id=ANY($1::bigint[]) ORDER BY uid`,[missing])).rows)nodes.set(row.id,row.uid);
 const uid=edgeUid(kind,nodes.get(from)!,nodes.get(to)!,discriminator);
 const made=await executor.query<{id:string}>(`INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator,context_id) VALUES($1::uuid,$2::bigint,$3::bigint,$4::bigint,$5,$6) ON CONFLICT DO NOTHING RETURNING id::text AS id`,[uid,kindId,from,to,discriminator,context]);
 return made.rows[0]?.id??(await executor.query<{id:string}>(`SELECT id::text AS id FROM edge WHERE uid=$1::uuid`,[uid])).rows[0]!.id;
 });
}
export interface AssertionInput {
 readonly sort:'vertex'|'edge'; readonly kind:string; readonly subjectId:string; readonly property:string;
 readonly operation:'assert'|'retract'; readonly value?:unknown; readonly language?:string|null;
 readonly validFrom?:string; readonly validTo?:string|null; readonly evidence?:readonly EvidenceDraft[];
 /** Keep distinct observation lineage even when the state value repeats. */
 readonly append?: true;
}
/** One assertion and all lineage enter in the caller's atomic operation. */
/** Check the authenticated subject scope before internal metadata writes can broaden their storage scope. */
export async function requireAssertionScope(executor:SqlExecutor,contract:GraphContract,binding:Pick<WriteCapability,'scope'|'productUid'|'context'>,subject:{readonly sort:'vertex'|'edge';readonly subjectId:string},context:number):Promise<void>{
 return await withSpan('graph.assertion.scope',{},async()=>{
 if(binding.context!==undefined&&binding.context!==context)throw new Error(`${WHERE}:114: SOURCE_FORBIDDEN capability context`);
 if(binding.scope!==binding.productUid){
  const scopeNode=(await executor.query<{id:string}>(`SELECT id::text AS id FROM node WHERE uid=$1::uuid`,[binding.scope])).rows[0];
  const subjectNodes=subject.sort==='vertex'?[subject.subjectId]:(await executor.query<{from_node:string;to_node:string}>(`SELECT from_node::text,to_node::text FROM edge WHERE id=$1::bigint`,[subject.subjectId])).rows.flatMap(row=>[row.from_node,row.to_node]);
  const keyNames=contract.vertex.flatMap(vertex=>(vertex.keyEdges??[]).map(role=>({name:role.edge,direction:role.direction})));
  const scoped=scopeNode===undefined?false:(await executor.query<{allowed:boolean}>(`WITH RECURSIVE members(id) AS (SELECT $1::bigint UNION SELECT CASE WHEN role.direction='from' THEN e.from_node ELSE e.to_node END FROM members m JOIN edge e ON true JOIN entity k ON k.id=e.entity_id JOIN jsonb_to_recordset($2::jsonb) role(name text,direction text) ON role.name=k.name WHERE CASE WHEN role.direction='from' THEN e.to_node ELSE e.from_node END=m.id AND graph_edge_active(e.id,k.name,$4::bigint)) SELECT bool_and(id IN(SELECT id FROM members)) AS allowed FROM unnest($3::bigint[]) subject(id)`,[scopeNode.id,JSON.stringify(keyNames),subjectNodes,context])).rows[0]?.allowed===true;
  if(!scoped)throw new Error(`${WHERE}:128: SOURCE_FORBIDDEN assertion outside authenticated scope`);
 }
 });
}
export async function writeAssertions(executor:SqlExecutor,declared:GraphContract,inputs:readonly AssertionInput[],context=1):Promise<string[]>{
 if(inputs.length===0)return [];
 return await admitAssertionInputs(executor,declared,[...inputs],context);
}
export async function writeAssertion(executor:SqlExecutor,declared:GraphContract,input:AssertionInput,context=1):Promise<string>{
 return (await writeAssertions(executor,declared,[input],context))[0]!;
}
/** A reference the caller names by its uid alone: the identity is the uid the caller already holds. */
function namedByUid(ref:EntityRefDraft):boolean{return ref.uid!==undefined&&Object.keys(ref.key).length===0&&ref.keyEdges===undefined}
/** Whether a reference named by its uid alone still needs its key-edge parents read before the writer can judge it. */
function namedByUidOnly(ref:EntityRefDraft,declared:{readonly keyEdges?:readonly unknown[]}|undefined):boolean{return namedByUid(ref)&&(declared?.keyEdges?.length??0)===0}
async function admitAssertionInputs(executor:SqlExecutor,declared:GraphContract,inputs:AssertionInput[],context:number):Promise<string[]>{
 return await withSpan('graph.write.admitAssertionInputs',{},async()=>{
 const prepared=preparePublicationContract(declared);const {contract,version}=prepared;const binding=requireWriteCapability(executor);checkBindingRevision(binding,version,context);
 await acquireGraphWriteLock(executor);
 const {entities,instant,accepted}=await immutableCatalogue(executor,contract);
 const references=new Map<EvidenceDraft,string>();
 // A target named by its uid alone takes no read of its own: the batch read below resolves every reference in one
 // statement, and its kind and key then decide the identity and the writer's scope exactly as `refUid` would
 // (madarch-59r08; ALX-3203 kept the check, not only the statement).
 const sourceReferences=new Map<EvidenceDraft,string>();
 const byUidOnly:EvidenceDraft[]=[];
 const sourceByUidOnly:EvidenceDraft[]=[];
 for(const input of inputs)for(const evidence of input.evidence??[]){
  validateEvidenceLocator(evidence.locator??{});
  const declared=contract.vertex.find(kind=>kind.name===evidence.target.kind);
  if(!declared?.evidence?.immutable)throw new Error(`${WHERE}:151: EVIDENCE_INVALID target must declare immutable evidence support`);
  if(namedByUidOnly(evidence.target,declared)){references.set(evidence,evidence.target.uid!);byUidOnly.push(evidence);}
  else references.set(evidence,await refUid(executor,contract,await storedReference(executor,contract,evidence.target),context));
  if(evidence.source!==undefined){
   const sourceDeclared=contract.vertex.find(kind=>kind.name===evidence.source!.kind);
   if(!sourceDeclared)throw new Error(`${WHERE}:151: EVIDENCE_INVALID source kind ${evidence.source.kind} is not declared`);
   if(namedByUidOnly(evidence.source,sourceDeclared)){sourceReferences.set(evidence,evidence.source.uid!);sourceByUidOnly.push(evidence);}
   else sourceReferences.set(evidence,await refUid(executor,contract,await storedReference(executor,contract,evidence.source),context));
  }
 }
 const scannedMentions=(input:AssertionInput):ReturnType<typeof scanMentions>=>input.operation==='assert'&&fieldScansMentions(contract[input.sort].find(kind=>kind.name===input.kind),input.property)?scanMentions(input.value,`/values/${input.property}`):[];
 const mentions=inputs.flatMap(input=>scannedMentions(input));
 const requested=[binding.sourceUid,binding.principalUid,binding.operationUid,...(binding.unitUid?[binding.unitUid]:[]),...mentions.map(mention=>mention.uid),...references.values(),...sourceReferences.values()];
 const held=(await executor.query<BatchNode>(`SELECT n.id::text,n.uid::text,k.name AS kind,n.key,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[]) OR n.id=ANY($2::bigint[]) ORDER BY n.id FOR UPDATE OF n`,[requested,inputs.filter(input=>input.sort==='vertex').map(input=>input.subjectId)])).rows;
 const nodes=new Map(held.map(node=>[node.uid,{...node,parents:[]}]));
 // The reference the batch read just resolved still stands `refUid`: a uid that is not the identity of its kind and
 // key is refused (UID_IDENTITY_CONFLICT), and so is a target outside the authenticated scope (SOURCE_FORBIDDEN).
 // The absent target is the endpoint phase's own refusal, below.
 for(const evidence of byUidOnly){
  const node=nodes.get(evidence.target.uid!);
  if(node!==undefined)references.set(evidence,await refUid(executor,contract,{kind:node.kind,key:node.key as EntityRefDraft['key'],uid:evidence.target.uid},context));
 }
 for(const evidence of sourceByUidOnly){
  const node=nodes.get(evidence.source!.uid!);
  if(node!==undefined)sourceReferences.set(evidence,await refUid(executor,contract,{kind:node.kind,key:node.key as EntityRefDraft['key'],uid:evidence.source!.uid},context));
 }
 const nodesById=new Map(held.map(node=>[node.id,node]));
 const edgeSubjects=(await executor.query<{id:string;kind:string;from:string;to:string}>(`SELECT e.id::text,k.name AS kind,e.from_node::text AS "from",e.to_node::text AS "to" FROM edge e JOIN entity k ON k.id=e.entity_id WHERE e.id=ANY($1::bigint[]) ORDER BY e.id FOR UPDATE OF e`,[inputs.filter(input=>input.sort==='edge').map(input=>input.subjectId)])).rows;
 const edgesById=new Map(edgeSubjects.map(edge=>[edge.id,edge]));
 const subjectNodes:string[]=[];const needActive=new Map<string,ActivityTarget>();
 for(const input of inputs){
  const node=input.sort==='vertex'?nodesById.get(input.subjectId):undefined;
  const edge=input.sort==='edge'?edgesById.get(input.subjectId):undefined;
  if((node??edge)?.kind!==input.kind)throw new Error(`${WHERE}:114: END_KIND_INVALID assertion subject ${input.subjectId}`);
  if(edge)subjectNodes.push(edge.from,edge.to);else subjectNodes.push(input.subjectId);
  for(const mention of scannedMentions(input)){const node=nodes.get(mention.uid);if(!node)throw new Error(`${WHERE}:120: TARGET_MISSING ${input.kind} ${mention.uid}`);needActive.set(node.uid,{uid:node.uid,kind:node.kind,error:'TARGET_MISSING'});}
  for(const evidence of input.evidence??[]){
   const uid=references.get(evidence)!,node=nodes.get(uid);
   if(!node||node.kind!==evidence.target.kind)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${evidence.target.kind} ${uid}`);
   needActive.set(uid,{uid,kind:node.kind,error:'MISSING_ENDPOINT'});
   if(evidence.source!==undefined){
    const sourceUid=sourceReferences.get(evidence)!,sourceNode=nodes.get(sourceUid);
    if(!sourceNode||sourceNode.kind!==evidence.source.kind)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${evidence.source.kind} ${sourceUid}`);
    needActive.set(sourceUid,{uid:sourceUid,kind:sourceNode.kind,error:'MISSING_ENDPOINT'});
    subjectNodes.push(sourceNode.id);
   }
  }
 }
 await checkBatchActivity(executor,needActive,context,nodes);
 await checkBatchScope(executor,contract,binding,subjectNodes,[],context);
 const assertions=await insertBatchAssertions(executor,{contract,version},inputs,nodes,entities,binding,context,instant,accepted);
 return assertions.map(input=>input.uid);
 });
}
export interface GraphDrafts {readonly vertices:readonly VertexDraft[];readonly removals:readonly VertexRemovalDraft[];readonly edges?:readonly EdgeDraft[];readonly edgeRemovals?:readonly EdgeRemovalDraft[]}
interface StartupOperation { readonly vertex: VertexDraft; readonly author: EdgeDraft; readonly validFrom: string }
interface BatchNode extends Record<string,unknown> {id:string;uid:string;kind:string;key:Record<string,unknown>;scope:string;parents:{kind:string;uid:string;edge:string;direction:string}[]}
interface BatchAssertion extends AssertionInput {uid:string;id?:string;repeat?:boolean;at?:number;field:FieldContract;mentions:ReturnType<typeof scanMentions>}
/** Fixed phases: local validation → identities (UID_IDENTITY_CONFLICT)
 * → endpoint, mention and evidence-target resolution (REQUIRED_PARENT for absent
 * key-edge parents) → one activity check (REQUIRED_PARENT for inactive key-edge
 * parents, MISSING_ENDPOINT, TARGET_MISSING) → scope (SOURCE_FORBIDDEN) → assertion
 * admission (IMMUTABLE_KEY, IMMUTABLE_EVIDENCE, digest and content locators)
 * → removals. Within a phase, reject the first draft in input order.
 * Admit at one instant and keep database work set based (0039.25–29). */
async function publishBatch(executor:SqlExecutor,prepared:PreparedContract,drafts:GraphDrafts,context:number,startup?:StartupOperation,literal?:LiteralVertexField):Promise<number>{
 return await withSpan('graph.write.publishBatch',{},async()=>{
 const {contract,version}=prepared;let binding=requireWriteCapability(executor);checkBindingRevision(binding,version,context);
 const kinds=new Map(contract.vertex.map(kind=>[kind.name,kind]));
 const references:EntityRefDraft[]=[];const vertexUids:string[]=[];
 const collect=async(ref:EntityRefDraft):Promise<string>=>{
  references.push(ref);for(const parent of Object.values(ref.keyEdges??{}))await collect(parent);
  if(namedByUid(ref))return ref.uid!;
  return refUid(executor,contract,ref,context);
 };
 for(const draft of drafts.vertices){permitted(binding,contract,draft.kind,'$exists');vertexUids.push(await collect(draft));}
 for(const draft of drafts.edges??[]){await collect(draft.from);await collect(draft.to);}
 for(const draft of drafts.vertices)for(const evidence of draft.evidence??[]){await collect(evidence.target);if(evidence.source!==undefined)await collect(evidence.source);}
 for(const draft of drafts.edges??[])for(const evidence of draft.evidence??[]){await collect(evidence.target);if(evidence.source!==undefined)await collect(evidence.source);}
 const scannedFields=(kind:MentionFieldKind|undefined,values:Readonly<Record<string,unknown>>|undefined,literal?:LiteralVertexField)=>Object.entries(values??{}).flatMap(([field,value])=>scansPublishedMentions(kind,field,literal)?scanMentions(value,''):[]);
 const mentions=drafts.vertices.flatMap(draft=>{const kind=kinds.get(draft.kind);return [...scannedFields(kind,draft.key,literal),...scannedFields(kind,draft.values,literal)];}).concat((drafts.edges??[]).flatMap(draft=>scannedFields(contract.edge.find(kind=>kind.name===draft.kind),draft.values)));
 const requested=new Set<string>([...vertexUids,...mentions.map(mention=>mention.uid)]);
 for(const ref of references)requested.add(namedByUid(ref)?ref.uid!:await refUid(executor,contract,ref,context));
 await acquireGraphWriteLock(executor);
 binding=requireWriteCapability(executor);checkBindingRevision(binding,version,context);
 if(drafts.vertices.length===0&&(drafts.edges?.length??0)===0)return 0;
 for(const draft of drafts.vertices)permitted(binding,contract,draft.kind,'$exists');
 for(const uid of [binding.sourceUid,binding.principalUid,binding.operationUid,...(binding.unitUid?[binding.unitUid]:[])])requested.add(uid);
 const {entities,instant,accepted}=await immutableCatalogue(executor,contract);
 const cache=await immutableLookups(executor);
 const complete=(uid:string,visited=new Set<string>()):boolean=>{
  if(visited.has(uid))return true;visited.add(uid);
  const node=cache.vertices.get(uid);return node!==undefined&&node.parents.every(parent=>complete(parent.uid,visited));
 };
 const missing=[...requested].filter(uid=>!complete(uid));
 // On a complete hit, verify the cached ids still exist without resolving
 // UIDs again. Keep the batch's fixed read shape for fresh and repeat writes.
 const keyRoles=storedKeyRoles(contract);
 const existing=missing.length?await readStoredReferenceNodes(executor,missing,keyRoles):(await executor.query<BatchNode>('SELECT id::text,uid::text FROM node WHERE id=ANY($1::bigint[])',[ [...requested].map(uid=>cache.vertices.get(uid)!.id) ])).rows;
 if(!missing.length){
  if(existing.length!==requested.size||existing.some(row=>!requested.has(row.uid)||cache.vertices.get(row.uid)?.id!==row.id)||new Set(existing.map(row=>row.uid)).size!==requested.size)throw new Error(`${WHERE}:320: UID_IDENTITY_CONFLICT cached batch identities`);
  for(let i=0;i<existing.length;i++)existing[i]=cache.vertices.get(existing[i]!.uid)!;
 }
 for(const node of existing)cache.vertices.set(node.uid,node);
 const nodes=new Map<string,BatchNode>();
 for(const uid of requested){const node=cache.vertices.get(uid);if(node!==undefined)nodes.set(uid,node);}
 for(const node of existing)nodes.set(node.uid,node);
 const includeParents=(node:ImmutableVertex):void=>{for(const parent of node.parents){if(nodes.has(parent.uid))continue;const held=cache.vertices.get(parent.uid);if(held){nodes.set(parent.uid,held);includeParents(held);}}};
 for(const node of nodes.values())includeParents(node);
 const referenceUid=async(ref:EntityRefDraft)=>storedEndpointUid(executor,contract,resolveStoredReference(contract,nodes,ref),context);
 const births:{uid:string;kind:string;key:Record<string,unknown>;scope:string}[]=[];
 const birthByUid=new Map<string,(typeof births)[number]>();
 for(const [index,draft] of drafts.vertices.entries()){
  const kind=kinds.get(draft.kind)!;
  if(namedByUid(draft)&&kind.key.length>0){
   await referenceUid(draft);
   continue;
  }
  const key=Object.fromEntries(kind.key.map(name=>[name,draft.key[name]]));const pairs:string[]=[];
  for(const role of kind.keyEdges??[])pairs.push(role.role,await referenceUid(draft.keyEdges![role.role]!));
  const scope=kind.identity?.namespace??(pairs.length===2?pairs[1]!:pairs.length?keyUid('madarch.parent-scope',pairs):binding.productUid);
  const uid=vertexUids[index]!;const held=nodes.get(uid);
  if(held&&(held.kind!==kind.name||!sameValue(held.key,key)||held.scope!==scope))throw new Error(`${WHERE}:42: UID_IDENTITY_CONFLICT ${uid}`);
  const prior=birthByUid.get(uid);if(prior&&(prior.kind!==kind.name||!sameValue(prior.key,key)||prior.scope!==scope))throw new Error(`${WHERE}:42: UID_IDENTITY_CONFLICT ${uid}`);
  if(!prior){const birth={uid,kind:kind.name,key,scope};births.push(birth);birthByUid.set(uid,birth);}
 }
 if(births.length)await executor.query<{id:string;uid:string}>(`INSERT INTO node(entity_id,uid,key,identity_scope,context_id)
 SELECT k.id,input.uid,input.key,input.scope,$5::bigint FROM unnest($1::uuid[],$2::text[],$3::jsonb[],$4::uuid[]) WITH ORDINALITY input(uid,kind,key,scope,ord)
 JOIN entity k ON k.name=input.kind AND k.sort='node' ORDER BY input.ord ON CONFLICT DO NOTHING RETURNING id::text,uid::text`,[births.map(b=>b.uid),births.map(b=>b.kind),births.map(b=>JSON.stringify(b.key)),births.map(b=>b.scope),context]);

 const unknownBirths=births.filter(birth=>!nodes.has(birth.uid));
 const locked=births.length?(await executor.query<BatchNode>(unknownBirths.length?`SELECT n.id::text,n.uid::text,k.name AS kind,n.key,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[]) ORDER BY n.id FOR UPDATE OF n`:`SELECT n.id::text,n.uid::text,k.name AS kind,n.key,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[]) ORDER BY n.id FOR UPDATE OF n`,[unknownBirths.length?births.map(b=>b.uid):births.map(b=>nodes.get(b.uid)!.id)])).rows:[];
 if(locked.length!==births.length||locked.some(node=>!birthByUid.has(node.uid)||(!unknownBirths.length&&nodes.get(node.uid)?.id!==node.id))||new Set(locked.map(node=>node.uid)).size!==births.length)throw new Error(`${WHERE}:366: UID_IDENTITY_CONFLICT locked batch identities`);
 for(const node of locked)nodes.set(node.uid,{...node,parents:nodes.get(node.uid)?.parents??[]});
 for(const birth of births){const held=nodes.get(birth.uid);if(!held||held.kind!==birth.kind||held.scope!==birth.scope||!sameValue(held.key,birth.key))throw new Error(`${WHERE}:42: UID_IDENTITY_CONFLICT ${birth.uid}`);}
 const activeBirths=new Set(drafts.vertices.flatMap((draft,index)=>(!namedByUid(draft)||!kinds.get(draft.kind)!.key.length)&&(draft.validFrom===undefined||Date.parse(draft.validFrom)<=instant)&&(draft.validTo==null||Date.parse(draft.validTo)>instant)?[vertexUids[index]!]:[]));
 const needActive=new Map<string,ActivityTarget>();
 const openedAt=new Date(instant).toISOString();
 const getEndpoint=async(ref:EntityRefDraft,error='MISSING_ENDPOINT',currentFillState=false,validAt?:string,code:ActivityTarget['code']='MISSING_ENDPOINT'):Promise<BatchNode>=>{
  const uid=await referenceUid(ref);const node=nodes.get(uid);if(!node||node.kind!==ref.kind)throw Object.assign(new Error(`${WHERE}:73: ${error} ${ref.kind} ${uid}`), { code });
  const activeBirth = validAt === undefined ? activeBirths.has(uid) : uid === startup?.vertex.uid;
  if(!activeBirth)needActive.set(activityKey(uid,currentFillState,validAt),{uid,kind:ref.kind,error,code,currentFillState,validAt});return node;
 };
 const edgeInputs:{uid:string;kind:string;from:string;to:string;discriminator:string}[]=[];
 const addEdge=(kind:string,from:BatchNode,to:BatchNode,discriminator:string)=>{const uid=edgeUid(kind,from.uid,to.uid,discriminator);edgeInputs.push({uid,kind,from:from.id,to:to.id,discriminator});return uid;};
 const plans:({-readonly [K in keyof AssertionInput]:AssertionInput[K]}&{edgeUid?:string})[]=[];let written=0;
 for(const [index,draft] of drafts.vertices.entries()){
  const kind=kinds.get(draft.kind)!,node=nodes.get(vertexUids[index]!)!;
  const common={sort:'vertex' as const,kind:draft.kind,subjectId:node.id,operation:'assert' as const,evidence:draft.evidence,validFrom:draft.validFrom,validTo:draft.validTo};
  plans.push({...common,property:'$exists',value:true});written++;
  if(namedByUid(draft)&&kind.key.length>0&&!activeBirths.has(node.uid))
   needActive.set(node.uid,{uid:node.uid,kind:node.kind,error:'MISSING_ENDPOINT'});
  for(const name of kind.key)if(Object.hasOwn(draft.key,name)){plans.push({...common,property:name,value:draft.key[name]});written++;}
  for(const [property,value] of Object.entries(draft.values??{})){plans.push({...common,property,value,language:draft.lang});written++;}
  for(const role of namedByUid(draft)?[]:kind.keyEdges??[]){
   const ref=draft.keyEdges![role.role]!;
   const parent=await getEndpoint(ref,`REQUIRED_PARENT ${kind.name}.${role.role}`,false,undefined,'REQUIRED_PARENT');const uid=addEdge(role.edge,role.direction==='from'?node:parent,role.direction==='from'?parent:node,'');plans.push({...common,sort:'edge',kind:role.edge,subjectId:'',edgeUid:uid,property:'$exists',value:true});}
 }
 for(const draft of drafts.edges??[]){const kind=contract.edge.find(k=>k.name===draft.kind)!;
  if(!endpointKindNames(kind.from,contract.vertex).includes(draft.from.kind)||!endpointKindNames(kind.to,contract.vertex).includes(draft.to.kind))throw new Error(`${WHERE}:158: ENDPOINT_KIND ${draft.kind}`);
  const current=(ref:EntityRefDraft)=>draft.validFrom===undefined&&draft.validTo==null&&isFillControlEndpoint(draft.kind,ref.kind);
  const validAt=draft===startup?.author?startup.validFrom:undefined;
  const from=await getEndpoint(draft.from,'MISSING_ENDPOINT',current(draft.from),validAt);
  const to=await getEndpoint(draft.to,'MISSING_ENDPOINT',current(draft.to),validAt);const uid=addEdge(draft.kind,from,to,draft.discriminator??'');
  if(draft.validFrom===undefined&&draft.validTo==null&&kind.capability!=='system'){
   for(const endpoint of [from,to]){
    const key=activityKey(endpoint.uid,false,openedAt);
    if(!activeBirths.has(endpoint.uid)&&!needActive.has(key))needActive.set(key,{uid:endpoint.uid,kind:endpoint.kind,validAt:openedAt});
   }
  }
  const common={sort:'edge' as const,kind:draft.kind,subjectId:'',edgeUid:uid,operation:'assert' as const,evidence:draft.evidence,validFrom:draft.validFrom,validTo:draft.validTo};
  plans.push({...common,property:'$exists',value:true});written++;
  for(const [property,value] of Object.entries(draft.values??{})){plans.push({...common,property,value,language:draft.lang});written++;}
 }
 const evidenceSourceNodes:string[]=[];
 for(const plan of plans){
  for(const mention of scansPublishedMentions(contract[plan.sort].find(kind=>kind.name===plan.kind),plan.property,plan.sort==='vertex'?literal:undefined)?scanMentions(plan.value,`/values/${plan.property.split('~').join('~0').split('/').join('~1')}`):[]){const node=nodes.get(mention.uid);if(!node)throw new Error(`${WHERE}:120: TARGET_MISSING ${mention.path} ${mention.uid}`);if(!(activeBirths.has(node.uid)))needActive.set(node.uid,{uid:node.uid,kind:node.kind,error:`TARGET_MISSING ${mention.path}`});}
  for(const evidence of plan.evidence??[]){try{validateEvidenceLocator(evidence.locator??{});if(!kinds.get(evidence.target.kind)?.evidence?.immutable)throw new Error(`${WHERE}:151: EVIDENCE_INVALID target must declare immutable evidence support`);await getEndpoint(evidence.target);if(evidence.source!==undefined){if(!kinds.has(evidence.source.kind))throw new Error(`${WHERE}:151: EVIDENCE_INVALID source kind ${evidence.source.kind} is not declared`);const sourceNode=await getEndpoint(evidence.source);evidenceSourceNodes.push(sourceNode.id);}}catch(error){throw Object.assign(new Error(`${String(error)}; subject ${plan.kind} ${[...nodes.values()].find(node=>node.id===plan.subjectId)?.uid??plan.subjectId}`), { code: error instanceof Error && 'code' in error ? error.code : undefined });}}
 }
 const edgeRows=edgeInputs.length?(await executor.query<{id:string;uid:string}>(`INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator,context_id)
 SELECT DISTINCT input.uid,k.id,input.f,input.t,input.discriminator,$2::bigint FROM jsonb_to_recordset($1::jsonb) input(uid uuid,kind text,f bigint,t bigint,discriminator text) JOIN entity k ON k.name=input.kind AND k.sort='edge' ON CONFLICT DO NOTHING RETURNING id::text,uid::text`,[JSON.stringify(edgeInputs.map(edge=>({...edge,f:edge.from,t:edge.to}))),context])).rows:[];
 const edges=new Map(edgeRows.map(edge=>[edge.uid,edge.id]));
 if(edgeInputs.length)for(const row of (await executor.query<{id:string;uid:string}>('SELECT id::text,uid::text FROM edge WHERE uid=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[edgeInputs.map(edge=>edge.uid)])).rows)edges.set(row.uid,row.id);
 for(const plan of plans)if(plan.edgeUid)plan.subjectId=edges.get(plan.edgeUid)!;
 const lateEndpointAt=await checkBatchActivity(executor,needActive,context,nodes);
 // Retain every input occurrence: duplicate edge drafts repeat endpoints per plan.
 const endpointsByUid=new Map<string,string[]>();
 for(const edge of edgeInputs){const endpoints=endpointsByUid.get(edge.uid)??[];endpoints.push(edge.from,edge.to);endpointsByUid.set(edge.uid,endpoints);}
 const subjectNodes=plans.flatMap(plan=>plan.sort==='vertex'?[plan.subjectId]:endpointsByUid.get(plan.edgeUid!)!);
 await checkBatchScope(executor,contract,binding,[...subjectNodes,...evidenceSourceNodes],[...edges.values()],context);
 // A concurrent writer can admit an endpoint after this transaction opened.
 // In that case its dependent batch needs a shared start so a new vertex and
 // its required edges take effect together. Keep explicitly bounded intervals.
 await insertBatchAssertions(executor,prepared,plans,nodes,entities,binding,context,instant,accepted,lateEndpointAt,literal);
 for(const node of nodes.values()){
  const parents=keyRoles.filter(role=>role.kind===node.kind).flatMap(role=>edgeInputs.filter(edge=>edge.kind===role.edge&&(role.direction==='from'?edge.from:edge.to)===node.id).map(edge=>{
   const parent=[...nodes.values()].find(candidate=>candidate.id===(role.direction==='from'?edge.to:edge.from))!;
   return {kind:parent.kind,uid:parent.uid,edge:role.edge,direction:role.direction};
  }));
  cache.vertices.set(node.uid,{...node,parents:parents.length?parents:node.parents});
 }
 return written;
 });
}
async function checkBatchActivity(executor:SqlExecutor,needActive:Map<string,ActivityTarget>,context:number,nodes:Map<string,BatchNode>):Promise<number|undefined>{
 return await withSpan('graph.write.checkBatchActivity',{},async()=>{
 if(needActive.size===0)return;
 const targets=[...needActive.values()];
 const values:unknown[]=[JSON.stringify(targets.map(({uid,kind,currentFillState,validAt})=>({uid,kind,id:nodes.get(uid)!.id,current_fill:currentFillState===true,valid_at:validAt ?? null}))),context];
 const fillKinds=[...new Set(targets.filter(input=>input.currentFillState).map(input=>input.kind))].sort(byCodePoint);
 const currentChecks=fillKinds.map(kind=>{
  const kindParameter=`$${values.push(kind)}::text`;
  const selected=activeFillSubjectsSql('vertex',kind,`SELECT id FROM inputs WHERE current_fill AND kind=${kindParameter}`,context);
  return `UNION ALL SELECT ${kindParameter},visible.id,TRUE,NULL::timestamptz FROM (${selected}) visible`;
 }).join('\n ');
 const inactive=(await executor.query<{uid:string;current_fill:boolean;valid_at:string|null;checked_at:string}>(`WITH inputs AS MATERIALIZED (
 SELECT * FROM jsonb_to_recordset($1::jsonb) input(uid uuid,id bigint,kind text,current_fill boolean,valid_at text)
 ), kinds AS MATERIALIZED (
 SELECT kind,valid_at,array_agg(id) AS ids FROM inputs WHERE NOT current_fill GROUP BY kind,valid_at
 ), validation_time AS MATERIALIZED (
 SELECT ${ENDPOINT_VALIDATION_INSTANT} AS instant
 ), active AS MATERIALIZED (
 SELECT kinds.kind,selected.id,FALSE AS current_fill,kinds.valid_at::timestamptz AS valid_at FROM kinds CROSS JOIN validation_time
 CROSS JOIN LATERAL graph_vertex_active_ids_batch(kinds.kind,$2::bigint,kinds.ids,coalesce(kinds.valid_at::timestamptz,validation_time.instant),NULL::bigint) selected(id)
 ${currentChecks}
 ) SELECT input.uid::text,input.current_fill,input.valid_at,floor(extract(epoch FROM validation_time.instant)*1000)::bigint AS checked_at
 FROM inputs input CROSS JOIN validation_time WHERE NOT EXISTS(
 SELECT 1 FROM active WHERE active.kind=input.kind AND active.id=input.id AND active.current_fill=input.current_fill
   AND active.valid_at IS NOT DISTINCT FROM input.valid_at::timestamptz)`,values)).rows;
 if(inactive.length){
  const missing=new Set(inactive.map(node=>activityKey(node.uid,node.current_fill,node.valid_at ?? undefined)));
  const first=[...needActive].find(([key,target])=>target.error!==undefined&&missing.has(key))?.[1];
  if(first)throw Object.assign(new Error(`${WHERE}:599: ${first.error} ${first.kind} ${first.uid}`), { code: first.code });
  return Number(inactive[0]!.checked_at);
 }
 });
}
async function checkBatchScope(executor:SqlExecutor,contract:GraphContract,binding:WriteCapability,subjectNodes:string[],plannedEdges:string[],context:number):Promise<void>{
 return await withSpan('graph.write.checkBatchScope',{},async()=>{
 const outside = await graphVerticesOutsideScope(executor, contract, binding, subjectNodes, context, plannedEdges);
 if(outside.length)throw new Error(`${WHERE}:128: SOURCE_FORBIDDEN assertion outside authenticated scope`);
 });
}

export async function graphVerticesOutsideScope(
 executor: SqlExecutor, contract: GraphContract, binding: WriteCapability, subjectNodes: readonly string[],
 context: number, plannedEdges: readonly string[] = [],
): Promise<string[]> {
 return await withSpan('graph.write.verticesOutsideScope', {}, async () => {
 if (binding.scope === binding.productUid || subjectNodes.length === 0) return [];
 const outside=(await executor.query<{id:string}>(`WITH RECURSIVE members(subject,id) AS (
 SELECT id,id FROM unnest($4::bigint[]) x(id) WHERE $1::uuid<>$5::uuid AND $3::bigint>0 UNION
 SELECT m.subject,link.id FROM members m CROSS JOIN LATERAL (
 SELECT e.to_node AS id FROM edge e JOIN entity k ON k.id=e.entity_id
 JOIN jsonb_to_recordset($2::jsonb) role(edge text,direction text) ON role.edge=k.name AND role.direction='from'
 WHERE e.from_node=m.id AND (e.id=ANY($6::bigint[]) OR graph_edge_active(e.id,k.name,$3::bigint))
 UNION ALL
 SELECT e.from_node AS id FROM edge e JOIN entity k ON k.id=e.entity_id
 JOIN jsonb_to_recordset($2::jsonb) role(edge text,direction text) ON role.edge=k.name AND role.direction='to'
 WHERE e.to_node=m.id AND (e.id=ANY($6::bigint[]) OR graph_edge_active(e.id,k.name,$3::bigint))
 ) link
 ) SELECT id::text FROM unnest($4::bigint[]) subject(id) WHERE $1::uuid<>$5::uuid AND NOT EXISTS(SELECT 1 FROM members m JOIN node n ON n.id=m.id WHERE m.subject=subject.id AND n.uid=$1::uuid)`,[binding.scope,JSON.stringify(contract.vertex.flatMap(kind=>(kind.keyEdges??[]).map(role=>({edge:role.edge,direction:role.direction})))),context,[...new Set(subjectNodes)],binding.productUid,plannedEdges])).rows;
 return outside.map(row => row.id);
 });
}

async function insertBatchAssertions(executor:SqlExecutor,prepared:PreparedContract,plans:AssertionInput[],nodes:Map<string,BatchNode>,entities:Map<string,string>,binding:WriteCapability,context:number,instant:number,accepted:number,lateEndpointAt?:number,literalVertexField?:LiteralVertexField):Promise<BatchAssertion[]>{
 return await withSpan('graph.write.insertBatchAssertions',{},async()=>{
 const {contract}=prepared;
 const nodeIds=new Map([...nodes.values()].map(node=>[node.id,node]));
 const assertions:BatchAssertion[]=plans.map(input=>{
  permitted(binding,contract,input.kind,input.property,input.operation==='retract');
  const kind=contract[input.sort].find(kind=>kind.name===input.kind)!;
  const field=input.property==='$exists'?{name:'$exists',type:'boolean' as const}:kind.fields.find(field=>field.name===input.property);
  if(!field)throw new Error(`${WHERE}:116: UNKNOWN_PROPERTY ${input.kind}.${input.property}`);
  if(input.sort==='vertex'&&'key' in kind&&kind.key.includes(input.property)){
   if(input.operation!=='assert'||input.language!=null||!sameValue(nodeIds.get(input.subjectId)!.key[input.property],input.value))throw new Error(`${WHERE}:165: IMMUTABLE_KEY ${input.kind}.${input.property}: identity changes require a new UID`);
  }
  if(input.operation==='assert'){validate(field,input.value);validateFieldValue(contract,field,input.value);}else if(input.value!==undefined)throw new Error(`${WHERE}:117: RETRACTION_VALUE`);
  return {...input,uid:newUid(),field,mentions:scansPublishedMentions(kind,input.property,input.sort==='vertex'?literalVertexField:undefined)?scanMentions(input.value,`/values/${input.property.split('~').join('~0').split('/').join('~1')}`):[]};
 });
 await checkWorkRules(executor,contract,assertions,context);
 const tables=new Map<string,{kind:string;sort:'vertex'|'edge';property:string;inputs:BatchAssertion[]}>();
 const slots=new Map<string,string>();
 // Retractions are always appended. Only slots that can repeat an assertion need their prior stream.
 const assertedSlots=new Set(assertions.filter(input=>input.operation==='assert').map(input=>JSON.stringify([input.kind,input.sort,input.property])));
 for(const input of assertions){
  const slot=JSON.stringify([input.kind,input.sort,input.property]);
  if(!assertedSlots.has(slot))continue;
  let table=slots.get(slot);
  if(table===undefined){table=assertionValueTableName(input.kind,input.sort,input.property);slots.set(slot,table);tables.set(table,{kind:input.kind,sort:input.sort,property:input.property,inputs:[]});}
  tables.get(table)!.inputs.push(input);
 }
 const hasSourceEvidence=assertions.some(input=>input.evidence?.some(evidence=>evidence.source!==undefined));
 const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'";
 const streamParts=[...tables].map(([table,slot])=>`SELECT ${literal(slot.sort)}::text AS sort,wanted.subject::text AS subject,a.property,a.language,a.operation,a.valid_from::text,a.valid_to::text,a.recorded_sequence::text,n.uid::text,a.assertion_id::text AS id,CASE WHEN pg_typeof(v.value)::text='bigint' THEN to_jsonb(v.value::text) ELSE to_jsonb(v.value) END AS value${hasSourceEvidence?`,coalesce((SELECT jsonb_agg(jsonb_build_object('to',se.to_node::text,'disc',se.discriminator,'sup',se.support_edge_id::text)) FROM edge se JOIN entity sk ON sk.id=se.entity_id AND sk.name='system.assertion-evidence' WHERE se.from_node=a.assertion_id),'[]'::jsonb) AS evidence_links`:''}
 FROM (SELECT DISTINCT subject,language FROM jsonb_to_recordset($1::jsonb) x(sort text,kind text,subject bigint,property text,language text) WHERE sort=${literal(slot.sort)} AND kind=${literal(slot.kind)} AND property=${literal(slot.property)}) wanted
 CROSS JOIN LATERAL (
 ${slot.sort==='vertex'?`SELECT attachment.assertion_id FROM edge se CROSS JOIN LATERAL (SELECT s.assertion_id FROM assertion_vertex_subject s WHERE s.subject_edge_id=se.id OFFSET 0) attachment WHERE se.to_node=wanted.subject AND se.entity_id=${entities.get('edge:system.assertion-subject')}::bigint`:`SELECT s.assertion_id FROM assertion_edge_subject s WHERE s.edge_id=wanted.subject`}
 OFFSET 0
 ) subject
 CROSS JOIN LATERAL (SELECT header.* FROM assertion header WHERE header.assertion_id=subject.assertion_id OFFSET 0) a
 JOIN node n ON n.id=a.assertion_id
 LEFT JOIN "${table}" v ON v.assertion_id=a.assertion_id
 WHERE a.context_id=$2::bigint AND a.property=${literal(slot.property)} AND a.language IS NOT DISTINCT FROM wanted.language AND EXISTS(SELECT 1 FROM edge source WHERE source.from_node=a.assertion_id AND source.entity_id=${entities.get('edge:system.assertion-source')}::bigint AND source.to_node=${nodes.get(binding.sourceUid)!.id}::bigint)`);
 interface StreamRow extends Record<string,unknown> {sort:string;subject:string;property:string;language:string|null;operation:string;valid_from:string;valid_to:string|null;recorded_sequence:string;uid:string;id:string;value:unknown;evidence_links?:{to:string;disc:string;sup:string|null}[]}
 const streams=new Map<string,StreamRow[]>();
 const streamKey=(sort:string,subject:string,property:string,language:string|null)=>JSON.stringify([sort,subject,property,language]);
 const streamRows=streamParts.length?(await executor.query<StreamRow>(streamParts.join(' UNION ALL '),[JSON.stringify(assertions.map(input=>({sort:input.sort,kind:input.kind,subject:input.subjectId,property:input.property,language:input.language??null}))),context])).rows:[];
 for(const row of streamRows){const key=streamKey(row.sort,row.subject,row.property,row.language);const held=streams.get(key)??[];held.push(row);streams.set(key,held);}
 // Immutable support checks include all history, not just the current source stream.
 const immutableTables=new Map<string,{kind:string;property:string;ids:string[]}>();
 const words = assertions.filter(input => input.sort === 'vertex' && input.kind === 'system.operation' && input.property === 'words');
 if (words.length > 0) {
  const kind = 'system.operation';
  immutableTables.set(assertionValueTableName(kind, 'vertex', 'words'), { kind, property: 'words', ids: [...new Set(words.map(input => input.subjectId))] });
 }
 const supportIds=new Map<string,Set<string>>();
 for(const input of assertions)if(input.sort==='vertex'&&contract.vertex.find(kind=>kind.name===input.kind)?.evidence?.immutable){const ids=supportIds.get(input.kind)??new Set<string>();ids.add(input.subjectId);supportIds.set(input.kind,ids);}
 for(const input of assertions)for(const evidence of input.evidence??[]){const uid=evidence.target.uid??await refUid(executor,contract,evidence.target,context);const target=nodes.get(uid)!;const ids=supportIds.get(target.kind)??new Set<string>();ids.add(target.id);supportIds.set(target.kind,ids);}
 for(const [name,ids] of supportIds){const kind=contract.vertex.find(kind=>kind.name===name)!;for(const field of [{name:'$exists'},...kind.fields])immutableTables.set(assertionValueTableName(kind.name,'vertex',field.name),{kind:kind.name,property:field.name,ids:[...ids]});}
 const cache=await immutableLookups(executor);
 const immutableParts=[...immutableTables].map(([table,slot])=>[table,{...slot,ids:slot.ids.filter(id=>!cache.values.has(JSON.stringify([id,slot.property])))}] as const).filter(([,slot])=>slot.ids.length>0).map(([table,slot])=>`SELECT wanted.id::text AS subject,${literal(slot.property)}::text AS property,CASE WHEN pg_typeof(v.value)::text='bigint' THEN to_jsonb(v.value::text) ELSE to_jsonb(v.value) END AS value,a.recorded_sequence::text AS sequence FROM unnest(ARRAY[${slot.ids.join(',')}]::bigint[]) wanted(id)
 CROSS JOIN LATERAL (SELECT se.id FROM edge se WHERE se.to_node=wanted.id AND se.entity_id=${entities.get('edge:system.assertion-subject')}::bigint OFFSET 0) se
 CROSS JOIN LATERAL (SELECT s.assertion_id FROM assertion_vertex_subject s WHERE s.subject_edge_id=se.id OFFSET 0) s
 CROSS JOIN LATERAL (SELECT v.value FROM "${table}" v WHERE v.assertion_id=s.assertion_id OFFSET 0) v JOIN assertion a ON a.assertion_id=s.assertion_id`);
 const immutable=immutableParts.length?(await executor.query<{subject:string;property:string;value:unknown;sequence:string}>(immutableParts.join(' UNION ALL '))).rows:[];
 const immutableValues=new Map<string,unknown[]>();const content=new Map<string,{value:unknown;sequence:bigint}>();
 for(const row of immutable){const key=JSON.stringify([row.subject,row.property]);const values=immutableValues.get(key)??[];values.push(row.value);immutableValues.set(key,values);const prior=content.get(key);if(!prior||BigInt(row.sequence)>prior.sequence)content.set(key,{value:row.value,sequence:BigInt(row.sequence)});}
 for(const slot of immutableTables.values())for(const id of slot.ids){
  const key=JSON.stringify([id,slot.property]),value=cache.values.get(key);
  if(value!==undefined&&!immutableValues.has(key)){immutableValues.set(key,[value]);content.set(key,{value,sequence:0n});}
 }
 const resolveRefNode=async(ref:EntityRefDraft):Promise<BatchNode|undefined>=>{
  if(ref.uid)return nodes.get(ref.uid);
  const resolved=resolveStoredReference(contract,nodes,ref);
  const uid=await refUid(executor,contract,resolved,context);
  return nodes.get(uid);
 };
 const evidenceTargets=new Map<EvidenceDraft,BatchNode>();
 const evidenceSupportEdges=new Map<EvidenceDraft,string>();
 if(assertions.some(input=>(input.evidence?.length??0)>0)){
  const supportLookupEntries:{ord:number;evidence:EvidenceDraft;fromId:string;toId:string;operation:AssertionInput['operation']}[]=[];
  let supportRole:EvidenceSupportContract|undefined=contract.evidenceSupport;
  let supportEdgeKindId:string|undefined;
  let supportFromKinds:readonly string[]=[];
  let supportToKinds:readonly string[]=[];
  const batchAssertedActiveEdges=new Set<string>();
  const batchRetractedEdges=new Set<string>();
  if(hasSourceEvidence){
   if(supportRole===undefined&&entities.has('node:manifest.catalogue')){
    supportRole=await readPublishedEvidenceSupport(executor,context);
   }
   if(supportRole===undefined)throw new Error(`${WHERE}:151: EVIDENCE_INVALID source requires a declared evidence-support binding`);
   const supportEdgeDecl=contract.edge.find(kind=>kind.name===supportRole!.edgeKind);
   supportEdgeKindId=entities.get('edge:'+supportRole.edgeKind);
   if(supportEdgeDecl===undefined||supportEdgeKindId===undefined)throw new Error(`${WHERE}:151: EVIDENCE_INVALID evidence support relation ${supportRole.edgeKind} is not declared`);
   supportFromKinds=endpointKindNames(supportEdgeDecl.from,contract.vertex);
   supportToKinds=endpointKindNames(supportEdgeDecl.to,contract.vertex);
   for(const input of assertions){
    if(input.sort!=='edge'||input.kind!==supportRole.edgeKind||input.property!=='$exists')continue;
    const endMs=input.validTo==null?null:Date.parse(input.validTo);
    const startMs=input.validFrom===undefined?(endMs===null?lateEndpointAt??instant:instant):Date.parse(input.validFrom);
    if(input.operation==='assert'&&input.value===true&&startMs<=accepted&&(endMs===null||endMs>instant))batchAssertedActiveEdges.add(input.subjectId);
    else if(input.operation==='retract')batchRetractedEdges.add(input.subjectId);
   }
  }
  for(const input of assertions)for(const evidence of input.evidence??[]){
   const target=await resolveRefNode(evidence.target);
   if(!target)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${evidence.target.kind}`);
   evidenceTargets.set(evidence,target);
   if(evidence.source!==undefined){
    const role=supportRole!;
    if(evidence.target.kind!==role.kind)throw new Error(`${WHERE}:151: EVIDENCE_INVALID evidence.source requires target kind ${role.kind}`);
    const sourceNode=await resolveRefNode(evidence.source);
    if(!sourceNode||sourceNode.kind!==evidence.source.kind)throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${evidence.source.kind}`);
    const fromKindOk=role.direction==='from'?supportFromKinds.includes(target.kind)&&supportToKinds.includes(sourceNode.kind):supportFromKinds.includes(sourceNode.kind)&&supportToKinds.includes(target.kind);
    if(!fromKindOk)throw new Error(`${WHERE}:151: EVIDENCE_INVALID ${role.edgeKind} cannot link ${target.kind} and ${sourceNode.kind}`);
    const fromId=role.direction==='from'?target.id:sourceNode.id;
    const toId=role.direction==='from'?sourceNode.id:target.id;
    supportLookupEntries.push({ord:supportLookupEntries.length,evidence,fromId,toId,operation:input.operation});
   }
  }
  if(supportLookupEntries.length>0){
   const supportRows=(await executor.query<{ord:number;id:string;active:boolean}>(`WITH wanted AS (
    SELECT DISTINCT x.ord,x.from_node,x.to_node FROM jsonb_to_recordset($1::jsonb) x(ord int,from_node bigint,to_node bigint)
   ) SELECT w.ord,e.id::text AS id,graph_edge_active(e.id,$3::text,$4::bigint) AS active
   FROM wanted w JOIN edge e ON e.entity_id=$2::bigint AND e.from_node=w.from_node AND e.to_node=w.to_node ORDER BY w.ord,e.id`,[
    JSON.stringify(supportLookupEntries.map(({ord,fromId,toId})=>({ord,from_node:fromId,to_node:toId}))),
    supportEdgeKindId!,
    supportRole!.edgeKind,
    context,
   ])).rows;
   const byOrd=new Map<number,{id:string;active:boolean}[]>();
   for(const row of supportRows){const list=byOrd.get(row.ord)??[];list.push(row);byOrd.set(row.ord,list);}
   for(const entry of supportLookupEntries){
    const rowList=byOrd.get(entry.ord)??[];
    const match=rowList.find(row=>(row.active&&!batchRetractedEdges.has(row.id))||batchAssertedActiveEdges.has(row.id))??(entry.operation==='retract'?rowList[0]:undefined);
    if(match===undefined)throw new Error(`${WHERE}:154: EVIDENCE_INVALID active support edge ${supportRole!.edgeKind} is missing between ${entry.evidence.target.kind} and ${entry.evidence.source!.kind}`);
    evidenceSupportEdges.set(entry.evidence,match.id);
   }
  }
 }
 const sameEvidence=(currentRow:StreamRow,draft:BatchAssertion):boolean=>{
  const withSource=(draft.evidence??[]).map((entry,index)=>({
   to:evidenceTargets.get(entry)!.id,
   disc:canonicalJson({index,relation:entry.relation??'supports',locator:entry.locator??{}}),
   sup:evidenceSupportEdges.get(entry)??null,
  })).filter(link=>link.sup!==null);
  if(withSource.length===0)return true;
  const heldLinks=currentRow.evidence_links??[];
  return withSource.every(link=>
   heldLinks.some(existing=>existing.to===link.to&&existing.disc===link.disc&&existing.sup===link.sup)
   &&!heldLinks.some(existing=>existing.to===link.to&&existing.disc===link.disc&&existing.sup!==link.sup)
  );
 };
 let sequence=streamRows.reduce((max,row)=>BigInt(row.recorded_sequence)>max?BigInt(row.recorded_sequence):max,0n);
 for(const input of assertions){
  const kind=input.sort==='vertex'?contract.vertex.find(kind=>kind.name===input.kind):undefined;
  if(kind?.name==='system.operation'&&input.property==='words'){
   const key=JSON.stringify([input.subjectId,input.property]);
   if(input.operation==='retract'||immutableValues.has(key))throw new Error(`${WHERE}:804: IMMUTABLE_OPERATION_WORDS ${nodeIds.get(input.subjectId)!.uid}: operation words can only be stated once`);
   immutableValues.set(key,[input.value]);
  }
  if(kind?.evidence?.immutable){
   if(input.operation==='retract'||(input.property==='$exists'&&input.value!==true))throw new Error(`${WHERE}:128: IMMUTABLE_EVIDENCE immutable support cannot be retired`);
   const key=JSON.stringify([input.subjectId,input.property]);const values=immutableValues.get(key)??[];
   if(values.some(value=>!sameValue(comparable(input.field,value),comparable(input.field,input.value))))throw new Error(`${WHERE}:130: IMMUTABLE_EVIDENCE support values cannot change`);
   values.push(input.value);immutableValues.set(key,values);content.set(key,{value:input.value,sequence:++sequence});
   if(input.property===kind.evidence.contentField&&input.value!==null&&kind.evidence.digestField){const node=nodeIds.get(input.subjectId)!;if(createHash('sha256').update(String(input.value),'utf8').digest('hex')!==node.key[kind.evidence.digestField])throw new Error(`${WHERE}:131: EVIDENCE_INVALID snapshot content contradicts digest`);}
  }
  const key=streamKey(input.sort,input.subjectId,input.property,input.language??null);const stream=streams.get(key)??[];
  const end=input.validTo==null?null:Date.parse(input.validTo);
  const at=input.validFrom===undefined?(end===null?lateEndpointAt??instant:instant):Date.parse(input.validFrom);
  // A transaction that opened first can reach the graph write lock last, so the slot's standing statement may be dated
  // after this transaction's start. A write states its facts at that standing statement, never before it: otherwise the
  // stream read at its own instant meets no current assertion and publishes a second open one beside the row it follows.
  // Only a statement already acting at acceptance is standing here: a fact dated in the future is not in today's view
  // (0039 §25), and moving the write to its start would hide the write until then. A named end bounds the adopted start,
  // or the interval would end before it begins and the assertion CHECK would refuse the whole batch.
  const standing=input.validFrom===undefined?stream.reduce((latest,row)=>{
   const from=row.valid_to===null?Date.parse(row.valid_from):0;
   return from>latest&&from<=accepted&&(end===null||from<end)?from:latest;
  },at):at;
  if(input.validFrom===undefined)input.at=standing;
  const current=stream.filter(row=>Date.parse(row.valid_from)<=standing&&(row.valid_to===null||Date.parse(row.valid_to)>standing)).sort((a,b)=>BigInt(a.recorded_sequence)>BigInt(b.recorded_sequence)?-1:1)[0];
  const unchanged=current!==undefined&&(current.valid_to===null?end===null:Date.parse(current.valid_to)===end)&&!stream.some(row=>BigInt(row.recorded_sequence)>BigInt(current.recorded_sequence)&&(end===null||Date.parse(row.valid_from)<end)&&(row.valid_to===null||Date.parse(row.valid_to)>standing));
  if(input.operation==='assert'&&input.append!==true&&current?.operation==='assert'&&unchanged&&sameValue(comparable(input.field,current.value),comparable(input.field,input.value))&&sameEvidence(current,input)){input.uid=current.uid;input.id=current.id;input.repeat=true;}
  else {input.id=input.uid;stream.push({sort:input.sort,subject:input.subjectId,property:input.property,language:input.language??null,operation:input.operation,value:input.value,valid_from:new Date(standing).toISOString(),valid_to:end===null?null:new Date(end).toISOString(),recorded_sequence:String(++sequence),uid:input.uid,id:input.uid});streams.set(key,stream);}
 }
 // Validate evidence only after all immutable support values in this batch are known.
 const contentMeasures=new Map<string,{points?:number;lines?:number;digest?:string}>();
 for(const input of assertions)for(const evidence of input.evidence??[]){
  const target=evidenceTargets.get(evidence)!;const field=contract.vertex.find(kind=>kind.name===evidence.target.kind)!.evidence!.contentField;
  const contentKey=JSON.stringify([target.id,field]);
  const text=field?content.get(contentKey)?.value:undefined;
  const locator=evidence.locator??{};
  if(typeof text==='string'){
   const measures=contentMeasures.get(contentKey)??{};contentMeasures.set(contentKey,measures);
   if((typeof locator.end==='number'&&locator.end>(measures.points??=Array.from(text).length))||(typeof locator.lineEnd==='number'&&locator.lineEnd>(measures.lines??=text.split('\n').length)))throw new Error(`${WHERE}:154: EVIDENCE_INVALID locator outside immutable content; subject ${input.kind} ${nodeIds.get(input.subjectId)?.uid??input.subjectId}`);
   if(typeof locator.digest==='string'&&(measures.digest??=createHash('sha256').update(text,'utf8').digest('hex'))!==locator.digest)throw new Error(`${WHERE}:154: EVIDENCE_INVALID locator digest contradicts immutable content`);
  }
 }
 const fresh=assertions.filter(input=>!input.repeat);
 const lineageNode=(uid:string)=>{const node=nodes.get(uid);if(!node)throw new Error(`${WHERE}:102: MISSING_LINEAGE_TARGET ${uid}`);return node;};
 const structural:{uid:string;kind:string;assertion:string;target:string}[]=[];
 const subjectUids=new Map<string,string>();
 for(const input of fresh){
  const add=(kind:string,target:BatchNode)=>{const uid=edgeUid(kind,input.uid,target.uid,'');structural.push({uid,kind:entities.get('edge:'+kind)!,assertion:input.uid,target:target.id});return uid;};
  if(input.sort==='vertex')subjectUids.set(input.uid,add('system.assertion-subject',nodeIds.get(input.subjectId)!));
  for(const [relation,uid] of [['source',binding.sourceUid],['author',binding.principalUid],['operation',binding.operationUid],...(binding.unitUid?[['unit',binding.unitUid]]:[])])add('system.assertion-'+relation,lineageNode(uid!));
 }
 const data=fresh.map((input,ord)=>({uid:input.uid,property:input.property,language:input.language??null,valid_from:input.validFrom??new Date(input.at??instant).toISOString(),valid_to:input.validTo??null,operation:input.operation,subject:input.subjectId,sort:input.sort,subject_edge:subjectUids.get(input.uid)??null,ord}));
 const made=fresh.length?(await executor.query<{id:string;uid:string}>(`WITH input AS MATERIALIZED (SELECT * FROM jsonb_to_recordset($1::jsonb) x(uid uuid,property text,language text,valid_from timestamptz,valid_to timestamptz,operation text,subject bigint,sort text,subject_edge uuid,ord int)), identities AS (
 INSERT INTO node(entity_id,uid,key,identity_scope,context_id) SELECT $3::bigint,uid,'{}'::jsonb,$4::uuid,$5::bigint FROM input ORDER BY ord RETURNING id,uid
 ), headers AS (
 INSERT INTO assertion(assertion_id,property,language,context_id,valid_from,valid_to,operation)
 SELECT n.id,i.property,i.language,$5::bigint,i.valid_from,i.valid_to,i.operation FROM input i JOIN identities n USING(uid) ORDER BY i.ord RETURNING assertion_id
 ), structural AS (
 INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator,context_id)
 SELECT s.uid,s.kind,n.id,s.target,'',$5::bigint FROM jsonb_to_recordset($2::jsonb) s(uid uuid,kind bigint,assertion uuid,target bigint) JOIN identities n ON n.uid=s.assertion JOIN headers h ON h.assertion_id=n.id RETURNING id,uid
 ), vertex_subjects AS (
 INSERT INTO assertion_vertex_subject(assertion_id,subject_edge_id) SELECT n.id,s.id FROM input i JOIN identities n USING(uid) JOIN structural s ON s.uid=i.subject_edge WHERE i.sort='vertex' RETURNING assertion_id
 ), edge_subjects AS (
 INSERT INTO assertion_edge_subject(assertion_id,edge_id) SELECT n.id,i.subject FROM input i JOIN identities n USING(uid) JOIN headers h ON h.assertion_id=n.id WHERE i.sort='edge' RETURNING assertion_id
 ) SELECT id::text,uid::text FROM identities`,[JSON.stringify(data),JSON.stringify(structural),entities.get('node:system.assertion'),binding.productUid,context])).rows:[];
 const ids=new Map(made.map(row=>[row.uid,row.id]));
 for(const input of assertions)input.id=ids.get(input.uid)??input.id;
 const valueStatements:string[]=[],valueParameters:unknown[]=[];
 for(const [table,slot] of tables){const values=slot.inputs.filter(input=>!input.repeat&&input.operation==='assert');if(values.length===0)continue;const field=slot.inputs[0]!.field;
  const type=field.type==='timestamp'?'timestamptz':field.type==='json'?'jsonb':field.type==='integer'?'integer':field.type==='bigint'?'bigint':field.type==='boolean'?'boolean':'text';
  valueParameters.push(JSON.stringify(values.map(input=>({id:input.id,value:input.value}))));
  valueStatements.push(`v${valueStatements.length} AS (INSERT INTO "${table}"(assertion_id,value) SELECT input.id,${field.type==='json'?"coalesce(input.value,'null'::jsonb)":'input.value'} FROM jsonb_to_recordset($${valueParameters.length}::jsonb) input(id bigint,value ${type}))`);
 }
 if(valueStatements.length)await executor.query(`WITH ${valueStatements.join(',')} SELECT 1`,valueParameters);
 const repeatEdges:{uid:string;kind:string;from:string;to:string}[]=[];
 for(const input of assertions.filter(input=>input.repeat))for(const [relation,uid] of [['operation',binding.operationUid],...(binding.unitUid?[['unit',binding.unitUid]]:[])]){const kind='system.assertion-'+relation;repeatEdges.push({uid:edgeUid(kind,input.uid,uid!,''),kind:entities.get('edge:'+kind)!,from:input.id!,to:lineageNode(uid!).id});}
 if(repeatEdges.length)await executor.query(`INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator,context_id) SELECT DISTINCT x.uid,x.kind,x.f,x.t,'',$2::bigint FROM jsonb_to_recordset($1::jsonb) x(uid uuid,kind bigint,f bigint,t bigint) ON CONFLICT DO NOTHING`,[JSON.stringify(repeatEdges.map(edge=>({...edge,f:edge.from,t:edge.to}))),context]);
 const extraEdges:{uid:string;kind:string;from:string;to:string;discriminator:string;supportEdgeId:string|null}[]=[];
 for(const input of assertions){
  for(const [index,evidence] of (input.evidence??[]).entries()){const target=evidenceTargets.get(evidence)!;const discriminator=canonicalJson({index,relation:evidence.relation??'supports',locator:evidence.locator??{}});const kind='system.assertion-evidence';extraEdges.push({uid:edgeUid(kind,input.uid,target.uid,discriminator),kind:entities.get('edge:'+kind)!,from:input.id!,to:target.id,discriminator,supportEdgeId:evidenceSupportEdges.get(evidence)??null});}
  for(const mention of input.mentions){const target=lineageNode(mention.uid);const discriminator=JSON.stringify({path:mention.path,start:mention.start,end:mention.end});const kind='system.assertion-mentions';extraEdges.push({uid:edgeUid(kind,input.uid,target.uid,discriminator),kind:entities.get('edge:'+kind)!,from:input.id!,to:target.id,discriminator,supportEdgeId:null});}
 }
 if(extraEdges.length)await executor.query(`INSERT INTO edge(uid,entity_id,from_node,to_node,discriminator,context_id,support_edge_id) SELECT DISTINCT x.uid,x.kind,x.f,x.t,x.discriminator,$2::bigint,x.support_edge_id FROM jsonb_to_recordset($1::jsonb) x(uid uuid,kind bigint,f bigint,t bigint,discriminator text,support_edge_id bigint) ON CONFLICT DO NOTHING`,[JSON.stringify(extraEdges.map(edge=>({...edge,f:edge.from,t:edge.to,support_edge_id:edge.supportEdgeId}))),context]);
 for(const [key,values] of immutableValues){
  const [subject,property]=JSON.parse(key) as [string,string];
  const field=property==='$exists'?{name:property,type:'boolean' as const}:contract.vertex.find(kind=>kind.name===nodeIds.get(subject)!.kind)!.fields.find(field=>field.name===property)!;
  if(!cache.values.has(key)&&values.length&&values.every(value=>sameValue(comparable(field,value),comparable(field,values[0]))))cache.values.set(key,comparable(field,values[0]));
 }
 return assertions;
 });
}

/** Publish newly generated startup lineage at a time when the engine installation stands. */
export async function publishStartupOperation(executor: SqlExecutor, declared: GraphContract, authorExistence: Pick<AssertionInput, 'validFrom' | 'validTo'> | undefined, firstAdmission?: GraphDrafts): Promise<void> {
 const binding = requireWriteCapability(executor);
 const contract = preparePublicationContract(declared).contract;
 await acquireGraphWriteLock(executor);
 const { instant } = await immutableCatalogue(executor, contract);
 const authorStart = authorExistence?.validFrom;
 // The normal write instant has millisecond precision. An author start in the same millisecond may be later.
 const validFrom = authorStart !== undefined && Date.parse(authorStart) >= instant ? authorStart : new Date(instant).toISOString();
 const validTo = authorExistence?.validTo;
 const producer = { producer: binding.sourceUid, producerVersion: binding.contractVersion };
 const vertex: VertexDraft = { kind: 'system.operation', uid: binding.operationUid, key: {}, values: {}, validFrom, validTo, ...producer };
 const author: EdgeDraft = {
  kind: 'system.operation-author', from: vertex, to: { kind: 'plugin', uid: binding.sourceUid, key: {} }, validFrom, validTo, ...producer,
 };
 await publishDrafts(executor, contract, {
  ...firstAdmission,
  vertices: [vertex, ...(firstAdmission?.vertices ?? [])],
  edges: [author, ...(firstAdmission?.edges ?? [])],
  removals: firstAdmission?.removals ?? [],
 }, binding.context, { vertex, author, validFrom });
}

export async function publishGraphDrafts(executor:SqlExecutor,declared:GraphContract,drafts:GraphDrafts,context=1,options:Record<string,unknown>&{literalVertexField?:LiteralVertexField}={}):Promise<number>{
 return await publishDrafts(executor,declared,drafts,context,undefined,options.literalVertexField);
}
async function publishDrafts(executor:SqlExecutor,declared:GraphContract,drafts:GraphDrafts,context:number,startup?:StartupOperation,literal?:LiteralVertexField):Promise<number>{
 return await withSpan('graph.publish',{},async()=>{
 const prepared=preparePublicationContract(declared);const {contract}=prepared;checkBindingRevision(requireWriteCapability(executor),prepared.version,context);
 const checkFields=(kind:{readonly name:string;readonly fields:readonly FieldContract[]},values:Readonly<Record<string,unknown>>):void=>{
  try{validateFields(kind.fields,values,'/values');}catch(error){
   if(error instanceof GraphRefusal&&kind.fields.some(field=>fieldPath('/values',field.name)===error.path))error.message+='; TYPE_MISMATCH';
   throw error;
  }
  for(const [name,value] of Object.entries(values)){const field=kind.fields.find(field=>field.name===name)!;validate(field,value);validateFieldValue(contract,field,value);}
 };
 const checkRef=(ref:EntityRefDraft):void=>{const kind=contract.vertex.find(kind=>kind.name===ref.kind);if(!kind)throw new Error(`${WHERE}:196: UNKNOWN_KIND ${ref.kind}`);checkFields(kind,ref.key);for(const parent of Object.values(ref.keyEdges??{}))checkRef(parent);};
 for(const draft of drafts.vertices){try{checkRef(draft);const kind=contract.vertex.find(kind=>kind.name===draft.kind)!;checkFields(kind,draft.values??{});
  const binding=requireWriteCapability(executor);permitted(binding,contract,draft.kind,'$exists');
  for(const name of kind.key)permitted(binding,contract,draft.kind,name);
  for(const name of Object.keys(draft.values??{}))permitted(binding,contract,draft.kind,name);
  for(const evidence of draft.evidence??[]){validateEvidenceLocator(evidence.locator??{});if(evidence.source!==undefined)checkRef(evidence.source);}
  for(const [property,value] of Object.entries(draft.values??{}))if(scansPublishedMentions(kind,property,literal))scanMentions(value,'/values');
 }catch(error){if(error instanceof Error){error.message+=`; subject ${draft.kind} ${draft.uid??canonicalJson(draft.key)}`;throw error;}throw error;}}
 for(const draft of drafts.edges??[]){const kind=contract.edge.find(kind=>kind.name===draft.kind);if(!kind)throw new Error(`${WHERE}:198: UNKNOWN_EDGE ${draft.kind}`);checkRef(draft.from);checkRef(draft.to);checkFields(kind,draft.values??{});for(const evidence of draft.evidence??[]){validateEvidenceLocator(evidence.locator??{});if(evidence.source!==undefined)checkRef(evidence.source);}}
 let written=await publishBatch(executor,prepared,drafts,context,startup,literal);
 if(drafts.removals.length)written+=await removeEntities(executor,contract,drafts.removals,context);
 if(drafts.edgeRemovals?.length){const named=await resolveEdgeRemovals(executor,contract,drafts.edgeRemovals,context);for(const [index,draft] of drafts.edgeRemovals.entries()){const edge=named[index];if(edge?.id!==undefined&&await withdrawEdge(executor,contract,draft.kind,edge.id,context,draft.evidence))written++;}}
 // The one writer raises the wake for the publication it keeps (ALX-2181): inside this transaction, so PostgreSQL
 // delivers it on commit and discards it on rollback, and a page that hears it reads what actually landed.
 if(written>0)await announceGraphChange(executor,[...drafts.vertices.map(draft=>draft.kind),...(drafts.removals.map(draft=>draft.kind)),...(drafts.edges??[]).map(draft=>draft.kind),...(drafts.edgeRemovals??[]).map(draft=>draft.kind)]);
 return written;
 });
}
interface IncidentEdge extends Record<string, unknown> {
 id:string;
 kind:string;
 fromId:string;
 toId:string;
}

async function readIncidentEdges(executor:SqlExecutor,subjects:readonly string[],context:number):Promise<IncidentEdge[]>{
 return (await withSpan('graph.write.incidentEdges',{'db.system':'postgres'},()=>executor.query<IncidentEdge>(`WITH incident AS MATERIALIZED (
   SELECT DISTINCT e.id,e.entity_id,e.from_node,e.to_node
   FROM unnest($1::bigint[]) targets(id)
   CROSS JOIN LATERAL (
    SELECT id,entity_id,from_node,to_node FROM edge WHERE from_node=targets.id
    UNION ALL
    SELECT id,entity_id,from_node,to_node FROM edge WHERE to_node=targets.id
   ) e
   WHERE EXISTS(SELECT 1 FROM assertion_edge_subject s WHERE s.edge_id=e.id OFFSET 0)
  ), kinds AS MATERIALIZED (
   SELECT entity.name,array_agg(incident.id) AS ids FROM incident JOIN entity ON entity.id=incident.entity_id GROUP BY entity.name
  ), active AS MATERIALIZED (
   SELECT kinds.name,selected.id FROM kinds
   CROSS JOIN LATERAL graph_edge_active_ids_batch(kinds.name,$2::bigint,kinds.ids,NULL::timestamptz,NULL::bigint) selected(id)
  )
  SELECT incident.id::text,active.name AS kind,from_node::text AS "fromId",to_node::text AS "toId"
  FROM active JOIN incident USING(id) ORDER BY incident.id`,[subjects,context]))).rows;
}

/**
 * Enumerate the bound source's streams before the common assertion admission. The write context is a layer of the pin
 * chain, so a stream the source stated in a base layer is visible here, and the retraction that masks it is written in
 * this layer (0039 item 25: the nearest layer masks the inherited stream). Each pin's recorded cutoff fences what the
 * layer may see, exactly as `contextLayers` and `assertionSelectionSql` read it.
 */
async function retractStreams(executor:SqlExecutor,contract:GraphContract,inputs:AssertionInput[],context:number):Promise<number>{
 if(inputs.length===0)return 0;
 const {sourceUid}=requireWriteCapability(executor);
 const result=await withSpan('graph.write.retractionLanguages',{'db.system':'postgres'},()=>executor.query<{ord:number;language:string|null}>(`WITH RECURSIVE layers AS (
   SELECT id,parent,parent_recorded_seq,0 AS layer,NULL::bigint AS cutoff FROM context WHERE id=$3::bigint
   UNION ALL SELECT c.id,c.parent,c.parent_recorded_seq,layers.layer+1,least(layers.cutoff,layers.parent_recorded_seq) FROM layers JOIN context c ON c.id=layers.parent
  ), wanted AS MATERIALIZED (
   SELECT (ord-1)::int AS ord,(draft->>'subjectId')::bigint AS subject,draft->>'sort' AS sort,draft->>'property' AS property
   FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY r(draft,ord)
  ), subjects AS MATERIALIZED (
   SELECT DISTINCT sort,subject FROM wanted
  ), attached AS MATERIALIZED (
   SELECT w.sort,w.subject,s.assertion_id FROM subjects w
   CROSS JOIN LATERAL (SELECT id FROM edge WHERE to_node=w.subject AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') OFFSET 0) e
   CROSS JOIN LATERAL (SELECT assertion_id FROM assertion_vertex_subject WHERE subject_edge_id=e.id OFFSET 0) s
   WHERE w.sort='vertex'
   UNION ALL
   SELECT w.sort,w.subject,s.assertion_id FROM subjects w
   CROSS JOIN LATERAL (SELECT assertion_id FROM assertion_edge_subject WHERE edge_id=w.subject OFFSET 0) s
   WHERE w.sort='edge'
  ), streams AS MATERIALIZED (
   SELECT x.sort,x.subject,a.property,a.language,a.operation,a.recorded_sequence,layers.layer FROM attached x
   CROSS JOIN LATERAL (SELECT language,property,operation,recorded_sequence,context_id FROM assertion WHERE assertion_id=x.assertion_id OFFSET 0) a
   CROSS JOIN LATERAL (SELECT entity_id,to_node FROM edge WHERE from_node=x.assertion_id OFFSET 0) source
   JOIN layers ON layers.id=a.context_id
   WHERE source.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
     AND source.to_node=(SELECT id FROM node WHERE uid=$2::uuid)
     AND (layers.cutoff IS NULL OR a.recorded_sequence<=layers.cutoff)
  ), nearest AS MATERIALIZED (
   SELECT streams.*,min(layer) OVER (PARTITION BY sort,subject,property,language) AS nearest_layer FROM streams
  ), standing AS MATERIALIZED (
   SELECT DISTINCT ON (sort,subject,property,language) sort,subject,property,language,operation FROM nearest
   WHERE layer=nearest_layer ORDER BY sort,subject,property,language,recorded_sequence DESC
  )
  SELECT DISTINCT w.ord,s.language COLLATE "C" AS language FROM wanted w JOIN standing s USING(sort,subject,property)
  WHERE s.operation='assert' ORDER BY w.ord,language NULLS FIRST`,
    [JSON.stringify(inputs.map(({sort,subjectId,property})=>({sort,subjectId,property}))),sourceUid,context]));
 const languages=new Map<number,(string|null)[]>();
 for(const {ord,language} of result.rows){
  const stream=languages.get(ord)??[];
  stream.push(language);
  languages.set(ord,stream);
 }
 // A subject this source holds no stream on is no retraction of this source's (ALX-2101, decision 0039 item 26): an
 // incident edge another source owns stands as it does, and the input writes nothing — no phantom retraction stream
 // and no refusal of a field this source never stated. What does stand is still admitted under the same capability:
 // the filter decides which streams are this source's, never whether this source may retract them.
 const owned:AssertionInput[]=[];
 for(const [index,input] of inputs.entries()){
  const stream=languages.get(index);
  if(stream===undefined||stream.length===0)continue;
  for(const language of stream)owned.push({...input,language});
 }
 if(owned.length>0)await admitAssertionInputs(executor,contract,owned,context);
 return owned.length;
}

function vertexRetractions(contract:GraphContract,kindName:string,id:string,evidence:readonly EvidenceDraft[]|undefined):AssertionInput[]{
 const kind=contract.vertex.find(vertex=>vertex.name===kindName)!;
 const properties=kind.fields.filter(field=>!kind.key.includes(field.name)).map(field=>field.name);
 return [...properties,'$exists'].map(property=>({sort:'vertex',kind:kindName,subjectId:id,property,operation:'retract',evidence}));
}

function edgeRetractions(contract:GraphContract,kind:string,id:string,evidence:readonly EvidenceDraft[]|undefined):AssertionInput[]{
 const properties=contract.edge.find(edge=>edge.name===kind)?.fields.map(field=>field.name)??[];
 return [...properties,'$exists'].map(property=>({sort:'edge',kind,subjectId:id,property,operation:'retract',evidence}));
}

function childRoles(contract:GraphContract){
 return contract.vertex.flatMap(kind=>(kind.keyEdges??[]).map(role=>({kind:kind.name,role})));
}
function hasChildEdge(incident:readonly IncidentEdge[],id:string,role:NonNullable<VertexContract['keyEdges']>[number]):boolean{
 return incident.some(edge=>edge.kind===role.edge&&(role.direction==='from'?edge.toId:edge.fromId)===id);
}

interface RetirementEffects {
 vertices:Set<string>;
 edges:Set<string>;
}

async function retireVertex(executor:SqlExecutor,contract:GraphContract,binding:WriteCapability,kind:string,id:string,context:number,
 evidence:readonly EvidenceDraft[]|undefined,visited:Set<string>,effects:RetirementEffects,knownIncident?:readonly IncidentEdge[]):Promise<void>{
 if(visited.has(id))return;
 visited.add(id);
 const roles=childRoles(contract);
 // A role can only select children through an active incident edge. Recheck its children
 // in declaration order because an earlier cascade can retire a later role's children.
 const before=knownIncident??(roles.length?await readIncidentEdges(executor,[id],context):[]);
 let cascaded=false;
 for(const {kind:childKind,role} of roles){
  if(!hasChildEdge(before,id,role))continue;
  const childEnd=role.direction==='from'?'from_node':'to_node';
  const parentEnd=role.direction==='from'?'to_node':'from_node';
  const children=(await withSpan('graph.write.retirementChildren',{'db.system':'postgres'},()=>executor.query<{id:string}>(`SELECT child.id::text AS id
    FROM edge e JOIN entity ek ON ek.id=e.entity_id JOIN node child ON child.id=e.${childEnd} JOIN entity ck ON ck.id=child.entity_id
    WHERE ek.name=$1 AND e.${parentEnd}=$2::bigint AND ck.name=$3
      AND graph_edge_active(e.id,ek.name,$4::bigint) AND graph_vertex_active(child.id,ck.name,$4::bigint)
    ORDER BY e.id`,[role.edge,id,childKind,context]))).rows;
  if(children.length&&role.onDelete==='restrict')throw Object.assign(new Error(`${WHERE}:199: PARENT_DELETE_RESTRICTED ${childKind}.${role.role}`), { code: 'PARENT_DELETE_RESTRICTED' });
  for(const child of children){
   await retireVertex(executor,contract,binding,childKind,child.id,context,evidence,visited,effects);
   cascaded=true;
  }
 }
 permitted(binding,contract,kind,'$exists',true);
 const incident=cascaded||(knownIncident===undefined&&roles.length===0)?await readIncidentEdges(executor,[id],context):before;
 const edgeInputs=incident.map(edge=>edgeRetractions(contract,edge.kind,edge.id,evidence));
 const vertexInputs=vertexRetractions(contract,kind,id,evidence);
 if(binding.scope===binding.productUid){
  await retractStreams(executor,contract,[...edgeInputs.flat(),...vertexInputs],context);
 }else{
  // A withdrawn key edge can remove the scope that authorized a subsequent input.
  for(const inputs of edgeInputs)await retractStreams(executor,contract,inputs,context);
  await retractStreams(executor,contract,vertexInputs,context);
 }
 effects.vertices.add(id);
 for(const edge of incident)effects.edges.add(edge.id);
}

async function removeSingleEntity(executor:SqlExecutor,contract:GraphContract,binding:WriteCapability,draft:VertexRemovalDraft,context:number):Promise<void>{
 if(draft.withdrawAll)throw new Error(`${WHERE}:190: GLOBAL_REMOVAL_REQUIRES_AUTHORIZED_OPERATION`);
 if(draft.selectedFields!==undefined){await removeSelectedFields(executor,contract,[draft],context);return;}
 const subject=await endpoint(executor,contract,draft,context);
 await retireVertex(executor,contract,binding,draft.kind,subject.id,context,draft.evidence,new Set(),{vertices:new Set(),edges:new Set()});
}

/**
 * Withdraw the selected fields of several subjects as one write (ALX-3169): one locked read of every subject the group
 * names, one admission of every retraction. The audit's final reconcile handed the writer a group whose removals each
 * withdrew several properties, and the writer opened a whole admission per property; the statements now follow neither
 * the number of subjects nor the number of their fields. The refusals are the ones the one-at-a-time path gave: an
 * endpoint the graph does not hold (or does not hold active) is `MISSING_ENDPOINT`, and a field outside the
 * authenticated scope is `SOURCE_FORBIDDEN` from the same admission.
 *
 * A draft that withdraws `$exists` keeps its own admission: a later draft's endpoint is then read after this one, and a
 * batch read before it would answer an activity the group has already changed.
 */
async function removeSelectedFields(executor:SqlExecutor,contract:GraphContract,drafts:readonly VertexRemovalDraft[],context:number):Promise<void>{
 if(drafts.length===0)return;
 const endpoints=await readEndpoints(executor,contract,drafts,context);
 const binding=requireWriteCapability(executor);
 const inputs:AssertionInput[]=[];
 const flush=async()=>{
  if(inputs.length===0)return;
  await writeAssertions(executor,contract,inputs,context);
  inputs.length=0;
 };
 for(const [index,found] of endpoints.entries()){
  const draft=drafts[index]!;
  // An earlier field's admission can refuse even when the endpoint read succeeded.
  if('error' in found){await flush();throw found.error;}
  if(!found.active){await flush();throw new Error(`${WHERE}:73: MISSING_ENDPOINT ${found.kind} ${found.uid}`);}
  // These admissions perform additional checks in separate phases. Keep their original field order.
  const ordered=binding.scope!==binding.productUid||!!draft.evidence?.length||
   contract.vertex.some(kind=>kind.name===draft.kind&&kind.evidence?.immutable);
  if(ordered)await flush();
  for(const property of draft.selectedFields??[]){
   const input:AssertionInput={sort:'vertex',kind:draft.kind,subjectId:found.id,property,operation:'retract',evidence:draft.evidence};
   if(ordered)await writeAssertions(executor,contract,[input],context);
   else inputs.push(input);
  }
 }
 await flush();
}

/** Batch adjacent drafts whose vertex and incident edges can be retired from the same graph state. */
async function removeIndependentEntities(executor:SqlExecutor,contract:GraphContract,binding:WriteCapability,drafts:readonly VertexRemovalDraft[],context:number):Promise<void>{
 const endpoints=await readEndpoints(executor,contract,drafts,context);
 const subjects=new Set(endpoints.flatMap(endpoint=>'error' in endpoint?[]:[endpoint.id]));
 const adjacent=new Map<string,IncidentEdge[]>();
 for(const edge of await readIncidentEdges(executor,[...subjects],context)){
  for(const id of new Set([edge.fromId,edge.toId])){
   if(!subjects.has(id))continue;
   const incident=adjacent.get(id)??[];
   incident.push(edge);
   adjacent.set(id,incident);
  }
 }
 const roles=childRoles(contract);
 const changed:RetirementEffects={vertices:new Set(),edges:new Set()};
 const vertices=new Set<string>(), edges=new Set<string>();
 const inputs:AssertionInput[]=[];
 const flush=async()=>{
  if(inputs.length===0)return;
  await retractStreams(executor,contract,inputs,context);
  for(const id of vertices)changed.vertices.add(id);
  for(const id of edges)changed.edges.add(id);
  inputs.length=0;
  vertices.clear();
  edges.clear();
 };
 for(const [index,found] of endpoints.entries()){
  const draft=drafts[index]!;
  if('error' in found){await flush();throw found.error;}
  const {id,kind}=found;
  let incident=adjacent.get(id)??[];
  if(vertices.has(id)||incident.some(edge=>edges.has(edge.id)))await flush();
  if(!found.active||changed.vertices.has(id)){
   await flush();
   await endpoint(executor,contract,draft,context);
  }
  if(incident.some(edge=>changed.edges.has(edge.id)))incident=await readIncidentEdges(executor,[id],context);
  if(roles.some(({role})=>hasChildEdge(incident,id,role))){
   await flush();
   await retireVertex(executor,contract,binding,kind,id,context,draft.evidence,new Set(),changed,incident);
   continue;
  }
  try { permitted(binding,contract,kind,'$exists',true); } catch(error) { await flush(); throw error; }
  for(const edge of incident){
   inputs.push(...edgeRetractions(contract,edge.kind,edge.id,draft.evidence));
   edges.add(edge.id);
  }
  inputs.push(...vertexRetractions(contract,kind,id,draft.evidence));
  vertices.add(id);
 }
 await flush();
}

/**
 * Why one retirement cannot stand as it is written: the subject that would be left behind, and the declared role or the
 * open edge that still holds it.
 *
 * `restrict` is a declared child role — `on-parent-delete: restrict` — that still has an active child, and `dependency`
 * is an active edge of a kind no cascade role covers whose stream belongs to another source, so this source cannot
 * withdraw it and a removed end would stand beside it. Neither is an error text read back: both are read from the
 * contract's declarations and the graph, before anything is written.
 */
export interface RetirementBlocker {
  /**
   * The subject the group asked to retire: its kind, the key values it named and the parents its key carries — the
   * whole identity, so two files that share a `path` under different parents are never read as one (ALX-2113).
   */
  readonly subject: { readonly kind: string; readonly key: Readonly<Record<string, KeyValueDraft>>; readonly keyEdges?: Readonly<Record<string, EntityRefDraft>> };
  /** The declared child role that still has a child, or `edge` for an active edge another source states. */
  readonly role: string;
  /** The edge kind that stands between the subject and what still holds it. */
  readonly edge: string;
  /** The kind of the child the role still holds. */
  readonly child: string;
  readonly reason: 'restrict' | 'dependency';
  /**
   * For a `dependency` blocker only: the OTHER end of the standing edge, by its whole identity. A group that retires
   * this end, or the edge itself, is what frees the subject — the one relationship a finalizer's order needs, recorded
   * where the writer already knew it (ALX-2113), so no reader re-derives it from the graph.
   */
  readonly counterpart?: EntityRefDraft;
}

/** One retirement a group asks for, as the group names it: a kind, a key and the parents its key carries. */
export interface RetirableRef {
  readonly keyEdges?: Readonly<Record<string, EntityRefDraft>>;
  readonly kind: string;
  readonly key: Readonly<Record<string, KeyValueDraft>>;
  readonly uid?: string;
  /** Only some fields are withdrawn, so the vertex is not retired at all. */
  readonly selectedFields?: readonly string[];
  /** A person's own withdrawal: no producer's group decides it. */
  readonly withdrawAll?: boolean;
}

/**
 * One atomic group a finalizing pass decided to write: the key the receipt records its answer under, and the
 * retirements it asks for. A group with no retirement has nothing to defer and is admitted at once.
 */
export interface RetirableGroup {
  readonly key: string;
  readonly removals: readonly RetirableRef[];
}

/**
 * Refuse a retirement the writer itself would refuse, before any dependency is classified as a deferrable one
 * (ALX-2107): every subject the group asks to retire must be one this source may retract, a selected-fields
 * withdrawal must name fields it may withdraw, and a person's own `withdrawAll` is no producer's retirement at all.
 * The check reads no graph and writes nothing; it is the writer's own permission rule, asked first.
 */
export async function admitRetirements(executor:SqlExecutor,declared:GraphContract,removals:readonly RetirableRef[],context=1):Promise<void>{
 return await withSpan('graph.write.admitRetirements',{'graph.retirements':removals.length},async()=>{
  const {contract}=preparePublicationContract(declared);
  const binding=requireWriteCapability(executor);
  checkBindingRevision(binding,graphContractVersion(contract),context);
  for(const draft of removals){
   if(!contract.vertex.some(kind=>kind.name===draft.kind))throw new Error(`${WHERE}:58: UNKNOWN_KIND ${draft.kind}`);
   if(draft.withdrawAll===true)throw new Error(`${WHERE}:190: GLOBAL_REMOVAL_REQUIRES_AUTHORIZED_OPERATION`);
   if(draft.selectedFields!==undefined){
    for(const property of draft.selectedFields)permitted(binding,contract,draft.kind,property,true);
    continue;
   }
   permitted(binding,contract,draft.kind,'$exists',true);
  }
 });
}

/**
 * What each atomic group's retirements would be refused for, as typed blockers instead of a refusal (decisions 0027 and
 * 0039 item 28). A finalizing pass asks this before it writes a group, under the same graph write lock and in the same
 * transaction: a group whose retirement a `restrict` role or another source's standing edge still holds is recorded
 * `deferred` and left untouched, and a group with no blocker is written whole. Nothing here mutates the graph, and no
 * blocker is inferred from an error text: the roles come from the contract's declarations and the standing edges from the
 * graph's own records.
 *
 * The reads are batched over the WHOLE batch — one locked endpoint read, one incident-edge read, one active-stream read
 * and one read per cascade level for every group together — so a batch of a thousand independent groups costs the
 * same reads as a batch of one, and no group pays a query of its own.
 *
 * The answer follows the writer's own retirement order (ALX-2107): a `restrict` child the same group retires BEFORE its
 * parent holds nothing, a cascade child the group retires is walked like the writer walks it, and a cascade grandchild a
 * `restrict` role still holds is named as a blocker here instead of failing inside the writer.
 */
export async function blockedRetirementsByGroup(executor:SqlExecutor,declared:GraphContract,groups:readonly RetirableGroup[],context=1):Promise<ReadonlyMap<string,readonly RetirementBlocker[]>>{
 return await withSpan('graph.write.blockedRetirements',{'graph.groups':groups.length},async()=>{
  const answers=new Map<string,RetirementBlocker[]>();
  // Only a whole-vertex retirement is a candidate: a partial withdrawal and a person's own withdrawal are no
  // producer's retirement, and asking about them would name a dependency of a write nobody makes.
  const named:{readonly group:string;readonly draft:RetirableRef}[]=[];
  for(const group of groups)for(const draft of group.removals)if(draft.withdrawAll!==true&&draft.selectedFields===undefined)named.push({group:group.key,draft});
  if(named.length===0)return answers;
  const {contract}=preparePublicationContract(declared);
  const binding=requireWriteCapability(executor);
  checkBindingRevision(binding,graphContractVersion(contract),context);
  const endpoints=await readEndpoints(executor,contract,named.map(one=>one.draft),context);
  const found:{id:string;uid:string;kind:string;group:string;draft:RetirableRef}[]=[];
  for(const [index,held] of endpoints.entries()){
   if('error' in held)throw held.error;
   if(!held.active)continue;
   found.push({id:held.id,uid:held.uid,kind:held.kind,group:named[index]!.group,draft:named[index]!.draft});
  }
  if(found.length===0)return answers;
  // Every declared key-edge role is a candidate: `childRoles` names the kind that DECLARES the key edge (the child),
  // and the direction alone says which end a retirement would leave behind.
  const roles=childRoles(contract);
  const incident=await readIncidentEdges(executor,found.map(one=>one.id),context);
  // The neighbouring EDGES are what the stream read asks about: a subject's own id is no edge id.
  const foreignEdges=await foreignIncidentEdges(executor,incident.map(edge=>edge.id),context);
  // The active children of every subject and of every cascade child under them, one read per level for the whole
  // batch: a `restrict` child is a blocker, and a cascade child is retired with its parent, so its own children are
  // the next level. An identity already expanded is never read again, so a cyclic key-edge chain ends.
  const children=new Map<string,ChildRole[]>();
  let frontier=[...new Set(found.map(one=>one.id))];
  const expanded=new Set<string>();
  while(frontier.length>0){
   const rows=await readActiveChildren(executor,contract,frontier,context);
   const next=new Set<string>();
   for(const row of rows){
    const held=children.get(row.parent)??[];
    held.push(row);
    children.set(row.parent,held);
    if(row.onDelete!=='restrict')next.add(row.child);
   }
   frontier=[...next].filter(id=>!expanded.has(id));
   for(const id of frontier)expanded.add(id);
  }
  const covered=new Set(roles.map(({role})=>role.edge));
  const byGroup=new Map<string,{id:string;uid:string;kind:string;draft:RetirableRef}[]>();
  for(const one of found){const held=byGroup.get(one.group)??[];held.push(one);byGroup.set(one.group,held);}
  // The counterpart of every standing edge a `dependency` blocker will name, by its whole identity, in ONE read per
  // involved kind: two files that share a `path` under different parents answer their own, and the reader that orders a
  // finalizer's groups never has to look at the graph again (ALX-2113). A subject that names no standing edge other
  // than its own never reaches this read.
  const counterpartOf=new Map<string,EntityRefDraft>();
  const counterpartIds:string[]=[];
  for(const held of byGroup.values())for(const one of held)for(const edge of incident){
   if(edge.fromId!==one.id&&edge.toId!==one.id)continue;
   if(covered.has(edge.kind)||!foreignEdges.has(edge.id))continue;
   counterpartIds.push(String(edge.fromId===one.id?edge.toId:edge.fromId));
  }
  if(counterpartIds.length>0){
   const kinds=(await executor.query<{id:string;kind:string}>('SELECT n.id::text AS id,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])',[[...new Set(counterpartIds)]])).rows;
   const byKind=new Map<string,number[]>();
   for(const row of kinds){const id=Number(row.id);const held=byKind.get(row.kind)??[];held.push(id);byKind.set(row.kind,held);}
   for(const [kind,ids] of byKind){
    const references=await referencesOf(executor,contract,kind,ids);
    for(const [id,reference] of references)counterpartOf.set(String(id),reference);
   }
  }
  for(const group of groups){
   const held=byGroup.get(group.key);
   if(held===undefined)continue;
   const blockers:RetirementBlocker[]=[];
   // The group's own order is the writer's: an earlier retirement leaves nothing behind for a later one, and a
   // cascade child retires with its parent, so its own `restrict` children hold the group that retired it.
   const retired=new Set<string>();
   for(const one of held){
    const subject={kind:one.kind,key:one.draft.key,...(one.draft.keyEdges===undefined?{}:{keyEdges:one.draft.keyEdges})};
    const retire=(id:string):void=>{
     if(retired.has(id))return;
     retired.add(id);
     for(const child of children.get(id)??[]){
      if(child.onDelete==='restrict'){
       if(!retired.has(child.child))blockers.push({subject,role:child.role,edge:child.edge,child:child.kind,reason:'restrict'});
       continue;
      }
      retire(child.child);
     }
    };
    retire(one.id);
   }
   // A standing edge of a kind no cascade role covers, whose stream another source states, would survive this source's
   // own retraction and leave a removed end: that is the second typed dependency, and it is deferred, not refused.
   for(const one of held)for(const edge of incident){
    if(edge.fromId!==one.id&&edge.toId!==one.id)continue;
    if(covered.has(edge.kind)||!foreignEdges.has(edge.id))continue;
    const counterpart=counterpartOf.get(String(edge.fromId===one.id?edge.toId:edge.fromId));
    blockers.push({subject:{kind:one.kind,key:one.draft.key,...(one.draft.keyEdges===undefined?{}:{keyEdges:one.draft.keyEdges})},role:'edge',edge:edge.kind,child:edge.kind,reason:'dependency',...(counterpart===undefined?{}:{counterpart})});
   }
   if(blockers.length>0)answers.set(group.key,[...new Map(blockers.map(blocker=>[canonicalJson(blocker),blocker])).entries()].sort(([left],[right])=>byCodePoint(left,right)).map(([,blocker])=>blocker));
  }
  return answers;
 });
}

/** One atomic group's blockers, as a replay asks them alone. */
export async function blockedRetirements(executor:SqlExecutor,declared:GraphContract,removals:readonly RetirableRef[],context=1):Promise<readonly RetirementBlocker[]>{
 const answers=await blockedRetirementsByGroup(executor,declared,[{key:'',removals}],context);
 return answers.get('')??[];
}

/** One active child a declared key-edge role still holds: the parent it belongs to, and what the role does with it. */
interface ChildRole extends Record<string,unknown>{
 readonly parent:string;
 readonly child:string;
 readonly kind:string;
 readonly edge:string;
 readonly role:string;
 readonly onDelete:'restrict'|'cascade';
}

/**
 * The active children of a set of vertices, through every declared key-edge role, in ONE read for the whole set: the
 * same roles and the same activity the writer's own cascade walks (ALX-2107). A role's `direction` names which end of
 * the edge DECLARES the key, so the child is that end and the parent the other, whatever the edge is called.
 */
async function readActiveChildren(executor:SqlExecutor,contract:GraphContract,parents:readonly string[],context:number):Promise<ChildRole[]>{
 if(parents.length===0)return [];
 const roles=childRoles(contract);
 if(roles.length===0)return [];
 const rows=(await withSpan('graph.write.activeChildren',{'db.system':'postgres'},()=>executor.query<ChildRole&{edge_kind:string}>(`WITH roles AS MATERIALIZED (
   SELECT role.edge,role.child_kind,role.child_end,role.on_delete,role.role_name
   FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::text[]) role(edge,child_kind,child_end,on_delete,role_name)
  ), wanted AS MATERIALIZED (SELECT unnest($1::bigint[]) AS id)
  SELECT DISTINCT wanted.id::text AS parent,edge.id::text AS edge,child.id::text AS child,roles.child_kind AS kind,
    roles.edge AS edge_kind,roles.on_delete AS "onDelete",roles.role_name AS role
  FROM wanted CROSS JOIN roles
  CROSS JOIN LATERAL (
   SELECT e.id,e.from_node,e.to_node FROM edge e JOIN entity ek ON ek.id=e.entity_id
   WHERE ek.name=roles.edge AND ((roles.child_end='from' AND e.to_node=wanted.id) OR (roles.child_end='to' AND e.from_node=wanted.id))
  ) edge
  JOIN node child ON child.id=CASE WHEN roles.child_end='from' THEN edge.from_node ELSE edge.to_node END
  JOIN entity child_kind ON child_kind.id=child.entity_id
  WHERE child_kind.name=roles.child_kind
    AND graph_edge_active(edge.id,roles.edge,$7::bigint)
    AND graph_vertex_active(child.id,roles.child_kind,$7::bigint)`,
  [parents,roles.map(one=>one.role.edge),roles.map(one=>one.kind),roles.map(one=>one.role.direction),roles.map(one=>one.role.onDelete),roles.map(one=>one.role.role),context]))).rows;
 // The edge a blocker names is its KIND, never the row's own id.
 return rows.map(row=>({...row,edge:row.edge_kind}));
}

/**
 * Which of the named active edges carry a stream another source still states. The answer is the stream, not a
 * historical assertion (ALX-2107): the `$exists` statements are read through this write's own layer chain with each
 * pin's recorded cutoff, the nearest layer per source and language masks an inherited stream exactly as the writer's
 * retraction reads it, and only a stream whose nearest statement ASSERTS and belongs to another source counts. An edge
 * another source asserted once and later withdrew is its own source's again, so this source's retirement of it is not
 * held for ever.
 */
async function foreignIncidentEdges(executor:SqlExecutor,edgeIds:readonly string[],context:number):Promise<Set<string>>{
 if(edgeIds.length===0)return new Set();
 const {sourceUid}=requireWriteCapability(executor);
 const rows=(await withSpan('graph.write.foreignEdges',{'db.system':'postgres'},()=>executor.query<{id:string}>(`WITH RECURSIVE layers AS (
   SELECT id,parent,parent_recorded_seq,0 AS layer,NULL::bigint AS cutoff FROM context WHERE id=$3::bigint
   UNION ALL SELECT c.id,c.parent,c.parent_recorded_seq,layers.layer+1,least(layers.cutoff,layers.parent_recorded_seq) FROM layers JOIN context c ON c.id=layers.parent
  ), streams AS MATERIALIZED (
   SELECT target.id AS edge_id,source.to_node AS source_uid,a.language,a.operation,a.recorded_sequence,layers.layer
   FROM unnest($1::bigint[]) target(id)
   CROSS JOIN LATERAL (SELECT assertion_id FROM assertion_edge_subject WHERE edge_id=target.id) s
   CROSS JOIN LATERAL (SELECT language,property,operation,recorded_sequence,context_id FROM assertion WHERE assertion_id=s.assertion_id AND property='$exists') a
   CROSS JOIN LATERAL (SELECT entity_id,to_node FROM edge WHERE from_node=s.assertion_id) source
   JOIN layers ON layers.id=a.context_id
   WHERE source.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
     AND (layers.cutoff IS NULL OR a.recorded_sequence<=layers.cutoff)
  ), nearest AS MATERIALIZED (
   SELECT streams.*,min(layer) OVER (PARTITION BY edge_id,source_uid,language) AS nearest_layer FROM streams
  ), standing AS MATERIALIZED (
   SELECT DISTINCT ON (edge_id,source_uid,language) edge_id,source_uid,operation FROM nearest
   WHERE layer=nearest_layer ORDER BY edge_id,source_uid,language,recorded_sequence DESC
  ) SELECT DISTINCT edge_id::text AS id FROM standing
   WHERE operation='assert' AND source_uid<>(SELECT id FROM node WHERE uid=$2::uuid)`,[edgeIds,sourceUid,context]))).rows;
 return new Set(rows.map(row=>row.id));
}

async function removeEntities(executor:SqlExecutor,contract:GraphContract,drafts:readonly VertexRemovalDraft[],context:number):Promise<number>{
 const binding=requireWriteCapability(executor);
 // The batch is written in its own order, and only neighbours of the same kind share one pass (ALX-3169): adjacent
 // whole retirenders retire together, adjacent selected-field withdrawals share one admission, and anything else — a
 // person's own withdrawal, or a withdrawal that names `$exists` — keeps a pass of its own because a later draft's
 // endpoint is then read after it.
 const segments:{mode:'independent'|'selected'|'single';drafts:VertexRemovalDraft[]}[]=[];
 for(const draft of drafts){
  const mode=binding.scope===binding.productUid&&!draft.withdrawAll&&draft.selectedFields===undefined?'independent'
   :draft.withdrawAll!==true&&draft.selectedFields!==undefined&&!draft.selectedFields.includes('$exists')?'selected':'single';
  const last=segments[segments.length-1];
  if(last!==undefined&&last.mode===mode)last.drafts.push(draft);
  else segments.push({mode,drafts:[draft]});
 }
 for(const segment of segments){
  if(segment.mode==='independent')await removeIndependentEntities(executor,contract,binding,segment.drafts,context);
  else if(segment.mode==='selected')await removeSelectedFields(executor,contract,segment.drafts,context);
  else for(const draft of segment.drafts)await removeSingleEntity(executor,contract,binding,draft,context);
 }
 return drafts.length;
}

export async function removeEntity(executor:SqlExecutor,declared:GraphContract,draft:VertexRemovalDraft,context=1):Promise<boolean>{
 return await withSpan('graph.vertex.retract',{},async()=>{
  const {contract,version}=preparePublicationContract(declared);
  const binding=requireWriteCapability(executor);
  checkBindingRevision(binding,version,context);
  await acquireGraphWriteLock(executor);
  await removeSingleEntity(executor,contract,binding,draft,context);
  // A deletion is a committed change like any other (ALX-2181, the review of ALX-2200 finding 7): it raises the same
  // transaction's wake as `publishGraphDrafts`, so a page open in the serving process is told — a local `notify()` in
  // the CLI that pressed it reaches no other process. PostgreSQL delivers it on commit and discards it on rollback.
  await announceGraphChange(executor,[draft.kind]);
  return true;
 });
}

/**
 * An explicitly named edge is an explicit request: this source's capability and scope decide whether it may ask at all,
 * before the own-stream rule decides whether there is anything of its own to withdraw (ALX-2103). A request that holds
 * no stream on the edge writes nothing and answers `false` — the edge another source states stands.
 */
async function withdrawEdge(executor:SqlExecutor,contract:GraphContract,kind:string,edgeId:string,context:number,evidence?:readonly EvidenceDraft[]):Promise<boolean>{
 const binding=requireWriteCapability(executor);
 permitted(binding,contract,kind,'$exists',true);
 await requireAssertionScope(executor,contract,binding,{sort:'edge',subjectId:edgeId},context);
 return await retractStreams(executor,contract,edgeRetractions(contract,kind,edgeId,evidence),context)>0;
}
