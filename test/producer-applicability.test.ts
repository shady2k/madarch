import {test,expect} from 'bun:test';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTestDatabaseOwner} from './test-database.js';
import {writeFolderManifest} from './catalog-folder-fixture.js';
import {validateProductManifests,publishValidatedManifests,startupBinding} from '../src/graph/manifest-publication.js';
import {graphContractOf} from '../src/fill/stages/plugin-contract.js';
import {withManifestContract} from '../src/graph/manifest-contract.js';
import {createOperationHost,initializeOperationScope} from '../src/graph/operation-host.js';
import {createPgBossQueue} from '../src/adapters/pg-boss-queue.js';
import {prepareQueueSchema} from '../src/adapters/schemas/queue.js';
import {declareProducerScope,storedApplicability,type ApplicabilityState} from '../src/graph/applicability.js';
import {execFileSync} from 'node:child_process';
import {newUid} from '../src/graph/uid.js';
import {readKindAssertions} from '../src/graph/records.js';
import {planPluginTurns, type PluginTurnWiring} from '../src/fill/plugin-turns.js';
import {parsePluginManifest} from '../src/plugin/closure.js';
import {createGitSnapshotSource} from '../src/plugin/repository-snapshot.js';
import {writeAssertion} from '../src/graph/write.js';
import type {ProducerEnd} from '../src/fill/producer-outcomes.js';

const cases: readonly {outcome: 'completed' | 'unchanged' | 'empty' | 'abstained' | 'failed'; produced: number; state?: ApplicabilityState; end?: ProducerEnd; problems?: number; wholeProduct?: boolean}[] = [
 {outcome: 'completed', produced: 1, state: 'applicable'},
 {outcome: 'unchanged', produced: 1, state: 'applicable'},
 {outcome: 'completed', produced: 0, state: 'empty'},
 {outcome: 'unchanged', produced: 0, state: 'empty'},
 {outcome: 'empty', produced: 0, state: 'inapplicable'},
 {outcome: 'empty', produced: 0, wholeProduct: false},
 {outcome: 'empty', produced: 0, end: 'partial'},
 {outcome: 'empty', produced: 0, end: 'complete', problems: 1},
 {outcome: 'abstained', produced: 0, state: 'unknown'},
 {outcome: 'failed', produced: 0, state: 'unknown'},
];
for (const {outcome, produced, state, end, problems, wholeProduct = true} of cases) test(`0039.35 producer ${outcome} (${produced} instances, whole product: ${wholeProduct}, end: ${end ?? 'unset'}, problems: ${problems ?? 0}) maps to ${state ?? 'no mark'}`,async()=>{
 const folder=mkdtempSync(join(tmpdir(),'outcome-applicability-'));mkdirSync(join(folder,'madarch'));
 writeFolderManifest(folder,`kinds:
  sample:
    source: graph
  dependent:
    source: graph
    applicability: {dependencies: [sample], markers: []}
`);
 execFileSync('git',['init','-q',folder]);execFileSync('git',['-C',folder,'add','.']);execFileSync('git',['-C',folder,'-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','fixture']);
 const validated=validateProductManifests(folder);
 if(!validated.ok || !validated.value)throw new Error(JSON.stringify(validated));
 const producer = parsePluginManifest(JSON.stringify({name:'fixture-producer',version:'1.0.0',entry:'index.ts',runtime:{name:'bun',version:Bun.version},produces:[{kind:'sample',fields:'*'}]}),join(folder,'plugin.json'));
 const manifest = validated.value.manifest;
 const applicability = {
  manifest: {...manifest,plugins:new Map([['fixture-producer',{id:'fixture-producer',version:'1',inputs:[],outputs:['sample'],closure:[],line:1,declaration:producer}]])},
  locks: new Map([['fixture-producer',{id:'fixture-producer',version:'1.0.0',closure:'a'.repeat(64),path:'plugins/fixture-producer',line:1}]]),
 };
 const contract=withManifestContract(graphContractOf(validated.value.manifest));
 const owner=await createTestDatabaseOwner({graphContract:contract});
 const declaration={name:'applicability-outcome',leaseSeconds:60,retries:0,retryDelaySeconds:0,retryBackoff:false};
 await prepareQueueSchema(owner,{declarations:[declaration]});
 const queue=await createPgBossQueue({owner,supervise:false});
 try {
  await publishValidatedManifests(owner,validated.value,contract);
  await queue.declare(declaration);await queue.enqueue({queue:declaration.name,data:{}});
  const [job]=await queue.claim({queue:declaration.name});
  const {binding}=await owner.transaction('write',tx=>startupBinding(tx,contract,'fixture-producer'));
  const runUid=newUid(),unitUid=newUid();
  await owner.transaction('write',tx=>initializeOperationScope(tx,contract,binding,runUid,unitUid));
  const host=createOperationHost({owner,queue,job:job!,contract,capability:binding,runUid,unitUid,applicability});
  await host.execute({key:'scope',request:{}},async tx=>{await declareProducerScope(tx,contract,'sample','fixture-producer');return {};});
  if(outcome==='failed')await host.fail('repository unreadable');
  else await host.execute({key:'complete',request:{},completion:{output:{},enqueue:[],outcome:{plugin:'fixture-producer',kind:'sample',outcome,produced,wholeProduct,...(end === undefined ? {} : {end}),...(problems === undefined ? {} : {problems}),reason:'Searched the fixture tree'}}},async()=>({}));
  const marks=await storedApplicability(owner,contract,applicability);
  const mark=marks.find(mark=>mark.kind==='sample');
  expect(mark?.state).toBe(state);
  const units = await owner.run(tx => readKindAssertions(tx, 'vertex', 'system.unit', ['outcome'], {contract, subjectUids: [unitUid]}));
  const recordedOutcome = units[0]?.selectedAssertions.find(assertion => assertion.property === 'outcome');
  expect(recordedOutcome?.value).toBe(outcome);
  if (state !== undefined) {
   expect(mark?.evidence).toEqual([recordedOutcome!.id]);
   expect(mark?.reason).toContain(outcome==='failed'?'repository unreadable':'Searched the fixture tree');
  }
  const dependent = marks.find(mark=>mark.kind==='dependent');
  if (state === 'inapplicable') {
   expect(dependent?.state).toBe('inapplicable');
   expect(dependent?.ancestor).toBe('sample');
   const assertions = await owner.run(tx => readKindAssertions(tx, 'vertex', 'system.kind-applicability', ['state'], {contract}));
   const parent = assertions.find(row => row.selectedAssertions.some(assertion => assertion.property === 'state' && assertion.evidence.includes(recordedOutcome!.id)));
   expect(dependent?.evidence).toEqual([parent!.selectedAssertions.find(assertion => assertion.property === 'state')!.id]);
  } else expect(dependent).toBeUndefined();
  if (outcome === 'failed') {
   await owner.transaction('write', async tx => {
    await startupBinding(tx,contract,'fixture-producer');
    const [record] = await readKindAssertions(tx,'vertex','system.kind-applicability',['state'],{contract});
    await writeAssertion(tx,contract,{sort:'vertex',kind:'system.kind-applicability',subjectId:String(record!.id),property:'state',operation:'assert',value:'failed',evidence:[{target:{kind:'system.assertion',uid:recordedOutcome!.id,key:{}}}]});
   });
   expect((await storedApplicability(owner,contract,applicability)).find(row => row.kind === 'sample')).toBeUndefined();
  }
  const plugin = parsePluginManifest(JSON.stringify({name:'mock-agent',version:'1.0.0',entry:'index.ts',runtime:{name:'bun',version:Bun.version},agent:{prompt:'Mock only',roots:['product'],catalogue:true},produces:[{kind:'sample',fields:'*'},{kind:'dependent',fields:'*'}]}),join(folder,'plugin.json'));
  const manifest = validated.value.manifest;
  const agentManifest = {...manifest,plugins:new Map([['mock-agent',{id:'mock-agent',version:'1.0.0',inputs:[],outputs:['sample','dependent'],closure:[],line:1,declaration:plugin,contract:{id:'mock-agent',version:'1.0.0',reads:'unit' as const,file:join(folder,'plugin.json'),agent:plugin.agent,vertices:[],edges:[]}}]])};
  const commit = execFileSync('git',['-C',folder,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const planned = await planPluginTurns({owner,contract,manifest:agentManifest,snapshots:createGitSnapshotSource([{id:'fixture',root:folder,form:'code',commit}]),productFolder:folder,locks:new Map([['mock-agent',{id:'mock-agent',version:'1.0.0',closure:'a'.repeat(64),path:'plugins/mock-agent',line:1}]]),targets:{kinds:['sample','dependent']},agent:{}} as unknown as PluginTurnWiring);
  expect(planned.map(unit=>unit.kind.name).sort()).toEqual(['dependent','sample']);
 } finally {await queue.stop();await owner.close();rmSync(folder,{recursive:true,force:true});}
},30000);
