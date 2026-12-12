import {expect,test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PluginHost} from '../src/plugin/host.js';
import type {FactsOperation,OwnFacts,Precondition,VertexResult} from '../src/plugin-sdk.js';
import {PLUGIN_MESSAGE_BYTES} from '../src/plugin-sdk.js';
import {createTestDatabaseOwner} from './test-database.js';
import {createPgBossQueue} from '../src/adapters/pg-boss-queue.js';
import {prepareQueueSchema} from '../src/adapters/schemas/queue.js';
import {createOperationHost,initializeOperationScope} from '../src/graph/operation-host.js';
import {startupBinding} from '../src/graph/manifest-publication.js';
import {generatedTableName,type GraphContract} from '../src/graph/contract.js';
import {newUid} from '../src/graph/uid.js';
import {publishGraphDrafts,canonicalJson} from '../src/graph/write.js';
import {readKindAssertions} from '../src/graph/records.js';

const facts=(count:number,text=''):VertexResult[]=>Array.from({length:count},(_,id)=>({kind:'item',key:{id:String(id).padStart(4,'0')},values:{text}}));
interface RunOptions{readonly inputs?:Record<string,unknown>}
async function run(vertices:VertexResult[],ownFacts:()=>Promise<OwnFacts>,apply:(key:string,operation:FactsOperation,preconditions?:readonly Precondition[])=>Promise<number>,options:RunOptions={}){
 const folder=mkdtempSync(join(tmpdir(),'reconcile-batches-'));
 const outputs={vertices:[{kind:'item',key:['id'],fields:[{name:'text',type:'text',meaning:'text',example:'',required:false}]}],edges:[]};
 writeFileSync(join(folder,'plugin.json'),JSON.stringify({name:'batch',version:'1',entry:'main.ts',runtime:{name:'bun',version:Bun.version},produces:[{kind:'item',fields:'*'}]}));
 writeFileSync(join(folder,'contract.json'),JSON.stringify({id:'batch',version:'1',outputs,rights:{network:'none',graph:true,graphReads:['ownFacts']}}));
 writeFileSync(join(folder,'main.ts'),`import {definePlugin} from 'madarch-plugin-sdk'; await definePlugin({name:'batch',version:'1',contract:${JSON.stringify(outputs)},graph:true,graphReads:['ownFacts'],finalReconciliation:true,async extract(){return {vertices:${JSON.stringify(vertices)},end:{state:'complete'}};}});`);
 let session;
 try{
  session=await new PluginHost({pluginFolder:folder,repository:folder,workRoot:join(folder,'work'),trust:'validation',env:{...process.env,MADARCH_PLUGIN_SANDBOX:'off'},graph:{ownFacts:async()=>JSON.parse(JSON.stringify(await ownFacts())),files:async()=>[],value:async()=>null},operations:{apply:async(_unit,key,operation,preconditions)=>await apply(key,operation as FactsOperation,preconditions as readonly Precondition[]|undefined),applyFinal:async(_unit,key,groups)=>{const receipts=[];for(const group of groups)receipts.push({key:group.key,status:'applied',written:await apply(key,group.operation as FactsOperation,group.preconditions as readonly Precondition[]|undefined)});return {groups:receipts};}},limits:{unitMs:120000}}).open();
  return await session.runUnit({unitId:'batch',kind:'item',key:{},...(options.inputs===undefined?{}:{inputs:options.inputs})});
 }finally{await session?.close();rmSync(folder,{recursive:true,force:true});}
}
/** One unit whose single fact is `text`, and what the host was asked to write, or the refusal the plugin named. */
async function single(text:string,options:RunOptions={}):Promise<{readonly state:string;readonly cause?:string;readonly operations:FactsOperation[]}>{
 const operations:FactsOperation[]=[];
 const outcome=await run([{kind:'item',key:{id:'big'},values:{text}}],async()=>({vertices:[],edges:[]}),async(_key,operation)=>{operations.push(operation);return 1;},options);
 return {state:outcome.state,...(outcome.state==='not-extracted'?{cause:outcome.cause.message}:{}),operations};
}
test('1000 facts use two bounded content-addressed operations',async()=>{
 const operations:FactsOperation[]=[];
 const outcome=await run(facts(1000),async()=>({vertices:[],edges:[]}),async(key,operation)=>{
  operations.push(operation);
  if(operations.length>2)throw new Error(`${import.meta.path}:40: more than two operations`);
  // 0039 item 24: the key is the digest of the canonical request, the preconditions it was decided from included.
  expect(key).toBe('reconcile-'+createHash('sha256').update(canonicalJson({operation,preconditions:[]})).digest('hex'));
  expect(Buffer.byteLength(JSON.stringify(operation))).toBeLessThanOrEqual(512*1024);
  expect(operation.vertices?.length).toBeLessThanOrEqual(500);
  return 1;
 });
 expect(outcome.state).toBe('extracted');
 expect(operations).toHaveLength(2);
 expect(operations.flatMap(op=>op.vertices??[])).toHaveLength(1000);
},30000);
test('byte bound counts UTF-8 and keeps ordinary facts inside the 512 KiB target',async()=>{
 const operations:FactsOperation[]=[];
 const outcome=await run(facts(3,'界'.repeat(90000)),async()=>({vertices:[],edges:[]}),async(_key,operation)=>{operations.push(operation);return 1;});
 expect(outcome.state).toBe('extracted');
 expect(operations).toHaveLength(3);
 expect(operations.every(op=>Buffer.byteLength(JSON.stringify(op))<=512*1024)).toBe(true);
},30000);
test('a whole fact past the 512 KiB target travels as one request, escaped or UTF-8',async()=>{
 // The disk plugin's code.blob of a 530 KiB file serialized to 551 486 bytes, and a glossary document at about 670 KiB:
 // each is ONE atomic fact, so it travels alone in its own request inside the message the host reads, instead of failing
 // the unit (ALX-2170, rerun #9).
 for(const text of ['界'.repeat(183_830),'"'.repeat(335_000)]){
  const outcome=await single(text);
  expect(outcome.state).toBe('extracted');
  expect(outcome.operations).toHaveLength(1);
  const bytes=Buffer.byteLength(JSON.stringify(outcome.operations[0]));
  expect(bytes).toBeGreaterThan(512*1024);
  expect(bytes).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
  expect(outcome.operations[0]!.vertices![0]!.values!['text']).toBe(text);
 }
},60000);
test('one byte past the message limit is refused before the request is written, and the exact limit passes',async()=>{
 // The plugin reads its own facts first, so the request under test is the second it forms; the probe names the exact
 // price of that request's envelope and keys, and the two cases below land on the bound itself by that price. Its own
 // body stops just inside the limit, so the probe is refused by the request's weight, not by the packer.
 const probeText=PLUGIN_MESSAGE_BYTES-100;
 const probe=await single('x'.repeat(probeText));
 expect(probe.state).toBe('not-extracted');
 expect(probe.operations).toHaveLength(0);
 expect(probe.cause).toContain('weighs');
 const reported=Number(/weighs (\d+) bytes/.exec(probe.cause??'')?.[1]);
 expect(reported).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
 const envelope=reported-probeText;
 const fits=await single('x'.repeat(PLUGIN_MESSAGE_BYTES-envelope));
 expect(fits.state).toBe('extracted');
 expect(fits.operations).toHaveLength(1);
 const over=await single('x'.repeat(PLUGIN_MESSAGE_BYTES-envelope+1));
 expect(over.state).toBe('not-extracted');
 expect(over.operations).toHaveLength(0);
 expect(over.cause).toContain(`${PLUGIN_MESSAGE_BYTES+1} bytes`);
 expect(over.cause).toContain('plugin-2');
 expect(over.cause).toContain('atomic group is never split');
},60000);
/** One final pass retiring a single vertex whose key is `key`: what the host was asked to write, or the refusal. */
async function finalRetirement(key:string):Promise<{readonly state:string;readonly cause?:string;readonly operations:FactsOperation[]}>{
 const operations:FactsOperation[]=[];
 const stale={kind:'item',key:{id:key},values:{text:''}};
 // A read that recorded this subject's position: the group's terms are the subject itself, so the key travels twice.
 const revisions=[{subject:{sort:'vertex' as const,kind:'item',key:{id:key}},recordedSequence:'7'}];
 const outcome=await run([],async()=>({vertices:[stale],edges:[],revisions}),async(_key,operation)=>{operations.push(operation);return 1;},{inputs:{finalReconciliation:true}});
 return {state:outcome.state,...(outcome.state==='not-extracted'?{cause:outcome.cause.message}:{}),operations};
}
test('the final pass weighs the whole request, its terms included, before it writes anything',async()=>{
 // A key of 530 000 bytes keeps the group's own body inside the message while its terms double it: the probe is refused
 // by the request's weight, not by the packer, and it names the exact price of the envelope, the unit and both keys.
 const probeKey=530_000;
 const probe=await finalRetirement('x'.repeat(probeKey));
 expect(probe.state).toBe('not-extracted');
 expect(probe.operations).toHaveLength(0);
 expect(probe.cause).toContain('weighs');
 const reported=Number(/weighs (\d+) bytes/.exec(probe.cause??'')?.[1]);
 expect(reported).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
 // The key stands in the body and in the group's terms: every byte of it weighs twice in the request.
 const envelope=reported-2*probeKey;
 const room=Math.floor((PLUGIN_MESSAGE_BYTES-envelope)/2);
 const fits=await finalRetirement('x'.repeat(room));
 expect(fits.state).toBe('extracted');
 expect(fits.operations).toHaveLength(1);
 expect(fits.operations[0]).toHaveProperty('removals');
 const over=await finalRetirement('x'.repeat(room+1));
 expect(over.state).toBe('not-extracted');
 expect(over.operations).toHaveLength(0);
 expect(over.cause).toContain(`${envelope+2*(room+1)} bytes`);
 expect(over.cause).toContain('plugin-2');
 expect(over.cause).toContain('atomic group is never split');
},60000);
test('an ordinary pack is measured with its terms: two large independent facts travel as two requests',async()=>{
 // Two `item` vertices with keys of 262 050 ASCII bytes and `text: 'x'` hold a body of 524 222 bytes, and a read that covers
 // the kind and holds no fact names both keys again in the terms: one request of 1 048 640 bytes, past the message the host
 // reads, though each request alone weighs 524 426. The pack boundary is chosen with the terms, so the facts travel as two
 // requests the host takes (ALX-2170, ALX-2173 review).
 const operations:FactsOperation[]=[];const terms:(readonly Precondition[])[]=[];
 const vertices=[0,1].map(index=>({kind:'item',key:{id:String(index).repeat(262_050)},values:{text:'x'}}));
 const outcome=await run(vertices,async()=>({vertices:[],edges:[],coverage:{vertices:{kind:'item'},edges:[]}}),async(_key,operation,preconditions)=>{operations.push(operation);terms.push(preconditions??[]);return 1;});
 expect(outcome.state).toBe('extracted');
 expect(operations.map(operation=>(operation.vertices??[]).length)).toEqual([1,1]);
 expect(terms.map(one=>one.length)).toEqual([1,1]);
 const request=(operation:FactsOperation,preconditions:readonly Precondition[])=>Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',id:'plugin-2',method:'facts.apply',params:{unitId:'batch',input:{key:`reconcile-${'0'.repeat(64)}`,operation,...(preconditions.length===0?{}:{preconditions})}}}));
 expect(operations.map((operation,index)=>request(operation,terms[index]!)).every(bytes=>bytes<=PLUGIN_MESSAGE_BYTES)).toBe(true);
 // Glued into one pack, the same facts and terms form a request the host cannot read: the split is the difference.
 expect(request({vertices:operations.flatMap(operation=>operation.vertices??[])},terms.flat())).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
},60000);
test('a request the host could never read is refused before it is written, named by its id, its size and the reason',async()=>{
 // A vertex key of a megabyte weighs more than the whole message the host reads. The refusal is the plugin's own, formed
 // before the write: it names the request, its exact size and the reason, and it is short enough for the answer line — the
 // host stops the whole plugin when one line outweighs the message, so a refusal carrying the key would kill the session
 // instead of failing the unit (ALX-2170, ALX-2173 review).
 const outcome=await single('x'.repeat(PLUGIN_MESSAGE_BYTES));
 expect(outcome.state).toBe('not-extracted');
 expect(outcome.operations).toHaveLength(0);
 expect(outcome.cause).toContain('request plugin-2');
 expect(outcome.cause).toContain('weighs');
 expect(Number(/weighs (\d+) bytes/.exec(outcome.cause??'')?.[1])).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
 expect(outcome.cause).toContain('atomic group is never split');
 expect(outcome.cause).not.toContain('message-too-large');
 expect(Buffer.byteLength(outcome.cause??'')).toBeLessThan(4096);
},60000);
const contract:GraphContract={vertex:[{name:'item',table:generatedTableName('item','vertex'),key:['id'],fields:[{name:'id',type:'text'},{name:'text',type:'text'}],capability:'fixture'}],edge:[],dictionary:[]};
async function database(work:(host:ReturnType<typeof createOperationHost>,owner:Awaited<ReturnType<typeof createTestDatabaseOwner>>)=>Promise<void>){
 const owner=await createTestDatabaseOwner({graphContract:contract,authenticated:false});
 const declaration={name:'batch',leaseSeconds:300,retries:1,retryDelaySeconds:0,retryBackoff:false};
 const queue=await createPgBossQueue({owner,supervise:false});
 try{
  await prepareQueueSchema(owner,{declarations:[declaration]});await queue.declare(declaration);await queue.enqueue({queue:'batch',data:{}});const [job]=await queue.claim({queue:'batch'});
  const {binding}=await owner.transaction('write',tx=>startupBinding(tx,contract,'fixture.batch'));
  const runUid=newUid(),unitUid=newUid();await owner.transaction('write',tx=>initializeOperationScope(tx,contract,binding,runUid,unitUid));
  await work(createOperationHost({owner,queue,job:job!,contract,capability:binding,runUid,unitUid}),owner);
 }finally{await queue.stop();await owner.close();}
}
test('retry after committed prefix sends only remainder without conflicting receipts',async()=>await database(async(host,owner)=>{
 const read=async()=>({vertices:(await owner.run(tx=>readKindAssertions(tx,'vertex','item',['id','text'],{contract}))).map(row=>({kind:'item',key:{id:String(row.key['id'])},values:{text:row.values['text']}})),edges:[]});
 const apply=async(key:string,operation:FactsOperation)=>await host.execute({key,request:operation},async(tx,context)=>{
  await publishGraphDrafts(tx,contract,{vertices:(operation.vertices??[]).map(v=>({kind:v.kind,key:v.key,values:v.values,producer:context.binding.sourceUid,producerVersion:'1'})),removals:[]});
  return 1;
 });
 let calls=0;
 const first=await run(facts(501),read,async(key,operation)=>{if(++calls===2)throw new Error(`${import.meta.path}:82: simulated crash after committed prefix`);return await apply(key,operation);});
 expect(first.state).toBe('not-extracted');
 const prefix=(await read()).vertices.length;expect(prefix).toBe(500);
 const sent:FactsOperation[]=[];
 const retry=await run(facts(501),read,async(key,operation)=>{sent.push(operation);return await apply(key,operation);});
 expect(retry.state).toBe('extracted');
 expect(sent.flatMap(op=>op.vertices??[])).toHaveLength(501-prefix);
 expect((await read()).vertices).toHaveLength(501);
}),120000);
test('verbatim batch repeat returns receipt without adding assertions',async()=>await database(async(host,owner)=>{
 const captured:{key:string;operation:FactsOperation}[]=[];let applies=0;
 const apply=async(key:string,operation:FactsOperation)=>await host.execute({key,request:operation},async(tx,context)=>{
  applies++;await publishGraphDrafts(tx,contract,{vertices:(operation.vertices??[]).map(v=>({kind:v.kind,key:v.key,values:v.values,producer:context.binding.sourceUid,producerVersion:'1'})),removals:[]});return applies;
 });
 const first=await run(facts(2),async()=>({vertices:[],edges:[]}),async(key,operation)=>{captured.push({key,operation});return await apply(key,operation);});
 expect(first.state).toBe('extracted');expect(captured).toHaveLength(1);
 const count=async()=>(await owner.run(tx=>tx.query<{count:string}>('SELECT count(*)::text AS count FROM assertion'))).rows[0]!.count;
 const before=await count();
 expect(await apply(captured[0]!.key,captured[0]!.operation)).toBe(1);
 expect(applies).toBe(1);expect(await count()).toBe(before);
}),60000);
