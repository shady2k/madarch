/** Same-kind duplicate resolution and reversible graph membership (0039 items 20,32). */
import type {SqlExecutor} from '../sql-driver.js';
import {type GraphContract,type EvidenceDraft,type EntityRefDraft,type FieldContract,type VertexDraft} from './contract.js';
import {reconcileDisputes} from './disputes.js';
import {withAssertionContract} from './system-contract.js';
import {readKindAssertions,type AssertionRecord} from './records.js';
import {publishGraphDrafts,requireWriteCapability,bindWriteCapability,requireAssertionScope,acquireGraphWriteLock,bootstrapWriteIdentity,writeAssertion,declaredReference,sameValue} from './write.js';
import {MERGE_ACTION,activateGraphProducer,checkGraphProducer,requireProducerAction,requirePublicationBinding,requireProducerBinding,type ProducerBinding} from './producer-binding.js';
import {startupBinding} from './manifest-publication.js';
import {keyUid,newUid} from './uid.js';
import {byCodePoint} from '../model/order.js';
import {withSpan} from '../obs/trace.js';

const WHERE=`${import.meta.path}:1`;
export interface DuplicateSignals {
 readonly kind:string; readonly name:string; readonly synonyms:string; readonly edges:readonly string[];
 /** A glossary concept's declared subject field relation. */
 readonly subjectFieldEdge?:string;
}
export interface DuplicateCandidate {readonly left:string;readonly right:string;readonly signals:readonly string[];readonly score:number}
/** Scores explain observations, not confidence or permission to merge. No name-only automatic decision. */
export async function duplicateCandidates(tx:SqlExecutor,declared:GraphContract,signals:DuplicateSignals,context=1,subjectUids?:readonly string[]):Promise<DuplicateCandidate[]> {
 return await withSpan('graph.merge.candidates',{},async()=>{
 const contract=withAssertionContract(declared),kind=contract.vertex.find(k=>k.name===signals.kind);
 if(!kind||!kind.fields.some(f=>f.name===signals.name&&f.type==='text')||!kind.fields.some((f:FieldContract)=>f.name===signals.synonyms&&f.type==='json'))throw new Error(`${WHERE}: SCHEMA_INVALID declared name/synonym signals required`);
 if(kind.duplicateSubjectRequired&&!kind.duplicateSubjectEdge)throw new Error(`${WHERE}: SCHEMA_INVALID glossary subject field relation required`);
 if(kind.duplicateSubjectEdge){if(signals.subjectFieldEdge&&signals.subjectFieldEdge!==kind.duplicateSubjectEdge)throw new Error(`${WHERE}: SCHEMA_INVALID subject field cannot override contract`);signals={...signals,subjectFieldEdge:kind.duplicateSubjectEdge};}
 for(const name of [...signals.edges,...(signals.subjectFieldEdge?[signals.subjectFieldEdge]:[])])if(!contract.edge.some(edge=>edge.name===name&&(edge.from.includes(kind.name)||edge.to.includes(kind.name))))throw new Error(`${WHERE}: END_KIND_INVALID signal edge ${name}`);
 const nodes=await readKindAssertions(tx,'vertex',kind.name,[signals.name,signals.synonyms],{contract,contexts:[context],subjectUids});
 const scopes=(await tx.query<{id:number;scope:string}>(`SELECT id,identity_scope::text AS scope FROM node WHERE id=ANY($1::bigint[])`,[nodes.map(n=>n.id)])).rows;
 const relations=new Map<number,Set<string>>();const subjects=new Map<number,Set<string>>();
 for(const edgeName of [...new Set([...signals.edges,...(signals.subjectFieldEdge?[signals.subjectFieldEdge]:[])])]){
  for(const edge of await readKindAssertions(tx,'edge',edgeName,[],{contract,contexts:[context]}))for(const [id,other,side] of [[edge.from!,edge.to!,'from'],[edge.to!,edge.from!,'to']] as const){
   const target=edgeName===signals.subjectFieldEdge?subjects:relations;const set=target.get(id)??new Set();set.add(JSON.stringify([edgeName,side,other]));target.set(id,set);
  }
 }
 const names=(node:AssertionRecord)=>[node.values[signals.name],...(Array.isArray(node.values[signals.synonyms])?node.values[signals.synonyms] as unknown[]:[])].filter((v):v is string=>typeof v==='string'&&v.length>0).map(v=>v.normalize('NFC').toLowerCase());
 const result:DuplicateCandidate[]=[];
 for(let i=0;i<nodes.length;i++)for(const b of nodes.slice(i+1)){
  const a=nodes[i]!;if(scopes.find(s=>Number(s.id)===a.id)?.scope!==scopes.find(s=>Number(s.id)===b.id)?.scope)continue;
  if(signals.subjectFieldEdge&&(!(subjects.get(a.id)?.size)||!(subjects.get(b.id)?.size)))continue;
  if(signals.subjectFieldEdge&&JSON.stringify([...(subjects.get(a.id)??[])].sort(byCodePoint))!==JSON.stringify([...(subjects.get(b.id)??[])].sort(byCodePoint)))continue;
  const matched:string[]=[];
  if(names(a).some(name=>names(b).includes(name)))matched.push('name-or-synonym');
  for(const relation of relations.get(a.id)??[])if(relations.get(b.id)?.has(relation))matched.push(`edge:${relation}`);
  if(matched.length)result.push({left:[a.uid,b.uid].sort(byCodePoint)[0]!,right:[a.uid,b.uid].sort(byCodePoint)[1]!,signals:matched.sort(byCodePoint),score:matched.length});
 }
 return result.sort((a,b)=>byCodePoint(a.left,b.left)||byCodePoint(a.right,b.right));
 });
}
export interface MergeInput {
 readonly members:readonly [EntityRefDraft,EntityRefDraft]; readonly signals:DuplicateSignals;
 readonly decision:'sure'|'unsure';readonly reason:string;readonly evidence:readonly EvidenceDraft[];
}
interface Member extends Record<string,unknown> {id:number;uid:string;kind:string;scope:string}
async function members(tx:SqlExecutor,input:MergeInput):Promise<Member[]> {
 return await withSpan('graph.merge.members',{},async()=>{
 const uids=input.members.map(ref=>ref.uid);if(uids.some(uid=>!uid)||uids[0]===uids[1])throw new Error(`${WHERE}: SCHEMA_INVALID two distinct member uids required`);
 const rows=(await tx.query<Member>(`SELECT n.id,n.uid::text,k.name AS kind,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[]) ORDER BY n.id FOR UPDATE OF n`,[uids])).rows;
 if(rows.length!==2)throw new Error(`${WHERE}: TARGET_MISSING merge member`);
 if(rows.some(row=>row.kind!==input.signals.kind)||rows[0]!.scope!==rows[1]!.scope||input.members.some(ref=>ref.kind!==input.signals.kind))throw new Error(`${WHERE}: END_KIND_INVALID merge requires one kind and compatible scope`);
 return rows.sort((a,b)=>Number(a.id)-Number(b.id)||byCodePoint(a.uid,b.uid));
 });
}
interface JournalEntry {
 readonly kind: string;
 readonly uid: string;
 readonly values: Record<string,unknown>;
 readonly edges: readonly {kind:string;target:EntityRefDraft}[];
 readonly alias?: VertexDraft;
}
async function save(tx:SqlExecutor,contract:GraphContract,kind:string,uid:string,values:Record<string,unknown>,edges:JournalEntry['edges'],evidence:readonly EvidenceDraft[]):Promise<void>{
 await saveJournal(tx,contract,[{kind,uid,values,edges}],evidence);
}

async function saveJournal(tx:SqlExecutor,contract:GraphContract,entries:readonly JournalEntry[],evidence:readonly EvidenceDraft[]):Promise<void>{
 return await withSpan('graph.merge.save',{},async()=>{
  const prior=requireWriteCapability(tx);
  const internal=await startupBinding(tx,contract,'system.merges');
  const permissions=[...contract.vertex,...contract.edge].filter(kind=>kind.name.startsWith('system.merge'))
   .map(kind=>({kind:kind.name,properties:['*'],assert:true,retractOwn:true}));
  for(const name of new Set(entries.flatMap(entry=>entry.alias?[entry.alias.kind]:[]))){
   const vertex=contract.vertex.find(kind=>kind.name===name)!;
   permissions.push({kind:name,properties:['$exists',...vertex.key],assert:true,retractOwn:false});
   for(const role of vertex.keyEdges??[]){
    permissions.push({kind:role.edge,properties:['$exists'],assert:true,retractOwn:false});
   }
  }
  const producer={producer:'system.merges',producerVersion:'1'};
  try{
   bindWriteCapability(tx,{...internal.binding,context:prior.context,principalUid:prior.principalUid,operationUid:prior.operationUid,
    ...(prior.unitUid?{unitUid:prior.unitUid}:{}),permissions});
   await publishGraphDrafts(tx,contract,{
    vertices:entries.flatMap(({kind,uid,values,alias})=>[...(alias===undefined?[]:[alias]),{kind,key:{},uid,values,evidence,...producer}]),
    edges:entries.flatMap(({kind,uid,edges})=>edges.map(edge=>({
     kind:edge.kind,from:{kind,key:{},uid},to:edge.target,discriminator:edge.target.uid,...producer,
    }))),
    removals:[],
   },prior.context);
  }finally{bindWriteCapability(tx,prior);}
 });
}

function mergeSynonymSource(mergeUid: string): string {
  return keyUid('system.merge.synonyms', [mergeUid]);
}

async function writeMergeSynonyms(tx: SqlExecutor, contract: GraphContract, mergeUid: string, survivor: Member, property: string, value: readonly string[], evidence: readonly EvidenceDraft[]): Promise<void> {
  const prior = requireWriteCapability(tx);
  const sourceUid = mergeSynonymSource(mergeUid);
  await bootstrapWriteIdentity(tx, 'source', sourceUid, prior.productUid, prior.context);
  try {
    bindWriteCapability(tx, { ...prior, sourceUid, scope: prior.productUid, permissions: [{ kind: 'source', properties: ['$exists'], assert: true, retractOwn: false }] });
    await withSpan('graph.merge.synonym-source', {}, async () => {
      const source = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [sourceUid])).rows[0]!;
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'source', subjectId: source.id, property: '$exists', operation: 'assert', value: true }, prior.context);
    });
    bindWriteCapability(tx, { ...prior, sourceUid, permissions: [{ kind: survivor.kind, properties: [property], assert: true, retractOwn: false }] });
    await writeAssertion(tx, contract, { sort: 'vertex', kind: survivor.kind, subjectId: String(survivor.id), property, operation: 'assert', value, evidence }, prior.context);
  } finally { bindWriteCapability(tx, prior); }
}

/** Undo only this merge's synthesized assertion, preserving every member's original synonym stream. */
async function retractMergeSynonyms(tx: SqlExecutor, contract: GraphContract, mergeUid: string, evidence: readonly EvidenceDraft[]): Promise<void> {
  const sourceUid = mergeSynonymSource(mergeUid);
  const { rows: [row] } = await withSpan('graph.merge.synonym-assertion', {}, async () => await tx.query<{
    subjectId: string; kind: string; property: string;
  }>(`SELECT subject.id::text AS "subjectId", kind.name AS kind, a.property
      FROM node source
      JOIN edge provenance ON provenance.to_node=source.id AND provenance.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
      JOIN assertion a ON a.assertion_id=provenance.from_node AND a.operation='assert'
      JOIN assertion_vertex_subject av ON av.assertion_id=a.assertion_id
      JOIN edge attachment ON attachment.id=av.subject_edge_id
      JOIN node subject ON subject.id=attachment.to_node
      JOIN entity kind ON kind.id=subject.entity_id
      WHERE source.uid=$1::uuid AND subject.id<>source.id`, [sourceUid]));
  if (row === undefined) return;
  const prior = requireWriteCapability(tx);
  try {
    bindWriteCapability(tx, { ...prior, sourceUid, permissions: [{ kind: row.kind, properties: [row.property], assert: false, retractOwn: true }] });
    await writeAssertion(tx, contract, { ...row, sort: 'vertex', operation: 'retract', evidence }, prior.context);
  } finally { bindWriteCapability(tx, prior); }
}
function keyTransitionUid(targetUid:string,aliasUid:string,context:number):string {
 return keyUid('system.merge.key-transition',[targetUid,aliasUid,String(context)]);
}

interface AliasBinding {
 readonly alias: EntityRefDraft & { readonly uid: string };
 readonly target: { readonly id: string; readonly uid: string; readonly key: EntityRefDraft['key']; readonly scope: string };
}
interface AliasMember extends Record<string,unknown> {
 id: string; uid: string; target: string; kind: string; key: EntityRefDraft['key']; scope: string; context: number; active: boolean;
}

/** Apply an explicit, verified key transition inside the host's fenced write transaction. */
export async function bindIdentityAliases(
 tx:SqlExecutor,declared:GraphContract,binding:ProducerBinding,rows:readonly AliasBinding[],reason:string,evidence:readonly EvidenceDraft[],
):Promise<number> {
 return await withSpan('graph.merge.bindIdentityAliases',{},async()=>{
 await acquireGraphWriteLock(tx);
 requireProducerAction(binding,MERGE_ACTION);
 const contract=withAssertionContract(declared),context=binding.contextId;
 const capability=await checkGraphProducer(tx,contract,binding,context);
 if(!reason||!evidence.length)throw new Error(`${WHERE}: EVIDENCE_INVALID alias binding needs a reason and evidence`);

 const aliases=new Set(rows.map(row=>row.alias.uid));
 const targets=new Set(rows.map(row=>row.target.uid));
 if(aliases.size!==rows.length||targets.size!==rows.length||[...aliases].some(uid=>targets.has(uid)))
  throw new Error(`${WHERE}: REVISION_CONFLICT alias binding must be one-to-one`);
 const journalUid=({alias,target}:AliasBinding)=>keyTransitionUid(target.uid,alias.uid,context);
 const held=(await tx.query<AliasMember>(`SELECT n.id::text,n.uid::text,n.key,n.identity_scope::text AS scope,
   n.context_id AS context,k.name AS kind,graph_merge_target(n.id,$2::bigint)::text AS target,
   graph_vertex_active(n.id,k.name,$2::bigint) AS active
   FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[]) ORDER BY n.id FOR UPDATE OF n`,
  [[...aliases,...targets,...rows.map(journalUid)],context])).rows;
 const byUid=new Map(held.map(row=>[row.uid,row]));
 const pending:AliasBinding[]=[];
 for(const row of rows){
  const {alias,target}=row;
  requireProducerBinding(tx,contract,binding,context,'vertex',alias.kind,[],undefined,undefined,MERGE_ACTION);
  const expected=await declaredReference(tx,contract,alias,context,[],capability);
  const destination=byUid.get(target.uid),occupied=byUid.get(alias.uid),journal=byUid.get(journalUid(row));
  if(destination===undefined||!destination.active||destination.id!==target.id||destination.kind!==alias.kind||destination.scope!==expected.scope
    ||destination.scope!==target.scope||Number(destination.context)!==context||!sameValue(destination.key,target.key)
    ||destination.target!==destination.id||Object.keys(destination.key).length===0)
   throw new Error(`${WHERE}: REVISION_CONFLICT legacy identity or scope changed for ${target.uid}`);
  await requireAssertionScope(tx,contract,capability,{sort:'vertex',subjectId:destination.id},context);
  if(occupied!==undefined||journal!==undefined){
   const active=journal?.kind==='system.merge' && (await readKindAssertions(tx,'vertex','system.merge',['state'],
    {contract,contexts:[context],subjectUids:[journal.uid],currentStatement:true}))[0]?.values.state==='ACTIVE';
   if(active&&occupied?.active&&occupied.kind===alias.kind&&occupied.scope===destination.scope&&Number(occupied.context)===context
     &&occupied.target===destination.id&&sameValue(occupied.key,alias.key))continue;
   throw new Error(`${WHERE}: REVISION_CONFLICT alias key already occupied at ${alias.uid}`);
  }
  pending.push(row);
 }
 if(pending.length===0)return 0;
 await activateGraphProducer(tx,contract,binding,context);
 await saveJournal(tx,contract,pending.map(row=>{
  const {alias,target}=row;
  const survivor={kind:alias.kind,key:{},uid:target.uid};
  const member={kind:alias.kind,key:{},uid:alias.uid};
  return {kind:'system.merge',uid:journalUid(row),values:{state:'ACTIVE',reason},edges:[
   {kind:'system.merge-member',target:survivor},{kind:'system.merge-member',target:member},
   {kind:'system.merge-survivor',target:survivor},
  ],alias:{...alias,evidence,producer:'system.merges',producerVersion:'1'}};
 }),evidence);
 await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
 await tx.query('SET CONSTRAINTS ALL DEFERRED');
 return pending.length;
 });
}

/** Called inside the fenced operation host, never as a publication buffer. */
export async function resolveDuplicate(tx:SqlExecutor,declared:GraphContract,binding:ProducerBinding,input:MergeInput):Promise<{kind:string;uid:string}> {
 return await withSpan('graph.merge.resolve',{},async()=>{
 await acquireGraphWriteLock(tx);requireProducerAction(binding,MERGE_ACTION);const capability=requireWriteCapability(tx),contract=withAssertionContract(declared);
 requirePublicationBinding(tx,contract,binding,capability.context);
 if(binding.sourceUid!==capability.sourceUid||binding.principalUid!==capability.principalUid)throw new Error(`${WHERE}: SOURCE_FORBIDDEN merge principal`);
 if(!input.reason||!input.evidence.length)throw new Error(`${WHERE}: EVIDENCE_INVALID merge needs reason and evidence`);
 const pair=await members(tx,input);
 const canonical=(await tx.query<{uid:string}>(`SELECT DISTINCT target.uid::text FROM node n JOIN node target ON target.id=graph_merge_target(n.id,$2::bigint) WHERE n.uid=ANY($1::uuid[])`,[pair.map(member=>member.uid),capability.context])).rows.map(row=>row.uid);
 if(canonical.length!==2)throw new Error(`${WHERE}: REVISION_CONFLICT members already equivalent`);
 for(const member of pair){requireProducerBinding(tx,contract,binding,capability.context,'vertex',member.kind,[],undefined,undefined,MERGE_ACTION);await requireAssertionScope(tx,contract,capability,{sort:'vertex',subjectId:String(member.id)},capability.context);}
 const candidates=await duplicateCandidates(tx,contract,input.signals,capability.context,canonical);const candidate=candidates.find(candidate=>canonical.every(uid=>[candidate.left,candidate.right].includes(uid)));
 if(!candidate)throw new Error(`${WHERE}: REVISION_CONFLICT pair is no longer a duplicate candidate`);
 const before=await readKindAssertions(tx,'vertex',input.signals.kind,[input.signals.name,input.signals.synonyms],{contract,contexts:[capability.context],subjectUids:canonical});
 const refs=pair.map(member=>({kind:member.kind,key:{},uid:member.uid}));const uid=newUid();
 if(input.decision==='unsure'||!candidate.signals.some(signal=>signal.startsWith('edge:'))){
  await save(tx,contract,'system.merge-question',uid,{state:'OPEN',reason:input.reason},refs.map(target=>({kind:'system.merge-question-member',target})),input.evidence);return {kind:'system.merge-question',uid};
 }
 const survivor=(await tx.query<Member>(`SELECT n.id,n.uid::text,k.name AS kind,n.identity_scope::text AS scope FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=ANY($1::uuid[]) ORDER BY (n.key<>'{}'::jsonb) DESC,n.id LIMIT 1`,[canonical])).rows[0]!;
 const losing=before.find(row=>canonical.includes(row.uid)&&row.uid!==survivor.uid)!;
 await save(tx,contract,'system.merge',uid,{state:'ACTIVE',reason:input.reason},[...refs.map(target=>({kind:'system.merge-member',target})),{kind:'system.merge-survivor',target:{kind:survivor.kind,key:{},uid:survivor.uid}}],input.evidence);
 const original=losing.values[input.signals.name];
 const aliases = before.flatMap(row => {
  const value = row.values[input.signals.synonyms];
  return Array.isArray(value) ? value.filter((alias): alias is string => typeof alias === 'string') : [];
 });
 if (typeof original === 'string') aliases.push(original);
 await writeMergeSynonyms(tx, contract, uid, survivor, input.signals.synonyms, [...new Set(aliases)].sort(byCodePoint), input.evidence);
 await reconcileDisputes(tx,contract,contract.vertex.filter(kind=>kind.name===survivor.kind).flatMap(kind=>[{name:'$exists'},...kind.fields].map(field=>({sort:'vertex' as const,kind:kind.name,subjectId:Number(survivor.id),property:field.name}))));
 await tx.query('SET CONSTRAINTS ALL IMMEDIATE');await tx.query('SET CONSTRAINTS ALL DEFERRED');
 return {kind:'system.merge',uid};
 });
}
export interface UnmergeInput {readonly mergeUid:string;readonly reason:string;readonly evidence:readonly EvidenceDraft[];readonly allocations?:readonly {readonly assertionUid:string;readonly memberUid:string;readonly direction?:'from'|'to'}[]}
/** Later survivor-only edits are not allocated by guess. The question is committed while membership stays active. */
export async function unmerge(tx:SqlExecutor,declared:GraphContract,binding:ProducerBinding,input:UnmergeInput):Promise<{kind:string;uid:string}> {
 return await withSpan('graph.merge.unmerge',{},async()=>{
 await acquireGraphWriteLock(tx);requireProducerAction(binding,MERGE_ACTION);const capability=requireWriteCapability(tx),contract=withAssertionContract(declared);
 requirePublicationBinding(tx,contract,binding,capability.context);
 if(binding.sourceUid!==capability.sourceUid||binding.principalUid!==capability.principalUid)throw new Error(`${WHERE}: SOURCE_FORBIDDEN unmerge principal`);
 if(!input.reason||!input.evidence.length)throw new Error(`${WHERE}: EVIDENCE_INVALID unmerge needs reason and evidence`);
 const record=(await readKindAssertions(tx,'vertex','system.merge',['state'],{contract,contexts:[capability.context],subjectUids:[input.mergeUid]}))[0];
 if(record?.values.state!=='ACTIVE')throw new Error(`${WHERE}: REVISION_CONFLICT merge is not active`);
 const links=(await tx.query<Member>(`SELECT target.id,target.uid::text,k.name AS kind,target.identity_scope::text AS scope FROM edge e JOIN entity ek ON ek.id=e.entity_id JOIN node target ON target.id=e.to_node JOIN entity k ON k.id=target.entity_id WHERE e.from_node=$1::bigint AND ek.name='system.merge-member' ORDER BY target.id FOR UPDATE OF target`,[record.id])).rows;
 for(const member of links){requireProducerBinding(tx,contract,binding,capability.context,'vertex',member.kind,[],undefined,undefined,MERGE_ACTION);await requireAssertionScope(tx,contract,capability,{sort:'vertex',subjectId:String(member.id)},capability.context);}
 const survivor=(await tx.query<{id:number}>(`SELECT graph_merge_target($1::bigint,$2::bigint) AS id`,[links[0]!.id,capability.context])).rows[0]!.id;
 const revision=record.selectedAssertions.find(a=>a.property==='state')!.recordedSequence;
 const edits=(await tx.query<{uid:string;direction:null|'from'|'to'}>(`WITH RECURSIVE layers AS (
 SELECT c.id,c.parent,c.parent_recorded_seq,NULL::bigint AS cutoff FROM context c WHERE c.id=$4::bigint
 UNION ALL SELECT c.id,c.parent,c.parent_recorded_seq,least(l.cutoff,l.parent_recorded_seq) FROM context c JOIN layers l ON c.id=l.parent
 ) SELECT n.uid::text,endpoint.direction FROM assertion a JOIN node n ON n.id=a.assertion_id JOIN layers layer ON layer.id=a.context_id AND (layer.cutoff IS NULL OR a.recorded_sequence<=layer.cutoff) LEFT JOIN assertion_vertex_subject av ON av.assertion_id=a.assertion_id LEFT JOIN edge subject ON subject.id=av.subject_edge_id LEFT JOIN assertion_edge_subject ae ON ae.assertion_id=a.assertion_id LEFT JOIN edge relation ON relation.id=ae.edge_id JOIN entity subject_kind ON subject_kind.id=coalesce(relation.entity_id,(SELECT entity_id FROM node WHERE id=subject.to_node)) CROSS JOIN LATERAL (SELECT NULL::text AS direction WHERE (subject.to_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(subject.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp())=$1::bigint AND graph_assertion_target(subject.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp())<>graph_merge_target(subject.to_node,$4::bigint))) UNION ALL SELECT 'from' WHERE (relation.from_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(relation.from_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'from')=$1::bigint AND graph_assertion_target(relation.from_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'from')<>graph_merge_target(relation.from_node,$4::bigint))) UNION ALL SELECT 'to' WHERE (relation.to_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(relation.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'to')=$1::bigint AND graph_assertion_target(relation.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'to')<>graph_merge_target(relation.to_node,$4::bigint)))) endpoint WHERE $1::bigint IS NOT NULL AND a.recorded_at<=clock_timestamp() AND subject_kind.name NOT LIKE 'system.%' AND NOT (subject_kind.name=ANY($6::text[])) AND NOT (av.assertion_id IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_to_recordset($7::jsonb) identity_field(kind text,property text) WHERE identity_field.kind=subject_kind.name AND identity_field.property=a.property)) AND ((subject.to_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(subject.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp())=$1::bigint AND graph_assertion_target(subject.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp())<>graph_merge_target(subject.to_node,$4::bigint))) OR (relation.from_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(relation.from_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'from')=$1::bigint AND graph_assertion_target(relation.from_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'from')<>graph_merge_target(relation.from_node,$4::bigint))) OR (relation.to_node=graph_merge_target($5::bigint,$4::bigint,a.valid_from,a.recorded_at) OR (graph_assertion_target(relation.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'to')=$1::bigint AND graph_assertion_target(relation.to_node,a.assertion_id,$4::bigint,clock_timestamp(),clock_timestamp(),'to')<>graph_merge_target(relation.to_node,$4::bigint)))) AND a.recorded_sequence>$2::bigint AND NOT EXISTS(SELECT 1 FROM edge own JOIN edge merged ON own.to_node=merged.to_node JOIN entity ok ON ok.id=own.entity_id AND ok.name='system.assertion-operation' JOIN entity mk ON mk.id=merged.entity_id AND mk.name='system.assertion-operation' JOIN node state ON state.uid=$3::uuid WHERE own.from_node=a.assertion_id AND (merged.from_node=state.id OR EXISTS(SELECT 1 FROM assertion_vertex_subject ms JOIN edge me ON me.id=ms.subject_edge_id JOIN node mn ON mn.id=me.to_node JOIN entity mt ON mt.id=mn.entity_id AND mt.name='system.merge' WHERE ms.assertion_id=merged.from_node)))`,[survivor,revision.toString(),record.selectedAssertions.find(a=>a.property==='state')!.id,capability.context,links[0]!.id,contract.vertex.flatMap(kind=>(kind.keyEdges??[]).map(role=>role.edge)),JSON.stringify(contract.vertex.flatMap(kind=>kind.key.map(property=>({kind:kind.name,property}))))])).rows;
 const allocations=input.allocations??[];
 if(new Set(allocations.map(a=>JSON.stringify([a.assertionUid,a.direction??null]))).size!==allocations.length||allocations.some(a=>!edits.some(edit=>edit.uid===a.assertionUid&&edit.direction===(a.direction??null))||!links.some(member=>member.uid===a.memberUid)))throw new Error(`${WHERE}: SCHEMA_INVALID allocation must name a later assertion and original member`);
 if(edits.some(edit=>!allocations.some(a=>a.assertionUid===edit.uid&&(a.direction??null)===edit.direction))){const uid=newUid();await save(tx,contract,'system.merge-question',uid,{state:'OPEN',reason:'Explicit allocation required: '+input.reason},[{kind:'system.merge-question-merge',target:{kind:'system.merge',key:{},uid:input.mergeUid}},...links.map(member=>({kind:'system.merge-question-member',target:{kind:member.kind,key:{},uid:member.uid}}))],input.evidence);return {kind:'system.merge-question',uid};}
 for(const allocation of allocations){const member=links.find(member=>member.uid===allocation.memberUid)!;await save(tx,contract,'system.merge-allocation',newUid(),allocation.direction?{direction:allocation.direction}:{},[{kind:'system.merge-allocation-merge',target:{kind:'system.merge',key:{},uid:input.mergeUid}},{kind:'system.merge-allocation-assertion',target:{kind:'system.assertion',key:{},uid:allocation.assertionUid}},{kind:'system.merge-allocation-member',target:{kind:member.kind,key:{},uid:member.uid}}],input.evidence);}
 const retained=links.find(member=>Number(member.id)===Number(survivor));
 const freshAlias=retained===undefined?undefined:links.find(member=>member.uid!==retained.uid
  &&keyTransitionUid(retained.uid,member.uid,capability.context)===input.mergeUid);
 if(freshAlias!==undefined&&edits.length===0){
  // Unlike an ordinary losing member, a transition alias was born with this journal.
  // Before any later edits, undo its existence along with its membership.
  const {binding:internal}=await startupBinding(tx,contract,'system.merges',undefined,capability.operationUid);
  try{
   bindWriteCapability(tx,{...internal,context:capability.context,principalUid:capability.principalUid,
    permissions:[{kind:freshAlias.kind,properties:['$exists'],assert:false,retractOwn:true}]});
   await writeAssertion(tx,contract,{sort:'vertex',kind:freshAlias.kind,subjectId:String(freshAlias.id),
    property:'$exists',operation:'retract',evidence:input.evidence},capability.context);
  }finally{bindWriteCapability(tx,capability);}
 }
 await retractMergeSynonyms(tx,contract,input.mergeUid,input.evidence);
 await save(tx,contract,'system.merge',input.mergeUid,{state:'UNDONE' ,reason:input.reason},[],input.evidence);
 await reconcileDisputes(tx,contract,links.flatMap(member=>[{name:'$exists'},...contract.vertex.find(kind=>kind.name===member.kind)!.fields].map(field=>({sort:'vertex' as const,kind:member.kind,subjectId:Number(member.id),property:field.name}))));
 await tx.query('SET CONSTRAINTS ALL IMMEDIATE');await tx.query('SET CONSTRAINTS ALL DEFERRED');return {kind:'system.merge',uid:input.mergeUid};
 });
}
