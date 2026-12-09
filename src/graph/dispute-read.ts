/** Recorded question state and lineage; no read-time judgement (0039 amendment). */
import type { SqlExecutor } from '../sql-driver.js';
import type { GraphContract } from './contract.js';
import { withAssertionContract, isDisputableProperty, edgeKindPresentSql } from './system-contract.js';
import { loadAssertions, loadAssertionsBatch, vertexAssertionCandidatesSql, type AssertionReadRequest, type StoredAssertion, type AssertionRow, type AssertionSqlSelector } from './assertion-read.js';
import { withSpan } from '../obs/trace.js';
type Selectors = AssertionSqlSelector;
export interface DisputeView {
  readonly id:string; readonly state:'OPEN'|'RESOLVED'|'DISMISSED'; readonly candidates:readonly string[];
  readonly resolution:string|null; readonly supersededResolutions:readonly string[];
  readonly selectedAssertionUid:string|null;
}
function subject(row:AssertionRow):string{return row.subject.type==='vertex'?row.subject.uid:row.subject.id;}
async function links(tx:SqlExecutor,uid:string,kind:string,selectors?:Selectors):Promise<string[]>{
 return await withSpan('graph.dispute.links',{},async()=>{
 const found=(await tx.query<{uid:string;id:number}>(`SELECT target.uid::text AS uid,e.id FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node origin ON origin.id=e.from_node JOIN node target ON target.id=e.to_node WHERE origin.uid=$1::uuid AND k.name=$2 ORDER BY target.uid::text COLLATE "C"`,[uid,kind])).rows;
 if(selectors===undefined)return found.map(row=>row.uid);
 const assertions=await loadAssertions(tx,'edge',kind,['$exists'],found.map(row=>Number(row.id)),selectors);
 return found.filter(row=>assertions.some(assertion=>assertion.subjectId===Number(row.id)&&assertion.selected&&assertion.value===true)).map(row=>row.uid);
 });
}
const questionProperties=['segment_from','segment_to','state'];
const lineageKinds=['system.dispute-anchor','system.dispute-question-resolution','system.dispute-supersedes','system.resolution-assertion','system.dispute-candidate'];
type Lineage = { origin:string; uid:string; id:number; kind:string };
/** One snapshot's recorded question fields and lineage, shared by every requested slot. */
async function disputeSnapshot(tx:SqlExecutor,selectors:Selectors,requests:readonly AssertionReadRequest[]=[],questionIds?:readonly number[]) {
 return await withSpan('graph.dispute.snapshot',{},async()=>{
 // A scoped snapshot reads the lineage of the questions it was given and of their resolutions, never the store's
 // whole dispute history: a read of a few subjects must not load every dispute ever recorded (madarch-47vw.8).
 const edges = questionIds === undefined
  ? 'FROM edge e JOIN entity k ON k.id=e.entity_id'
  : `FROM (
    SELECT id FROM unnest($2::bigint[]) question(id)
    UNION SELECT to_node FROM edge
    WHERE from_node=ANY($2::bigint[]) AND entity_id=(SELECT id FROM entity WHERE name='system.dispute-question-resolution')
  ) picked CROSS JOIN LATERAL (SELECT * FROM edge WHERE from_node=picked.id OFFSET 0) e JOIN entity k ON k.id=e.entity_id`;
 const lineage=(await tx.query<Lineage>(`
   SELECT origin.uid::text AS origin,target.uid::text AS uid,e.id,k.name AS kind
   ${edges} JOIN node origin ON origin.id=e.from_node JOIN node target ON target.id=e.to_node
   WHERE k.name=ANY($1::text[]) ORDER BY target.uid::text COLLATE "C"`,
   [lineageKinds,...(questionIds===undefined?[]:[questionIds])])).rows;
 const batches=await loadAssertionsBatch(tx,[...requests,{sort:'vertex',kind:'system.dispute-question',properties:questionProperties,...(questionIds===undefined?{}:{subjectIds:questionIds})},...lineageKinds.map(kind=>({sort:'edge' as const,kind,properties:['$exists'],subjectIds:lineage.filter(link=>link.kind===kind).map(link=>Number(link.id))}))],selectors);
 const questions=new Map<string,Record<string,unknown>>();
 for(const row of batches[requests.length]!){const uid=subject(row),fields=questions.get(uid)??{};if(row.selected)fields[row.property]=row.value;questions.set(uid,fields);}
 const visible=new Set(batches.slice(requests.length+1).flat().filter(row=>row.selected&&row.value===true).map(row=>row.subjectId));
 const linked=new Map<string,string[]>();
 for(const link of lineage){if(!visible.has(Number(link.id)))continue;const key=JSON.stringify([link.origin,link.kind]);const values=linked.get(key)??[];values.push(link.uid);linked.set(key,values);}
 const links=(uid:string,kind:string)=>linked.get(JSON.stringify([uid,kind]))??[];
 const read=(rows:readonly StoredAssertion[]):DisputeView|null=>{
  for(const [id,fields] of questions){
   const anchor=links(id,'system.dispute-anchor')[0];if(!rows.some(row=>row.id===anchor)||fields['state']===undefined)continue;
   const history=links(id,'system.dispute-question-resolution');
   const superseded=new Set(history.flatMap(uid=>links(uid,'system.dispute-supersedes')));
   const resolution=fields['state']==='RESOLVED'?(history.find(uid=>!superseded.has(uid))??null):null;
   return {id,state:fields['state'] as DisputeView['state'],candidates:links(id,'system.dispute-candidate'),resolution,supersededResolutions:history.filter(uid=>uid!==resolution),selectedAssertionUid:resolution===null?null:links(resolution,'system.resolution-assertion')[0]??null};
  }
  return null;
 };
 return {batches:batches.slice(0,requests.length),read};
 });
}
/** Read persisted judgement at the requested bitemporal snapshot. */
export async function readDispute(tx:SqlExecutor,_contract:GraphContract,rows:readonly StoredAssertion[],selectors:Selectors,snapshot?:Awaited<ReturnType<typeof disputeSnapshot>>):Promise<DisputeView|null>{
 return (snapshot??await disputeSnapshot(tx,selectors)).read(rows);
}
export interface DisputeSlot {
 readonly sort:'vertex'|'edge'; readonly kind:string; readonly subjectId:number; readonly property:string; readonly language:string|null;
 readonly rows:readonly StoredAssertion[]; readonly dispute:DisputeView;
}
/**
 * The slots a caller may disturb, optionally narrowed to the subjects it reads: `scope.vertex` and `scope.edge` are the
 * subject ids of one read, and a scoped read touches neither the anchors nor the question lineage of any other subject.
 */
export interface DisputeSlotScope {readonly vertex?:readonly number[];readonly edge?:readonly number[];readonly hasMerges?:boolean}
/** One anchored slot: its question ids are the lineage a scoped snapshot needs, and nothing beyond them. */
type AnchorRow={sort:'vertex'|'edge';kind:string;subject_id:number;property:string;language:string|null;question_ids:readonly number[]};
/** Every anchored slot of the store, for a read that asks for all subjects. */
const anchoredSlotsSql = (where = '') => `WITH anchors AS MATERIALIZED (
   SELECT DISTINCT anchor.from_node AS question_id,a.assertion_id,a.property,a.language
   FROM edge anchor
   CROSS JOIN LATERAL (
     SELECT assertion_id,property,language FROM assertion WHERE assertion_id=anchor.to_node OFFSET 0
   ) a
   WHERE anchor.entity_id=(SELECT id FROM entity WHERE name='system.dispute-anchor')
  ), slots AS (
   SELECT 'vertex'::text AS sort,k.name AS kind,graph_assertion_target(n.id,a.assertion_id,$1::bigint,$2::timestamptz,$3::timestamptz) AS subject_id,n.id AS original_subject_id,a.property,a.language,a.question_id
   FROM anchors a CROSS JOIN LATERAL (
     SELECT subject_edge_id FROM assertion_vertex_subject WHERE assertion_id=a.assertion_id OFFSET 0
   ) attachment
   JOIN edge subject_edge ON subject_edge.id=attachment.subject_edge_id
   JOIN node n ON n.id=subject_edge.to_node JOIN entity k ON k.id=n.entity_id
   UNION ALL
   SELECT 'edge'::text AS sort,k.name AS kind,e.id AS subject_id,e.id AS original_subject_id,a.property,a.language,a.question_id
   FROM anchors a CROSS JOIN LATERAL (
     SELECT edge_id FROM assertion_edge_subject WHERE assertion_id=a.assertion_id OFFSET 0
   ) attachment
   JOIN edge e ON e.id=attachment.edge_id JOIN entity k ON k.id=e.entity_id
  ) SELECT sort,kind,subject_id,property,language,array_agg(DISTINCT question_id ORDER BY question_id) AS question_ids
  FROM slots ${where} GROUP BY sort,kind,subject_id,property,language`;
/**
 * The same slots narrowed to one read's subjects. The walk starts at the requested subjects' own assertion attachments and
 * probes the anchor index for each attached assertion, so the store's unrelated anchor history is never read
 * (madarch-47vw.8). The attachments are exactly the rows the read loads, so its subject ids are the read's subjects; a
 * merge allocation still projects the slot the way `graph_assertion_target` judges the rows themselves.
 */
export function scopedDisputeAnchorsSql(vertexIds: string, edgeIds: string, hasMerges: boolean): string {
 const vertexAssertions=hasMerges ? vertexAssertionCandidatesSql(vertexIds) : `SELECT own.assertion_id
    FROM (${vertexIds}) wanted
    JOIN edge asked ON asked.to_node=wanted.id AND asked.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
    CROSS JOIN LATERAL (SELECT assertion_id FROM assertion_vertex_subject WHERE subject_edge_id=asked.id OFFSET 0) own`;
 return `SELECT 'vertex'::text AS sort,subject.to_node AS subject_id,own.assertion_id,anchor.from_node AS question_id
    FROM (${vertexAssertions}) own
    JOIN assertion_vertex_subject attachment USING (assertion_id) JOIN edge subject ON subject.id=attachment.subject_edge_id
    CROSS JOIN LATERAL (SELECT from_node FROM edge WHERE to_node=own.assertion_id AND entity_id=(SELECT id FROM entity WHERE name='system.dispute-anchor') OFFSET 0) anchor
   UNION ALL
   SELECT 'edge'::text AS sort,wanted.id AS subject_id,own.assertion_id,anchor.from_node AS question_id
    FROM (${edgeIds}) wanted
    CROSS JOIN LATERAL (SELECT assertion_id FROM assertion_edge_subject WHERE edge_id=wanted.id OFFSET 0) own
    CROSS JOIN LATERAL (SELECT from_node FROM edge WHERE to_node=own.assertion_id AND entity_id=(SELECT id FROM entity WHERE name='system.dispute-anchor') OFFSET 0) anchor`;
}

const scopedSlotsSql=(hasMerges:boolean)=>`WITH anchors AS MATERIALIZED (
    SELECT * FROM (${scopedDisputeAnchorsSql('SELECT unnest($4::bigint[]) AS id','SELECT unnest($5::bigint[]) AS id',hasMerges)}) scoped
    WHERE ${edgeKindPresentSql('system.dispute-anchor')}
  ), slots AS (
   SELECT anchors.sort,k.name AS kind,graph_assertion_target(n.id,a.assertion_id,$1::bigint,$2::timestamptz,$3::timestamptz) AS subject_id,a.property,a.language,anchors.question_id
    FROM anchors JOIN assertion a ON a.assertion_id=anchors.assertion_id JOIN node n ON n.id=anchors.subject_id JOIN entity k ON k.id=n.entity_id WHERE anchors.sort='vertex'
   UNION ALL
   SELECT anchors.sort,k.name AS kind,e.id AS subject_id,a.property,a.language,anchors.question_id
    FROM anchors JOIN assertion a ON a.assertion_id=anchors.assertion_id JOIN edge e ON e.id=anchors.subject_id JOIN entity k ON k.id=e.entity_id WHERE anchors.sort='edge'
  ) SELECT sort,kind,subject_id,property,language,array_agg(DISTINCT question_id) AS question_ids FROM slots GROUP BY sort,kind,subject_id,property,language`;
/** Read the persisted question state and lineage once for every anchored slot. */
export async function listDisputeSlots(tx:SqlExecutor,declared:GraphContract,selectors:Selectors,scope?:DisputeSlotScope):Promise<readonly DisputeSlot[]> {
 return await withSpan('graph.dispute.slots',{},async()=>{
  const contract=withAssertionContract(declared);const result:DisputeSlot[]=[];
  // For a broad read, start from the anchor index and only then intersect with the scope.
  const broad = (scope?.vertex?.length ?? 0) + (scope?.edge?.length ?? 0) > 1024;
  const hasMerges = scope?.hasMerges !== false;
  const vertex = hasMerges ? 'subject_id' : 'original_subject_id';
  const sql = scope === undefined ? anchoredSlotsSql() : broad
   ? anchoredSlotsSql(`WHERE (sort='vertex' AND ${vertex}=ANY($4::bigint[])) OR (sort='edge' AND subject_id=ANY($5::bigint[]))`)
   : scopedSlotsSql(hasMerges);
  const anchored=(await tx.query<AnchorRow>(sql,
   scope===undefined?[selectors.contexts?.[0]??1,selectors.validAt,selectors.recordedAt]:[selectors.contexts?.[0]??1,selectors.validAt,selectors.recordedAt,scope.vertex??[],scope.edge??[]])).rows.map(row=>({...row,subject_id:Number(row.subject_id),question_ids:row.question_ids.map(Number)}));
  const groups=new Map<string,{sort:'vertex'|'edge';kind:string;properties:Set<string>;subjects:Set<number>;slots:typeof anchored}>();
  for(const anchor of anchored){
   if(scope!==undefined && hasMerges && anchor.sort==='vertex' && !scope.vertex?.includes(anchor.subject_id))continue;
   const definition=contract[anchor.sort].find(kind=>kind.name===anchor.kind);
   if(!definition||!isDisputableProperty(anchor.sort,anchor.kind,anchor.property)||('key'in definition&&definition.key.includes(anchor.property)))continue;
   const key=JSON.stringify([anchor.sort,anchor.kind]);let group=groups.get(key);
   if(!group){group={sort:anchor.sort,kind:anchor.kind,properties:new Set(),subjects:new Set(),slots:[]};groups.set(key,group);}
   group.properties.add(anchor.property);group.subjects.add(Number(anchor.subject_id));group.slots.push(anchor);
  }
  if(groups.size===0)return result;
  const requested=[...groups.values()];
  // Only questions anchored at a requested slot can affect its selection.
  const questions = [...new Set(requested.flatMap(group => group.slots.flatMap(slot => slot.question_ids)))];
  const snapshot=await disputeSnapshot(tx,{...selectors,projectMergedSubjects:true},requested.map(group=>({sort:group.sort,kind:group.kind,properties:[...group.properties],subjectIds:[...group.subjects]})),questions);
  for(const [index,group] of requested.entries()){
   const all=snapshot.batches[index]!;
   for(const anchor of group.slots){
    const rows=all.filter(row=>row.subjectId===Number(anchor.subject_id)&&row.property===anchor.property&&row.language===anchor.language);const dispute=await readDispute(tx,contract,rows,selectors,snapshot);
    if(dispute)result.push({sort:group.sort,kind:group.kind,subjectId:Number(anchor.subject_id),property:anchor.property,language:anchor.language,rows,dispute});
   }
  }
  return result;
 });
}

/** Load the ordinary assertion created by a resolution. */
export async function loadResolutionAssertion(tx:SqlExecutor,_contract:GraphContract,uid:string,rows:readonly StoredAssertion[],selectors:Selectors):Promise<StoredAssertion|null> {
 const assertionUid=(await links(tx,uid,'system.resolution-assertion',selectors))[0];
 return rows.find(row=>row.id===assertionUid)??null;
}
