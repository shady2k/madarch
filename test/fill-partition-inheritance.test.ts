import { readRunInheritedUnitsIn } from '../src/graph/fill-state.js';
/**
 * What a repeat fill owes an unchanged repository (madarch-aljjs): the partitions a deterministic producer enumerated are
 * the same work, so a later fill inherits them instead of reading every file again, and the run's own count of written
 * entities answers nothing was created or updated. The fixture is the fill's existing one over a product with one linked
 * repository, grown with a producer that enumerates one partition per file of the pinned tree.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readProgress, readRunEntityCounts } from '../src/graph/fill-orchestration.js';
import { publishedFixtureStages as createStagesFill, fixtureGraphContract, runPublishedFixtureFill } from './fill-publication-fixture.js';
import { admitUnits, driveRun, planRun, predictUnitReuse, startRun, workOnce, type UnitRef } from '../src/fill/orchestrator.js';
import { FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScope } from '../src/fill/plugin-turns.js';
import type { ProducerOutcomeDraft } from '../src/fill/producer-outcomes.js';
import { readUnit } from '../src/graph/fill-state.js';
import { barrierWorld, seamsStage } from './fill-barrier-fixture.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { fixture, open, publishSnapshot } from './plugin-fill-scenario-fixture.js';

import { connectAcpAgent } from '../src/fill/acp.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { RELEASE_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
import { answer, createProbeSummaryFixture, MALFORMED, readSummaries, submissionPeer } from './probe-summary-fixture.js';

/** One commit in the fixture product's own repository. */
function commitToProduct(product: string, message: string): void {
  const git = (...args: string[]) => execFileSync('git', ['-C', product, ...args], { encoding: 'utf8', stdio: 'pipe' });
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', message);
}

/** One product declaration edit: the paths a kind's producer leaves out, as its catalogue declaration writes them. */
function declareExclude(product: string, kind: string, patterns: readonly string[]): void {
  const manifest = parse(readFolderManifestText(product)) as { kinds: Record<string, Record<string, unknown>> };
  writeFolderManifest(product, stringify({ ...manifest, kinds: { ...manifest.kinds, [kind]: { ...manifest.kinds[kind], exclude: [...patterns] } } }, { lineWidth: 0 }));
  commitToProduct(product, `the kind ${kind} leaves out ${patterns.join(', ')}`);
}

/** The partitioned repository unit the fixture's producer plans, as the run's seams name it. */
const UNIT: UnitRef = { stageId: 'plugin-turns', stageUnitId: 'scenarios:File', unitId: 'plugin-turns/scenarios:File', scope: 'File', generation: 1 };

test('a repeat fill over an unchanged repository inherits the partitioned repository and writes no entity', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run, rows } = await open(f);
  try {
    const first = await run('File', 'partition-1');
    expect(first).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);
    // The owner's own repeat (madarch-aljjs): the product's repository gained a commit of its own files while the linked
    // repository did not move. A plugin turn enumerates the linked repositories and never the product's own checkout
    // (ALX-1937), so the partitions it published are the same work.
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');

    const second = await run('File', 'partition-2');
    expect(second).toMatchObject({ ok: true, state: 'succeeded' });
    const events = await readProgress(owner, 'partition-2');
    // The producer's unit stands on the same key, so the run inherits it: no plugin turn starts, and no partition child
    // is sealed for the files it published. The barrier is the run's own unit and runs in every run.
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
    expect([...new Set(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId))]).toEqual(['plugin-turns/finalize-retirements']);
    expect(events.filter((event) => event.kind === 'unit-stale' && event.unitId !== 'plugin-turns/finalize-retirements')).toEqual([]);
    // The screen counts the run's own work: nothing was created, nothing was updated, and the inherited facts still stand.
    expect(await readRunEntityCounts(owner, 'partition-2')).toEqual({ producers: [], totals: [] });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);

    // And with no commit at all the same key stands as it stood.
    const third = await run('File', 'partition-3');
    expect(third).toMatchObject({ ok: true, state: 'succeeded' });
    // Proven no-op (ALX-4580): inherits coverage via the run baseline without writing per-unit `unit-inherited` progress rows.
    expect((await readProgress(owner, 'partition-3')).filter((event) => event.kind === 'unit-inherited')).toEqual([]);
    expect((await owner.transaction('snapshot', tx => readRunInheritedUnitsIn(tx, 'partition-3'))).map((unit) => unit.unitId)).toContain('plugin-turns/scenarios:File');
    expect(await readRunEntityCounts(owner, 'partition-3')).toEqual({ producers: [], totals: [] });
  } finally { await owner.close(); }
}, 180_000);

test("a plugin turn's named inputs name the linked repositories and its own lock, never the product's own checkout", async () => {
  const f = fixture('partitioned-repository');
  const { owner } = await open(f);
  try {
    const inputs = async () => {
      const fill = await createStagesFill({ product: f.product, database: owner, prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); } });
      return await fill.wiring.inputs(UNIT);
    };
    const first = await inputs();
    // What the plugins enumerate is named, what the unit runs, and the product's declarations that shape the request.
    expect(Object.keys(first).sort()).toEqual(['declarations', 'plugin', 'repositories', 'stages']);
    expect(first['plugin']).toContain('scenarios@1.0.0+');
    // A commit to the product's own files that moves no plugin closure is no movement of what the plugins read: the
    // product's own checkout is pinned so the manifests are read and reaches no producer of code (ALX-1937).
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');
    expect(await inputs()).toEqual(first);
    // A moved lock is that plugin's work, and no other input of the unit moved with it.
    const lock = join(f.product, 'madarch', 'plugins.lock');
    writeFileSync(lock, readFileSync(lock, 'utf8').replace(/closure: [0-9a-f]{64}/, `closure: ${'f'.repeat(64)}`));
    commitToProduct(f.product, 'the plugin moves');
    const moved = await inputs();
    expect(moved['plugin']).not.toEqual(first['plugin']);
    expect(moved['repositories']).toEqual(first['repositories']);
    expect(moved['stages']).toEqual(first['stages']);
    expect(moved['declarations']).toEqual(first['declarations']);
  } finally { await owner.close(); }
}, 60_000);

test('a declaration that shapes the plugin request moves the unit, where a page of the product keeps it', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run } = await open(f);
  try {
    expect(await run('File', 'declaration-1')).toMatchObject({ ok: true, state: 'succeeded' });
    const declared = async () => {
      const fill = await createStagesFill({ product: f.product, database: owner, prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); } });
      return await fill.wiring.inputs(UNIT);
    };
    const before = await declared();
    // A page of the product's own files shapes no request: the unit stands on the same key and inherits.
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');
    expect(await declared()).toEqual(before);

    // The kind's own `exclude` is what the producer is asked for, so the generation it published no longer stands: the
    // plugin runs again and applies the new exclusion (madarch-aljjs, the review of ALX-3450).
    declareExclude(f.product, 'File', ['docs/private/**']);
    const moved = await declared();
    expect(moved['declarations']).not.toEqual(before['declarations']);
    expect(moved['plugin']).toEqual(before['plugin']);
    expect(moved['repositories']).toEqual(before['repositories']);
    expect(moved['stages']).toEqual(before['stages']);

    expect(await run('File', 'declaration-2')).toMatchObject({ ok: true, state: 'succeeded' });
    const events = await readProgress(owner, 'declaration-2');
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).not.toContain('plugin-turns/scenarios:File');
    expect(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
  } finally { await owner.close(); }
}, 180_000);

test('a moved commit of the linked repository replaces the producer, and its partitions follow the new tree', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run, rows, contract } = await open(f);
  try {
    expect(await run('File', 'pin-1')).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);
    // A page the plugin has never seen: the linked repository gains it after the plugin is installed, and the pin moves.
    f.advance('docs/four.md', 'Authored page four.\n');
    await publishSnapshot(owner, contract, ['Authored page four.\n']);

    expect(await run('File', 'pin-2')).toMatchObject({ ok: true, state: 'succeeded' });
    // The producer enumerates the tree it is pinned to: the moved pin is one partition more, not the three it was given.
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/four.md', 'docs/one.md', 'docs/three.md', 'docs/two.md']);
    const events = await readProgress(owner, 'pin-2');
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).not.toContain('plugin-turns/scenarios:File');
    expect(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
  } finally { await owner.close(); }
}, 180_000);

test('plugin-turns inherits clean coverage across runs and plans incomplete or inapplicable roots again', async () => {
  const partial = { end: 'partial', problems: 0 } as const;
  const coverage = {
    abstained: { outcome: 'abstained', produced: 0, ...partial },
    'partial-fact': { outcome: 'completed', produced: 1, ...partial },
    inapplicable: { outcome: 'inapplicable', produced: 0, end: 'inapplicable' },
    empty: { outcome: 'empty', produced: 0, end: 'complete' },
    disk: { outcome: 'completed', produced: 1, end: 'complete' },
    git: { outcome: 'unchanged', produced: 0, end: 'complete' },
  } satisfies Record<string, Omit<ProducerOutcomeDraft, 'plugin' | 'kind'>>;
  const roots = Object.keys(coverage);
  const seam = seamsStage({ roots });
  // The first run fills all the roots under test and ends partial because the unit bound leaves one out.
  let bounded = true;
  const opened = await barrierWorld({
    ...seam, id: 'plugin-turns',
    plan: () => ({
      coverage: 'planned',
      units: [...roots.map(id => ({ id, scope: id })),
        { id: FINALIZE_RETIREMENTS_UNIT, scope: finalizeRetirementsScope(roots) },
        ...(bounded ? [{ id: 'past-bound', scope: 'past-bound' }] : [])],
    }),
    execute(unit, context) {
      const result = coverage[unit.id as keyof typeof coverage];
      if (result === undefined) return seam.execute(unit, context);
      context.completeOutcome?.({ ...result, plugin: unit.id, kind: 'fixture' });
      return { outcome: 'draft' };
    },
  }, undefined, { maxInFlight: roots.length, maxUnits: roots.length + 1 });
  const { orchestrator } = opened;
  const forecast = (id: string) => predictUnitReuse(orchestrator, {
    stageId: 'plugin-turns', unitId: `plugin-turns/${id}`, stageUnitId: id, scope: id, generation: 1,
  });
  try {
    expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
    expect((await driveRun(orchestrator, { runId: 'run-1', workers: roots.length })).run.state).toBe('completed_partial');
    expect(await forecast('partial-fact')).toEqual({ state: 'plan', cause: 'the previous result was incomplete' });
    expect(await forecast('empty')).toEqual({ state: 'reuse' });
    expect((await readUnit(orchestrator.database, 'plugin-turns/partial-fact'))?.generation).toBe(1);
    bounded = false;
    expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
    const second = await planRun(orchestrator, { runId: 'run-2' });
    if (second.outcome !== 'planned') throw new Error(JSON.stringify(second));
    expect(second.reused.toSorted()).toEqual(['plugin-turns/disk', 'plugin-turns/empty', 'plugin-turns/git']);
    for (const id of ['abstained', 'partial-fact', 'inapplicable', FINALIZE_RETIREMENTS_UNIT]) {
      const unitId = `plugin-turns/${id}`;
      expect(second.units.find(unit => unit.unitId === unitId)?.generation).toBe(2);
      const events = await readProgress(orchestrator.database, 'run-2');
      expect(events.some(event => event.unitId === unitId && event.kind === 'unit-inherited')).toBe(false);
      if (id.startsWith('partial') || id === 'abstained') {
        expect(events.find(event => event.unitId === unitId && event.kind === 'unit-stale')?.summary)
          .toContain('the previous result was incomplete');
      }
    }
  } finally {
    await opened.close();
  }
}, 60_000);

test('each agent execution input invalidates the agent alone and a legacy generation misses once', async () => {
  const fingerprint = { agentId: 'a', modelId: 'm', reasoningId: 'r', promptRevision: 'p', answerSchemaRevision: 's', adapterRevision: 'v', language: 'en' };
  const keys = Object.keys(fingerprint) as (keyof typeof fingerprint)[];
  const agents = ['agent', 'legacy'];
  const stage = seamsStage({ roots: ['disk', 'git', ...agents], barrier: false });
  const inputs = new Map([['agent', JSON.stringify(fingerprint)]]);
  const opened = await barrierWorld({ ...stage, id: 'plugin-turns' }, async ref => {
    const named: Record<string, string> = {};
    const input = inputs.get(ref.stageUnitId);
    if (input !== undefined) named['agent-execution'] = input;
    return named;
  });
  const { orchestrator } = opened;
  async function plan(runId: string) {
    expect((await startRun(orchestrator, { runId })).ok).toBe(true);
    const result = await planRun(orchestrator, { runId });
    if (result.outcome !== 'planned') throw new Error(JSON.stringify(result));
    return result;
  }
  try {
    const ref = { stageId: 'plugin-turns', stageUnitId: 'agent', unitId: 'plugin-turns/agent', scope: 'agent', generation: 1 };
    inputs.set('agent', '');
    expect(await predictUnitReuse(orchestrator, ref)).toEqual({ state: 'plan', cause: 'no previous generation' });
    inputs.set('agent', JSON.stringify(fingerprint));
    await plan('first');
    expect((await driveRun(orchestrator, { runId: 'first', workers: 4 })).run.state).toBe('succeeded');
    expect(await predictUnitReuse(orchestrator, ref)).toEqual({ state: 'reuse' });
    for (const key of keys) {
      inputs.set('agent', JSON.stringify({ ...fingerprint, [key]: 'changed' }));
      expect(await predictUnitReuse(orchestrator, ref)).toEqual({ state: 'plan', cause: 'the agent executor or its revisions changed' });
    }
    expect((await readUnit(orchestrator.database, ref.unitId))?.generation).toBe(1);
    inputs.set('legacy', JSON.stringify(fingerprint));
    const second = await plan('second');
    expect(second.reused.toSorted()).toEqual(['plugin-turns/disk', 'plugin-turns/git']);
    expect(second.units.map(unit => unit.unitId).toSorted()).toEqual(agents.map(id => `plugin-turns/${id}`).toSorted());
    expect(second.units.every(unit => unit.generation === 2)).toBe(true);
    const events = (await readProgress(orchestrator.database, 'second')).filter(event => event.kind === 'unit-stale');
    expect(events.find(event => event.unitId === 'plugin-turns/legacy')?.summary).toContain('recorded no agent execution fingerprint');
    expect(events.find(event => event.unitId === ref.unitId)?.summary).toContain('the agent executor or its revisions changed');
    const admitted = await admitUnits(orchestrator, { runId: 'second' });
    expect(admitted.admitted).toHaveLength(2);
    const published = await Promise.all(admitted.admitted.map((_, index) => workOnce(orchestrator, { worker: `second-${index}` })));
    expect(published.map(one => one.result)).toEqual(['published', 'published']);
    for (const id of ['disk', 'git', ...agents]) {
      expect(await predictUnitReuse(orchestrator, { ...ref, unitId: `plugin-turns/${id}`, stageUnitId: id, scope: id }))
        .toEqual({ state: 'reuse' });
    }
    inputs.set('agent', '');
    expect(await predictUnitReuse(orchestrator, ref)).toMatchObject({ state: 'unknown' });
  } finally {
    await opened.close();
  }
}, 60_000);

test('another partial generation preserves the fact the previous partial turn published', async () => {
  const f = createProbeSummaryFixture(true, submissionPeer(
    'await submitFixtureFacts({ vertices: [' + JSON.stringify({
      ...answer.vertices[0]!, evidence: { path: 'docs/a.md', lineStart: 1, lineEnd: 1 },
    }) + '] }); process.exit(17);',
  ));
  const contract = await fixtureGraphContract(f.product);
  const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
  const unitId = 'plugin-turns/probe-summary:probe.summary';
  const repeat = () => runPublishedFixtureFill({
    product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner,
    prepareContract: async contract => { await prepareStore(owner, { contract }); },
    home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'],
    limits: { retryDelayMs: 0 },
    pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] }, connect: connectAcpAgent },
  });
  try {
    const first = await repeat();
    if (!first.ok) throw new Error(JSON.stringify(first));
    expect((await readProducerOutcomes(owner, { runId: first.runId, unitId })).at(-1))
      .toMatchObject({ generation: 1, outcome: 'completed', produced: 1, end: 'partial' });
    expect((await readSummaries(owner, contract)).map(row => row.values.title)).toEqual(['Alpha and Beta']);

    // The same pinned inputs and a partial turn with no usable facts. It may revise only facts it actually covers.
    writeFileSync(f.fake, MALFORMED);
    const second = await repeat();
    if (!second.ok) throw new Error(JSON.stringify(second));
    expect(second.units.find(unit => unit.unitId === unitId)).toMatchObject({ generation: 2, attempts: 1 });
    expect((await readProducerOutcomes(owner, { runId: second.runId, unitId })).at(-1))
      .toMatchObject({ outcome: 'abstained', produced: 0, end: 'partial' });
    const events = await readProgress(owner, second.runId);
    expect(events.find(event => event.unitId === unitId && event.kind === 'unit-stale')?.summary)
      .toContain('the previous result was incomplete');
    expect(events.some(event => event.unitId === unitId && event.kind === 'unit-inherited')).toBe(false);
    expect((await readSummaries(owner, contract)).map(row => row.values.title)).toEqual(['Alpha and Beta']);
  } finally {
    await owner.close();
    rmSync(f.root, { recursive: true, force: true });
  }
}, 180_000);
