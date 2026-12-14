import {expect,test} from 'bun:test';
import { SQL_TRANSACTION_KINDS } from '../src/sql-driver.js';
import {bindTestWriteCapability} from './write-capability-fixture.js';
import {pinContext} from '../src/graph/context.js';
import {generatedTableName,type GraphContract} from '../src/graph/contract.js';
import {withAssertionContract} from '../src/graph/system-contract.js';
import {publishGraphDrafts,writeAssertion} from '../src/graph/write.js';
import {activateGraphProducer,bindGraphProducer} from '../src/graph/producer-binding.js';
import {bindIdentityAliases,duplicateCandidates,resolveDuplicate,unmerge} from '../src/graph/merges.js';
import {reconcileDisputes} from '../src/graph/disputes.js';
import {listDisputeSlots} from '../src/graph/dispute-read.js';
import {readKindAssertions,readKindsAssertions} from '../src/graph/records.js';
import {contract,fixture,productContract} from './dispute-merge-fixture.js';
async function expectNoKeyAllocations(owner:import('../src/adapters/database-owner.js').DatabaseOwner){
 const keys=await owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>tx.query(`SELECT a.assertion_id FROM edge allocation JOIN entity kind ON kind.id=allocation.entity_id AND kind.name='system.merge-allocation-assertion' JOIN assertion a ON a.assertion_id=allocation.to_node WHERE a.property='name'`));
 expect(keys.rows).toHaveLength(0);
}
test.each(['subjectIds','subjectUids','subjectKeys'] as const)('readKindsAssertions resolves %s to the survivor with an existing system.merge',async filter=>{
 const f=await fixture();try{
 const [survivor,alias]=[...f.rows].sort((a,b)=>a.id-b.id);
 const merge={kind:'system.merge',key:{},uid:crypto.randomUUID()};
 await f.owner.transaction(SQL_TRANSACTION_KINDS.write,async tx=>{
  await bindTestWriteCapability(tx,contract);
  await publishGraphDrafts(tx,contract,{vertices:[{...merge,values:{state:'ACTIVE',reason:'Same entity checked'},evidence:f.input.evidence,producer:'fixture',producerVersion:'1'}],edges:[
   ...[survivor!,alias!].map(row=>({kind:'system.merge-member',from:merge,to:{kind:'sample',key:{},uid:row.uid},discriminator:row.uid,producer:'fixture',producerVersion:'1'})),
   {kind:'system.merge-survivor',from:merge,to:{kind:'sample',key:{},uid:survivor!.uid},discriminator:survivor!.uid,producer:'fixture',producerVersion:'1'},
  ],removals:[]});
 });
 await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>{
  const at=(await tx.query<{at:string}>('SELECT transaction_timestamp()::text AS at')).rows[0]!.at;
  for(const times of [{},{validAt:at,recordedAt:at}]){
   const subject = filter === 'subjectIds' ? {subjectIds:[alias!.id]}
     : filter === 'subjectUids' ? {subjectUids:[alias!.uid]}
     : {subjectKeys:[{name:alias!.values.name}]};
   const batches=await readKindsAssertions(tx,[{sort:'vertex',kind:'sample',fields:['note'],...subject}],{contract,contexts:[1],...times});
   expect(batches).toHaveLength(1);
   expect(batches[0]).toHaveLength(1);
   expect(batches[0]![0]!.id).toBe(survivor!.id);
   expect(batches[0]![0]!.uid).toBe(survivor!.uid);
   expect(batches[0]![0]!.assertions.filter(assertion=>assertion.property==='note').map(assertion=>assertion.value).sort()).toEqual(['one','two']);
  }
 });
 }finally{await f.owner.close();}
});
test('a verified key transition keeps previous addresses and accepts edits through both keys', async () => {
 const usage = {...productContract.edge[0]!,name:'uses',from:['other'],to:['sample'],
  cardinality:{from:'many' as const,to:'many' as const}};
 const product = {...productContract,edge:[...productContract.edge,usage]};
 const legacy=withAssertionContract({...product,vertex:product.vertex.map(kind=>kind.name==='sample'
  ? {...kind,fields:[...kind.fields,{name:'identifier',type:'text',nullable:true}]} : kind)});
 const f=await fixture(legacy);
 try {
  const {prepareGraphSchema}=await import('../src/adapters/schemas/graph.js');
  const {keyUid}=await import('../src/graph/uid.js');
  const next=withAssertionContract({...product,vertex:product.vertex.map(kind=>kind.name==='sample'
   ? {...kind,key:['identifier'],fields:[...kind.fields,{name:'identifier',type:'text'}]} : kind)});
  const row=f.rows.find(row=>row.values.note==='one')!;
  const second=f.rows.find(legacy=>legacy.id!==row.id)!;
  const scope=await f.owner.transaction('snapshot',async tx=>(await tx.query<{scope:string}>(
   'SELECT identity_scope::text AS scope FROM node WHERE id=$1::bigint',[row.id])).rows[0]!.scope);
  const uid=(identifier:string)=>keyUid(keyUid('madarch.catalogue.kind',['sample']),[scope,JSON.stringify(identifier)]);
  const alias={kind:'sample',key:{identifier:'stable-one'},uid:uid('stable-one')};
  const target={id:String(row.id),uid:row.uid,key:{name:'one'},scope};
  const pair={alias,target};
  await f.owner.transaction('write',async tx=>{
   await bindTestWriteCapability(tx,legacy);
   await publishGraphDrafts(tx,legacy,{vertices:[{kind:'sample',key:{name:'two'},
    values:{identifier:'different'},producer:'fixture',producerVersion:'1'}],removals:[],
    edges:[{kind:'uses',from:{kind:'other',key:{name:'parent'}},to:{kind:'sample',key:{name:'one'}},
     producer:'fixture',producerVersion:'1',evidence:f.input.evidence}]});
  });
  const inbound=await f.owner.transaction('snapshot',tx=>readKindAssertions(tx,'edge','uses',[],
   {contract:legacy,edgeEndpoints:{direction:'to',ids:[row.id]}}));
  expect(inbound).toHaveLength(1);
  await prepareGraphSchema(f.owner,next);
  const resolver=bindGraphProducer(f.owner,next,{principal:f.resolver.principal,vertices:{sample:['note']},edges:{},actions:['assert','merge']});
  const write=(address:{key:Record<string,string>;uid?:string},note:string)=>f.owner.transaction('write',async tx=>{
   await activateGraphProducer(tx,next,resolver);
   await publishGraphDrafts(tx,next,{vertices:[{kind:'sample',...address,values:{note},producer:'fixture',producerVersion:'1'}],removals:[]});
  });
  const migrate=(rows:Parameters<typeof bindIdentityAliases>[3])=>f.owner.transaction('write',tx=>
   bindIdentityAliases(tx,next,resolver,rows,f.input.reason,f.input.evidence));
  const counts=()=>f.owner.transaction('snapshot',async tx=>(await tx.query(
   'SELECT (SELECT count(*) FROM node) AS nodes,(SELECT count(*) FROM assertion) AS assertions')).rows);
  await expect(write({key:{},uid:row.uid},'must fail')).rejects.toThrow('IMMUTABLE_KEY');
  const before=await counts();
  await expect(migrate([pair,{alias:{...alias,key:{identifier:'stable-two'},uid:uid('stable-two')},
   target:{id:String(second.id),uid:second.uid,key:{name:'two'},scope:crypto.randomUUID()}}])).rejects.toThrow('scope changed');
  expect(await counts()).toEqual(before);
  await expect(migrate([pair,{alias:{...alias,key:{identifier:'stable-two'},uid:uid('stable-two')},
   target:{id:String(second.id),uid:second.uid,key:{name:'two'},scope}}])).rejects.toThrow('IMMUTABLE_KEY');
  expect(await counts()).toEqual(before);
  expect(await migrate([pair])).toBe(1);
  const bound=await counts();
  expect(await migrate([pair])).toBe(0);
  expect(await counts()).toEqual(bound);
  await expect(migrate([{...pair,alias:{...alias,key:{identifier:'ambiguous'},uid:uid('ambiguous')}}])).rejects.toThrow('IMMUTABLE_KEY');
  expect(await counts()).toEqual(bound);
  const rollbackAlias={...alias,key:{identifier:'different'},uid:uid('different')};
  expect(await migrate([{alias:rollbackAlias,target:{id:String(second.id),uid:second.uid,key:{name:'two'},scope}}])).toBe(1);
  const mergeUid=keyUid('system.merge.key-transition',[second.uid,rollbackAlias.uid,'1']);
  expect((await f.owner.transaction('write',async tx=>{
   await activateGraphProducer(tx,next,resolver);
   return unmerge(tx,next,resolver,{mergeUid,reason:'Rollback before writes',evidence:f.input.evidence});
  })).kind).toBe('system.merge');
  const rolledBack=await f.owner.transaction('snapshot',tx=>readKindAssertions(tx,'vertex','sample',[],
   {contract:next,subjectKeys:[rollbackAlias.key]}));
  expect(rolledBack).toEqual([]);
  await write({key:{},uid:row.uid},'edited by old UID');
  await write({key:alias.key},'edited by new key');
  const records=await f.owner.transaction('snapshot',tx=>readKindsAssertions(tx,[
   {sort:'vertex',kind:'sample',fields:['identifier','note'],subjectUids:[row.uid]},
   {sort:'vertex',kind:'sample',fields:['identifier','note'],subjectKeys:[alias.key]},
   {sort:'edge',kind:'uses',fields:[],edgeEndpoints:{direction:'to',ids:[row.id]}},
  ],{contract:next}));
  expect(records[0]?.map(record=>record.id)).toEqual([row.id]);
  expect(records[1]?.map(record=>record.id)).toEqual([row.id]);
  expect(records.slice(0,2).map(batch=>batch[0]?.values.identifier)).toEqual(['stable-one','stable-one']);
  expect(records[1]?.[0]?.assertions.filter(assertion=>assertion.property==='note').map(assertion=>assertion.value))
   .toEqual(expect.arrayContaining(['one','edited by old UID','edited by new key']));
  expect(records[2]).toEqual(inbound);
 } finally {await f.owner.close();}
});

test('a broad canonical read finds a dispute anchored on a merged subject',async()=>{
 const f=await fixture();try{
  const [survivor,alias]=[...f.rows].sort((a,b)=>a.id-b.id);
  await f.execute(f.r,async tx=>{
   await writeAssertion(tx,contract,{sort:'vertex',kind:'sample',subjectId:String(alias!.id),property:'note',operation:'assert',value:'Another account'});
   await reconcileDisputes(tx,contract);
  });
  const merge={kind:'system.merge',key:{},uid:crypto.randomUUID()};
  await f.owner.transaction(SQL_TRANSACTION_KINDS.write,async tx=>{
   await bindTestWriteCapability(tx,contract);
   await publishGraphDrafts(tx,contract,{vertices:[{...merge,values:{state:'ACTIVE',reason:'Same entity checked'},evidence:f.input.evidence,producer:'fixture',producerVersion:'1'}],edges:[
    ...[survivor!,alias!].map(row=>({kind:'system.merge-member',from:merge,to:{kind:'sample',key:{},uid:row.uid},discriminator:row.uid,producer:'fixture',producerVersion:'1'})),
    {kind:'system.merge-survivor',from:merge,to:{kind:'sample',key:{},uid:survivor!.uid},discriminator:survivor!.uid,producer:'fixture',producerVersion:'1'},
   ],removals:[]});
  });
  await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>{
   const at=(await tx.query<{at:string}>('SELECT transaction_timestamp()::text AS at')).rows[0]!.at;
   const selector={validAt:at,recordedAt:at,contexts:[1]};
   const all=await listDisputeSlots(tx,contract,selector);
   const slot=all.find(slot=>slot.subjectId===survivor!.id&&slot.property==='note');
   expect(slot?.dispute.state).toBe('OPEN');
   const ids=[survivor!.id,...Array.from({length:1024},(_,index)=>alias!.id+index+1)];
   const scoped=await listDisputeSlots(tx,contract,selector,{vertex:ids});
   expect(scoped.map(held=>held.dispute.id)).toContain(slot!.dispute.id);
  });
 }finally{await f.owner.close();}
});

test('0039.20/32 same-kind declared signals, authority, uncertainty and reversible memberships',async()=>{
 const f=await fixture();try{
 const candidates=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>duplicateCandidates(tx,contract,f.input.signals));expect(candidates).toHaveLength(1);expect(candidates[0]!.signals).toHaveLength(3);
 await expect(f.execute(f.a,tx=>resolveDuplicate(tx,contract,f.a,f.input))).rejects.toThrow('does not permit merge');
 const question=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,decision:'unsure'}));expect(question.kind).toBe('system.merge-question');
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract}))).toHaveLength(2);
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));expect(merged.kind).toBe('system.merge');
 const current=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name','note','synonyms'],{contract}));expect(current).toHaveLength(1);expect(current[0]!.values.synonyms).toContain('two');expect(current[0]!.assertions.filter(a=>a.property==='note')).toHaveLength(2);
 const edges=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'edge','related',[],{contract}));expect(new Set(edges.map(e=>e.from)).size).toBe(1);
 const scoped=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindsAssertions(tx,[
   {sort:'edge',kind:'related',fields:[],edgeEndpoints:{direction:'from',ids:[current[0]!.id]}},
 ],{contract}));
 expect(scoped[0]!.map(edge=>edge.uid).sort()).toEqual(edges.map(edge=>edge.uid).sort());
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Separate after review',evidence:f.input.evidence}))).kind).toBe('system.merge');
 const restored=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name','note'],{contract}));expect(restored).toHaveLength(2);expect(restored.map(row=>row.values.note).sort()).toEqual(['one','two']);
 }finally{await f.owner.close();}
},60000);
test('0039.32 later survivor edits block unmerge with a retained question, no lost edits',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'one'},values:{note:'later'},producer:'fixture',producerVersion:'1'}],removals:[]}));
 const result=await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Review',evidence:f.input.evidence}));expect(result.kind).toBe('system.merge-question');
 const current=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}));expect(current).toHaveLength(1);expect(current[0]!.values.note).toBe('later');
 const {loadAssertions}=await import('../src/graph/assertion-read.js');
 const edits=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>loadAssertions(tx,'vertex','sample',['$exists','note'],[f.rows[0]!.id]));
 const latest=edits.find(a=>a.property==='note'&&a.value==='later')!;
 const allocations=edits.filter(a=>a.operationUid===latest.operationUid).map(a=>({assertionUid:a.id,memberUid:f.rows[0]!.uid}));
 const undone=await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Allocated after review',evidence:f.input.evidence,allocations}));expect(undone.kind).toBe('system.merge');
 const restored=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}));expect(restored).toHaveLength(2);expect(restored.find(row=>row.uid===f.rows[0]!.uid)!.values.note).toBe('later');
 await expectNoKeyAllocations(f.owner);
 }finally{await f.owner.close();}
},60000);

test('0039.20/32 names alone escalate; cross-kind is refused; conflicting required relations roll back',async()=>{
 const f=await fixture();try{
 expect((await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,signals:{...f.input.signals,edges:[]}}))).kind).toBe('system.merge-question');
 await expect(f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,members:[f.input.members[0],{...f.input.members[1],kind:'other'}]}))).rejects.toThrow('END_KIND_INVALID');
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'other',key:{name:'second'},values:{synonyms:[]},producer:'fixture',producerVersion:'1'}],removals:[],edgeRemovals:[{kind:'related',from:{kind:'sample',key:{name:'two'}},to:{kind:'other',key:{name:'parent'}},producer:'fixture'}],edges:[{kind:'related',from:{kind:'sample',key:{name:'two'}},to:{kind:'other',key:{name:'second'}},producer:'fixture',producerVersion:'1'}]}));
 await expect(f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input))).rejects.toThrow('CARDINALITY_INVALID');
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}))).toHaveLength(2);
 }finally{await f.owner.close();}
},60000);
test('0039.32 an edit addressed to the losing alias follows that member back',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'two'},values:{note:'alias edit'},producer:'fixture',producerVersion:'1'}],removals:[]}));
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Review',evidence:f.input.evidence}))).kind).toBe('system.merge');
 const restored=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name','note'],{contract}));expect(restored.find(row=>row.values.name==='two')!.values.note).toBe('alias edit');
 }finally{await f.owner.close();}
},60000);

test('0039.32 chained equivalence sets split only the undone link',async()=>{
 const f=await fixture();try{
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'three'},values:{synonyms:['shared'],note:'three'},producer:'fixture',producerVersion:'1'}],edges:['related','shared'].map(kind=>({kind,from:{kind:'sample',key:{name:'three'}},to:{kind:'other',key:{name:'parent'}},producer:'fixture',producerVersion:'1'})),removals:[]}));
 const third=(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract}))).find(row=>row.values.name==='three')!;
 const ab=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 const bc=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,members:[f.input.members[1],{kind:'sample',key:{},uid:third.uid}]}));
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}))).toHaveLength(1);
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:ab.uid,reason:'Split first',evidence:f.input.evidence}))).kind).toBe('system.merge');
 const split=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}));expect(split).toHaveLength(2);
 expect(split.find(row=>row.uid===f.rows[1]!.uid)!.assertions.filter(a=>a.property==='note')).toHaveLength(2);
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'two'},values:{note:'after first split'},producer:'fixture',producerVersion:'1'}],removals:[]}));
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:bc.uid,reason:'Needs allocation after first split',evidence:f.input.evidence}))).kind).toBe('system.merge-question');
 const {loadAssertions}=await import('../src/graph/assertion-read.js');
 const edits=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>loadAssertions(tx,'vertex','sample',['$exists','note'],[f.rows[1]!.id]));const latest=edits.find(row=>row.value==='after first split')!;
 const allocations=edits.filter(row=>row.operationUid===latest.operationUid).map(row=>({assertionUid:row.id,memberUid:third.uid}));
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:bc.uid,reason:'Split second',evidence:f.input.evidence,allocations}))).kind).toBe('system.merge');
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}))).toHaveLength(3);
 await expectNoKeyAllocations(f.owner);
 }finally{await f.owner.close();}
},120000);

test('0039.32 later edge assertions require directional allocation and restore original endpoints',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'other',key:{name:'later'},values:{synonyms:[]},producer:'fixture',producerVersion:'1'}],edges:[{kind:'shared',from:{kind:'sample',key:{name:'one'}},to:{kind:'other',key:{name:'later'}},producer:'fixture',producerVersion:'1'}],removals:[]}));
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Needs attribution',evidence:f.input.evidence}))).kind).toBe('system.merge-question');
 const {loadAssertions}=await import('../src/graph/assertion-read.js');
 const rows=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>loadAssertions(tx,'edge','shared',['$exists']));
 const latest=rows.at(-1)!;
 const allocation={assertionUid:latest.id,memberUid:f.rows[1]!.uid,direction:'from' as const};
 await expect(f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Invalid direction',evidence:f.input.evidence,allocations:[{...allocation,direction:'to'}]}))).rejects.toThrow('SCHEMA_INVALID');
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Source checked',evidence:f.input.evidence,allocations:[allocation]}))).kind).toBe('system.merge');
 const edges=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'edge','shared',[],{contract}));
 const target=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','other',['name'],{contract}));
 const moved=edges.find(edge=>edge.to===target.find(row=>row.values.name==='later')!.id)!;
 expect(moved.from).toBe(f.rows[1]!.id);
 const scoped=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindsAssertions(tx,[
   {sort:'edge',kind:'shared',fields:[],edgeEndpoints:{direction:'from',ids:[f.rows[1]!.id]}},
 ],{contract}));
 expect(scoped[0]!.map(edge=>edge.uid)).toContain(moved.uid);
 const original=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>tx.query<{from_node:number}>(`SELECT e.from_node FROM edge e WHERE e.uid=$1::uuid`,[latest.subject.type==='edge'?latest.subject.id:'']));expect(Number(original.rows[0]!.from_node)).toBe(f.rows[0]!.id);
 }finally{await f.owner.close();}
},60000);

test('0039.20 required subject boundary cannot be omitted or overridden',async()=>{
 const f=await fixture();try{
 const scoped:GraphContract={...contract,vertex:contract.vertex.map(kind=>kind.name==='sample'?{...kind,duplicateSubjectRequired:true,duplicateSubjectEdge:'related'}:kind)};
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>duplicateCandidates(tx,scoped,f.input.signals))).toHaveLength(1);
 await expect(f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>duplicateCandidates(tx,scoped,{...f.input.signals,subjectFieldEdge:'shared'}))).rejects.toThrow('cannot override');
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'other',key:{name:'different field'},values:{synonyms:[]},producer:'fixture',producerVersion:'1'}],removals:[],edgeRemovals:[{kind:'related',from:{kind:'sample',key:{name:'two'}},to:{kind:'other',key:{name:'parent'}},producer:'fixture'}],edges:[{kind:'related',from:{kind:'sample',key:{name:'two'}},to:{kind:'other',key:{name:'different field'}},producer:'fixture',producerVersion:'1'}]}));
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>duplicateCandidates(tx,scoped,f.input.signals))).toHaveLength(0);
 const missing:GraphContract={...scoped,vertex:scoped.vertex.map(kind=>kind.name==='sample'?{...kind,duplicateSubjectEdge:undefined}:kind)};
 await expect(f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>duplicateCandidates(tx,missing,f.input.signals))).rejects.toThrow('subject field relation required');
 }finally{await f.owner.close();}
},60000);

test('0039.32 allocations respect recorded snapshots and inherited contexts',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'one'},values:{note:'allocated'},producer:'fixture',producerVersion:'1'}],removals:[]}));
 const {loadAssertions}=await import('../src/graph/assertion-read.js');
 const edits=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>loadAssertions(tx,'vertex','sample',['$exists','note'],[f.rows[0]!.id]));
 const latest=edits.find(row=>row.value==='allocated')!;
 const allocations=edits.filter(row=>row.operationUid===latest.operationUid).map(row=>({assertionUid:row.id,memberUid:f.rows[1]!.uid}));
 const before=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>tx.query<{at:string}>(`SELECT clock_timestamp()::text AS at`));
 await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Checked attribution',evidence:f.input.evidence,allocations}));
 const current=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}));expect(current.find(row=>row.uid===f.rows[1]!.uid)!.values.note).toBe('allocated');
 const past=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract,validAt:before.rows[0]!.at,recordedAt:before.rows[0]!.at}));expect(past).toHaveLength(1);
 expect(past[0]!.assertions.find(row=>row.value==='allocated')!.subjectId).toBe(f.rows[0]!.id);
 const child=await f.owner.transaction(SQL_TRANSACTION_KINDS.write,tx=>tx.query<{id:number}>(`INSERT INTO context(ref,parent) VALUES ('after-allocation',1) RETURNING id`));
 const inherited=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract,contexts:[Number(child.rows[0]!.id),1]}));expect(inherited.find(row=>row.uid===f.rows[1]!.uid)!.values.note).toBe('allocated');
 await expectNoKeyAllocations(f.owner);
 const allocation=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>{
  const linked=await tx.query<{id:number}>(`SELECT allocation.from_node AS id FROM edge allocation JOIN entity kind ON kind.id=allocation.entity_id AND kind.name='system.merge-allocation-assertion' JOIN node assertion_node ON assertion_node.id=allocation.to_node WHERE assertion_node.uid=$1::uuid`,[latest.id]);
  expect(linked.rows).toHaveLength(1);
  return linked.rows[0]!;
 });
 const {writeAssertion}=await import('../src/graph/write.js');
 for(const interval of [{ref:'future-allocation',validFrom:'2100-01-01T00:00:00.000Z'},{ref:'expired-allocation',validFrom:'2000-01-01T00:00:00.000Z',validTo:'2001-01-01T00:00:00.000Z'}]){
  const context=Number(await f.owner.transaction(SQL_TRANSACTION_KINDS.write,tx=>pinContext(tx,'1',interval.ref)));
  await f.owner.transaction(SQL_TRANSACTION_KINDS.write,async tx=>{
   await bindTestWriteCapability(tx,contract,undefined,context);
   await writeAssertion(tx,contract,{sort:'vertex',kind:'system.merge-allocation',subjectId:String(allocation.id),property:'$exists',operation:'assert',value:true,validFrom:interval.validFrom,...('validTo' in interval?{validTo:interval.validTo}:{})},context);
  });
  const target=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>tx.query<{target:string}>(`SELECT graph_assertion_target($1::bigint,a.assertion_id,$2::bigint,'2050-01-01T00:00:00.000Z'::timestamptz,clock_timestamp())::text AS target FROM assertion a JOIN node assertion_node ON assertion_node.id=a.assertion_id WHERE assertion_node.uid=$3::uuid`,[f.rows[0]!.id,context,latest.id]));
  expect(Number(target.rows[0]!.target)).toBe(f.rows[0]!.id);
 }

 }finally{await f.owner.close();}
},60000);

test('0039.32 disputes on both members follow membership and split by immutable assertion subjects',async()=>{
 const f=await fixture();try{
 const {reconcileDisputes}=await import('../src/graph/disputes.js');
 const {listDisputeSlots}=await import('../src/graph/dispute-read.js');
 await f.execute(f.r,async tx=>{
 await publishGraphDrafts(tx,contract,{vertices:['one','two'].map(name=>({kind:'sample',key:{name},values:{note:'alternative '+name},producer:'fixture',producerVersion:'1'})),removals:[]});
 await reconcileDisputes(tx,contract);
 });
 const slots=()=>f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>{const now=(await tx.query<{at:string}>(`SELECT clock_timestamp()::text AS at`)).rows[0]!.at;return (await listDisputeSlots(tx,contract,{contexts:[1],validAt:now,recordedAt:now})).filter(slot=>slot.kind==='sample'&&slot.property==='note');});
 const before=await slots();expect(new Set(before.map(slot=>slot.subjectId)).size).toBe(2);
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 const joined=await slots();expect(new Set(joined.map(slot=>slot.subjectId))).toEqual(new Set([f.rows[0]!.id]));expect(joined.every(slot=>slot.dispute.state==='OPEN')).toBe(true);
 await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Split disputes',evidence:f.input.evidence}));
 const split=await slots();expect(new Set(split.map(slot=>slot.subjectId)).size).toBe(2);expect(split.every(slot=>slot.rows.every(row=>row.originalSubjectId===slot.subjectId))).toBe(true);
 }finally{await f.owner.close();}
},60000);

test('0039.32 future-dated survivor edits require allocation before split',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 const {writeAssertion}=await import('../src/graph/write.js');
 await f.execute(f.a,tx=>writeAssertion(tx,contract,{sort:'vertex',kind:'sample',subjectId:String(f.rows[0]!.id),property:'note',operation:'assert',value:'tomorrow',validFrom:new Date(Date.now()+86400000).toISOString()}));
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:merged.uid,reason:'Retain future edit',evidence:f.input.evidence}))).kind).toBe('system.merge-question');
 }finally{await f.owner.close();}
},60000);

test('0039.32 a prior split allocation remains attributable in the remaining chain',async()=>{
 const f=await fixture();try{
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'three'},values:{synonyms:['shared'],note:'three'},producer:'fixture',producerVersion:'1'}],edges:['related','shared'].map(kind=>({kind,from:{kind:'sample',key:{name:'three'}},to:{kind:'other',key:{name:'parent'}},producer:'fixture',producerVersion:'1'})),removals:[]}));
 const third=(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract}))).find(row=>row.values.name==='three')!;
 const ab=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 const bc=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,members:[f.input.members[1],{kind:'sample',key:{},uid:third.uid}]}));
 await f.execute(f.a,tx=>publishGraphDrafts(tx,contract,{vertices:[{kind:'sample',key:{name:'one'},values:{note:'chain edit'},producer:'fixture',producerVersion:'1'}],removals:[]}));
 const {loadAssertions}=await import('../src/graph/assertion-read.js');
 const rows=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>loadAssertions(tx,'vertex','sample',['$exists','note'],[f.rows[0]!.id]));const edit=rows.find(row=>row.value==='chain edit')!;
 const edits=rows.filter(row=>row.operationUid===edit.operationUid);
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:ab.uid,reason:'To B',evidence:f.input.evidence,allocations:edits.map(row=>({assertionUid:row.id,memberUid:f.rows[1]!.uid}))}))).kind).toBe('system.merge');
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:bc.uid,reason:'Needs second attribution',evidence:f.input.evidence}))).kind).toBe('system.merge-question');
 expect((await f.execute(f.r,tx=>unmerge(tx,contract,f.r,{mergeUid:bc.uid,reason:'To C',evidence:f.input.evidence,allocations:edits.map(row=>({assertionUid:row.id,memberUid:third.uid}))}))).kind).toBe('system.merge');
 const restored=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract}));expect(restored.find(row=>row.uid===third.uid)!.values.note).toBe('chain edit');
 await expectNoKeyAllocations(f.owner);
 }finally{await f.owner.close();}
},120000);

test('0039.20/32 both immutable members must be inside the authenticated scope',async()=>{
 const f=await fixture();try{
 const scoped=bindGraphProducer(f.owner,contract,{principal:f.resolver.principal,scopeUid:f.rows[0]!.uid,vertices:{sample:['synonyms','note']},edges:{},actions:['assert','merge']});
 await expect(f.execute(scoped,tx=>resolveDuplicate(tx,contract,scoped,f.input))).rejects.toThrow('SOURCE_FORBIDDEN assertion outside authenticated scope');
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract}))).toHaveLength(2);
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','system.merge',['state'],{contract}))).toHaveLength(0);
 }finally{await f.owner.close();}
},60000);

test('0039.20/32 merge evidence validates immutable targets and content bounds atomically',async()=>{
 const f=await fixture();try{
 await expect(f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,evidence:[{target:f.input.members[0]}]}))).rejects.toThrow('EVIDENCE_INVALID');
 await expect(f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,{...f.input,evidence:[{...f.input.evidence[0]!,locator:{start:0,end:9}}]}))).rejects.toThrow('EVIDENCE_INVALID');
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract}))).toHaveLength(2);
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','system.merge',['state'],{contract}))).toHaveLength(0);
 }finally{await f.owner.close();}
},60000);

test('0039.32 a later immutable key edge needs no ordinary relation allocation on split',async()=>{
 const keyed:GraphContract=withAssertionContract({...productContract,vertex:[...productContract.vertex,{name:'child',table:generatedTableName('child','vertex'),key:['name'],keyEdges:[{role:'parent',edge:'child-parent',direction:'from',onDelete:'restrict'}],fields:[{name:'name',type:'text'}],capability:'fixture'}],edge:[...productContract.edge,{name:'child-parent',from:['child'],to:['sample'],repeats:false,cardinality:{from:'many',to:'one'},labels:{en:{out:'parent',in:'children'},ru:{out:'parent',in:'children'}},fields:[],capability:'fixture'}]});
 const f=await fixture(keyed);try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,keyed,f.r,f.input));
 const {writeAssertion}=await import('../src/graph/write.js');
 await f.execute(f.a,tx=>writeAssertion(tx,keyed,{sort:'vertex',kind:'sample',subjectId:String(f.rows[0]!.id),property:'name',operation:'assert',value:'one'}));
 const parent={kind:'sample',key:{name:'one'}};
 await f.execute(f.a,tx=>publishGraphDrafts(tx,keyed,{vertices:[{kind:'child',key:{name:'later-child'},keyEdges:{parent},producer:'fixture',producerVersion:'1'}],removals:[]}));
 const before=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'edge','child-parent',[],{contract:keyed}));
 expect(before).toHaveLength(1);expect(before[0]!.to).toBe(f.rows[0]!.id);
 expect((await f.execute(f.r,tx=>unmerge(tx,keyed,f.r,{mergeUid:merged.uid,reason:'Key identity is not an ordinary relation edit',evidence:f.input.evidence}))).kind).toBe('system.merge');
 const after=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'edge','child-parent',[],{contract:keyed}));
 expect(after).toHaveLength(1);expect(after[0]!.uid).toBe(before[0]!.uid);expect(after[0]!.from).toBe(before[0]!.from);expect(after[0]!.to).toBe(f.rows[0]!.id);
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['name'],{contract:keyed}))).toHaveLength(2);
 }finally{await f.owner.close();}
},60000);

test('0039.32 nearest context merge state suppresses parent fallback outside its valid interval',async()=>{
 const f=await fixture();try{
 const merged=await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
 const mergeRecord=(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','system.merge',['state'],{contract,subjectUids:[merged.uid]})))[0]!;
 const {writeAssertion}=await import('../src/graph/write.js');
 for(const interval of [{ref:'future-merge-state',validFrom:'2100-01-01T00:00:00.000Z'},{ref:'expired-merge-state',validFrom:'2000-01-01T00:00:00.000Z',validTo:'2001-01-01T00:00:00.000Z'}]){
  const child=Number(await f.owner.transaction(SQL_TRANSACTION_KINDS.write,tx=>pinContext(tx,'1',interval.ref)));
  await f.owner.transaction(SQL_TRANSACTION_KINDS.write,async tx=>{
   await bindTestWriteCapability(tx,contract,undefined,child);
   await writeAssertion(tx,contract,{sort:'vertex',kind:'system.merge',subjectId:String(mergeRecord.id),property:'state',operation:'assert',value:'UNDONE',validFrom:interval.validFrom,...('validTo' in interval?{validTo:interval.validTo}:{})},child);
  });
  const childRows=await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract,contexts:[child,1],validAt:'2050-01-01T00:00:00.000Z'}));
  expect(childRows).toHaveLength(2);expect(childRows.map(row=>row.uid).sort()).toEqual(f.rows.map(row=>row.uid).sort());
  expect(childRows.every(row=>row.assertions.every(assertion=>assertion.originalSubjectId===row.id))).toBe(true);
 }
 expect(await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,tx=>readKindAssertions(tx,'vertex','sample',['note'],{contract,validAt:'2050-01-01T00:00:00.000Z'}))).toHaveLength(1);
 }finally{await f.owner.close();}
},60000);


test('producer read matches item 25 for merged identities, disputed values and unprojected keys',async()=>{
 const f=await fixture();
 try {
  const {producerEntities,referenceOf}=await import('../src/graph/plugin-turns.js');
  await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
  const actual=await producerEntities(f.owner,contract,'sample',f.a.sourceUid);
  const expected=await f.owner.transaction('snapshot',async tx=>{
   const rows=await readKindAssertions(tx,'vertex','sample',['name','note'],{contract});
   expect(rows).toHaveLength(1);
   expect(rows[0]!.assertions.filter(a=>a.property==='note')).toHaveLength(2);
   expect(rows[0]!.assertions.filter(a=>a.property==='name').every(a=>a.originalSubjectId===rows[0]!.id)).toBe(true);
   return await Promise.all(rows.filter(row=>row.activeSources.includes(f.a.sourceUid)).map(async row=>({key:row.key,uid:row.uid,keyEdges:(await referenceOf(tx,contract,'sample',row.id)).keyEdges??{},path:null})));
  });
  expect(actual as unknown[]).toEqual(expected as unknown[]);
 } finally {await f.owner.close();}
},60000);

test('supplied survivor identities hydrate absorbed member assertions',async()=>{
 const f=await fixture();try{
  await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
  await f.owner.transaction(SQL_TRANSACTION_KINDS.snapshot,async tx=>{
   const target=Number((await tx.query<{id:string}>(`SELECT graph_merge_target($1::bigint,1,transaction_timestamp(),transaction_timestamp())::text AS id`,[f.rows[0]!.id])).rows[0]!.id);
   const survivor=f.rows.find(row=>row.id===target)!;
   const supplied=await readKindAssertions(tx,'vertex','sample',['name','note','synonyms'],{contract,identities:[{id:survivor.id,uid:survivor.uid,key:survivor.key}]});
   expect(supplied).toHaveLength(1);
   expect(supplied[0]!.assertions.filter(a=>a.property==='note').map(a=>a.value).sort()).toEqual(['one','two']);
   expect(supplied[0]!.assertions.filter(a=>a.property==='note').every(a=>a.subjectId===survivor.id)).toBe(true);
  });
 }finally{await f.owner.close();}
},60000);

// A child can own a merge independently of its unpinned parent.
test('parent affected alias is projected alongside child question anchors',async()=>{
 const f=await fixture();
 try{
  const child=await f.owner.transaction('write',async tx=>(await tx.query<{id:string}>(`INSERT INTO context(parent,ref) VALUES(1,'child-merge') RETURNING id::text`)).rows[0]!.id);
  const [survivor,alias]=[...f.rows].sort((a,b)=>a.id-b.id);
  const {loadAssertions}=await import('../src/graph/assertion-read.js');
  const {reconcileDisputes}=await import('../src/graph/disputes.js');
  const {bindWriteCapability,requireWriteCapability,writeAssertion}=await import('../src/graph/write.js');
  const question=crypto.randomUUID();
  await f.owner.transaction('write',async tx=>{
   await bindTestWriteCapability(tx,contract);
   const active=requireWriteCapability(tx);bindWriteCapability(tx,{...active,context:Number(child)});
   const anchor=(await loadAssertions(tx,'vertex','sample',['note'],[alias!.id]))[0]!;
   const merge={kind:'system.merge',key:{},uid:crypto.randomUUID()},q={kind:'system.dispute-question',uid:question,key:{}};
   await publishGraphDrafts(tx,contract,{vertices:[{...merge,values:{state:'ACTIVE',reason:'Child owns merge'},evidence:f.input.evidence,producer:'fixture',producerVersion:'1'},{...q,values:{property:'note',language:null,segment_from:anchor.validFrom,segment_to:null,state:'OPEN'},validFrom:anchor.validFrom,producer:'fixture',producerVersion:'1'}],edges:[
    ...[survivor!,alias!].map(row=>({kind:'system.merge-member',from:merge,to:{kind:'sample',key:{},uid:row.uid},discriminator:row.uid,producer:'fixture',producerVersion:'1'})),
    {kind:'system.merge-survivor',from:merge,to:{kind:'sample',key:{},uid:survivor!.uid},discriminator:survivor!.uid,producer:'fixture',producerVersion:'1'},
    {kind:'system.dispute-anchor',from:q,to:{kind:'system.assertion',uid:anchor.id,key:{}},discriminator:anchor.id,validFrom:anchor.validFrom,producer:'fixture',producerVersion:'1'},
   ],removals:[]},Number(child));
  });
  await f.execute(f.a,async tx=>{
   await writeAssertion(tx,contract,{sort:'vertex',kind:'sample',subjectId:String(alias!.id),property:'note',operation:'assert',value:'one'});
   await reconcileDisputes(tx,contract);
  });
  await f.owner.transaction('snapshot',async tx=>{
   const states=await loadAssertions(tx,'vertex','system.dispute-question',['state']);
   expect(states.some(row=>row.subject.type==='vertex'&&row.subject.uid===question&&row.context===Number(child)&&row.value==='DISMISSED')).toBe(true);
  });
 }finally{await f.owner.close();}
},30000);

test('merge reconciles existence anchors on its members',async()=>{
 const f=await fixture();try{
  const {loadAssertions}=await import('../src/graph/assertion-read.js');
  const question=crypto.randomUUID();
  await f.owner.transaction('write',async tx=>{
   await bindTestWriteCapability(tx,contract);
   const anchor=(await loadAssertions(tx,'vertex','sample',['$exists'],[f.rows[0]!.id]))[0]!;
   const q={kind:'system.dispute-question',uid:question,key:{}};
   await publishGraphDrafts(tx,contract,{vertices:[{...q,values:{property:'$exists',language:null,segment_from:anchor.validFrom,segment_to:null,state:'OPEN'},validFrom:anchor.validFrom,producer:'fixture',producerVersion:'1'}],edges:[{kind:'system.dispute-anchor',from:q,to:{kind:'system.assertion',uid:anchor.id,key:{}},discriminator:anchor.id,validFrom:anchor.validFrom,producer:'fixture',producerVersion:'1'}],removals:[]});
  });
  await f.execute(f.r,tx=>resolveDuplicate(tx,contract,f.r,f.input));
  await f.owner.transaction('snapshot',async tx=>{const states=await loadAssertions(tx,'vertex','system.dispute-question',['state']);expect(states.some(row=>row.subject.type==='vertex'&&row.subject.uid===question&&row.value==='DISMISSED')).toBe(true);});
 }finally{await f.owner.close();}
},30000);
