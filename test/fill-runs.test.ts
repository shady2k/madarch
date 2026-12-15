import { operationRequest } from './operation-request.js';
import { existsSync, mkdirSync, mkdtempSync, readSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWikiPart } from '../src/server/wiki-app.js';
import { createDraft } from '../src/product/draft.js';
import { gitEnv } from './git-env.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { openChainIn, advanceChainIn, createRun, readRun, readRuns, advanceRun, readRunUnits, readRunUnitHistory, putFillVertexIn, readUnitGraphUidIn, readRunGraphUidIn, fillEdge, replaceStaleGenerationIn } from '../src/graph/fill-state.js';
import { createUnit } from './fill-unit-fixture.js';
import { createRecordOwner, recordGraph } from './assertion-record-fixture.js';
import { newUid } from '../src/graph/uid.js';
import { readKindAssertions } from '../src/graph/records.js';
import { readFillRunDetail, usageReportOf } from '../src/knowledge/fill-runs.js';
import { failRequestedFill } from '../src/knowledge/fill-run.js';
import { appendProgress, appendProgresses, readProgress, writeOrchestration, readFillEnd, writeFillEnd } from '../src/graph/fill-orchestration.js';
import { recordRunConfigurationIn, recordUnitPlanIn } from '../src/graph/fill-orchestration.js';
import type { KindDecl, PluginDecl, KindsManifest } from '../src/product/manifest/kinds.js';
import { pluginsFillingKind } from '../src/fill/plugin-turns.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { AgentExchangeRecorder } from '../src/fill/agent-exchange.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { assertionValueTableName } from '../src/graph/contract.js';
import { AGENT_USAGE } from '../src/graph/system-contract.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { writeUsageFixture } from './agent-usage-fixture.js';
import { TraceSpanReader } from '../src/obs/trace-report.js';
import { fixture as scenarioFixture, open as openScenario } from './plugin-fill-scenario-fixture.js';
import type { PluginAgentOptions } from '../src/plugin/agent.js';
let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });
test('a requested selection survives planning and is read by exact durable run id without a trace', async () => {
  await createRun(owner, { runId: 'requested', product: 'shop', at: 1000, selection: { selected: ['docs'], order: ['doc.term'] } });
  await advanceRun(owner, { runId: 'requested', event: { type: 'plan', at: 1100, configuration: 'fixture' } });
  expect((await readRun(owner, 'requested'))?.context.selection).toEqual({ selected: ['docs'], order: ['doc.term'], groups: [] });
  const detail = await readFillRunDetail(owner, 'requested', { now: 2000, detail: true });
  expect(detail).toMatchObject({ runId: 'requested', state: 'planning', selected: ['docs'], order: ['doc.term'], elapsedMs: 1000, remainingMs: null, records: 0, events: [], units: [] });
  expect(await readFillRunDetail(owner, 'missing', { now: 2000 })).toBeNull();
});
test('history orders canonical rows newest first and isolates the product', async () => {
  await createRun(owner, { runId: 'newer', product: 'shop', at: 3000 });
  await createRun(owner, { runId: 'other', product: 'elsewhere', at: 4000 });
  expect((await readRuns(owner, 'shop')).map((row) => row.runId)).toEqual(['newer', 'requested']);
});

test('named run keeps generations after replacement and derives real facts, groups and measured ETA', async () => {
  const selection = { selected: ['doc.term'], order: ['doc.term'], groups: [{ kind: 'doc.term', group: 'docs', plugin: 'terms', stageUnitId: 'terms:doc.term' }] };
  await createRun(owner, { runId: 'history', product: 'shop', at: 1000, selection });
  await advanceRun(owner, { runId: 'history', event: { type: 'plan', at: 1001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'history', event: { type: 'start', at: 1002, stages: 2 } });
  for (const [unitId, stageUnitId, scopeKey] of [['terms-unit', 'terms:doc.term', 'doc.term'], ['remaining-unit', 'remaining', 'code.file']]) {
    await createUnit(owner, { unitId: unitId!, product: 'shop', runId: 'history', stageId: 'fixture-stage', scopeKey: scopeKey!, inputsDigest: 'fixture', retries: 0, at: 1003 });
    await writeOrchestration(owner, tx => recordUnitPlanIn(tx, { unitId: unitId!, generation: 1, runId: 'history', stageId: 'fixture-stage', stageUnitId: stageUnitId!, scope: scopeKey!, stagePosition: 0, planPosition: 0, at: 1003 }));
  }
  await owner.transaction('write', async (tx) => {
    const unitUid = await readUnitGraphUidIn(tx, 'terms-unit', 1);
    if (unitUid === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'published', published_at: 1500, produced: 7 });
    const operationUid = newUid();
    await putFillVertexIn(tx, 'system.operation', operationUid, { key: 'complete', digest: 'fixture' }, [
      fillEdge('system.operation-unit', 'system.operation', operationUid, 'system.unit', unitUid),
    ]);
  });
  const detail = await readFillRunDetail(owner, 'history', { now: 2000, detail: true });
  expect(detail).toMatchObject({ records: 7, publishedUnits: 1, elapsedMs: 1000, remainingMs: 1000, phase: 'running', final: false, groups: [{ kind: 'doc.term', group: 'docs', plugin: 'terms', done: 1, total: 1, state: 'published', phase: 'done' }] });
  expect(await readFillRunDetail(owner, 'history', { now: 2000 })).toMatchObject({
    selected: ['doc.term'], totalUnits: 2, failedUnits: 0, publishedUnits: 1, recordCount: 7, groups: detail!.groups,
  });
  // A subsequent generation owns the unit's current pointer. History still reads this run's generation.
  await owner.transaction('write', async (tx) => {
    const unitUid = await readUnitGraphUidIn(tx, 'terms-unit', 1);
    if (unitUid === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'stale', stale_at: 3000 });
  });
  expect((await writeOrchestration(owner, tx => replaceStaleGenerationIn(tx, { unitId: 'terms-unit', runId: 'newer', inputsDigest: 'fixture', retries: 0, at: 3000 }))).ok).toBe(true);
  expect((await readRunUnitHistory(owner, 'history')).map((unit) => unit.unitId)).toContain('terms-unit');
  expect((await readRunUnits(owner, 'history')).map((unit) => unit.unitId)).not.toContain('terms-unit');
  expect(await readFillRunDetail(owner, 'history', { now: 2000 })).toMatchObject({
    selected: ['doc.term'], totalUnits: 2, failedUnits: 0, publishedUnits: 0, recordCount: 0,
    groups: [{ kind: 'doc.term', done: 0, total: 1, state: 'stale' }],
  });

});
test('a stale historical scoped control cannot pause or stop a newer run', async () => {
  await createRun(owner, { runId: 'old-finished', product: 'shop', at: 5000 });
  await advanceRun(owner, { runId: 'old-finished', event: { type: 'fail', at: 5001, cause: 'initialization-failed', detail: 'fixture' } });
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, open: async () => owner, product: () => ({ name: 'shop' }) });
  for (const action of ['pause', 'stop'] as const) {
    expect(await product.controlFillRun('old-finished', action)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/product\.ts:\d+:/) });
  }
  const rows = await owner.transaction('snapshot', async (tx) => readKindAssertions(tx, 'vertex', 'system.run', ['control_action'], { contract: owner.graphContract }));
  expect(rows.filter(row => row.values['control_action'] !== undefined)).toEqual([]);
  const foreignProduct = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(foreignProduct, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, open: async () => owner, product: () => ({ name: 'not-shop' }) });
  expect(await foreignProduct.controlFillRun('history', 'stop')).toMatchObject({ ok: false, status: 404 });
});

test('native scoped stop requires confirmation before invoking control', async () => {
  let calls = 0;
  const product = { folder: '/tmp/scoped-fill-control-fixture', controlFillRun: async () => { calls += 1; return { ok: true, runId: 'named' }; } } as unknown as KnowledgeProduct;
  const part = createKnowledgePart({ json: (status, body) => Response.json(body, { status }), refused: (status, error) => ({ response: Response.json({ error }, { status }) }), errorLog: () => undefined }, product, () => []);
  const request = (confirm: boolean) => new Request('http://wiki.test/api/fill-runs/named/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm }) });
  const refused = await operationRequest(part, request(false));
  expect(refused.response.status).toBe(409);
  expect((await refused.response.json()).error).toMatchObject({ code: 'FILL_CONFLICT', path: '/confirm' });
  expect(calls).toBe(0);
  expect((await operationRequest(part, request(true))).response.status).toBe(200);
  expect(calls).toBe(1);
});

test('paused Stop after worker exit uses canonical cancellation without loading product files or plugins', async () => {
  await createRun(owner, { runId: 'paused-run', product: 'shop', at: 7000, selection: { selected: ['doc.term'], order: ['doc.term'], groups: [{ kind: 'doc.term', group: null, plugin: 'fixture', stageUnitId: 'fixture-stage' }] } });
  await advanceRun(owner, { runId: 'paused-run', event: { type: 'plan', at: 7001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'paused-run', event: { type: 'start', at: 7002, stages: 1 } });
  await createUnit(owner, { unitId: 'paused-unfinished', product: 'shop', runId: 'paused-run', stageId: 'fixture-stage', scopeKey: 'fixture', inputsDigest: 'fixture', retries: 0, at: 7003 });
  await writeOrchestration(owner, tx => recordUnitPlanIn(tx, { runId: 'paused-run', unitId: 'paused-unfinished', generation: 1, stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: 'fixture', stagePosition: 0, planPosition: 0, at: 7003 }));
  await advanceRun(owner, { runId: 'paused-run', event: { type: 'pause', at: 7004 } });
  await advanceRun(owner, { runId: 'paused-run', event: { type: 'drain', at: 7005, evidence: { runnable: 1, inFlight: 0, waiting: 0, coverageMet: true } } });
  expect((await readRun(owner, 'paused-run'))?.state).toBe('paused');
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, open: async () => owner, product: () => ({ name: 'shop' }) });
  let domainReads = 0;
  Object.assign(product, {
    fillDatabase: async () => { domainReads += 1; return owner; },
    manifestRead: async () => { throw new Error('paused Stop must not load product files'); },
  });
  expect(await product.controlFillRun('paused-run', 'stop')).toMatchObject({ ok: true, runId: 'paused-run' });
  expect(domainReads).toBe(1);
  expect((await readRun(owner, 'paused-run'))?.state).toBe('cancelled');
  expect((await readRunUnits(owner, 'paused-run'))[0]?.state).toBe('cancelled');
  const detail = await readFillRunDetail(owner, 'paused-run', { now: Date.now(), detail: true });
  expect(detail).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ type: 'run-cancelled' })]) });
  expect(detail?.remainingMs).toBeNull();
  expect(detail).toMatchObject({ phase: 'stopped', final: true, groups: [{ state: 'cancelled', phase: 'cancelled' }] });
});

test('initialization failure settles a precreated request and writes the end awaited by the API', async () => {
  await createRun(owner, { runId: 'init-failed', product: 'shop', at: 9000, selection: { selected: ['doc.term'], order: ['doc.term'] } });
  expect(await failRequestedFill(owner, 'init-failed', 'fixture failure')).toBe(true);
  expect((await readRun(owner, 'init-failed'))?.state).toBe('failed');
  expect((await readFillEnd(owner, 'init-failed'))?.state).toBe('failed');
  expect(await failRequestedFill(owner, 'history', 'must not replace running run')).toBe(false);
  expect((await readRun(owner, 'history'))?.state).toBe('running');
  const raced = await advanceRun(owner, { runId: 'history', expectedState: 'created', event: { type: 'fail', at: 9001, cause: 'initialization-failed', detail: 'late initialization error' } });
  expect(raced.ok).toBe(false);
  expect((await readRun(owner, 'history'))?.state).toBe('running');
});
test('global status follows canonical paused then stopped state rather than stale local failure', async () => {
  await createRun(owner, { runId: 'status-paused', product: 'status-shop', at: 10000 });
  await advanceRun(owner, { runId: 'status-paused', event: { type: 'plan', at: 10001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'status-paused', event: { type: 'start', at: 10002, stages: 1 } });
  await advanceRun(owner, { runId: 'status-paused', event: { type: 'pause', at: 10003 } });
  await advanceRun(owner, { runId: 'status-paused', event: { type: 'drain', at: 10004, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, reader: { owner, seq: 0 }, fill: { state: 'failed' }, fillRunId: 'status-paused', product: () => ({ name: 'status-shop' }), loadPins: async () => undefined, warmReader: async () => undefined, open: async () => owner });
  await (product as any).followStoreFill();
  expect((product as any).fill).toMatchObject({ runId: 'status-paused', state: 'paused' });
  Object.assign(product, {
    fillDatabase: async () => owner,
    manifestRead: async () => { throw new Error('paused Stop must not load product files'); },
  });
  await product.controlFillRun('status-paused', 'stop');
  await (product as any).followStoreFill();
  expect((product as any).fill).toMatchObject({ runId: 'status-paused', state: 'stopped' });
  await createRun(owner, { runId: 'status-newer', product: 'status-shop', at: 11000 });
  await advanceRun(owner, { runId: 'status-newer', event: { type: 'fail', at: 11001, cause: 'initialization-failed', detail: 'newer failed between polls' } });
  await writeFillEnd(owner, { runId: 'status-newer', state: 'failed', message: 'newer failed between polls' });
  Object.assign(product, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, options: {}, notify: () => undefined, published: async () => undefined, unreadOf: () => [] });
  await (product as any).followStoreFill();
  expect((product as any).fillRunId).toBe('status-newer');
  expect((product as any).fill).toMatchObject({ state: 'failed', message: 'newer failed between polls' });

});

test('held chain remains canonical global status when a later request is refused', async () => {
  await writeOrchestration(owner, tx => openChainIn(tx, { product: 'held-shop', at: 12000 }));
  await createRun(owner, { runId: 'held-paused', product: 'held-shop', at: 12000 });
  await writeOrchestration(owner, tx => advanceChainIn(tx, { product: 'held-shop', event: { type: 'start', runId: 'held-paused', at: 12001 } }));
  await advanceRun(owner, { runId: 'held-paused', event: { type: 'plan', at: 12002, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'held-paused', event: { type: 'start', at: 12003, stages: 1 } });
  await advanceRun(owner, { runId: 'held-paused', event: { type: 'pause', at: 12004 } });
  await advanceRun(owner, { runId: 'held-paused', event: { type: 'drain', at: 12005, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
  await writeOrchestration(owner, tx => advanceChainIn(tx, { product: 'held-shop', event: { type: 'settle', at: 12006, evidence: { runnable: 1, inFlight: 0, waiting: 0 } } }));
  await createRun(owner, { runId: 'held-refused', product: 'held-shop', at: 13000 });
  await failRequestedFill(owner, 'held-refused', 'chain held');
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, { listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' }, reader: { owner, seq: 0 }, fill: { state: 'failed' }, fillRunId: 'held-refused', product: () => ({ name: 'held-shop' }), loadPins: async () => undefined, warmReader: async () => undefined });
  await (product as any).followStoreFill();
  expect((product as any).fill).toMatchObject({ runId: 'held-paused', state: 'paused' });
});

test('a locally queued request does not adopt the previous chain run before its worker claims it', async () => {
  await writeOrchestration(owner, tx => openChainIn(tx, { product: 'queued-status-shop', at: 14000 }));
  await createRun(owner, { runId: 'queued-previous', product: 'queued-status-shop', at: 14000 });
  await writeOrchestration(owner, tx => advanceChainIn(tx, { product: 'queued-status-shop', event: { type: 'start', runId: 'queued-previous', at: 14001 } }));
  await createRun(owner, { runId: 'queued-request', product: 'queued-status-shop', at: 15000 });
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, {
    listeners: new Set(), revision: 0, scopeRevisions: { catalogue: '', fact: '', run: '' },
    reader: { owner, seq: 0 }, fill: { state: 'running', runId: 'queued-request' }, fillRunId: 'queued-request',
    running: new Promise<void>(() => {}), product: () => ({ name: 'queued-status-shop' }),
    loadPins: async () => undefined, warmReader: async () => undefined,
  });
  await (product as any).followStoreFill();
  expect((product as any).fillRunId).toBe('queued-request');
  expect((product as any).fill).toMatchObject({ state: 'running', runId: 'queued-request' });
});

test('starting a new request does not expose the previous run id while opening the store', async () => {
  const work = mkdtempSync(join(tmpdir(), 'fill-run-start-'));
  const draft = createDraft({ home: join(work, 'home'), name: 'starting-shop', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error('fixture draft was not created');
  // The press starts deterministically: the repository producers alone fill the kinds the product keeps.
  useFixturePlugins(draft.folder, ['disk', 'git']);
  const product = new KnowledgeProduct({ productFolder: draft.folder, storeRoot: join(work, 'store'), fillQueued: true });
  let release: () => void = () => {};
  const opening = new Promise<void>((resolve) => { release = resolve; });
  let observe: () => void = () => {};
  const opened = new Promise<void>((resolve) => { observe = resolve; });
  Object.assign(product, {
    fill: { state: 'done' }, fillRunId: 'previous-start',
    open: async () => { observe(); await opening; return owner; },
    runQueuedFill: async () => undefined,
  });
  try {
    const starting = product.startFill();
    await opened;
    expect((product as any).fill).toMatchObject({ state: 'done' });
    release();
    const result = await starting;
    expect(result.started).toBe(true);
    if (result.started) expect(result.fill).toMatchObject({ state: 'running', runId: result.runId });
  } finally {
    release();
    await product.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test('a run\'s spend is stated from the store\'s rows, with the bound that ended a row and whose declaration it was', () => {
  const record = {
    run: 'fill-1', unit: 'glossary:doc.term', plugin: 'glossary', pluginVersion: '1.0.0', kind: 'doc.term', field: 'definition',
    model: 'sonnet', inputTokens: 800, outputTokens: 200, cachedWriteTokens: 50, cachedReadTokens: 4_000, totalTokens: 1_000,
    cost: { amount: 0.02, currency: 'USD' }, turns: 2, reported: true, stopped: 'tokens' as const, stoppedScope: 'plugin' as const,
  };
  const report = usageReportOf({
    run: 'fill-1', inputTokens: 800, outputTokens: 200, cachedWriteTokens: 50, cachedReadTokens: 4_000, totalTokens: 1_000,
    cost: [{ amount: 0.02, currency: 'USD' }], turns: 2, reported: true, rows: [record],
  });
  expect(report.lines).toEqual([{
    kind: 'doc.term', field: 'definition', model: 'sonnet', plugin: 'glossary',
    inputTokens: 800, outputTokens: 200, cachedWriteTokens: 50, cachedReadTokens: 4_000, totalTokens: 1_000,
    cost: [{ amount: 0.02, currency: 'USD' }], turns: 2, stopped: { bound: 'tokens', scope: 'plugin' },
    accuracy: 'reported', incomplete: false,
  }]);
  expect(report.stops).toEqual([{ kind: 'doc.term', field: 'definition', model: 'sonnet', bound: 'tokens', scope: 'plugin' }]);
  expect([report.inputTokens, report.outputTokens, report.newTokens, report.totalTokens, report.turns]).toEqual([800, 200, 1_050, 1_000, 2]);
});

test('the run history batches spend in one SQL statement and the named run reads it without a trace directory', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-run-graph-usage-'));
  const graph = await createTestDatabaseOwner();
  try {
    mkdirSync(join(store, 'graph'));
    for (const [runId, at] of [['run-a', 1000], ['run-b', 2000], ['run-c', 3000]] as const) {
      await createRun(graph, { runId, product: 'usage-fixture', at });
    }
    const journal = await appendProgresses(graph, Array.from({ length: 64 }, (_, index) => ({
      runId: 'run-a', at: 1000 + index, stage: '', unitId: '', generation: null,
      kind: 'run-started' as const, summary: `Event ${index}: ${'x'.repeat(2048)}`,
    })));
    const spend = {
      unit: 'glossary:doc.term', plugin: 'glossary', pluginVersion: '1.0.0', kind: 'doc.term', field: 'definition',
      model: 'sonnet', inputTokens: 80, outputTokens: 20, cachedWriteTokens: 5, cachedReadTokens: 50, totalTokens: 155,
      cost: null, turns: 1, reported: true, stopped: null, stoppedScope: null,
    };
    await writeUsageFixture(graph, [
      { ...spend, run: 'run-a' }, { ...spend, run: 'run-b', totalTokens: 200 },
      { ...spend, run: 'run-b', generation: 1, attempt: 1, turn: 1, totalTokens: 155, reported: false, estimate: true },
      { ...spend, run: 'run-b', generation: 1, attempt: 1, turn: 2, inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0, reported: false, estimate: false },
    ]);
    const lookup = assertionValueTableName(AGENT_USAGE, 'vertex', 'run_name');
    const progressSummary = assertionValueTableName('system.progress', 'vertex', 'summary');
    let usageQueries = 0;
    let progressQueries = 0;
    const counted = new Proxy(graph, {
      get(target, property, receiver) {
        if (property === 'transaction') return (mode: 'snapshot', work: Parameters<DatabaseOwner['transaction']>[1]) =>
          target.transaction(mode, tx => work(new Proxy(tx, {
            get(executor, key, executorReceiver) {
              if (key === 'query') return (sql: string, parameters?: readonly unknown[]) => {
                if (sql.includes(lookup)) usageQueries += 1;
                if (sql.includes(progressSummary)) progressQueries += 1;
                return executor.query(sql, parameters);
              };
              return Reflect.get(executor, key, executorReceiver);
            },
          })));
        const held = Reflect.get(target, property, receiver);
        return typeof held === 'function' ? held.bind(target) : held;
      },
    });
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    let now = 4000;
    Object.assign(product, {
      options: { productFolder: store, now: () => new Date(now) }, open: async () => counted, openStore: async () => counted,
      product: () => ({ name: 'usage-fixture', folder: store }), storeFolder: () => store, storeRunOf: async () => null,
    });
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const requestList = async () => (await operationRequest(part, new Request('http://wiki.test/api/fill-runs'))).response;
    const [list, concurrent] = await Promise.all([requestList(), requestList()]);
    expect(list.status).toBe(200);
    const listing = await list.text();
    expect(await concurrent.text()).toBe(listing);
    expect(progressQueries).toBe(0);
    expect(Buffer.byteLength(listing)).toBeLessThan(50_000);
    const listed = JSON.parse(listing).runs;
    for (const run of listed) {
      expect(run).not.toHaveProperty('events');
      expect(run).not.toHaveProperty('units');
      expect(run).not.toHaveProperty('records');
    }
    expect(listed.map((run: { runId: string; agentUsage: { totalTokens: number } }) =>
      [run.runId, run.agentUsage.totalTokens])).toEqual([['run-c', 0], ['run-b', 355], ['run-a', 155]]);
    expect(listed[0].agentUsage).toMatchObject({ accuracy: 'unknown', incomplete: false });
    expect(listed[1].agentUsage).toMatchObject({
      accuracy: 'estimated', incomplete: true,
      lines: [{ kind: 'doc.term', field: 'definition', model: 'sonnet', totalTokens: 355, turns: 3, accuracy: 'estimated', incomplete: true }],
    });
    expect(usageQueries).toBe(1);
    now = 4500;
    const warm = (await (await requestList()).json()).runs;
    expect(warm[0]).toMatchObject({ runId: 'run-c', elapsedMs: 1500, totalUnits: 0 });
    expect(usageQueries).toBe(1);

    // A unit write advances the graph stamp without a run state transition.
    await createUnit(graph, { unitId: 'late-unit', product: 'usage-fixture', runId: 'run-c', stageId: 'fixture', scopeKey: 'doc.term', inputsDigest: 'fixture', retries: 0, at: 4500 });
    const updated = (await (await requestList()).json()).runs;
    expect(updated[0]).toMatchObject({ runId: 'run-c', state: 'created', totalUnits: 1, publishedUnits: 0 });
    expect(usageQueries).toBe(2);
    usageQueries = 0;
    expect(existsSync(join(store, 'traces'))).toBe(false);
    const named = (await operationRequest(part, new Request('http://wiki.test/api/fill-runs/run-a'))).response;
    expect(named.status).toBe(200);
    const { run } = await named.json();
    expect(run.agentUsage).toMatchObject({ totalTokens: 155, turns: 1 });
    expect(run.events.map((event: { summary: string }) => event.summary)).toEqual(journal.map(event => event.summary));
    expect(run.units).toEqual([]);
    expect(run.records).toBe(0);
    expect(progressQueries).toBeGreaterThan(0);
    expect(usageQueries).toBe(1);
    expect(existsSync(join(store, 'traces'))).toBe(false);
  } finally {
    await graph.close();
    rmSync(store, { recursive: true, force: true });
  }
});

test('a named run keeps its durable detail when the trace changes during both reads', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-run-trace-change-'));
  const runId = 'trace-change';
  const file = join(store, 'traces', `${runId}.jsonl`);
  const replacement = join(store, 'traces', 'replacement');
  const span = (name: string) => JSON.stringify({ name, spanId: name, startTimeUnixNano: '1000000', endTimeUnixNano: '2000000' }) + '\n';
  let changes = 0;
  const reader = new TraceSpanReader((fd, chunk, offset, length, position) => {
    const bytes = readSync(fd, chunk, offset, length, position);
    if (changes < 2) {
      writeFileSync(replacement, span(`generation-${++changes}`));
      renameSync(replacement, file);
    }
    return bytes;
  });
  const readSummary = reader.readTraceRunSummary.bind(reader);
  const trace = spyOn(TraceSpanReader.prototype, 'readTraceRunSummary').mockImplementation(readSummary);
  try {
    mkdirSync(join(store, 'graph'));
    mkdirSync(join(store, 'traces'));
    writeFileSync(file, span('generation-0'));
    await createRun(owner, { runId, product: 'trace-fixture', at: 1000, selection: { selected: ['doc.term'], order: ['doc.term'] } });
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product, {
      options: { productFolder: store }, open: async () => owner, openStore: async () => owner,
      product: () => ({ name: 'trace-fixture', folder: store }), storeFolder: () => store,
    });
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const request = () => new Request(`http://wiki.test/api/fill-runs/${runId}`);
    const during = (await operationRequest(part, request())).response;
    expect(during.status, await during.clone().text()).toBe(200);
    expect(changes).toBe(2);
    expect((await during.json()).run).toMatchObject({
      runId, state: 'created', selected: ['doc.term'], summary: { spans: 0, steps: [], slowest: [] },
    });
    const after = (await operationRequest(part, request())).response;
    expect(after.status).toBe(200);
    expect((await after.json()).run.summary).toMatchObject({ spans: 1, slowest: [{ name: 'generation-2', count: 1 }] });
  } finally {
    trace.mockRestore();
    rmSync(store, { recursive: true, force: true });
  }
});

test('run selection discovers declared agent producers rather than catalogue capability', () => {
  const kind = { name: 'probe.summary', fields: [{ name: 'id', type: 'text' }] } as unknown as KindDecl;
  const declaration = (name: string, output: string) => parsePluginManifest(JSON.stringify({
    name, version: '1.0.0', entry: 'main.ts', runtime: { name: 'bun', version: Bun.version },
    agent: { prompt: 'Fill the declared output.', roots: ['product'], catalogue: true },
    produces: [{ kind: output, fields: ['id'], reads: [] }],
  }), `/product/plugins/${name}/plugin.json`);
  const capability = { vertices: [{ kind: kind.name }], agent: { catalogue: true } };
  const agent = { id: 'agent-fill', contract: capability, declaration: declaration('agent-fill', kind.name) } as unknown as PluginDecl;
  const unrelated = { id: 'unrelated', contract: capability, declaration: declaration('unrelated', 'other') } as unknown as PluginDecl;
  expect(pluginsFillingKind({ kinds: new Map([[kind.name, kind]]), plugins: new Map([[agent.id, agent], [unrelated.id, unrelated]]) } as unknown as KindsManifest, kind.name)).toEqual(['agent-fill']);
});

test('native app serves a fill run as a template page with its run in the address, and no page-layer path', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fill-run-route-'));
  try {
    writeFileSync(join(folder, 'index.html'), '<!doctype html><title>fill run fixture</title>');
    const part = createWikiPart((status, body) => Response.json(body, { status }), (status, error) => ({ response: Response.json({ error }, { status }) }), { revision: () => '', subscribe: () => () => undefined }, folder);
    // A fill run is a template bound to no entity (decision 0036, section 7): `/p/run` with the run in a variable.
    const direct = part.app('/p/run?run=fill-20261112T175127529Z');
    expect(direct?.response.status).toBe(200);
    expect(direct?.response.headers.get('content-type')).toContain('text/html');
    expect(await direct?.response.text()).toContain('fill run fixture');
    expect(part.app('/fill/unrelated')?.response.status).toBe(404);
    expect(part.app('/fill/runs/id/unrelated')?.response.status).toBe(404);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('historical direct runs read executor and model only from their saved configuration', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-run-config-'));
  try {
    writeFileSync(join(store, 'writer.json'), JSON.stringify({ agent: 'claude-code', model: 'model-B' }));
    for (const [runId, model] of [['saved-model', 'model-A'], ['missing-model', undefined]] as const) {
      await createRun(owner, { runId, product: 'shop', at: 6100 });
      await writeOrchestration(owner, tx => recordRunConfigurationIn(tx, {
        runId, digest: runId, at: 6101, snapshot: {
          repository: 'fixture', defaultBranch: 'main', commit: 'fixture', registryHash: 'fixture',
          stepPlan: [{ stage: 'plugin-turns', id: 'fixture:doc.term', plugin: 'fixture', kind: 'doc.term', after: [] }],
          pluginExecutors: { fixture: 'agent' }, ...(model === undefined ? {} : { press: { model } }),
        },
      }));
    }
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product as unknown as Record<string, unknown>, {
      open: async () => owner, product: () => ({ name: 'shop', folder: store }), runViewOf: async () => undefined,
      storeFolder: () => store, options: { productFolder: store },
    });
    const [saved] = await product.fillRuns('saved-model');
    const [missing] = await product.fillRuns('missing-model');
    if (saved === undefined || missing === undefined || !('steps' in saved) || !('steps' in missing)) throw new Error('Missing run details');
    expect(saved.steps?.[0]).toMatchObject({ executorType: 'agent', model: 'model-A' });
    expect(missing?.steps?.[0]?.executorType).toBe('agent');
    expect(missing?.steps?.[0]?.model).toBeUndefined();
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('one run reads the agent exchanges madarch kept beside its trace', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-run-exchanges-'));
  try {
    await createRun(owner, { runId: 'agent-run', product: 'shop', at: 6100 });
    const recorder = new AgentExchangeRecorder({ folder: join(store, 'traces', 'agent-run.agents'), run: 'agent-run', unit: 'agent-fill:doc.term', agent: 'fixture-agent' });
    recorder.setGiven({ prompt: 'Fill the term from its documents.', task: { kind: 'doc.term' }, files: ['repo/docs/a.md'] });
    recorder.answer('{"vertices":[],"end":{"state":"complete"}}', 'end_turn');
    recorder.finish();
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product as unknown as Record<string, unknown>, {
      open: async () => owner, product: () => ({ name: 'shop', folder: store }), runViewOf: async () => undefined, storeFolder: () => store, options: { productFolder: store },
    });
    const runs = await product.fillRuns('agent-run');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.runId).toBe('agent-run');
    expect(runs[0]).toMatchObject({ agentExchanges: [{ unit: 'agent-fill:doc.term', agent: 'fixture-agent', state: 'turned', given: { files: ['repo/docs/a.md'] } }] });
  } finally {
    rmSync(store, { recursive: true, force: true });
  }
});

/**
 * What a run wrote, in entities (madarch-64o5.106): a vertex the run's own assertions brought into the graph is created,
 * one that stood before the run and whose fields the run changed is updated, and one the run re-asserted unchanged is
 * neither. The fixture writes through a unit's own capability, the lineage the plugin host binds, so the read sees the
 * same `system.assertion-unit` edges a real fill leaves. A unit's own name is the stage's path and the plan's unit id
 * (`plugin-turns/disk:code.file`), and a plan's unit id may name a file (`...@docs/domains/one.md`), so the plugin is cut
 * at the stage's prefix and never at the last `/`. The boundary between created and updated is the run's own line in the
 * store, so a live run whose finished groups recorded after its last state change still reads them.
 */
test('entity counts name what a run created and what it changed, whatever the stage path and the host clock', async () => {
  const counted = await createRecordOwner();
  try {
    const { bindTestWriteCapability } = await import('./write-capability-fixture.js');
    const { bindWriteCapability, publishGraphDrafts } = await import('../src/graph/write.js');
    const { readRunEntityCounts } = await import('../src/graph/fill-orchestration.js');
    const at = Date.now() - 60_000;
    /** One file entity as a unit writes it: its fields, through the unit's own write capability. */
    const write = async (unitId: string, path: string, lines: number): Promise<void> => {
      const unitUid = await counted.transaction('snapshot', async (tx) => await readUnitGraphUidIn(tx, unitId, 1));
      if (unitUid === undefined) throw new Error(`the fixture unit ${unitId} is absent`);
      await counted.transaction('write', async (tx) => {
        const binding = await bindTestWriteCapability(tx, recordGraph);
        bindWriteCapability(tx, { ...binding, unitUid });
        await publishGraphDrafts(tx, recordGraph, { vertices: [{ kind: 'code.file', key: { path }, values: { lines }, producer: 'disk', producerVersion: '1' }], removals: [] });
      });
    };
    // A file that stood before the run: a run of its own wrote it, and the counted run opens afterwards.
    await createRun(counted, { runId: 'prior', product: 'shop', at });
    await advanceRun(counted, { runId: 'prior', event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
    await createUnit(counted, { unitId: 'plugin-turns/disk:code.file', product: 'shop', runId: 'prior', stageId: 'plugin-turns', scopeKey: 'first', inputsDigest: 'fixture', retries: 0, at: at + 2 });
    await write('plugin-turns/disk:code.file', 'docs/domains/one.md', 1);
    expect(await readRunEntityCounts(counted, 'prior')).toEqual({ producers: [{ plugin: 'disk', kind: 'code.file', created: 1, updated: 0 }], totals: [{ kind: 'code.file', created: 1, updated: 0 }] });
    // The counted run stays live: its own state last moved a minute ago, and everything it writes records after that.
    await createRun(counted, { runId: 'counted', product: 'shop', at });
    await advanceRun(counted, { runId: 'counted', event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
    await advanceRun(counted, { runId: 'counted', event: { type: 'start', at: at + 2, stages: 1 } });
    await createUnit(counted, { unitId: 'plugin-turns/disk:code.file@docs/domains/two.md', product: 'shop', runId: 'counted', stageId: 'plugin-turns', scopeKey: 'second', inputsDigest: 'fixture', retries: 0, at: at + 3 });
    await writeOrchestration(counted, tx => recordUnitPlanIn(tx, { runId: 'counted', unitId: 'plugin-turns/disk:code.file@docs/domains/two.md', generation: 1, stageId: 'plugin-turns', stageUnitId: 'disk:code.file', scope: 'second', stagePosition: 0, planPosition: 0, at: at + 3 }));
    await write('plugin-turns/disk:code.file@docs/domains/two.md', 'docs/domains/two.md', 2);
    await write('plugin-turns/disk:code.file@docs/domains/two.md', 'docs/domains/one.md', 3);
    expect(await readRunEntityCounts(counted, 'counted')).toEqual({ producers: [{ plugin: 'disk', kind: 'code.file', created: 1, updated: 1 }], totals: [{ kind: 'code.file', created: 1, updated: 1 }] });
    // The same values again are a repeat of what stands: the run changes nothing, and the counts say so.
    await write('plugin-turns/disk:code.file@docs/domains/two.md', 'docs/domains/two.md', 2);
    await write('plugin-turns/disk:code.file@docs/domains/two.md', 'docs/domains/one.md', 3);
    expect(await readRunEntityCounts(counted, 'counted')).toEqual({ producers: [{ plugin: 'disk', kind: 'code.file', created: 1, updated: 1 }], totals: [{ kind: 'code.file', created: 1, updated: 1 }] });
    // The run's own detail carries the same read, and its list entry spends nothing on entities.
    const detail = await readFillRunDetail(counted, 'counted', { now: Date.now(), detail: true });
    expect(detail).toMatchObject({
      entities: [{ plugin: 'disk', kind: 'code.file', created: 1, updated: 1 }],
      entityTotals: [{ kind: 'code.file', created: 1, updated: 1 }],
      outcomes: [],
    });
    const summary = await readFillRunDetail(counted, 'counted', { now: Date.now() });
    expect(summary).not.toHaveProperty('entities');
    expect(summary).not.toHaveProperty('entityTotals');
  } finally { await counted.close(); }
});

/**
 * A run that repeats values which already stand writes no assertion of its own: the writer reuses the standing one, and
 * each unit's `system.assertion-unit` lineage then names an assertion recorded before the run's line. That lineage is
 * not the run's work, so a repeat over unchanged entities says it wrote nothing, never «изменено 2»
 * (madarch-64o5.106).
 */
test('a run that repeats values that already stand counts nothing, because its units bound no fresh assertion', async () => {
  const counted = await createRecordOwner();
  try {
    const { bindTestWriteCapability } = await import('./write-capability-fixture.js');
    const { bindWriteCapability, publishGraphDrafts } = await import('../src/graph/write.js');
    const { readRunEntityCounts } = await import('../src/graph/fill-orchestration.js');
    const at = Date.now() - 60_000;
    /** The files one unit writes, through the unit's own write capability, as a plugin host binds it. */
    const write = async (unitId: string, files: readonly { path: string; lines: number }[]): Promise<void> => {
      const unitUid = await counted.transaction('snapshot', async (tx) => await readUnitGraphUidIn(tx, unitId, 1));
      if (unitUid === undefined) throw new Error(`the fixture unit ${unitId} is absent`);
      await counted.transaction('write', async (tx) => {
        const binding = await bindTestWriteCapability(tx, recordGraph);
        bindWriteCapability(tx, { ...binding, unitUid });
        await publishGraphDrafts(tx, recordGraph, { vertices: files.map((file) => ({ kind: 'code.file', key: { path: file.path }, values: { lines: file.lines }, producer: 'disk', producerVersion: '1' })), removals: [] });
      });
    };
    // Two files that stood before the repeat run: the first run wrote them.
    await createRun(counted, { runId: 'prior', product: 'shop', at });
    await advanceRun(counted, { runId: 'prior', event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
    await advanceRun(counted, { runId: 'prior', event: { type: 'start', at: at + 2, stages: 1 } });
    await createUnit(counted, { unitId: 'plugin-turns/disk:code.file', product: 'shop', runId: 'prior', stageId: 'plugin-turns', scopeKey: 'first', inputsDigest: 'fixture', retries: 0, at: at + 3 });
    await write('plugin-turns/disk:code.file', [{ path: 'docs/domains/one.md', lines: 3 }, { path: 'docs/domains/two.md', lines: 2 }]);
    expect(await readRunEntityCounts(counted, 'prior')).toEqual({ producers: [{ plugin: 'disk', kind: 'code.file', created: 2, updated: 0 }], totals: [{ kind: 'code.file', created: 2, updated: 0 }] });
    // The repeat run opens afterwards and asks for the same values: nothing it writes is its own work.
    await createRun(counted, { runId: 'repeat', product: 'shop', at: at + 10 });
    await advanceRun(counted, { runId: 'repeat', event: { type: 'plan', at: at + 11, configuration: 'fixture' } });
    await advanceRun(counted, { runId: 'repeat', event: { type: 'start', at: at + 12, stages: 1 } });
    await createUnit(counted, { unitId: 'plugin-turns/disk:code.file@repeat', product: 'shop', runId: 'repeat', stageId: 'plugin-turns', scopeKey: 'repeat', inputsDigest: 'fixture', retries: 0, at: at + 13 });
    await writeOrchestration(counted, (tx) => recordUnitPlanIn(tx, { runId: 'repeat', unitId: 'plugin-turns/disk:code.file@repeat', generation: 1, stageId: 'plugin-turns', stageUnitId: 'disk:code.file', scope: 'repeat', stagePosition: 0, planPosition: 0, at: at + 13 }));
    await write('plugin-turns/disk:code.file@repeat', [{ path: 'docs/domains/one.md', lines: 3 }, { path: 'docs/domains/two.md', lines: 2 }]);
    expect(await readRunEntityCounts(counted, 'repeat')).toEqual({ producers: [], totals: [] });
  } finally { await counted.close(); }
});

/**
 * Two producers that assert one vertex write one entity of the run (madarch-stm0.12): a files plugin and a Git plugin
 * both name the same file, each through its own unit's lineage, so their rows add to twice what the run wrote. The
 * kind's total counts the file once and the producer rows still name both, which is what the run's page states.
 */
test('a vertex two producers asserted is one entity of the run, and its producers are still both named', async () => {
  const counted = await createRecordOwner();
  try {
    const { bindTestWriteCapability } = await import('./write-capability-fixture.js');
    const { bindWriteCapability, publishGraphDrafts } = await import('../src/graph/write.js');
    const { readRunEntityCounts } = await import('../src/graph/fill-orchestration.js');
    const at = Date.now() - 60_000;
    /** The files one unit writes, through the unit's own write capability, as a plugin host binds it. */
    const write = async (unitId: string, files: readonly { path: string; lines: number }[]): Promise<void> => {
      const unitUid = await counted.transaction('snapshot', async (tx) => await readUnitGraphUidIn(tx, unitId, 1));
      if (unitUid === undefined) throw new Error(`the fixture unit ${unitId} is absent`);
      await counted.transaction('write', async (tx) => {
        const binding = await bindTestWriteCapability(tx, recordGraph);
        bindWriteCapability(tx, { ...binding, unitUid });
        await publishGraphDrafts(tx, recordGraph, { vertices: files.map((file) => ({ kind: 'code.file', key: { path: file.path }, values: { lines: file.lines }, producer: 'disk', producerVersion: '1' })), removals: [] });
      });
    };
    // One file stands before the run, so both producers' assertion of it changes a standing entity rather than creating it.
    await createRun(counted, { runId: 'prior', product: 'shop', at });
    await advanceRun(counted, { runId: 'prior', event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
    await advanceRun(counted, { runId: 'prior', event: { type: 'start', at: at + 2, stages: 1 } });
    await createUnit(counted, { unitId: 'plugin-turns/disk:code.file', product: 'shop', runId: 'prior', stageId: 'plugin-turns', scopeKey: 'first', inputsDigest: 'fixture', retries: 0, at: at + 3 });
    await write('plugin-turns/disk:code.file', [{ path: 'docs/domains/one.md', lines: 1 }]);
    // The counted run holds one unit of each of two plugins, and each writes both files: one it creates and one it changes.
    await createRun(counted, { runId: 'shared', product: 'shop', at });
    await advanceRun(counted, { runId: 'shared', event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
    await advanceRun(counted, { runId: 'shared', event: { type: 'start', at: at + 2, stages: 1 } });
    for (const plugin of ['disk', 'git']) {
      const unitId = `plugin-turns/${plugin}:code.file@both`;
      await createUnit(counted, { unitId, product: 'shop', runId: 'shared', stageId: 'plugin-turns', scopeKey: plugin, inputsDigest: 'fixture', retries: 0, at: at + 3 });
      await writeOrchestration(counted, (tx) => recordUnitPlanIn(tx, { runId: 'shared', unitId, generation: 1, stageId: 'plugin-turns', stageUnitId: `${plugin}:code.file`, scope: plugin, stagePosition: 0, planPosition: 0, at: at + 3 }));
    }
    const files = [{ path: 'docs/domains/one.md', lines: 3 }, { path: 'docs/domains/two.md', lines: 2 }];
    await write('plugin-turns/disk:code.file@both', files);
    await write('plugin-turns/git:code.file@both', files);
    // Both producers name both files; the run wrote exactly two entities, one it created and one it changed.
    expect(await readRunEntityCounts(counted, 'shared')).toEqual({
      producers: [{ plugin: 'disk', kind: 'code.file', created: 1, updated: 1 }, { plugin: 'git', kind: 'code.file', created: 1, updated: 1 }],
      totals: [{ kind: 'code.file', created: 1, updated: 1 }],
    });
  } finally { await counted.close(); }
});

/**
 * A run's journal is read from the events the run stored (madarch-64o5.200, ALX-2065): the failure an older engine wrote
 * carried the file that engine was bundled into, and the run page draws its cause from this read. The read shows the
 * words a person can act on; the store keeps the event as it was written, which is the evidence a developer reads.
 */
test('a saved run shows its journal failure and drops the file its engine was bundled into', async () => {
  const bundle = '/$bunfs/root/madarch-linux-x64';
  const action = 'Could not open an ACP session with fixture-acp for model "fixture-model". Check the adapter model and sign-in settings, then retry.';
  const summary = `the run failed: src/plugin/agent.ts:1: ${bundle}: ${action}`;
  await createRun(owner, { runId: 'packaged-journal', product: 'shop', at: 12_000 });
  await appendProgress(owner, { runId: 'packaged-journal', at: 12_001, stage: '', unitId: '', generation: null, kind: 'run-failed', summary });
  const store = mkdtempSync(join(tmpdir(), 'madarch-packaged-journal-'));
  try {
    const recorder = new AgentExchangeRecorder({ folder: join(store, 'traces', 'packaged-journal.agents'), run: 'packaged-journal', unit: 'agent-fill:summary', agent: 'fixture-acp' });
    recorder.failed(`session/new: Internal error (protocol error -32603). Adapter details: The provider does not list this model\n    at adapter (${bundle}:22:8)`);
    recorder.finish();
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product, {
      open: async () => owner, product: () => ({ name: 'shop', folder: store }), runViewOf: async () => undefined,
      storeFolder: () => store, options: { productFolder: store, now: () => new Date(13_000) },
    });
    const [detail] = await product.fillRuns('packaged-journal');
    expect(detail).toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ summary: `the run failed: src/plugin/agent.ts:1: ${action}` })]),
      agentExchanges: [{ state: 'failed', failure: 'session/new: Internal error (protocol error -32603). Adapter details: The provider does not list this model' }],
    });
    expect(JSON.stringify(detail)).not.toContain(bundle);
  } finally {
    rmSync(store, { recursive: true, force: true });
  }
  expect((await readProgress(owner, 'packaged-journal')).map((event) => event.summary)).toContain(summary);
});

test('the named run explains a skipped agent turn with zero facts and no agent session', async () => {
  const f = scenarioFixture('applicability');
  const {owner: graph, run: press, rows} = await openScenario(f);
  let connections = 0;
  const pluginAgent: PluginAgentOptions = {
    adapter: {id:'local-fixture',command:process.execPath,args:[]},
    connect: async () => { connections++; throw new Error('a skipped turn must not connect'); },
  };
  try {
    const first = await press(['X', 'B'], 'before-skip', {pluginAgent});
    expect(first).toMatchObject({ok:true,state:'succeeded'});
    const original = await readRun(graph, 'before-skip');
    const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
    Object.assign(product, {
      options: { productFolder: f.product }, open: async () => graph,
      product: () => ({ name: original!.product, folder: f.product }), storeFolder: () => f.home, storeRunOf: async () => null,
    });
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    for (const runId of ['before-skip', 'repeat-skip']) {
      if (runId === 'repeat-skip') expect(await press(['X', 'B'], runId, {pluginAgent})).toMatchObject({ok:true,state:'succeeded'});
      const response = (await operationRequest(part, new Request(`http://wiki.test/api/fill-runs/${runId}`))).response;
      expect(response.status).toBe(200);
      const {run} = await response.json();
      expect(run.outcomes.find((outcome: {kind:string}) => outcome.kind === 'B')).toMatchObject({
        outcome:'inapplicable',produced:0,reason:expect.stringMatching(/^Skipped due to a current applicability mark: Inapplicable because X is inapplicable:/),
      });
      expect(run.units).toEqual(expect.arrayContaining([expect.objectContaining({unitId:'plugin-turns/probe-agent:B',status:'published'})]));
    }
    expect(await rows('B')).toEqual([]);
    expect(connections).toBe(0);
  } finally { await graph.close(); }
}, 60_000);

/**
 * A reader is told why a unit waits from the run's own records (ADR 0042, U1): a block names the producer and the
 * generation dependency evaluation checked, and the producer's persisted completion of exactly that generation says how
 * its turn ended. A later generation the run produced afterwards is never handed back as the cause of an earlier block.
 */
test('a blocked dependant is projected with the exact producer generation it checked and that generation\'s completion', async () => {
  const { producerBlockReason } = await import('../src/fill/wait-cause.js');
  await createRun(owner, { runId: 'waits', product: 'waits-product', at: 20_000 });
  await advanceRun(owner, { runId: 'waits', event: { type: 'plan', at: 20_001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'waits', event: { type: 'start', at: 20_002, stages: 1 } });
  await createUnit(owner, { unitId: 'plugin-turns/agent:B', product: 'waits-product', runId: 'waits', stageId: 'plugin-turns', scopeKey: 'B', inputsDigest: 'fixture', retries: 0, at: 20_003 });
  await createUnit(owner, { unitId: 'plugin-turns/probe-agent:C', product: 'waits-product', runId: 'waits', stageId: 'plugin-turns', scopeKey: 'C', inputsDigest: 'fixture', retries: 0, at: 20_003 });
  /** One generation of the producer, with the completion it recorded. */
  const completion = async (generation: number, values: Record<string, unknown>) => {
    await owner.transaction('write', async (tx) => {
      const runUid = await readRunGraphUidIn(tx, 'waits');
      const unitUid = generation === 1 ? await readUnitGraphUidIn(tx, 'plugin-turns/agent:B', 1) : newUid();
      if (unitUid === undefined) throw new Error('fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, {
        unit_name: 'plugin-turns/agent:B', generation, product_name: 'waits-product', stage_name: 'plugin-turns',
        produced_kind: 'demo.beta', producer: 'agent-fill', state: 'published', published_at: 20_010 + generation, ...values,
      }, generation === 1 ? [] : [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid!)]);
    });
  };
  await completion(1, { outcome: 'completed', end_state: 'partial', produced: 4, reason: 'read docs/a.md, could not read docs/b.md' });
  // The producer answered again after the dependant was blocked: this generation must not become the cause.
  await completion(2, { outcome: 'abstained', produced: 0, reason: 'nothing in this partition' });
  await owner.transaction('write', async (tx) => {
    const dependant = await readUnitGraphUidIn(tx, 'plugin-turns/probe-agent:C', 1);
    if (dependant === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', dependant, { state: 'blocked' });
  });
  const sentence = producerBlockReason('plugin-turns/agent:B', 1, 'abstained');
  await appendProgress(owner, { runId: 'waits', at: 20_011, stage: 'plugin-turns', unitId: 'plugin-turns/probe-agent:C', generation: 1, kind: 'unit-blocked', summary: sentence });
  const detail = await readFillRunDetail(owner, 'waits', { now: 20_020, detail: true }) as unknown as {
    readonly outcomes: readonly Record<string, unknown>[];
    readonly units: readonly Record<string, unknown>[];
  };
  // The completions' own decorations are projected: a partial turn that published facts is not a clean answer.
  expect(detail.outcomes).toEqual(expect.arrayContaining([
    expect.objectContaining({ unitId: 'plugin-turns/agent:B', generation: 1, outcome: 'completed', end: 'partial', produced: 4 }),
    expect.objectContaining({ unitId: 'plugin-turns/agent:B', generation: 2, outcome: 'abstained', produced: 0 }),
  ]));
  const blocked = detail.units.find((unit) => unit.unitId === 'plugin-turns/probe-agent:C');
  expect(blocked).toMatchObject({
    status: 'blocked', blockedBecause: sentence,
    wait: {
      cause: 'producer', unitId: 'plugin-turns/agent:B', generation: 1,
      completion: expect.objectContaining({ generation: 1, outcome: 'completed', end: 'partial', produced: 4, kind: 'demo.beta', plugin: 'agent-fill' }),
    },
  });
});

/**
 * A block an older build wrote recorded no generation, and the run may hold several of that producer's answers. The
 * projection then names the unit and leaves the completion out: a later generation's answer is never presented as the
 * cause of the earlier block, and the reader still gets the unit and its rows.
 */
test('a historical block without a generation names the unit and borrows no other generation\'s answer', async () => {
  await createRun(owner, { runId: 'waits-legacy', product: 'waits-legacy', at: 21_000 });
  await advanceRun(owner, { runId: 'waits-legacy', event: { type: 'plan', at: 21_001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'waits-legacy', event: { type: 'start', at: 21_002, stages: 1 } });
  await createUnit(owner, { unitId: 'plugin-turns/agent:legacy-B', product: 'waits-legacy', runId: 'waits-legacy', stageId: 'plugin-turns', scopeKey: 'B', inputsDigest: 'fixture', retries: 0, at: 21_003 });
  await createUnit(owner, { unitId: 'plugin-turns/probe-agent:legacy-C', product: 'waits-legacy', runId: 'waits-legacy', stageId: 'plugin-turns', scopeKey: 'C', inputsDigest: 'fixture', retries: 0, at: 21_003 });
  for (const generation of [1, 2]) {
    await owner.transaction('write', async (tx) => {
      const runUid = await readRunGraphUidIn(tx, 'waits-legacy');
      const unitUid = generation === 1 ? await readUnitGraphUidIn(tx, 'plugin-turns/agent:legacy-B', 1) : newUid();
      if (unitUid === undefined) throw new Error('fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, {
        unit_name: 'plugin-turns/agent:legacy-B', generation, product_name: 'waits-legacy', stage_name: 'plugin-turns',
        produced_kind: 'demo.beta', producer: 'agent-fill', state: 'published', published_at: 21_010 + generation,
        outcome: generation === 1 ? 'failed' : 'completed', produced: generation === 1 ? 0 : 7,
      }, generation === 1 ? [] : [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid!)]);
    });
  }
  await owner.transaction('write', async (tx) => {
    const dependant = await readUnitGraphUidIn(tx, 'plugin-turns/probe-agent:legacy-C', 1);
    if (dependant === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', dependant, { state: 'blocked' });
  });
  // The sentence an older build wrote: it names the unit and no generation.
  await appendProgress(owner, { runId: 'waits-legacy', at: 21_011, stage: 'plugin-turns', unitId: 'plugin-turns/probe-agent:legacy-C', generation: 1, kind: 'unit-blocked', summary: 'required producer plugin-turns/agent:legacy-B did not complete successfully (failed)' });
  const detail = await readFillRunDetail(owner, 'waits-legacy', { now: 21_020, detail: true }) as unknown as { readonly units: readonly Record<string, unknown>[] };
  const blocked = detail.units.find((unit) => unit.unitId === 'plugin-turns/probe-agent:legacy-C');
  expect(blocked).toMatchObject({ status: 'blocked', wait: { cause: 'producer', unitId: 'plugin-turns/agent:legacy-B' } });
  expect((blocked!.wait as Record<string, unknown>).completion).toBeUndefined();
  expect((blocked!.wait as Record<string, unknown>).generation).toBeUndefined();
});

/**
 * The run the owner pressed on 13.12 (ALX-3959): «Термины» waited on «Домены» generation 3, a generation an earlier run had
 * left with the answer that it found none, and the card has to say so instead of «everything was already written». The
 * question that answer opened belongs to the earlier run's attempts, and the card of the later run shows it all the same.
 */
test('a run names the generation an earlier run left, that run\'s answer and the question it opened', async () => {
  const earlier = 'fill-20261210T063401705Z';
  const later = 'fill-20261213T122459163Z';
  const domain = 'plugin-turns/agent-fill:domain';
  const term = 'plugin-turns/agent-fill:doc.term';
  const asked = 'fd3dc5be-8e95-5534-a97c-c059af4efa55';
  await createRun(owner, { runId: earlier, product: 'shop', at: 50_000 });
  await createRun(owner, { runId: later, product: 'shop', at: 50_100 });
  await advanceRun(owner, { runId: later, event: { type: 'plan', at: 50_101, configuration: 'fixture' } });
  await advanceRun(owner, { runId: later, event: { type: 'start', at: 50_102, stages: 1 } });
  await createUnit(owner, { unitId: domain, product: 'shop', runId: earlier, stageId: 'plugin-turns', scopeKey: 'domain', inputsDigest: 'fixture', retries: 0, at: 50_003 });
  await createUnit(owner, { unitId: term, product: 'shop', runId: later, stageId: 'plugin-turns', scopeKey: 'doc.term', inputsDigest: 'fixture', retries: 0, at: 50_103 });
  await owner.transaction('write', async (tx) => {
    const produced = await readRunGraphUidIn(tx, earlier);
    const reusing = await readRunGraphUidIn(tx, later);
    const unit = await readUnitGraphUidIn(tx, domain, 1);
    if (produced === undefined || reusing === undefined || unit === undefined) throw new Error('fixture lineage is missing');
    // The earlier run's agent was asked about the repository's domains and answered that it found none; the later run
    // inherited that generation rather than asking again, and the store numbers it generation 3.
    await putFillVertexIn(tx, 'system.unit', unit, {
      unit_name: domain, generation: 3, product_name: 'shop', stage_name: 'plugin-turns',
      produced_kind: 'domain', producer: 'agent-fill', state: 'published', published_at: 50_010,
      outcome: 'abstained', produced: 0, reason: 'the agent found no domain in this repository',
    }, [
      fillEdge('system.unit-run', 'system.unit', unit, 'system.run', produced),
      fillEdge('system.run-inherited-unit', 'system.run', reusing, 'system.unit', unit),
    ]);
  });
  await owner.transaction('write', async (tx) => {
    const waiting = await readUnitGraphUidIn(tx, term, 1);
    if (waiting === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', waiting, { state: 'skipped' });
  });
  // The question that generation's attempt opened: the journal keeps it by unit and generation, and the attempt that asked
  // it belongs to the earlier run.
  const { bindTestWriteCapability } = await import('./write-capability-fixture.js');
  const { publishGraphDrafts } = await import('../src/graph/write.js');
  const { SYSTEM_CONTRACT } = await import('../src/graph/system-contract.js');
  const store = SYSTEM_CONTRACT;
  const { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT } = await import('../src/graph/agent-journal.js');
  const attempt = newUid();
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, store);
    await publishGraphDrafts(tx, store, {
      vertices: [
        { kind: 'question', key: {}, uid: asked, producer: 'fixture', producerVersion: '1', values: { label: 'Which business areas does madarch serve, and which of them are in scope for the first release?' } },
        { kind: AGENT_JOURNAL_ATTEMPT, key: {}, uid: attempt, producer: 'fixture', producerVersion: '1', values: { unit_name: domain, run_name: earlier, unit_generation: 3, job: 'agent-fill:domain', job_attempt: 1 } },
      ],
      removals: [],
      edges: [{
        kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from: { kind: 'question', key: {}, uid: asked },
        to: { kind: AGENT_JOURNAL_ATTEMPT, key: {}, uid: attempt }, producer: 'fixture', producerVersion: '1',
      }],
    });
  });
  // The sentence the orchestrator itself writes for a role a kind's key edges require: the fill records the role and the
  // producer generation it evaluated, never the `producer` cause of an `after` edge (the review of ALX-3959, finding 3).
  const sentence = (await import('../src/fill/wait-cause.js')).missingParentReason([domain], [{ unitId: 'plugin-turns/other:domain', generation: 1, outcome: 'abstained' }, { unitId: domain, generation: 3, outcome: 'abstained' }]);
  await appendProgress(owner, { runId: later, at: 50_011, stage: 'plugin-turns', unitId: term, generation: 1, kind: 'unit-blocked', summary: sentence });
  // The store's question kind keeps its words in `label`; the case states no answer field, so the question reads as the
  // open one it is until a person writes one.
  const detail = await readFillRunDetail(owner, later, {
    now: 50_020, detail: true, contract: store,
    question: { kind: 'question', text: 'label' },
  }) as unknown as {
    readonly outcomes: readonly Record<string, unknown>[];
    readonly units: readonly Record<string, unknown>[];
  };
  // The alias names the run that answered and keeps that run's own answer beside it: the producing run abstained, so the
  // inheriting run holds no `unchanged` bookkeeping to show, and its answer stays «не нашёл».
  expect(detail.outcomes).toEqual([expect.objectContaining({
    unitId: domain, generation: 3, outcome: 'abstained', answer: 'abstained', reused: true,
    producedIn: earlier, produced: 0, kind: 'domain', plugin: 'agent-fill',
    reason: 'the agent found no domain in this repository',
  })]);
  // The dependant names the generation it checked, that generation's completion and the question the attempt opened.
  const waiting = detail.units.find((unit) => unit.unitId === term);
  expect(waiting).toMatchObject({
    status: 'skipped',
    wait: {
      cause: 'missing-parent', parentKind: domain,
      producers: [{ unitId: 'plugin-turns/other:domain', generation: 1, outcome: 'abstained' }, expect.objectContaining({ unitId: domain, generation: 3, outcome: 'abstained', completion: expect.objectContaining({ reused: true, producedIn: earlier, answer: 'abstained' }) })],
      unitId: 'plugin-turns/other:domain', generation: 1,
      questions: [{ kind: 'question', uid: asked, text: 'Which business areas does madarch serve, and which of them are in scope for the first release?', answer: null }],
    },
  });
});

/**
 * Two real fills through the orchestrator (the review of ALX-3959, finding 3): the fixture's `key-parents` mode makes a
 * kind's key edges require a parent role, so the first fill leaves a generation that answered nothing and the second run
 * inherits it. Nothing here writes a run's state by hand — the sentence, the generation, the inheritance and the answer
 * are what the fill recorded, which is the shape the card reads and the shape the manual case above had missed.
 */
test('two real fills leave the same generation to a dependant, with the run that answered and that answer', async () => {
  const f = scenarioFixture('key-parents');
  const { owner: graph, run } = await openScenario(f);
  try {
    const first = await run(['Ordering', 'Required'], 'real-key-parents-1');
    expect(first).toMatchObject({ ok: true, state: 'completed_partial' });
    const second = await run(['Ordering', 'Required'], 'real-key-parents-2');
    expect(second.ok).toBe(true);
    const detail = await readFillRunDetail(graph, 'real-key-parents-2', { now: Date.now(), detail: true }) as unknown as {
      readonly outcomes: readonly Record<string, unknown>[];
      readonly units: readonly Record<string, unknown>[];
      readonly steps: readonly import('../src/model/fill-step-view.js').FillStep[];
    };
    // The second run holds the first run's generation as its own alias: the answer it shows is the answer that run gave.
    expect(detail.outcomes).toContainEqual(expect.objectContaining({
      unitId: 'plugin-turns/scenarios:Parent', generation: 1, kind: 'Parent', plugin: 'scenarios',
      outcome: 'abstained', answer: 'abstained', reused: true, producedIn: 'real-key-parents-1', produced: 0,
    }));
    // The dependant's own record states the role that stood empty and the producer the run checked, and the projection
    // hands the card that producer's completion — the same wait a real run of the shipped fill produced.
    expect(detail.units.find((unit) => unit.unitId === 'plugin-turns/scenarios:Required')).toMatchObject({
      status: 'skipped', phase: 'skipped',
      wait: {
        cause: 'missing-parent', parentKind: 'Alternative', parentKinds: ['Alternative', 'Parent'],
        producers: expect.arrayContaining([expect.objectContaining({ unitId: 'plugin-turns/scenarios:Parent', generation: 1, outcome: 'abstained' })]),
        unitId: 'plugin-turns/scenarios:Parent', generation: 1,
        completion: expect.objectContaining({ kind: 'Parent', plugin: 'scenarios', outcome: 'abstained', answer: 'abstained', reused: true, producedIn: 'real-key-parents-1', produced: 0 }),
      },
    });
    expect(detail.steps.find(step => step.kind === 'Parent' && step.addedCheck !== null)).toMatchObject({
      outcome: 'insufficient-evidence', attempt: 1, stopRepeatReason: expect.stringContaining('same inputs and outcome'),
    });
  } finally { await graph.close(); }
}, 180_000);

/**
 * A completion whose sentence is a closure refusal carries the refusal's code beside it (ALX-3148, item 5): the answer
 * names the code, so the page words it in the reader's language and the sentence — with the local path and the closure's
 * 64-character hash — stays in the technical layer. A completion of any other failure carries no code.
 */
test('a completion that refused a plugin closure answers its code, and any other failure answers none', async () => {
  await createRun(owner, { runId: 'refusal', product: 'refusal-product', at: 30_000 });
  await advanceRun(owner, { runId: 'refusal', event: { type: 'plan', at: 30_001, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'refusal', event: { type: 'start', at: 30_002, stages: 1 } });
  await createUnit(owner, { unitId: 'plugin-turns/disk:B', product: 'refusal-product', runId: 'refusal', stageId: 'plugin-turns', scopeKey: 'B', inputsDigest: 'fixture', retries: 0, at: 30_003 });
  await createUnit(owner, { unitId: 'plugin-turns/disk:C', product: 'refusal-product', runId: 'refusal', stageId: 'plugin-turns', scopeKey: 'C', inputsDigest: 'fixture', retries: 0, at: 30_003 });
  const hash = 'a3f1c9d2b7e45f8061a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708';
  const refused = `plugin-turns/disk:B raised: src/plugin/snapshot.ts:1: the plugin closure ${hash} is not one a madarch release carries: it needs approval. Until a person approves this hash the plugin runs only as validation (madarch plugin check), publishing nothing`;
  const raised = 'plugin-turns/disk:C raised: Error: ENOENT: no such file or directory, open \'/work/product/docs/a.md\'';
  const completion = async (unitId: string, reason: string) => {
    await owner.transaction('write', async (tx) => {
      const runUid = await readRunGraphUidIn(tx, 'refusal');
      const unitUid = await readUnitGraphUidIn(tx, unitId, 1);
      if (runUid === undefined || unitUid === undefined) throw new Error('fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, {
        unit_name: unitId, generation: 1, product_name: 'refusal-product', stage_name: 'plugin-turns',
        produced_kind: 'demo.beta', producer: 'disk', state: 'failed', outcome: 'failed', produced: 0, reason,
      }, [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid)]);
    });
  };
  await completion('plugin-turns/disk:B', refused);
  await completion('plugin-turns/disk:C', raised);
  const detail = await readFillRunDetail(owner, 'refusal', { now: 30_010, detail: true }) as unknown as {
    readonly outcomes: readonly Record<string, unknown>[];
  };
  const outcomes = new Map(detail.outcomes.map((outcome) => [String(outcome['unitId']), outcome]));
  expect(outcomes.get('plugin-turns/disk:B')).toMatchObject({ outcome: 'failed', reason: refused, refusal: { code: 'needs-approval' } });
  expect(outcomes.get('plugin-turns/disk:C')).toMatchObject({ outcome: 'failed', reason: raised });
  expect(outcomes.get('plugin-turns/disk:C')).not.toHaveProperty('refusal');
});
