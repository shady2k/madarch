/** Batch admission counters: decision 0039 items 25–29, ALX-117. */
import {expect,test,spyOn} from 'bun:test';
import * as crypto from 'node:crypto';
import {createHash} from 'node:crypto';
import {type GraphContract,type VertexDraft,type EdgeDraft} from '../src/graph/contract.js';
import {publishGraphDrafts,ensureVertex,writeAssertion,writeAssertions,removeEntity,bindWriteCapability,requireWriteCapability} from '../src/graph/write.js';
import {loadAssertions} from '../src/graph/assertion-read.js';
import {createTestDatabaseOwner} from './test-database.js';

const labels={en:{out:'to',in:'from'},ru:{out:'to',in:'from'}};
const contract:GraphContract={vertex:[
 {name:'batch.repository',table:'unused_repository',key:['name'],fields:[{name:'name',type:'text'}],capability:'fixture'},
 {name:'batch.file',table:'unused_file',key:['path'],keyEdges:[{role:'repository',edge:'batch.parent',direction:'from',onDelete:'restrict'}],fields:[{name:'path',type:'text'},{name:'text',type:'text'},{name:'size',type:'integer'}],capability:'fixture'},
 {name:'batch.snapshot',table:'unused_snapshot',key:['digest'],fields:[{name:'digest',type:'text'},{name:'content',type:'text'}],evidence:{immutable:true,digestField:'digest',contentField:'content',digestAlgorithm:'sha256'},capability:'fixture'},
],edge:[
 {name:'batch.parent',from:['batch.file'],to:['batch.repository'],fields:[],repeats:false,cardinality:{from:'many',to:'one'},labels,capability:'fixture'},
 {name:'batch.related',from:['batch.file'],to:['batch.repository'],fields:[],repeats:false,cardinality:{from:'many',to:'many'},labels,capability:'fixture'},
],dictionary:[]};
const producer={producer:'fixture',producerVersion:'1'};
const repository={kind:'batch.repository',key:{name:'example'}};
const content='immutable snapshot';
const snapshot={kind:'batch.snapshot',key:{digest:createHash('sha256').update(content).digest('hex')}};
async function measure(count:number){
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  const uid=await owner.transaction('write',async tx=>{
   await publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer},{...snapshot,values:{content},...producer}],removals:[]});
   return (await ensureVertex(tx,contract,repository)).uid;
  });
  const vertices:VertexDraft[]=Array.from({length:count},(_,i)=>({kind:'batch.file',key:{path:`file-${i}`},keyEdges:{repository},values:{text:`[[uid:${uid}]]`,size:i},evidence:[{target:snapshot,locator:{start:0,end:content.length}}],...producer}));
  const edges:EdgeDraft[]=vertices.map(from=>({kind:'batch.related',from,to:repository,...producer}));
  const run=()=>owner.transaction('write',async tx=>{
   const before=Number((await tx.query<{count:string}>('SELECT count(*)::text AS count FROM assertion')).rows[0]!.count);
   const query=tx.query.bind(tx);let statements=0;
   tx.query=async(sql,values)=>{statements++;return query(sql,values);};
   try{await publishGraphDrafts(tx,contract,{vertices,edges,removals:[]});}finally{tx.query=query;}
   const after=Number((await tx.query<{count:string}>('SELECT count(*)::text AS count FROM assertion')).rows[0]!.count);
   return {statements,added:after-before};
  });
  const first=await run();
  const repeat=await run();
  return {first:first.statements,repeat:repeat.statements,added:repeat.added};
 }finally{await owner.close();}
}
test('ALX-117: 10 and 100 evidenced files have constant publication statements, including repeats',async()=>{
 const ten=await measure(10),hundred=await measure(100);
 console.log('ALX-117 counters',JSON.stringify({ten,hundred}));
 // Phase bound: lock + catalogue + identities/parents + node insert + ordered lock (5),
 // edge insert/read (2), endpoint activity (1), scope (1), streams (1), immutable
 // values/content (1), assertion CTE (1), seven typed value tables (7), repeat
 // lineage (1), evidence/mentions insert (1). Total 21; no array slicing allowance.
 // ALX-117 holds that the count is independent of the file count (10 and 100 agree) and
 // that a repeat adds no statements beyond the first publication. That the assertion-insert
 // CTE is skipped entirely on empty fresh rows is checked by test/empty-publication-phases.test.ts.
 expect(ten.first).toBeLessThanOrEqual(21);
 expect(hundred.first).toBe(ten.first);
 expect(hundred.repeat).toBe(ten.repeat);
 expect(hundred.repeat).toBeLessThanOrEqual(hundred.first);
 expect(hundred.added).toBe(0);
},120000);

test('ALX-117: a later assertion in one batch wins the slot in recorded order',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer}],removals:[]}));
  const file={kind:'batch.file',key:{path:'same'},keyEdges:{repository},...producer};
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...file,values:{text:'first'}},{...file,values:{text:'last'}}],removals:[]}));
  const rows=await owner.run(tx=>loadAssertions(tx,'vertex','batch.file',['text'],undefined,{validAt:new Date().toISOString(),recordedAt:new Date().toISOString(),contexts:[1]}));
  expect(rows.map(row=>row.value)).toEqual(['first','last']);
  expect(rows.find(row=>row.selected)?.value).toBe('last');
 }finally{await owner.close();}
},30000);

test('ALX-117: JSON null remains a typed JSON value and batch headers share admission time',async()=>{
 const graph:GraphContract={vertex:[{name:'batch.json',table:'unused_json',key:['name'],fields:[{name:'name',type:'text'},{name:'payload',type:'json',nullable:true,schema:{$schema:'https://json-schema.org/draft/2020-12/schema',type:['object','null']}}],capability:'fixture'}],edge:[],dictionary:[]};
 const owner=await createTestDatabaseOwner({graphContract:graph});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,graph,{vertices:[{kind:'batch.json',key:{name:'one'},values:{payload:null},...producer},{kind:'batch.json',key:{name:'two'},values:{payload:{a:1}},...producer}],removals:[]}));
  const rows=await owner.run(tx=>loadAssertions(tx,'vertex','batch.json',['payload']));
  expect(rows.map(row=>row.value)).toEqual([null,{a:1}]);
  const times=await owner.run(tx=>tx.query<{starts:string}>(`SELECT count(DISTINCT a.valid_from)::text AS starts FROM assertion a JOIN assertion_vertex_subject s ON s.assertion_id=a.assertion_id JOIN edge e ON e.id=s.subject_edge_id JOIN node n ON n.id=e.to_node JOIN entity k ON k.id=n.entity_id WHERE k.name='batch.json'`));
  expect(times.rows).toEqual([{starts:'1'}]);
 }finally{await owner.close();}
},30000);

/**
 * The scope a writer holds still decides an evidence reference it names by uid alone: the batch read that resolves
 * the reference gives its kind and key, and the identity and scope checks run on them, without a statement of their
 * own (madarch-59r08; ALX-3203's review kept the check, not only the saving).
 */
test('a scoped writer refuses an evidence target outside its scope, by key as by uid', async () => {
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  const target=await owner.transaction('write',async tx=>{
   await publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer},{...snapshot,values:{content},...producer}],removals:[]});
   const file={kind:'batch.file',key:{path:'scoped-file'},keyEdges:{repository},values:{text:'one',size:1},...producer};
   await publishGraphDrafts(tx,contract,{vertices:[file],edges:[],removals:[]});
   const repositoryUid=(await ensureVertex(tx,contract,repository)).uid;
   const supportUid=(await ensureVertex(tx,contract,snapshot)).uid;
   const fileUid=(await ensureVertex(tx,contract,{kind:'batch.file',key:{path:'scoped-file'},keyEdges:{repository}})).uid;
   const fileId=(await tx.query<{id:string}>('SELECT id::text AS id FROM node WHERE uid=$1::uuid',[fileUid])).rows[0]!.id;
   return {repositoryUid,supportUid,fileId};
  });
  await owner.transaction('write',async tx=>{
   bindWriteCapability(tx,{...requireWriteCapability(tx),scope:target.repositoryUid});
   const evidence:import('../src/graph/contract.js').EvidenceDraft[]=[
    {target:{kind:'batch.snapshot',key:{digest:snapshot.key.digest}}},
    {target:{kind:'batch.snapshot',key:{},uid:target.supportUid}},
   ];
   for(const one of evidence)await expect(writeAssertions(tx,contract,[{sort:'vertex',kind:'batch.file',subjectId:target.fileId,property:'text',operation:'assert',value:'two',evidence:[one]}])).rejects.toThrow('SOURCE_FORBIDDEN');
  });
 }finally{await owner.close();}
},60000);

async function measureStore(size:number,scoped:boolean){
 const graph:GraphContract={...contract,vertex:contract.vertex.map(kind=>kind.name==='batch.snapshot'?{...kind,keyEdges:[{role:'repository',edge:'batch.snapshot-parent',direction:'from' as const,onDelete:'restrict' as const}]}:kind),edge:[...contract.edge,{name:'batch.snapshot-parent',from:['batch.snapshot'],to:['batch.repository'],fields:[],repeats:false,cardinality:{from:'many',to:'one'},labels,capability:'fixture'}]};
 const support={...snapshot,keyEdges:{repository}};
 const owner=await createTestDatabaseOwner({graphContract:graph});
 try{
  const uid=await owner.transaction('write',async tx=>{
   await publishGraphDrafts(tx,graph,{vertices:[{...repository,...producer},{...support,values:{content},...producer}],removals:[]});
   return (await ensureVertex(tx,graph,repository)).uid;
  });
  const file=(i:number):VertexDraft=>({kind:'batch.file',key:{path:`file-${i}`},keyEdges:{repository},values:{text:`[[uid:${uid}]]`,size:i},evidence:[{target:support,locator:{start:0,end:content.length}}],...producer});
  const publish=(vertices:VertexDraft[])=>({vertices,edges:vertices.map(from=>({kind:'batch.related',from,to:repository,...producer})),removals:[]});
  await owner.transaction('write',tx=>publishGraphDrafts(tx,graph,publish(Array.from({length:size},(_,i)=>file(i)))));
  // Both stores are measured in one state. `pg_stat_xact_user_tables` counts the tuples a plan fetches, and the plan
  // follows the store's statistics and its visibility map, which autovacuum refreshes on its own clock: the same
  // 50-file publication reads 1796 rows before and 1856 rows after `VACUUM (ANALYZE)`, so two stores built minutes
  // apart are compared in different states by no change of this code (the runner measured 1796 and 1820 in one run and
  // 1796 in the next). `VACUUM (ANALYZE)` gives both the state a maintained store is in, and it is taken here, at the
  // moment the readings below are made, so the case holds whatever ran before it. The checkpoint comes first because
  // `VACUUM` marks a page all-visible only once that page is older than the last checkpoint: with it, both stores stand
  // in one state and the readings of the same batch are the same numbers.
  await owner.run(async tx=>{await tx.query('VACUUM (ANALYZE)');});
  await owner.run(async tx=>{await tx.query('CHECKPOINT');});
  await owner.run(async tx=>{await tx.query('VACUUM (ANALYZE)');});
  // The counter's blind spot, on the same store: on an all-visible page an index-only scan fetches no heap tuple, and
  // `idx_tup_fetch` counts heap fetches only — so walking every edge reads 0 rows unless index-only scans are off,
  // which is how the measured transaction below runs.
  const blind=async(indexOnly:boolean):Promise<number>=>await owner.transaction('snapshot',async tx=>{
   await tx.query('SET LOCAL enable_seqscan = off');
   await tx.query(`SET LOCAL enable_indexonlyscan = ${indexOnly?'on':'off'}`);
   const rows=async()=>Number((await tx.query<{reads:string}>(`SELECT coalesce(sum(seq_tup_read+idx_tup_fetch),0)::text AS reads FROM pg_stat_xact_user_tables WHERE relname IN ('node','edge')`)).rows[0]!.reads);
   const before=await rows();await tx.query('SELECT count(*) FROM edge');return (await rows())-before;
  });
  const blindCounts={hidden:await blind(true),counted:await blind(false)};
  return await owner.transaction('write',async tx=>{
   if(scoped)bindWriteCapability(tx,{...requireWriteCapability(tx),scope:uid});
   await tx.query('SET LOCAL enable_seqscan = off');
   await tx.query('SET LOCAL enable_indexonlyscan = off');
   // Server counters cover graph identities, attachments, headers and typed values,
   // but not the catalogue or authentication setup outside this invocation.
   const stats=async()=> (await tx.query<{reads:string;inserted:string}>(`SELECT coalesce(sum(seq_tup_read+idx_tup_fetch),0)::text AS reads,coalesce(sum(n_tup_ins) FILTER(WHERE relname='assertion'),0)::text AS inserted FROM pg_stat_xact_user_tables WHERE relname IN ('node','edge','assertion','assertion_vertex_subject','assertion_edge_subject') OR relname ~ '^a_[0-9a-f]{32}$'`)).rows[0]!;
   const before=await stats();const query=tx.query.bind(tx);let statements=0;
   tx.query=async(sql,values)=>{statements++;return query(sql,values);};
   try{await publishGraphDrafts(tx,graph,publish([...Array.from({length:10},(_,i)=>file(size+i)),...Array.from({length:10},(_,i)=>file(i))]));}finally{tx.query=query;}
   const after=await stats();
   return {reads:Number(after.reads)-Number(before.reads),statements,inserted:Number(after.inserted)-Number(before.inserted),blind:blindCounts};
  });
 }finally{await owner.close();}
}
for(const scoped of [false,true])test(`ALX-142: store reads stay equal for 50 and 500 files, scoped=${scoped}`,async()=>{
 const small=await measureStore(50,scoped),large=await measureStore(500,scoped);
 console.log('ALX-142 store counters',JSON.stringify({scoped,small,large}));
 console.log('index-only counter',JSON.stringify({scoped,small:small.blind,large:large.blind}));
 // Unscoped publication skips the scope phase (binding.scope===binding.productUid,
 // src/graph/write.ts:478), so it costs 14 statements; a scoped publication costs one more.
 if(scoped){const unscoped=await measureStore(50,false);console.log('ALX-142 unscoped baseline',JSON.stringify(unscoped));expect(unscoped.statements).toBeGreaterThanOrEqual(14);expect(small.statements).toBe(unscoped.statements+1);expect(large.statements).toBe(unscoped.statements+1);}
 else {expect(small.statements).toBeGreaterThanOrEqual(14);expect(large.statements).toBeGreaterThanOrEqual(14);}
 // Ten fresh files: existence, path, text, size, parent and related edge.
 expect(small.inserted).toBe(60);expect(large.inserted).toBe(60);
 expect(large.statements).toBe(small.statements);
 // The reads follow the batch, never the store.
 //
 // Unscoped, nothing of the walk is filtered by a scope, so the same batch takes the same path on both stores and the
 // two counts are equal exactly: five consecutive runs of this counter read 1799 rows on both stores, every time.
 //
 // Scoped, the walk's `graph_edge_active` filter is evaluated as the planner walks it, and one store's plan fetched 20
 // rows of `edge` where the other's fetched 28: the two stores may not read the same number for the same batch (the
 // runner measured 1796 against 1820, `test shard 2` of run 45867862179 — 1.3%). The bound is that spread with room,
 // and it stays five times below the tenfold growth an O(store) read shows on this store: the presence probes read 13092
 // rows of `edge` there, and the walk with nested loops off read 32310. Five consecutive runs of this counter read 1820
 // rows on both stores here, so the allowance guards the runner's plan difference, never a grown store.
 if(scoped){
  expect(large.reads).toBeLessThanOrEqual(small.reads+Math.ceil(small.reads*0.15));
  // The counter sees store-wide index work on the grown store, which is what index-only scans would hide: `hidden` is
  // the same walk counted with index-only scans on, 0 rows on the 50-file store and 0 on the 500-file one, while
  // `counted` reads 1560 and 15060 — the store's own edge count, growing with it.
  expect({hidden:small.blind.hidden+large.blind.hidden}).toEqual({hidden:0});
  expect(large.blind.counted).toBeGreaterThan(small.blind.counted*5);
 } else expect(large.reads).toBe(small.reads);
},120000);

test('ALX-142: fixed admission phases name the first failing draft within each phase and roll back',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer},{...snapshot,values:{content},...producer}],removals:[]}));
  const ids=await owner.transaction('write',async tx=>{await publishGraphDrafts(tx,contract,{vertices:Array.from({length:5},(_,i)=>({kind:'batch.file',key:{path:`error-${i+1}`},keyEdges:{repository},...producer})),removals:[]});return Promise.all(Array.from({length:5},(_,i)=>ensureVertex(tx,contract,{kind:'batch.file',key:{path:`error-${i+1}`},keyEdges:{repository}})));});
  const counts=()=>owner.run(async tx=>(await tx.query(`SELECT (SELECT count(*) FROM node)::text AS nodes,(SELECT count(*) FROM edge)::text AS edges,(SELECT count(*) FROM assertion)::text AS assertions`)).rows);
  const file=(i:number):VertexDraft=>({kind:'batch.file',uid:ids[i-1]!.uid,key:{path:`error-${i}`},keyEdges:{repository},values:{size:i},...producer});
  const evidence={...file(2),evidence:[{target:snapshot,locator:{start:0,end:content.length+1}}]};
  const absent=(i:number):VertexDraft=>({...file(i),evidence:[{target:{...snapshot,key:{digest:'missing'}},locator:{}}]});
  const cases=[
   {vertices:[file(1),evidence,absent(3),{...file(4),values:{size:'x' as unknown as number}},file(5)],code:'SCHEMA_INVALID',index:4},
   {vertices:[file(1),evidence,absent(3),file(5)],code:'MISSING_ENDPOINT',index:3},
   {vertices:[file(1),evidence,file(5)],code:'EVIDENCE_INVALID',index:2},
   {vertices:[file(1),absent(2),file(3),absent(4),file(5)],code:'MISSING_ENDPOINT',index:2},
  ];
  for(const scenario of cases){const before=await counts();let error='';let refusal:unknown;try{await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:scenario.vertices,removals:[]}));}catch(cause){refusal=cause;error=String(cause);}
   console.log('ALX-142 phase error',scenario.code,scenario.index,error);
   expect(await counts()).toEqual(before);if(scenario.code==='SCHEMA_INVALID')expect(refusal).toMatchObject({code:'SCHEMA_INVALID',path:'/values/size',expected:'integer',actual:'x',retryable:false});else expect(error).toContain(scenario.code);expect(error).toContain('batch.file');expect(error).toContain(ids[scenario.index-1]!.uid);
  }
 }finally{await owner.close();}
},30000);

test('ALX-142: scalar admission uses the transaction instant and handles retraction through the same stream',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer}],removals:[]}));
  await owner.transaction('write',async tx=>{
   const subject=await ensureVertex(tx,contract,repository);
   const first=await writeAssertion(tx,contract,{sort:'vertex',kind:repository.kind,subjectId:subject.nodeId,property:'name',operation:'assert',value:'example'});
   await tx.query('SELECT pg_sleep(0.02)');
   const second=await writeAssertion(tx,contract,{sort:'vertex',kind:repository.kind,subjectId:subject.nodeId,property:'$exists',operation:'assert',value:false});
   const retraction=await writeAssertion(tx,contract,{sort:'vertex',kind:repository.kind,subjectId:subject.nodeId,property:'$exists',operation:'retract'});
   const rows=await tx.query<{uid:string;operation:string;same:boolean}>(`SELECT n.uid::text,a.operation,a.valid_from=date_trunc('milliseconds',transaction_timestamp()) AS same FROM assertion a JOIN node n ON n.id=a.assertion_id WHERE n.uid=ANY($1::uuid[]) ORDER BY a.recorded_sequence`,[[first,second,retraction]]);
   expect(rows.rows.filter(row=>row.uid!==first).map(row=>({operation:row.operation,same:row.same}))).toEqual([{operation:'assert',same:true},{operation:'retract',same:true}]);
  });
 }finally{await owner.close();}
},30000);


test('ALX-142: scalar evidence keeps locator and target admission checks',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer},{...snapshot,values:{content},...producer}],removals:[]}));
  for(const evidence of [{target:snapshot,locator:{start:-1,end:0}},{target:snapshot,locator:{start:2,end:1}},{target:repository,locator:{}}]){
   await expect(owner.transaction('write',async tx=>{
    const subject=await ensureVertex(tx,contract,repository);
    return writeAssertion(tx,contract,{sort:'vertex',kind:repository.kind,subjectId:subject.nodeId,property:'$exists',operation:'assert',value:true,evidence:[evidence]});
   })).rejects.toThrow('EVIDENCE_INVALID');
  }
 }finally{await owner.close();}
},30000);

test('batch publication accepts mentions in a text key and records their backlinks',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  const target=await owner.transaction('write',async tx=>{
   await publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer}],removals:[]});
   return ensureVertex(tx,contract,repository);
  });
  const token=`[[uid:${target.uid}]]`;
  const subject={kind:'batch.repository',key:{name:`😀 ${token}`}};
  const accepted=await owner.transaction('write',async tx=>{
   await publishGraphDrafts(tx,contract,{vertices:[{...subject,...producer}],removals:[]});
   return ensureVertex(tx,contract,subject);
  });
  const backlinks=await owner.run(tx=>tx.query<{property:string;discriminator:string;target:string}>(`
   SELECT a.property,mention.discriminator,target.uid::text AS target
   FROM node n JOIN edge subject ON subject.to_node=n.id
   JOIN entity sk ON sk.id=subject.entity_id AND sk.name='system.assertion-subject'
   JOIN assertion a ON a.assertion_id=subject.from_node
   JOIN edge mention ON mention.from_node=a.assertion_id
   JOIN entity mk ON mk.id=mention.entity_id AND mk.name='system.assertion-mentions'
   JOIN node target ON target.id=mention.to_node WHERE n.uid=$1::uuid`,[accepted.uid]));
  expect(backlinks.rows.map(row=>({property:row.property,occurrence:JSON.parse(row.discriminator),target:row.target}))).toEqual([
   {property:'name',occurrence:{path:'/values/name',start:2,end:2+token.length},target:target.uid},
  ]);
 }finally{await owner.close();}
},30000);

test('ALX-142: malformed mentions retain their structured refusal',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try{
  await expect(owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'batch.file',key:{path:'bad-mention'},keyEdges:{repository},values:{text:'[[uid:bad]]'},...producer}],removals:[]}))).rejects.toMatchObject({code:'SCHEMA_INVALID',retryable:false,actual:'[[uid:bad]]'});
 }finally{await owner.close();}
},30000);

for(const immutable of [false,true])for(const nextTransaction of [false,true])test(`bigint repeats reuse assertions and attach evidence, immutable=${immutable} nextTransaction=${nextTransaction}`,async()=>{
 const graph:GraphContract={vertex:[
  {name:'batch.number',table:'unused_number',key:['name'],fields:[{name:'name',type:'text'},{name:'small',type:'bigint'},{name:'large',type:'bigint'}],...(immutable?{evidence:{immutable:true as const}}:{}),capability:'fixture'},
  ...contract.vertex.filter(kind=>kind.name==='batch.snapshot'),
 ],edge:[],dictionary:[]};
 const owner=await createTestDatabaseOwner({graphContract:graph});
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,graph,{vertices:[{...snapshot,values:{content},...producer}],removals:[]}));
  const publish=(tx:Parameters<typeof publishGraphDrafts>[0],line:number)=>publishGraphDrafts(tx,graph,{vertices:[{kind:'batch.number',key:{name:'one'},values:{small:1,large:'9223372036854775807'},evidence:[{target:snapshot,locator:{start:line-1,end:line}}],...producer}],removals:[]});
  if(nextTransaction){
   await owner.transaction('write',tx=>publish(tx,1));
   await owner.transaction('write',tx=>publish(tx,2));
  }else await owner.transaction('write',async tx=>{await publish(tx,1);await publish(tx,2);});
  const rows=await owner.run(tx=>loadAssertions(tx,'vertex','batch.number',['small','large']));
  for(const property of ['small','large']){
   const held=rows.filter(row=>row.property===property);
   expect(held).toHaveLength(1);
   expect(held[0]!.evidenceAttachments).toHaveLength(2);
   expect(held[0]!.value).toBe(property==='small'?1:'9223372036854775807');
  }
 }finally{await owner.close();}
},30000);

test('absent key-edge parents name the required role', async () => {
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try {
  await expect(owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'batch.file',key:{path:'orphan'},keyEdges:{repository},...producer}],removals:[]}))).rejects.toThrow('REQUIRED_PARENT batch.file.repository');
 } finally {await owner.close();}
},30000);

test('removed key-edge parents name the required role', async () => {
 const graph:GraphContract={vertex:[
  {name:'code.repository',table:'unused_repository',key:['name'],fields:[{name:'name',type:'text'}],capability:'fixture'},
  {name:'probe.referrer',table:'unused_referrer',key:['path'],keyEdges:[{role:'repository',edge:'probe.referrer-repository',direction:'from',onDelete:'restrict'}],fields:[{name:'path',type:'text'}],capability:'fixture'},
 ],edge:[{name:'probe.referrer-repository',from:['probe.referrer'],to:['code.repository'],fields:[],repeats:false,cardinality:{from:'many',to:'one'},labels,capability:'fixture'}],dictionary:[]};
 const owner=await createTestDatabaseOwner({graphContract:graph});
 const parent={kind:'code.repository',key:{name:'r'}};
 try {
  await owner.transaction('write',tx=>publishGraphDrafts(tx,graph,{vertices:[{...parent,...producer}],removals:[]}));
  await owner.transaction('write',tx=>removeEntity(tx,graph,{...parent,producer:'fixture'}));
  await expect(owner.transaction('write',tx=>publishGraphDrafts(tx,graph,{vertices:[{kind:'probe.referrer',key:{path:'x.ts'},keyEdges:{repository:parent},...producer}],removals:[]}))).rejects.toThrow('REQUIRED_PARENT probe.referrer.repository');
 } finally {await owner.close();}
},30000);

test('typed value grouping hashes each slot once rather than each slot times assertions',async()=>{
 const hashes:number[]=[];
 for(const count of [10,100]){
  const owner=await createTestDatabaseOwner({graphContract:contract});
  try{
   await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer}],removals:[]}));
   await owner.transaction('write',async tx=>{
    const original=crypto.createHash; let tableHashes=0;
    const spy=spyOn(crypto,'createHash').mockImplementation(((...args:Parameters<typeof crypto.createHash>)=>{if(new Error().stack?.includes('assertionValueTableName'))tableHashes++;return original(...args);}) as typeof crypto.createHash);
    try{await publishGraphDrafts(tx,contract,{vertices:Array.from({length:count},(_,i)=>({kind:'batch.file',key:{path:`p${i}`},keyEdges:{repository},values:{text:'plain',size:i},...producer})),removals:[]}); hashes.push(tableHashes);}
    finally{spy.mockRestore();}
   });
  }finally{await owner.close();}
 }
 console.log('VALUE_HASHES',hashes);
 expect(hashes[1]).toBe(hashes[0]);
},60_000);

test('shared evidence content is measured once per admission, retaining code-point bounds',async()=>{
 const owner=await createTestDatabaseOwner({graphContract:contract});
 const text='😀\n'; const target={kind:'batch.snapshot',key:{digest:createHash('sha256').update(text).digest('hex')}};
 try{
  await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{...repository,...producer},{...target,values:{content:text},...producer}],removals:[]}));
  for(const count of [2,20]){
   let splits=0;const original=String.prototype.split;
   const spy=spyOn(String.prototype,'split').mockImplementation((function(this:string,separator:string|RegExp,limit?:number){if(String(this)===text&&separator==='\n')splits++;return Reflect.apply(original,this,[separator,limit]) as string[];}) as typeof original);
   try{await owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:Array.from({length:count},(_,i)=>({kind:'batch.file',key:{path:`e-${count}-${i}`},keyEdges:{repository},values:{text:'plain'},evidence:[{target,locator:{end:2,lineEnd:2,digest:target.key.digest}}],...producer})),removals:[]}));}finally{spy.mockRestore();}
   expect(splits).toBe(1);
  }
  await expect(owner.transaction('write',tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'batch.file',key:{path:'bad-bound'},keyEdges:{repository},evidence:[{target,locator:{end:3}}],...producer}],removals:[]}))).rejects.toThrow(':154: EVIDENCE_INVALID locator outside immutable content');
 }finally{await owner.close();}
},60_000);
