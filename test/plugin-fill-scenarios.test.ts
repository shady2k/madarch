import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { runFill } from '../src/fill/run.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { claimFillRun, FILL_RUN_QUEUE, openFillRunQueue, settleFillRun } from '../src/fill/run-jobs.js';
import { writeContractOf } from '../src/graph/graph-writes.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { StoredAssertion } from '../src/graph/assertion-read.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import type { ProgressSink } from '../src/fill/orchestrator.js';
import { readProgress, writeFillEndIfAbsent } from '../src/graph/fill-orchestration.js';
import { edgeRowsIn, readRun } from '../src/graph/fill-state.js';
import { publishValidatedManifests, readPublishedManifestWithRevision, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { readKindsAssertions } from '../src/graph/records.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { fixture, open, publishSnapshot } from './plugin-fill-scenario-fixture.js';
import { browserFetch } from './browser-session.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { startPreparedServer } from './prepared-server.js';

async function expectOutputOperation(owner: DatabaseOwner, kind: string, assertion: StoredAssertion | undefined) {
  if (!assertion?.unit) throw new Error(`${kind}.text has no published unit lineage`);
  const { operationUid, author: authorUid, unit: unitUid } = assertion;
  await owner.transaction('snapshot', async tx => {
    const [[operation] = [], [plugin] = [], [unit] = []] = await readKindsAssertions(tx, [
      { sort: 'vertex', kind: 'system.operation', fields: ['key'], subjectUids: [operationUid] },
      { sort: 'vertex', kind: 'plugin', fields: ['label'], subjectUids: [authorUid] },
      { sort: 'vertex', kind: 'system.unit', fields: ['unit_name'], subjectUids: [unitUid] },
    ]);
    expect(operation?.values.key).toEqual(expect.any(String));
    expect(plugin?.values.label).toBe('scenarios');
    expect(unit?.values.unit_name).toBe(`plugin-turns/scenarios:${kind}`);
    const [authors, units] = await Promise.all([
      edgeRowsIn(tx, 'system.operation-author', 'from', [operation!.id]),
      edgeRowsIn(tx, 'system.operation-unit', 'from', [operation!.id]),
    ]);
    const [activeAuthors, activeUnits] = await readKindsAssertions(tx, [
      { sort: 'edge', kind: 'system.operation-author', fields: [], subjectIds: authors.map(edge => edge.id) },
      { sort: 'edge', kind: 'system.operation-unit', fields: [], subjectIds: units.map(edge => edge.id) },
    ]);
    expect(activeAuthors!.map(edge => edge.to)).toEqual([plugin!.id]);
    expect(activeUnits!.map(edge => edge.to)).toEqual([unit!.id]);
  });
}

test('one multi-output process reads X for A and Y for B without selecting the other branch', async () => {
  const f = fixture('multi'); const { owner, run, rows } = await open(f);
  try {
    const a = await run('A', 'only-a'); expect(a.ok).toBe(true); if (!a.ok) throw new Error(JSON.stringify(a));
    expect(a.state).toBe('succeeded');
    expect(a.units.filter(unit => unit.stageId === 'plugin-turns').map(unit => unit.unitId).sort()).toEqual(['plugin-turns/finalize-retirements', 'plugin-turns/scenarios:A', 'plugin-turns/scenarios:X']);
    expect(await rows('A')).toEqual([expect.objectContaining({ text: 'authored X' })]);
    expect(await rows('Y')).toEqual([]); expect(await rows('B')).toEqual([]);
    const b = await run('B', 'only-b'); expect(b.ok).toBe(true); if (!b.ok) throw new Error(JSON.stringify(b));
    expect(b.state).toBe('succeeded');
    expect(await rows('B')).toEqual([expect.objectContaining({ text: 'authored Y' })]);
    const outcomes = await readProducerOutcomes(owner, { runId: 'only-b' });
    // The run's barrier is a producer unit of this stage too, and it deferred nothing here (ALX-2108).
    expect(outcomes.map(outcome => outcome.kind).sort()).toEqual(['B', 'Y', 'finalize-retirements']);
    for (const kind of ['X', 'A', 'Y', 'B']) {
      const [output] = await rows(kind);
      await expectOutputOperation(owner, kind, output?.assertions.find(assertion => assertion.property === 'text'));
    }
  } finally { await owner.close(); }
}, 300_000);

test.each(['unselected-write', 'undeclared-read'] as const)('real plugin %s fails without publishing forbidden or selected output, and its sink hears the durable record', async mode => {
  const f = fixture(mode); const { owner, run, rows } = await open(f);
  const target = mode === 'unselected-write' ? 'Files' : 'A';
  const heard: Parameters<ProgressSink>[0][] = [];
  try {
    // Keep the retry attempts for these deterministic violations and skip the backoff between them.
    const result = await run(target, mode, { limits: { retryDelayMs: 0 }, sink: event => { heard.push(event); } });
    expect(result.ok && result.state === 'succeeded').toBe(false);
    expect(await rows(target)).toEqual([]);
    if (mode === 'unselected-write') expect(await rows('Summary')).toEqual([]);
    else { expect(await rows('Y')).toEqual([]); expect(await rows('X')).toHaveLength(1); }
    const outcomes = await readProducerOutcomes(owner, { runId: mode });
    expect(outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: target, outcome: 'failed' })]));
    expect(outcomes.find(outcome => outcome.kind === target)?.reason).toContain(mode === 'unselected-write'
      ? 'the plugin declares no vertex kind "Summary"; it declares Files'
      : 'undeclared catalogue read of Y; declare this input in produces[].reads');
    expect(await readProducerOutcomes(owner, { runId: mode })).toEqual(outcomes);
    // The sink hears the run's durable record whole: every event, in its order, the failed unit's included.
    const durable = await readProgress(owner, mode);
    expect(heard).toEqual([...durable]);
    expect(heard.filter(event => event.kind === 'unit-failed')).toEqual(durable.filter(event => event.kind === 'unit-failed'));
    expect(durable.some(event => event.kind === 'unit-failed')).toBe(true);
  } finally { await owner.close(); }
}, 300_000);

/** Product metadata still uses real Git; only the producer's system-tool probe is unavailable/old. */
test.each(['unavailable', 'old'] as const)('system Git %s fails each Git output durably while an unrelated producer publishes', async mode => {
  const f = fixture('system-git');
  const { owner, run, rows } = await open(f);
  const previousPath = process.env.PATH;
  const realGit = Bun.which('git');
  if (realGit === null) throw new Error('fixture setup requires Git');
  const bin = join(f.home, 'git-probe'); mkdirSync(bin);
  const executable = join(bin, 'git');
  writeFileSync(executable, `#!/bin/sh\nif [ "$1" = "--version" ]; then\n${mode === 'old' ? 'echo "git version 2.30.5"' : 'echo "git unavailable for producer" >&2; exit 127'}\nelse\nexec ${JSON.stringify(realGit)} "$@"\nfi\n`);
  chmodSync(executable, 0o755);
  process.env.PATH = `${bin}:${previousPath ?? ''}`;
  try {
    const runId = `system-git-${mode}`;
    const result = await run(['X', 'Y', 'Healthy'], runId);
    expect(result.ok).toBe(true); if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.state).not.toBe('succeeded');
    // The owner's final-run rule leaves no blocked unit: the failed plugin's dependants are skipped-because.
    for (const kind of ['X', 'Y']) {
      expect(result.units.find(unit => unit.unitId === `plugin-turns/scenarios:${kind}`)?.state).toBe('skipped');
    }
    expect(await rows('X')).toEqual([]); expect(await rows('Y')).toEqual([]);
    expect(await rows('Healthy')).toEqual([expect.objectContaining({ text: 'still filled' })]);
    const retried = (await readProgress(owner, runId)).filter(event => event.kind === 'unit-retried');
    expect(retried).toEqual([]);
    const outcomes = await readProducerOutcomes(owner, { runId });
    // Dependants skipped by the failed plugin publish no outcome; the unrelated producer still does.
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ plugin: 'healthy', kind: 'Healthy', outcome: 'completed', produced: 1 });
    // Read completion metadata again in a separate committed transaction: failures are not private drafts.
    expect(await readProducerOutcomes(owner, { runId })).toEqual(outcomes);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    await owner.close();
  }
}, 300_000);

test('real plugin turns settle ordering dependencies and admit required roles against the pinned graph', async () => {
  const f = fixture('key-parents');
  const { owner, run, rows, contract } = await open(f);
  const seed = async (vertices: Parameters<typeof publishGraphDrafts>[2]['vertices']) => {
    await owner.transaction('write', async tx => {
      const installed = await startupBinding(tx, contract, 'scenario-input');
      await publishGraphDrafts(tx, installed.contract, { vertices, removals: [] });
    });
  };
  const fact = { producer: 'scenario-input', producerVersion: '1' };
  try {
    await seed([
      { kind: 'Anchor', key: { id: 'existing' }, ...fact },
      { kind: 'Repository', key: { name: 'unlinked' }, ...fact },
      { kind: 'File', key: { path: 'foreign.md' }, keyEdges: {
        'file-repository': { kind: 'Repository', key: { name: 'unlinked' } },
      }, ...fact },
    ]);
    const turnId = (kind: string) => `plugin-turns/scenarios:${kind}`;
    const detailOf = async (target: string | string[], runId: string) => {
      const answer = await run(target, runId);
      if (!answer.ok) throw new Error(JSON.stringify(answer));
      const detail = await readFillRunDetail(owner, runId, { now: Date.now(), detail: true });
      if (detail === null || !('units' in detail)) throw new Error(`Run ${runId} has no detail`);
      return detail;
    };
    const blocked = async (detail: Awaited<ReturnType<typeof detailOf>>, child: string) => {
      const progress = await readProgress(owner, detail.runId);
      const unit = detail.units.find(one => one.unitId === turnId(child));
      expect(unit).toMatchObject({ attempts: 0, blockedBecause: expect.any(String) });
      expect(progress.some(event => event.unitId === turnId(child) && event.kind === 'unit-blocked')).toBe(true);
      expect(progress.some(event => event.unitId === turnId(child) && event.kind === 'unit-admitted')).toBe(false);
      return unit!.wait;
    };
    const first = await detailOf(['Ordering', 'Required'], 'key-parents-missing');
    expect(first.outcomes).toContainEqual(expect.objectContaining({ kind: 'Parent', outcome: 'abstained' }));
    expect(first.units.find(one => one.unitId === turnId('Ordering'))?.status).toBe('published');
    expect(await rows('Ordering')).toEqual([expect.objectContaining({ text: 'turn ran' })]);
    expect(first).toMatchObject({
      state: 'completed_partial',
      error: expect.stringContaining('plugin-turns/scenarios:Required'),
    });
    expect(await blocked(first, 'Required')).toMatchObject({
      cause: 'missing-parent', parentKind: 'Alternative', parentKinds: ['Alternative', 'Parent'],
      producers: expect.arrayContaining([expect.objectContaining({ unitId: turnId('Parent'), generation: 1, outcome: 'abstained' })]),
    });
    const foreign = await detailOf('FileChild', 'key-parents-foreign');
    expect(foreign.state).toBe('succeeded');
    expect(foreign.units.find(unit => unit.unitId === turnId('FileChild'))).not.toHaveProperty('wait');
    expect(foreign.outcomes).toContainEqual(expect.objectContaining({
      kind: 'FileChild', outcome: 'inapplicable', reason: 'Required parent role is not applicable: File',
    }));
    expect(await rows('FileChild')).toEqual([]);
    const empty = await detailOf('EmptyChild', 'key-parents-empty');
    expect(await blocked(empty, 'EmptyChild')).toMatchObject({
      cause: 'missing-parent', parentKind: 'A is missing',
      producers: [{ unitId: turnId('A is missing'), generation: 1, outcome: 'empty' }],
    });

    await seed([{ kind: 'Alternative', key: { id: 'existing' }, ...fact }]);
    f.advance();
    const standing = await detailOf('Required', 'key-parents-standing');
    expect(await rows('Alternative')).toEqual([expect.objectContaining({ id: 'existing' })]);
    if (!standing.units.some(unit => unit.unitId === turnId('Required') && unit.status === 'published')) {
      throw new Error(JSON.stringify({ state: standing.state, units: standing.units, outcomes: standing.outcomes }));
    }
    expect(await rows('Required')).toEqual([expect.objectContaining({ text: 'turn ran' })]);
    expect(standing.outcomes).toContainEqual(expect.objectContaining({ kind: 'Parent', outcome: 'abstained' }));
  } finally { await owner.close(); }
}, 180_000);

test('working declarations and HEAD stay invisible until publication and an accepted fill retains its revision', async () => {
  const world = fixture('partitioned-repository');
  const storeRoot = join(world.home, 'store');
  const openProduct = () => new KnowledgeProduct({ productFolder: world.product, storeRoot, fillQueued: true });
  const initial = validateProductManifests(world.product);
  if (!initial.ok || initial.value === undefined) throw new Error(JSON.stringify(initial));
  const owner = await createTestDatabaseOwner({
    store: storeDatabasePath(productStoreFolder(world.product, storeRoot)),
    graphContract: writeContractOf(initial.value.manifest),
  });
  let product = openProduct();
  let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
  try {
    await publishValidatedManifests(owner, initial.value);
    const before = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
    if (before === undefined) throw new Error('The fixture has no initial publication.');
    const plan = await product.fillPlan(['File'], true);
    expect(plan.units).toContainEqual(expect.objectContaining({ kind: 'File' }));
    const catalogue = join(world.product, 'madarch/catalog.yaml');
    const workspace = join(world.product, 'workspace.yaml');
    const next = join(world.product, 'madarch/kinds/fixture/fixture/Next.yaml');
    writeFileSync(next, 'description: {en: New publication only}\nsource: graph\nderives-from: []\n');
    writeFileSync(workspace, readFileSync(workspace, 'utf8') + '\nfill:\n  stages:\n    plugin-turns:\n      enabled: false\n');
    execFileSync('git', ['-C', world.product, 'add', 'madarch', 'workspace.yaml']);
    execFileSync('git', ['-C', world.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Unpublished catalogue change']);
    utimesSync(workspace, 500, 500);
    renameSync(catalogue, catalogue + '.held');
    await product.close();
    product = openProduct();
    expect(await product.fillPlan(['File'], true)).toEqual(plan);
    await expect(product.fillPlan(['Next'], true)).rejects.toThrow('Next');

    const press = await product.startFill({
      selected: ['File'], agent: null, pluginsOnly: true, targetRevision: before.revision,
      targets: { kinds: ['File'], requested: plan.requestedKinds, pluginsOnly: true },
    });
    expect(press).toMatchObject({ started: true });
    if (!press.started) throw new Error(press.message);
    queue = await openFillRunQueue(owner);
    let job = await claimFillRun(queue);
    for (const deadline = Date.now() + 10_000; job === null && Date.now() < deadline; ) {
      await delay(50);
      job = await claimFillRun(queue);
    }
    if (job === null) throw new Error('The accepted fill did not reach the queue.');
    const accepted = job.data.manifestPoint;
    expect(accepted?.revision).toBe(before.revision);
    if (accepted === undefined) throw new Error('The press did not enqueue a catalogue revision.');

    renameSync(catalogue + '.held', catalogue);
    const changed = validateProductManifests(world.product);
    if (!changed.ok || changed.value === undefined) throw new Error(JSON.stringify(changed));
    await publishValidatedManifests(owner, changed.value);
    expect((await product.fillPlan(['Next'], true)).requestedKinds).toEqual(['Next']);
    const current = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
    expect(current?.revision).not.toBe(accepted.revision);
    const contract = writeContractOf(before.manifest);
    await publishSnapshot(owner, contract, world.files.map(file => file.content));
    const executed = await runFill({
      product: world.product, home: world.home, database: owner, runId: press.runId,
      steps: ['plugin-turns'], targets: { kinds: ['File'], requested: plan.requestedKinds, pluginsOnly: true },
      manifestPoint: accepted, releaseHashes: world.releaseHashes, claim: { queueService: queue, queue: FILL_RUN_QUEUE, job },
      prepareContract: async prepared => { await prepareTestStore(owner, { contract: prepared }); },
    });
    expect(executed).toMatchObject({ ok: true, state: 'succeeded' });
    if (executed.ok) expect(executed.units.length).toBeGreaterThan(0);
    await writeFillEndIfAbsent(owner, { runId: press.runId, state: 'succeeded' });
    expect(await settleFillRun(owner, queue, job, { ok: true })).toBe('completed');
    await product.settled();
  } finally {
    await product.close();
    await queue?.stop();
    await owner.close();
  }
}, 180_000);

test('addressed fill checks merge waiting consumers and admit only consumers whose input exists', async () => {
  const f = fixture('addressed-check');
  const knowledgeRoot = knowledgeRootOf(f.home);
  const store = productStoreFolder(f.product, knowledgeRoot);
  const env = { ...process.env, MADARCH_HOME: f.home };
  const appFolder = join(dirname(f.home), 'wiki-app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Fixture wiki</title>');
  const server = await startPreparedServer({ productFolder: f.product, knowledgeRoot, appFolder, fillProcess: false, port: 0, env });
  const owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
  const queue = await openFillRunQueue(owner);
  const post = (path: string, input: object) => browserFetch(server.url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const run = async (selected: string[], contract: ReturnType<typeof writeContractOf>, sink?: ProgressSink) => {
    const input = { selected, pluginsOnly: true, retries: 2 };
    const preview = await post('/api/fill-plans', input);
    expect(preview.status, await preview.clone().text()).toBe(200);
    const { plan } = await preview.json();
    const startInput = { ...input, planDigest: plan.planDigest };
    const start = await post('/api/fill-runs', startInput);
    expect(start.status, await start.clone().text()).toBe(202);
    const { runId } = await start.json() as { runId: string };
    const job = await claimFillRun(queue);
    const admission = (await readRun(owner, runId))?.admission;
    if (job === null || job.data.runId !== runId || admission === undefined) {
      throw new Error(`The queue did not yield the confirmed run ${runId}.`);
    }
    const duplicate = await post('/api/fill-runs', startInput);
    expect(duplicate.status, await duplicate.clone().text()).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: { code: 'FILL_CONFLICT' } });
    // Run the actual fenced job with trust limited to the closure this fixture wrote and hashed.
    const executed = await runFill({
      product: f.product, home: f.home, store, database: owner, runId,
      steps: ['plugin-turns'], targets: admission.targets, manifestPoint: admission.manifestPoint,
      admission, verifyAdmission: true, releaseHashes: f.releaseHashes,
      workers: 2, sink,
      claim: { queueService: queue, queue: FILL_RUN_QUEUE, job },
      limits: { retries: 2, retryDelayMs: 1 },
      prepareContract: async contract => { await prepareTestStore(owner, { contract }); },
    });
    if (!executed.ok) throw new Error(JSON.stringify(executed));
    const database = { transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(contract) };
    expect(await writeFillEndIfAbsent(database, { runId, state: executed.state }, tx => queue.fence(job, tx))).toBe(true);
    expect(await settleFillRun(owner, queue, job, { ok: true })).toBe('completed');
    expect(await queue.runJobState(FILL_RUN_QUEUE, f.product, runId)).toBe('finished');
    const response = await browserFetch(`${server.url}/api/fill-runs/${runId}`);
    expect(response.status, await response.clone().text()).toBe(200);
    const { run: result } = await response.json() as { run: NonNullable<Awaited<ReturnType<typeof readFillRunDetail>>> };
    if (!('steps' in result)) throw new Error('The run has no step projection');
    return { ...result, runId };
  };
  try {
    await publishFixtureCatalogue(owner, f.product);
    const manifest = await owner.transaction('snapshot', tx => readPublishedManifestWithRevision(tx));
    if (manifest === undefined) throw new Error('The addressed check fixture has no published catalogue.');
    const contract = writeContractOf(manifest.manifest);
    await publishSnapshot(owner, contract, f.files.map(file => file.content));
    const rows = async (kind: string) => (await owner.transaction('snapshot', tx =>
      readKindsAssertions(tx, [{ sort: 'vertex', kind, fields: [] }], { contract })))[0];
    const targets = ['First', 'Second', 'Third', 'Independent'];
    const independentId = 'plugin-turns/independent:Independent';
    const prerequisitesIds = ['plugin-turns/scenarios:Parent', 'plugin-turns/scenarios:Other'];
    const started = new Set<string>();
    const overlap = Promise.withResolvers<void>();
    const detail = await run(targets, contract, async event => {
      if (event.kind !== 'unit-started' || (event.unitId !== independentId && !prerequisitesIds.includes(event.unitId))) return;
      started.add(event.unitId);
      // A fenced worker has started. Hold it until the other branch's worker starts.
      if (started.has(independentId) && prerequisitesIds.some(id => started.has(id))) overlap.resolve();
      const timeout = new AbortController();
      try {
        await Promise.race([
          overlap.promise,
          delay(15_000, undefined, { signal: timeout.signal }).then(() => {
            throw new Error(`Expected the independent and prerequisite workers to overlap. Started: ${[...started].join(', ')}`);
          }),
        ]);
      } finally {
        timeout.abort();
      }
    });
    const { runId } = detail;
    const checks = detail.steps.filter(step => step.addedCheck !== null);
    expect(detail.steps.filter(step => step.failure !== undefined)).toEqual([]);
    expect(checks).toHaveLength(2);
    const parent = checks.find(step => step.kind === 'Parent')!;
    const other = checks.find(step => step.kind === 'Other')!;
    const consumers = detail.steps.filter(step => step.kind === 'First' || step.kind === 'Second');
    expect(parent).toMatchObject({
      outcome: 'completed', attempt: 1, attemptLimit: 3,
      addedCheck: { bySteps: consumers.map(step => step.stepKey).sort(), reason: expect.stringContaining('Parent') },
    });
    for (const consumer of consumers) {
      expect(consumer.dependsOn).toContain(parent.stepKey);
      expect(consumer.outcome).toBe('completed');
    }
    expect(other).toMatchObject({
      outcome: 'insufficient-evidence', attempt: 2, attemptLimit: 3, stopRepeatReason: expect.stringContaining('same inputs and outcome'),
      checkResult: { scope: 'Other', reason: expect.stringContaining('The source is incomplete') },
      addedCheck: { bySteps: [detail.steps.find(step => step.kind === 'Third')!.stepKey] },
    });
    const progress = await readProgress(owner, runId);
    const sequenceOf = (unitId: string | null, kind: 'unit-started' | 'unit-published') => {
      const event = progress.find(entry => entry.unitId === unitId && entry.kind === kind);
      if (event === undefined) throw new Error(`${unitId} did not record ${kind}.`);
      return event.seq;
    };
    const starts = consumers.map(step => sequenceOf(step.unitId, 'unit-started'));
    expect(sequenceOf(parent.unitId, 'unit-published')).toBeLessThan(Math.min(...starts));
    const independent = detail.steps.find(step => step.kind === 'Independent')!;
    const prerequisites = detail.steps.filter(step => (step.kind === 'Parent' || step.kind === 'Other') && step.addedCheck === null);
    const independentStart = sequenceOf(independent.unitId, 'unit-started');
    const independentFinish = sequenceOf(independent.unitId, 'unit-published');
    expect(prerequisites.some(step => sequenceOf(step.unitId, 'unit-started') < independentFinish
      && independentStart < sequenceOf(step.unitId, 'unit-published'))).toBe(true);
    expect(progress.filter(event => event.unitId === other.unitId && event.kind === 'unit-admitted')).toHaveLength(1);
    expect(progress.some(event => event.unitId === detail.steps.find(step => step.kind === 'Third')!.unitId
      && event.kind === 'unit-admitted')).toBe(false);
    expect(await rows('First')).toHaveLength(1);
    expect(await rows('Second')).toHaveLength(1);
    expect(await rows('Third')).toHaveLength(0);
    expect(await rows('Independent')).toHaveLength(1);

    const reused = await run(['Independent'], contract);
    expect(reused.steps.find(step => step.kind === 'Independent')?.reuse).toMatchObject({ runId, outcome: 'completed' });
    expect(reused.steps.every(step => step.addedCheck === null)).toBe(true);
    console.info(`Addressed checks: ${runId}, a prerequisite and the independent producer ran in parallel. First and Second waited for one Parent check. Other stopped at attempt ${other.attempt} of ${other.attemptLimit}; Third was never admitted. Independent was reused by ${reused.runId}.`);
  } finally {
    await queue.stop();
    await owner.close();
    await server.stop();
  }
}, 180_000);
