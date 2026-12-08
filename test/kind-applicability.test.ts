import {fillPlanView} from '../src/knowledge/fill-plan.js';
import { planPluginTurns, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createTestDatabaseOwner } from './test-database.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { validateProductManifests, publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { fillProductProfile } from '../src/graph/product-profile.js';
import { createGitSnapshotSource } from '../src/plugin/repository-snapshot.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { assertApplicability, assertOutcomeApplicability, cascadeApplicability, storedApplicability } from '../src/graph/applicability.js';
import { readKindAssertions } from '../src/graph/records.js';
import { writeAssertion } from '../src/graph/write.js';

for (const kubernetes of [false,true]) test(`0039.35: pinned fixture ${kubernetes ? 'with':'without'} Kubernetes markers, explicit cascade only`,async () => {
 const folder=mkdtempSync(join(tmpdir(),'profile-fixture-'));
 mkdirSync(join(folder,'madarch'));
 writeFolderManifest(folder,`kinds:
  cluster:
    source: graph
    applicability: {dependencies: [], markers: ['**/Chart.yaml'], profile: deployment}
  workload:
    source: graph
    applicability: {dependencies: [cluster], markers: []}
  workload-detail:
    source: graph
    applicability: {dependencies: [workload], markers: []}
  structural:
    source: graph
    derives-from: [cluster]
  profile:
    source: graph
    profile-markers: {languages: ['**/*.ts']}
    key-edges: [{role: scope, edge: profile-scope, side: from}]
    fields:
    - {name: languages, type: json, schema: {$schema: 'https://json-schema.org/draft/2020-12/schema', type: array, items: {type: string}}, nullable: true, producers: [profile-markers]}
edges:
- name: profile-scope
  from: [profile]
  to: [system.product]
  cardinality: {from: {min: 1, max: 1}, to: {min: 0, max: null}}
  on-parent-delete: cascade
  labels: {en: {out: describes, in: described by}, ru: {out: describes, in: described by}}
`);
 writeFileSync(join(folder,'README.md'),'fixture');
 writeFileSync(join(folder,'main.ts'),'export const value = 1;');
 if(kubernetes)writeFileSync(join(folder,'Chart.yaml'),'apiVersion: v2');
 execFileSync('git',['init','-q',folder]);
 execFileSync('git',['-C',folder,'add','.']);
 execFileSync('git',['-C',folder,'-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','fixture']);
 const validated=validateProductManifests(folder);
 if(!validated.ok || validated.value===undefined)throw new Error(JSON.stringify(validated));
 const manifest=validated.value.manifest;
 const snapshot = {manifest, locks:new Map()};
 const contract=withManifestContract(graphContractOf(manifest));
 const owner=await createTestDatabaseOwner({graphContract:contract});
 try {
  await publishValidatedManifests(owner,validated.value,contract);
  const commit = execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  // Reverse the marker in the worktree after pinning: the profile must use the committed tree.
  if (kubernetes) rmSync(join(folder, 'Chart.yaml'));
  else writeFileSync(join(folder, 'Chart.yaml'), 'apiVersion: v2');
  const source=createGitSnapshotSource([{id:'fixture',root:folder,form:'code',commit}]);
  expect(await fillProductProfile(owner,contract,snapshot,createGitSnapshotSource([]))).toEqual([]);
  await expect(fillProductProfile(owner,contract,snapshot,createGitSnapshotSource([{id:'missing',root:join(folder,'missing'),form:'code',commit:'HEAD'}]))).rejects.toThrow();
  expect(await storedApplicability(owner,contract,snapshot)).toEqual([]);
  const marks=await fillProductProfile(owner,contract,snapshot,source);
  if (marks === undefined) throw new Error(`${manifest.file}:1: expected a profile observation`);
  const profiles = await owner.run(tx=>readKindAssertions(tx,'vertex','profile',['languages'],{contract}));
  expect(profiles[0]?.values['languages']).toEqual(['main.ts']);
  expect(marks.find(mark=>mark.kind==='cluster')?.state).toBe(kubernetes?'applicable':'inapplicable');
  expect(marks.find(mark=>mark.kind==='structural')).toBeUndefined();
  expect(marks.find(mark=>mark.kind==='workload')?.state).toBe(kubernetes?undefined:'inapplicable');
  expect(marks[0]?.evidence.length).toBeGreaterThan(0);
  const declaration = parsePluginManifest(JSON.stringify({name:'mock-agent',version:'1.0.0',entry:'index.ts',runtime:{name:'bun',version:Bun.version},agent:{prompt:'Mock only',roots:['product'],catalogue:true},produces:[{kind:'cluster',fields:'*'}]}),join(folder,'plugin.json'));
  const agentManifest = {...manifest,plugins:new Map([['mock-agent',{id:'mock-agent',version:'1.0.0',inputs:[],outputs:['cluster'],closure:[],line:1,declaration,contract:{id:'mock-agent',version:'1.0.0',reads:'unit' as const,file:join(folder,'plugin.json'),agent:declaration.agent,vertices:[],edges:[]}}]])};
  const planned = await planPluginTurns({owner,contract,manifest:agentManifest,snapshots:source,productFolder:folder,locks:new Map([['mock-agent',{id:'mock-agent',version:'1.0.0',closure:'a'.repeat(64),path:'plugins/mock-agent',line:1}]]),targets:{kinds:['cluster']},agent:{}} as unknown as PluginTurnWiring);
  expect(planned.map(unit=>unit.kind.name)).toEqual(['cluster']);
  const view=fillPlanView(agentManifest,folder,['cluster'],['cluster'],[],false,marks);
  expect(view.skipped.find(skip=>skip.kind==='cluster')?.reason).toBe(kubernetes?undefined:marks.find(mark=>mark.kind==='cluster')?.reason);
  expect(view.skipped.find(skip=>skip.kind==='cluster')?.conditional).toBe(kubernetes?undefined:true);
  expect(view.units.map(unit=>unit.kind)).toEqual(['cluster']);
  if(kubernetes){
   const excluded = createGitSnapshotSource([{id:'fixture',root:folder,form:'product',commit}]);
   const unread = await fillProductProfile(owner,contract,snapshot,excluded,1);
   expect(unread?.find(mark=>mark.kind==='cluster')?.state).toBe('applicable');
   const empty = await fillProductProfile(owner,contract,snapshot,excluded,0);
   expect(empty?.find(mark=>mark.kind==='cluster')?.state).toBe('inapplicable');
   expect(empty?.find(mark=>mark.kind==='workload')?.state).toBe('inapplicable');
   const cleared = await owner.run(tx=>readKindAssertions(tx,'vertex','profile',['languages'],{contract}));
   expect(cleared[0]?.values['languages']).toEqual([]);
  }
  if(!kubernetes){
   const records=await owner.run(tx=>readKindAssertions(tx,'vertex','system.kind-applicability',['state'],{contract}));
   expect(records.some(record=>record.selectedAssertions.some(assertion=>assertion.evidence.some(uid=>records.some(parent=>parent.assertions.some(a=>a.id===uid)))))).toBe(true);
  }

  const evidence = [{target:{kind:'system.assertion',key:{},uid:(await owner.run(tx=>readKindAssertions(tx,'vertex','system.kind-applicability',['state'],{contract})))[0]!.selectedAssertions.find(row=>row.property==='state')!.id}}];
  if (!kubernetes) {
   await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'profile-markers');
    await assertApplicability(tx,contract,'cluster','applicable','Instances now found',evidence,snapshot,'profile-markers');
    await cascadeApplicability(tx,contract,snapshot);
   });
   const replaced = await storedApplicability(owner,contract,snapshot);
   expect(replaced.find(mark=>mark.kind==='cluster')?.state).toBe('applicable');
   expect(replaced.find(mark=>mark.kind==='cluster')?.contested).toBe(false);
   expect(replaced.find(mark=>mark.kind==='workload')?.state).not.toBe('inapplicable');
   const lock = {id:'mock-agent',version:'1.0.0',closure:'a'.repeat(64),path:'plugins/mock-agent',line:1};
   const withAgent = {manifest:agentManifest, locks:new Map([[lock.id,lock]])};
   await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'mock-agent');
    await assertApplicability(tx,contract,'cluster','inapplicable','Searched another snapshot',evidence,withAgent,'mock-agent');
    await cascadeApplicability(tx,contract,withAgent);
   });
   const marksWithAgent = await storedApplicability(owner,contract,withAgent);
   const other = marksWithAgent.find(mark => mark.kind === 'cluster')!;
   expect(other).toMatchObject({state:'inapplicable',contested:true,reason:'Searched another snapshot',evidence:[evidence[0]!.target.uid]});
   expect(marksWithAgent.find(mark => mark.kind === 'workload')).toMatchObject({state:'inapplicable',ancestor:'cluster'});
   const revised = { ...withAgent, locks: new Map([[lock.id,{...lock,closure:'b'.repeat(64)}]]) };
   const revisedMarks = await storedApplicability(owner,contract,revised);
   expect(revisedMarks.find(mark => mark.kind === 'cluster')).toEqual(replaced.find(mark => mark.kind === 'cluster'));
   expect(revisedMarks.find(mark => mark.kind === 'workload')).toBeUndefined();
   const kindsWithoutDependency = new Map(agentManifest.kinds);
   const workload = kindsWithoutDependency.get('workload')!;
   const {applicability: _rule, ...independentWorkload} = workload;
   kindsWithoutDependency.set('workload', independentWorkload);
   const independent = await storedApplicability(owner,contract,{ ...withAgent, manifest:{...agentManifest,kinds:kindsWithoutDependency} });
   expect(independent.find(mark => mark.kind === 'cluster')).toEqual(other);
   expect(independent.find(mark => mark.kind === 'workload')).toBeUndefined();

   const kindsWithoutCluster = new Map(agentManifest.kinds);
   kindsWithoutCluster.delete('cluster');
   expect(await storedApplicability(owner,contract,{ ...withAgent, manifest:{...agentManifest,kinds:kindsWithoutCluster} })).toEqual([]);

   // Completion of a skipped unit cannot replace the source's observation.
   await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'mock-agent');
    await assertOutcomeApplicability(tx,contract,{plugin:'mock-agent',kind:'cluster',outcome:'inapplicable',produced:0,reason:'No applicable document'},other.evidence[0]!,other.reason,withAgent);
   });
   expect(await storedApplicability(owner,contract,withAgent)).toEqual(marksWithAgent);

   // Reconfirming the same answer after a relock must establish a different exact ancestor.
   const newAssertion = await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'mock-agent');
    return await assertApplicability(tx,contract,'cluster','inapplicable',other.reason,evidence,revised,'mock-agent');
   });
   const renewed = await storedApplicability(owner,contract,revised);
   expect(renewed.find(mark => mark.kind === 'cluster')).toEqual(other);
   const priorAssertion = marksWithAgent.find(mark => mark.kind === 'workload')!.evidence[0]!;
   expect(newAssertion).not.toBe(priorAssertion);
   expect(renewed.find(mark => mark.kind === 'workload')?.evidence).toEqual([newAssertion]);
   expect(await storedApplicability(owner,contract,withAgent)).toEqual(replaced);

   // A later legacy statement replaces the old statement in its stream before the freshness check.
   await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'mock-agent');
    const records = await readKindAssertions(tx,'vertex','system.kind-applicability',['state','reason'],{contract});
    const mark = records.find(record => record.values.reason === other.reason)!;
    await writeAssertion(tx,contract,{sort:'vertex',kind:'system.kind-applicability',subjectId:String(mark.id),property:'state',operation:'assert',value:'empty',evidence});
   });
   expect(await storedApplicability(owner,contract,revised)).toEqual(replaced);

   const observe = async (producer: string, kind: string, state: 'applicable' | 'inapplicable', reason: string, snapshot = revised) =>
    await owner.transaction('write',async tx=>{
     await startupBinding(tx,contract,producer);
     return await assertApplicability(tx,contract,kind,state,reason,evidence,snapshot,producer);
    });
   const clusterId = await observe('mock-agent','cluster','inapplicable','Cluster search found no instances');
   await owner.transaction('write',async tx=>{
    await startupBinding(tx,contract,'mock-agent');
    await cascadeApplicability(tx,contract,revised);
   });
   const cascaded = await storedApplicability(owner,contract,revised);
   expect(cascaded.find(mark=>mark.kind==='workload')).toMatchObject({state:'inapplicable',ancestor:'cluster',evidence:[clusterId]});
   const detail = cascaded.find(mark=>mark.kind==='workload-detail')!;
   expect(detail).toMatchObject({state:'inapplicable',ancestor:'workload'});
   expect(detail.evidence).not.toContain(clusterId);

   await observe('profile-markers','cluster','applicable','Cluster marker now present');
   const restored = await storedApplicability(owner,contract,revised);
   expect(restored.find(mark=>mark.kind==='cluster')).toMatchObject({state:'applicable',contested:true});
   expect(restored.find(mark=>mark.kind==='workload')).toBeUndefined();
   expect(restored.find(mark=>mark.kind==='workload-detail')).toBeUndefined();

   const withIndependentWorkload = {
    ...revised,
    manifest: {...agentManifest,plugins:new Map(agentManifest.plugins).set('mock-agent',{
     ...agentManifest.plugins.get('mock-agent')!,
     declaration: {...declaration,produces:[...declaration.produces,{kind:'workload',fields:'*' as const}]},
    })},
   };
   const workloadId = await observe('mock-agent','workload','inapplicable','Independent workload search',withIndependentWorkload);
   const independentCascade = await storedApplicability(owner,contract,withIndependentWorkload);
   expect(independentCascade.find(mark=>mark.kind==='workload')).toEqual({
    kind:'workload',state:'inapplicable',reason:'Independent workload search',contested:false,evidence:[evidence[0]!.target.uid],
   });
   expect(independentCascade.find(mark=>mark.kind==='workload-detail')).toMatchObject({
    state:'inapplicable',ancestor:'workload',evidence:[workloadId],
   });
  }

 }finally{await owner.close();rmSync(folder,{recursive:true,force:true});}
},30000);
