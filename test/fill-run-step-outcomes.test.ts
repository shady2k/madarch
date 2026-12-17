import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'bun:test';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT } from '../src/graph/agent-journal.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { appendProgress, recordRunBoundsIn, recordUnitPlanIn, sealSplitIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { advanceRun, advanceUnitIn, createRun, fillEdge, putFillVertexIn, readRunGraphUidIn, readUnitGraphUidIn, replaceStaleGenerationIn } from '../src/graph/fill-state.js';
import { operationReceipt, type OperationWriteContext } from '../src/graph/operation-host.js';
import { SYSTEM_CONTRACT } from '../src/graph/system-contract.js';
import { readKindAssertions } from '../src/graph/records.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import type { OuterTransaction } from '../src/history-types.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import type { FillStep, FillStepChangePage } from '../src/model/fill-step-view.js';
import { mountOperations } from '../src/server/operations.js';
import { createRecordOwner, recordGraph } from './assertion-record-fixture.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { fixtureOperations, readUnitGeneration } from './fill-operation-fixture.js';
import { createUnit } from './fill-unit-fixture.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

const stage = 'plugin-turns';
const kind = 'fixture.item';
const id = 'fixture:fixture.item';
const unitId = `${stage}/${id}`;
const stepPlan = [{ stage, id, kind, plugin: 'fixture', after: [] }];
const relation = 'fixture.link';
const graph: GraphContract = {
  vertex: [{ name: kind, table: generatedTableName(kind, 'vertex'), key: ['name'], capability: 'fixture',
    fields: [{ name: 'name', type: 'text' }] }],
  edge: [{ name: relation, table: generatedTableName(relation, 'edge'), from: [kind], to: [kind], capability: 'fixture',
    cardinality: { from: 'many', to: 'many' }, repeats: false, fields: [],
    labels: { en: { out: 'links', in: 'linked by' }, ru: { out: 'связывает', in: 'связан с' } } }],
  dictionary: [],
};

async function seed(owner: TestDatabaseOwner, runId: string, retries = 0, trackChangeHistory?: true) {
  await createRun(owner, { runId, product: 'fixture', at: 1 });
  await advanceRun(owner, { runId, event: { type: 'plan', at: 2, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: 3, stages: 1 } });
  await createUnit(owner, { runId, unitId, product: 'fixture', stageId: stage, scopeKey: kind, at: 4, inputsDigest: 'fixture', retries });
  await writeOrchestration(owner, async tx => {
    await recordUnitPlanIn(tx, { runId, unitId, generation: 1, stageId: stage, stageUnitId: id, scope: kind, stagePosition: 0, planPosition: 0, at: 4 });
    await recordRunBoundsIn(tx, { runId, retries, maxUnits: null, plannedUnits: 1, leftOutUnits: 0 });
    expect((await advanceUnitIn(tx, { unitId, event: { type: 'admit', generation: 1, at: 5 } })).ok).toBe(true);
    expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', generation: 1, fence: 0, at: 6 }, trackChangeHistory })).ok).toBe(true);
  });
}

async function stepOf(owner: TestDatabaseOwner, runId: string) {
  const view = await readFillRunDetail(owner, runId, {
    now: 20, detail: true, stepPlan, contract: SYSTEM_CONTRACT, question: { kind: 'question', text: 'label' },
  });
  if (view === null || !('steps' in view)) throw new Error('The run detail has no step projection');
  return view.steps[0];
}

test('polling work stays flat as a real step accumulates hundreds of file changes', async () => {
  const owner = await createRecordOwner();
  const folder = mkdtempSync(join(tmpdir(), 'madarch-step-pages-'));
  const runId = 'many-file-changes';
  const declaration = { name: 'change-pages', leaseSeconds: 120, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
  const queue = await createPgBossQueue({ owner, supervise: false });
  const queries: unknown[] = [];
  const counted = {
    transaction: (mode: 'snapshot', work: Parameters<DatabaseOwner['transaction']>[1]) =>
      owner.transaction(mode, tx => work(new Proxy(tx, {
        get(executor, key, receiver) {
          if (key === 'query') return (sql: string, parameters?: readonly unknown[]) => {
            queries.push([sql, parameters]);
            return executor.query(sql, parameters);
          };
          return Reflect.get(executor, key, receiver);
        },
      }))),
  };
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, {
    options: { productFolder: folder }, open: async () => counted,
    product: () => ({ name: 'fixture', folder }), storeFolder: () => folder, storeRunOf: async () => null,
  });
  const app = new Hono();
  mountOperations(app, { audience: 'published', permissions: ['fill'], fill: product }, error => { throw error; });
  const path = `/api/fill-runs/${runId}`;
  const poll = async () => {
    // Warm the run identity lookup before counting the steady-state SQL read.
    const warm = await app.request(`${path}/status`);
    expect(warm.status, await warm.clone().text()).toBe(200);
    const times = [];
    let body = '';
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const response = await app.request(`${path}/status`);
      body = await response.text();
      times.push(performance.now() - start);
      expect(response.status, body).toBe(200);
    }
    return { ms: times.sort((a, b) => a - b)[3]!, body };
  };

  try {
    await seed(owner, runId);
    const before = await poll();
    const beforeQueries = queries.splice(0);
    expect(beforeQueries.length).toBeGreaterThan(0);
    expect(JSON.parse(before.body)).toMatchObject({ run: { runId, phase: 'running', final: false } });
    await prepareQueueSchema(owner, { declarations: [declaration] });
    await queue.declare(declaration);
    const terminal = { unitId, generation: 1 };
    await queue.enqueue({ queue: declaration.name, data: terminal });
    const [job] = await queue.claim<typeof terminal>({ queue: declaration.name });
    const unit = (await readUnitGeneration(owner, unitId, 1))!;
    const operations = fixtureOperations(owner, undefined, recordGraph);
    const plan = { ...terminal, runId, stageId: stage, stageUnitId: id, scope: kind, stagePosition: 0, planPosition: 0, plannedAt: 4 };
    const { host, sourceUid } = await operations.open({ unit, plan, job: job!, queue });
    const writeFiles = (start: number, length: number) =>
      host.execute({ key: `files-${start}`, request: { start, length } }, tx => publishGraphDrafts(tx, recordGraph, {
        vertices: Array.from({ length }, (_, i) => ({
          kind: 'code.file', key: { path: `src/file-${start + i}.ts` }, values: { lines: 5 },
          producer: sourceUid, producerVersion: '1',
        })),
        removals: [],
      }));
    await writeFiles(0, 240);
    await createUnit(owner, {
      runId, unitId: 'extra-unit', product: 'fixture', stageId: stage, scopeKey: 'other',
      inputsDigest: 'fixture', retries: 0, at: 7,
    });
    const after = await poll();
    expect(after.body).toBe(before.body);
    expect(Buffer.byteLength(after.body)).toBeLessThan(512);
    expect(queries.splice(0)).toEqual(beforeQueries);
    // The identical SQL and parameters are the deterministic guard. Leave headroom for shared-host timing jitter.
    expect(after.ms).toBeLessThan(before.ms * 3 + 25);

    const started = performance.now();
    const response = await app.request(path);
    const body = await response.text();
    const detailMs = performance.now() - started;
    expect(response.status, body).toBe(200);
    const { run } = JSON.parse(body) as { run: { steps: FillStep[] } };
    expect(run).toMatchObject({ records: 240, publishedEntities: 240, publishedRelations: 0 });
    const step = run.steps[0]!;
    expect(step.changes.counts).toEqual({ created: 240, updated: 0, retired: 0 });
    expect(step.changes.created).toHaveLength(50);
    expect(step.changes.items).toHaveLength(50);
    const query = new URLSearchParams({ step: step.stepKey, limit: '73' });
    const items = [...step.changes.items!];
    let cursor = step.changes.nextCursor ?? null;
    expect(cursor).not.toBeNull();
    while (cursor !== null && items.length < 240) {
      query.set('cursor', cursor);
      const pageResponse = await app.request(`${path}/changes?${query}`);
      expect(pageResponse.status, await pageResponse.clone().text()).toBe(200);
      const page = await pageResponse.json() as FillStepChangePage;
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.length).toBeLessThanOrEqual(73);
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(items).toHaveLength(240);
    expect(new Set(items.map(item => item.change.vertexUid)).size).toBe(240);
    const files = await owner.transaction('snapshot', tx =>
      readKindAssertions(tx, 'vertex', 'code.file', [], { contract: recordGraph }));
    expect(items.map(item => item.change.vertexUid).sort()).toEqual(files.map(file => file.uid).sort());
    console.log(`Fill polling (0 → 240 changes): ${before.ms.toFixed(1)} → ${after.ms.toFixed(1)} ms median, ${Buffer.byteLength(after.body)} bytes, ${beforeQueries.length / 8} SQL statements per poll. Bounded detail: ${Buffer.byteLength(body)} bytes, ${detailMs.toFixed(1)} ms.`);

    await writeFiles(240, 1);
    query.set('cursor', step.changes.nextCursor!);
    const stale = await app.request(`${path}/changes?${query}`);
    expect(await stale.json()).toMatchObject({ error: { code: 'CURSOR_STALE' } });
    expect((await app.request('/api/fill-runs/missing/status')).status).toBe(404);
  } finally {
    await queue.stop();
    await owner.close();
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);

test.each([{ end_state: 'partial', problems: 0 }, { end_state: 'complete', problems: 1 }])(
  'an inherited completion preserves its evidence limits (%j)', async decorations => {
    const owner = await createTestDatabaseOwner();
    try {
      await seed(owner, 'original');
      await createRun(owner, { runId: 'inheriting', product: 'fixture', at: 10 });
      await writeOrchestration(owner, async tx => {
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'complete', generation: 1, fence: 0, at: 8 } })).ok).toBe(true);
        const unit = (await readUnitGraphUidIn(tx, unitId, 1))!;
        const run = (await readRunGraphUidIn(tx, 'inheriting'))!;
        await putFillVertexIn(tx, 'system.unit', unit, {
          produced_kind: kind, producer: 'fixture', outcome: 'completed', produced: 1, ...decorations,
        }, [fillEdge('system.run-inherited-unit', 'system.run', run, 'system.unit', unit)]);
      });
      expect(await stepOf(owner, 'original')).toMatchObject({ outcome: 'insufficient-evidence' });
      const direct = await readFillRunDetail(owner, 'original', { now: 20, detail: true, stepPlan, pluginExecutors: new Map([['fixture', 'agent']]), executionModel: 'model-A' });
      const reused = await readFillRunDetail(owner, 'inheriting', { now: 20, detail: true, stepPlan, pluginExecutors: new Map([['fixture', 'agent']]), executionModel: 'model-B' });
      if (direct === null || !('steps' in direct) || reused === null || !('steps' in reused)) throw new Error('Missing steps');
      expect(direct.steps[0]).toMatchObject({ executorType: 'agent', model: 'model-A' });
      expect(reused.steps[0]?.model).toBeUndefined();
      expect(await stepOf(owner, 'inheriting')).toMatchObject({
        state: 'settled', outcome: 'insufficient-evidence',
        reuse: { runId: 'original', generation: 1, outcome: 'insufficient-evidence' },
        changes: { availability: 'unavailable', created: [], updated: [], retired: [] },
      });
    } finally { await owner.close(); }
  },
);

test('run detail keeps journal order when planning adds steps without a saved plan', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    await seed(owner, 'dynamic-order');
    const second = `${stage}/a`;
    await createUnit(owner, { runId: 'dynamic-order', unitId: second, product: 'fixture', stageId: stage, scopeKey: 'another', at: 8, inputsDigest: 'second', retries: 0 });
    await writeOrchestration(owner, tx => recordUnitPlanIn(tx, { runId: 'dynamic-order', unitId: second, generation: 1, stageId: stage, stageUnitId: 'a', scope: kind, stagePosition: 0, planPosition: 0, at: 8 }));
    const detail = await readFillRunDetail(owner, 'dynamic-order', { now: 20, detail: true });
    if (detail === null || !('steps' in detail)) throw new Error('Missing steps');
    expect(detail.steps.map(step => [step.unitId, step.order])).toContainEqual([unitId, 0]);
    expect(detail.steps.map(step => [step.unitId, step.order])).toContainEqual([second, 1]);
  } finally { await owner.close(); }
});

test('a legacy publication event does not certify empty change history', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const runId = 'legacy-publication';
    await seed(owner, runId);
    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'complete', generation: 1, fence: 0, at: 10 } })).ok).toBe(true);
    });
    await appendProgress(owner, { runId, stage, unitId, generation: 1, at: 10, kind: 'unit-published', summary: 'Published' });
    expect(await stepOf(owner, runId)).toMatchObject({
      state: 'settled', changes: { availability: 'unavailable', created: [], updated: [], retired: [] },
    });
  } finally { await owner.close(); }
});

test.each([
  { name: 'covered start', tracked: true },
  { name: 'legacy start', tracked: false },
  { name: 'unknown version', tracked: false, recordedVersion: 2 },
  { name: 'public edges only', tracked: true, edgeOnly: true },
  { name: 'legacy prefix and covered retry', tracked: false, mixedRetry: true },
])('a terminal receipt certifies only a covered generation ($name)', async ({ tracked, recordedVersion, edgeOnly, mixedRetry }) => {
  const owner = await createTestDatabaseOwner(edgeOnly || mixedRetry ? { graphContract: graph } : {});
  const declaration = { name: 'change-history', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await prepareQueueSchema(owner, { declarations: [declaration] });
    await queue.declare(declaration);
    const runId = 'receipt-history';
    await seed(owner, runId, mixedRetry ? 1 : 0, tracked ? true : undefined);
    const terminal = { unitId, generation: 1 };
    const plan = { ...terminal, runId, stageId: stage, stageUnitId: id, scope: kind, stagePosition: 0, planPosition: 0, plannedAt: 4 };
    const operations = fixtureOperations(owner, undefined, edgeOnly || mixedRetry ? graph : undefined);
    const openAttempt = async () => {
      await queue.enqueue({ queue: declaration.name, data: terminal });
      const [job] = await queue.claim<typeof terminal>({ queue: declaration.name });
      const unit = (await readUnitGeneration(owner, unitId, 1))!;
      return { ...await operations.open({ unit, plan, job: job!, queue }), job: job! };
    };
    let attempt = await openAttempt();
    const from = { kind, key: { name: 'first' } };
    const to = { kind, key: { name: 'second' } };
    const producer = { producer: attempt.sourceUid, producerVersion: '1' };
    if (edgeOnly) {
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, graph);
        await publishGraphDrafts(tx, graph, { vertices: [from, to].map(vertex => ({ ...vertex, ...producer, values: {} })), removals: [] });
      });
      await attempt.host.execute({ key: 'link', request: {} }, tx =>
        publishGraphDrafts(tx, graph, { vertices: [], removals: [], edges: [{ kind: relation, from, to, ...producer }] }));
      expect(await readFillRunDetail(owner, runId, { now: 20, detail: true })).toMatchObject({
        records: 1, publishedEntities: 0, publishedRelations: 1, publishedUnits: 0,
      });
    }
    if (mixedRetry) {
      await attempt.host.execute({ key: 'legacy-write', request: {} }, tx =>
        publishGraphDrafts(tx, graph, { vertices: [{ ...from, ...producer, values: {} }], removals: [] }));
      await writeOrchestration(owner, async tx => {
        for (const event of [
          { type: 'retry', generation: 1, fence: 0, at: 7, cause: 'transient-failure', retryAt: 8 },
          { type: 'retry', generation: 1, fence: null, at: 8, cause: 'transient-failure', retryAt: 8 },
        ] as const) {
          expect((await advanceUnitIn(tx, { unitId, event })).ok).toBe(true);
        }
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', generation: 1, fence: 0, at: 9 }, trackChangeHistory: true })).ok).toBe(true);
      });
      await queue.complete(declaration.name, attempt.job);
      attempt = await openAttempt();
    }
    const { host, unitUid } = attempt;
    const complete = { key: 'complete', request: terminal, completion: { output: terminal, enqueue: [] } };
    const receipt = () => owner.transaction('snapshot', tx => operationReceipt(tx, SYSTEM_CONTRACT, unitUid, 'complete'));
    const transition = async (tx: OuterTransaction, context: OperationWriteContext): Promise<{
      completed: boolean; changeHistoryVersion?: number;
    }> => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'complete', generation: 1, fence: 0, at: 10 } }, context)).ok).toBe(true);
      return { completed: true, ...(recordedVersion === undefined ? {} : { changeHistoryVersion: recordedVersion }) };
    };
    await expect(host.execute(complete, async (tx, context) => {
      await transition(tx, context);
      throw new Error('roll back completion');
    })).rejects.toThrow('roll back completion');
    expect(await receipt()).toBeUndefined();
    expect(await stepOf(owner, runId)).toMatchObject({ state: 'running', changes: { availability: mixedRetry ? 'partial' : 'unavailable' } });

    const version = tracked && !edgeOnly ? 1 : recordedVersion;
    const expected = { completed: true, ...(version === undefined ? {} : { changeHistoryVersion: version }) };
    expect(await host.execute(complete, transition)).toEqual(expected);
    const recorded = await receipt();
    expect(JSON.parse(recorded!.result!)).toEqual(expected);
    expect(await host.execute<typeof expected>(complete, async () => { throw new Error('receipt replay ran the writer'); })).toEqual(expected);
    expect(await receipt()).toEqual(recorded);
    const projected = await stepOf(owner, runId);
    expect(projected).toMatchObject({
      unitId, generation: 1, state: 'settled', changes: {
        availability: mixedRetry ? 'partial' : version === 1 ? 'complete' : 'unavailable',
        created: mixedRetry ? [{ kind, journal: { runId, unitId, generation: 1 } }] : [], updated: [], retired: [],
      },
    });
    expect(projected?.changes.counts).toEqual({ created: mixedRetry ? 1 : 0, updated: 0, retired: 0 });
    expect(projected?.changes.items?.length).toBe(mixedRetry ? 1 : version === 1 ? 0 : undefined);

    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'invalidate', at: 11, replacement: 2, cause: 'new inputs' } })).ok).toBe(true);
      expect((await replaceStaleGenerationIn(tx, { unitId, runId, inputsDigest: 'new', retries: 0, at: 12 })).ok).toBe(true);
      await recordUnitPlanIn(tx, { ...plan, generation: 2, at: 12 });
    });
    expect(await stepOf(owner, runId)).toMatchObject({ changes: { availability: 'unavailable', created: [], updated: [], retired: [] } });
    await expect(host.execute(complete, async () => { throw new Error('stale completion ran the writer'); })).rejects.toThrow('ATTEMPT_STALE');
  } finally {
    await queue.stop();
    await owner.close();
  }
});

test.each(['failed', 'cancelled', 'published', 'recorded-failure'] as const)(
  'an open question respects the step lifecycle (%s)', async state => {
    const owner = await createTestDatabaseOwner();
    try {
      await seed(owner, 'question-run');
      await owner.transaction('write', async tx => {
        await bindTestWriteCapability(tx, SYSTEM_CONTRACT);
        const attempt = { kind: AGENT_JOURNAL_ATTEMPT, uid: newUid(), key: {} };
        const question = { kind: 'question', uid: newUid(), key: {} };
        const producer = { producer: 'fixture', producerVersion: '1' };
        await publishGraphDrafts(tx, SYSTEM_CONTRACT, {
          vertices: [
            { ...attempt, ...producer, values: { unit_name: unitId, run_name: 'question-run', unit_generation: 1, job: 'fixture', job_attempt: 1 } },
            { ...question, ...producer, values: { label: 'Which sources are in scope?' } },
          ],
          removals: [],
          edges: [{ kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from: question, to: attempt, ...producer }],
        });
      });
      const running = await stepOf(owner, 'question-run');
      expect(running?.questions).toEqual([{ id: expect.any(String), quote: 'Which sources are in scope?', address: expect.stringContaining('/e/question/') }]);
      await writeOrchestration(owner, async tx => {
        const context = { generation: 1, fence: 0, at: 10 };
        const event = state === 'failed' ? { ...context, type: 'fail', cause: 'budget-exhausted' } as const
          : state === 'cancelled' ? { ...context, type: 'cancel', cause: 'fixture stop' } as const
            : { ...context, type: 'complete' } as const;
        expect((await advanceUnitIn(tx, { unitId, event })).ok).toBe(true);
        if (event.type === 'complete') await putFillVertexIn(tx, 'system.unit', (await readUnitGraphUidIn(tx, unitId, 1))!, {
          produced_kind: kind, producer: 'fixture', outcome: state === 'recorded-failure' ? 'failed' : 'completed', produced: 0,
        });
      });
      const settled = await stepOf(owner, 'question-run');
      expect([running?.outcome, settled?.outcome]).toEqual([null,
        state === 'failed' || state === 'recorded-failure' ? 'failure' : state === 'cancelled' ? null : 'question']);
    } finally { await owner.close(); }
  },
);

test('a running split attributes its child question to the root step', async () => {
  const owner = await createTestDatabaseOwner();
  const child = `${unitId}#part`;
  try {
    await seed(owner, 'split-questions');
    await createUnit(owner, { runId: 'split-questions', unitId: child, product: 'fixture', stageId: stage, scopeKey: 'part', at: 7, inputsDigest: 'fixture', retries: 0 });
    await writeOrchestration(owner, async tx => {
      await recordUnitPlanIn(tx, { runId: 'split-questions', unitId: child, generation: 1, stageId: stage, stageUnitId: `${id}#part`, scope: kind, stagePosition: 0, planPosition: 1, at: 7 });
      await sealSplitIn(tx, { parentUnitId: unitId, parentGeneration: 1, children: [{ unitId: child, generation: 1 }], at: 8 });
    });
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, SYSTEM_CONTRACT);
      const attempt = { kind: AGENT_JOURNAL_ATTEMPT, uid: newUid(), key: {} };
      const question = { kind: 'question', uid: newUid(), key: {} };
      const producer = { producer: 'fixture', producerVersion: '1' };
      await publishGraphDrafts(tx, SYSTEM_CONTRACT, {
        vertices: [
          { ...attempt, ...producer, values: { unit_name: child, run_name: 'split-questions', unit_generation: 1, job: 'fixture', job_attempt: 1 } },
          { ...question, ...producer, values: { label: 'Which partition?' } },
        ], removals: [], edges: [{ kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from: question, to: attempt, ...producer }],
      });
    });
    expect((await stepOf(owner, 'split-questions'))?.questions).toEqual([{ id: expect.any(String), quote: 'Which partition?', address: expect.stringContaining('/e/question/') }]);
  } finally { await owner.close(); }
});

test('a scheduled retry keeps its cause while it waits and after it starts', async () => {
  const owner = await createTestDatabaseOwner();
  try {
    const runId = 'retry-run';
    await seed(owner, runId, 1);
    const event = { unitId, runId, stage, generation: 1, at: 10 };
    const cause = 'The fixture input service timed out.';
    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'retry', generation: 1, fence: 0, at: 10, cause: 'transient-failure', retryAt: 11 } })).ok).toBe(true);
    });
    await appendProgress(owner, { ...event, kind: 'unit-retried', summary: cause });
    const waiting = await stepOf(owner, runId);
    await writeOrchestration(owner, async tx => {
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'retry', generation: 1, fence: null, at: 11, cause: 'transient-failure', retryAt: 11 } })).ok).toBe(true);
      expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', generation: 1, fence: 1, at: 12 } })).ok).toBe(true);
    });
    await appendProgress(owner, { ...event, at: 11, kind: 'unit-retried', summary: 'The scheduled retry is ready.' });
    await appendProgress(owner, { ...event, at: 12, kind: 'unit-started', summary: 'The retry started.' });
    await appendProgress(owner, { ...event, at: 12, kind: 'unit-started', summary: 'The retry took its fence.' });
    expect(waiting).toMatchObject({ state: 'running', wait: null, attempt: 1, attemptLimit: 2, attemptReason: cause });
    expect(await stepOf(owner, runId)).toMatchObject({ attempt: 2, attemptLimit: 2, attemptReason: cause });
  } finally { await owner.close(); }
});

test('an exhausted addressed check reports its failure when the run stops before readmission', async () => {
  const owner = await createTestDatabaseOwner();
  const runId = 'exhausted-check';
  const checkId = 'fixture:check';
  const checkUnit = `${stage}/${checkId}`;
  const reason = 'The producer stopped responding.';
  try {
    await seed(owner, runId);
    await createUnit(owner, { runId, unitId: checkUnit, product: 'fixture', stageId: stage, scopeKey: checkId, at: 7, inputsDigest: 'fixture', retries: 0 });
    await writeOrchestration(owner, async tx => {
      await recordUnitPlanIn(tx, {
        runId, unitId: checkUnit, generation: 1, stageId: stage, stageUnitId: checkId, scope: kind,
        stagePosition: 0, planPosition: 1, at: 7,
        addressedCheck: { producer: 'fixture:parent', by: [id], reason: 'A required result is missing.', evidence: 'fixture' },
      });
      for (const event of [
        { type: 'admit', generation: 1, at: 8 },
        { type: 'start', generation: 1, fence: 0, at: 9 },
        { type: 'fail', generation: 1, fence: 0, at: 10, cause: 'retries-exhausted' },
      ] as const) {
        expect((await advanceUnitIn(tx, { unitId: checkUnit, event })).ok).toBe(true);
      }
    });
    await appendProgress(owner, { runId, stage, unitId: checkUnit, generation: 1, at: 10, kind: 'unit-failed', summary: reason });
    expect((await advanceRun(owner, { runId, event: { type: 'fail', cause: 'budget-exhausted', detail: 'The run budget was exhausted.', at: 11 } })).ok).toBe(true);
    const detail = await readFillRunDetail(owner, runId, { now: 20, detail: true, stepPlan });
    if (detail === null || !('steps' in detail)) throw new Error('Missing steps');
    expect(detail.steps.find(step => step.unitId === checkUnit)).toMatchObject({
      outcome: 'failure', attempt: 1, attemptLimit: 1, stopRepeatReason: reason,
    });
  } finally { await owner.close(); }
});
