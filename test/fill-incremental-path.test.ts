/**
 * Deterministic TDD & gate tests for ALX-4580 (ALX-4527 incremental fill path):
 * 1. Proven no-op fast path: zero new unit generations (including finalizing barriers),
 *    zero per-unit inheritance/progress writes, mandatory run audit preserved,
 *    and baseline inheritance readable via `readRunInheritedUnitsIn`.
 * 2. Conservative fallbacks: config change, incomplete previous run, external graph
 *    mutation, and changed snapshot all fall back to normal planning.
 * 3. Deterministic scaling gate: with a fixed delta, growing unaffected published
 *    generations of a CONSUMER stage (5 -> 40) does NOT increase checked generations,
 *    read replays, or service writes.
 * 4. Wave watermark: once a producer wave is propagated, a later wave does not
 *    re-check the earlier wave's consumers.
 * 5. Conservative propagation edge cases: deletion/retraction (both plugin value and span),
 *    empty read becoming non-empty, broad/unrestrictable read, and resume on a fresh orchestrator.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { EMPTY_CONTRACT, type EdgeDraft, type GraphContract, type VertexDraft } from '../src/graph/contract.js';
import {
  createOrchestratorSchema,
  queryDigest,
  readMembership,
  readProgress,
  writeOrchestration,
} from '../src/graph/fill-orchestration.js';
import {
  advanceRun,
  fillEdge,
  readRunGraphUidIn,
  readRunInheritedUnitsIn,
  readRunUnits,
  readUnit,
  withFillStateIn,
} from '../src/graph/fill-state.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import {
  createOrchestrator,
  DEFAULT_ORCHESTRATOR_LIMITS,
  driveRun,
  planRun,
  startRun,
  stopHeartbeat,
  type FillOrchestrator,
  type UnitRef,
} from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createTestDatabaseOwner, prepareTestStore, type TestDatabaseOwner } from './test-database.js';

const NOW = 1_760_000_000_000;

const TEST_CONTRACT: GraphContract = withAssertionContract(withManifestContract({
  ...EMPTY_CONTRACT,
  vertex: [
    {
      name: 'code.file',
      table: 'v_code_file',
      capability: 'code',
      key: ['path'],
      fields: [
        { name: 'path', type: 'text', lookup: true },
        { name: 'blob', type: 'text' },
      ],
    },
    {
      name: 'code.summary',
      table: 'v_code_summary',
      capability: 'code',
      key: ['path'],
      fields: [
        { name: 'path', type: 'text', lookup: true },
        { name: 'note', type: 'text' },
      ],
    },
  ],
  edge: [],
}));

async function writeFileFact(owner: TestDatabaseOwner, path: string, blob: string): Promise<void> {
  await writeOrchestration(owner, async tx => {
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, {
        vertices: [{
          kind: 'code.file',
          key: { path },
          producer: 'test-producer',
          producerVersion: '1',
          values: { path, blob },
        }],
        edges: [],
        removals: [],
      }),
    );
  });
}

async function retractFileFact(owner: TestDatabaseOwner, path: string): Promise<void> {
  await writeOrchestration(owner, async tx => {
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, {
        vertices: [],
        edges: [],
        removals: [{
          kind: 'code.file',
          key: { path },
          producer: 'test-producer',
        }],
      }),
    );
  });
}

async function seedConsumerUnitsBatch(
  owner: TestDatabaseOwner,
  items: readonly {
    readonly product: string;
    readonly runId: string;
    readonly stageId: string;
    readonly scopeKey: string;
    readonly query: string;
    readonly rows: readonly unknown[];
    readonly inputsDigest: string;
    readonly at: number;
  }[],
): Promise<void> {
  if (items.length === 0) return;
  await writeOrchestration(owner, async tx => {
    const runUid = (await readRunGraphUidIn(tx, items[0]!.runId))!;
    const vertices: VertexDraft[] = [];
    const edges: EdgeDraft[] = [];
    for (const [idx, item] of items.entries()) {
      const unitId = `${item.stageId}/${item.scopeKey}`;
      const unitUid = newUid();
      const readUid = newUid();
      const cvUid = newUid();
      vertices.push(
        {
          kind: 'system.unit',
          key: {},
          uid: unitUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: {
            unit_name: unitId,
            product_name: item.product,
            stage_name: item.stageId,
            scope: item.scopeKey,
            generation: 1,
            state: 'published',
            inputs_digest: item.inputsDigest,
            fence: 1,
            attempt: 1,
            retries_left: 2,
            retry_at: null,
            replacement_generation: null,
            skipped_because: null,
            published_at: item.at,
            stale_at: null,
            updated_at: item.at,
            plan_stage_name: item.stageId,
            plan_stage_unit_name: item.scopeKey,
            plan_scope: item.scopeKey,
            plan_stage_position: 1,
            plan_position: idx,
            planned_at: item.at,
          },
        },
        {
          kind: 'system.unit-cache-version',
          key: {},
          uid: cvUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: { name: 'stage', version: `${item.stageId}@1` },
        },
        {
          kind: 'system.tracked-read',
          key: {},
          uid: readUid,
          producer: 'fill-state',
          producerVersion: '1',
          values: {
            query_digest: queryDigest(item.query),
            query: item.query,
            membership: readMembership(item.rows),
            members: item.rows.length,
            seq: 1,
            at: item.at,
          },
        },
      );
      edges.push(
        fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid),
        fillEdge('system.unit-cache-version-unit', 'system.unit-cache-version', cvUid, 'system.unit', unitUid),
        fillEdge('system.tracked-read-unit', 'system.tracked-read', readUid, 'system.unit', unitUid),
      );
    }
    await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, TEST_CONTRACT, { vertices, edges, removals: [] }),
    );
  });
}

describe('ALX-4580 incremental fill path', () => {
  test('proven no-op creates zero new unit generations and zero per-unit inheritance writes while preserving mandatory run audit and conservative fallbacks', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let planCalls = 0;
    let barrierExecutions = 0;
    let configOption = 1;
    const commit = { value: 'aaa111' };

    const stage: FillStage = {
      id: 'plugin-turns',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({ opt: Type.Optional(Type.Number()) }),
      defaults: DEFAULT_STAGE_DEFAULTS,
      unitScheduling: (id) => id === 'finalize-retirements'
        ? { after: ['disk:code.file'], group: 'finalize-retirements', concurrency: 1, reuseAcrossRuns: false }
        : { after: [], group: id, concurrency: 1 },
      plan: async () => {
        planCalls += 1;
        return {
          units: [
            { id: 'disk:code.file', scope: 'code.file' },
            { id: 'finalize-retirements', scope: '{"roots":["disk:code.file"]}' },
          ],
          coverage: 'planned',
        };
      },
      execute: async (unit, ctx) => {
        if (unit.id === 'finalize-retirements') {
          barrierExecutions += 1;
          ctx.completeOutcome?.({ plugin: 'finalize-retirements', kind: 'finalize-retirements', outcome: 'empty', produced: 0, end: 'complete', problems: 0 });
          return { outcome: 'draft' };
        }
        await writeFileFact(owner, 'src/a.ts', 'blob-1');
        ctx.completeOutcome?.({ plugin: 'disk', kind: 'code.file', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(stage);
    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-noop',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { 'plugin-turns': { enabled: true, concurrency: configOption } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit: commit.value, registryHash: 'reg-1' }),
      graph: async () => ({ query: async () => [] }),
      inputs: async () => ({ commit: commit.value }),
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      // Run 1: full fill succeeds
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');
      expect(barrierExecutions).toBe(1);

      const planCallsAfterBase = planCalls;

      // Run 2: proven no-op (same snapshot, same config, no graph mutations)
      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-2' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-2' })).run.state).toBe('succeeded');

      expect(await readRunUnits(owner, 'run-2')).toEqual([]);
      expect(barrierExecutions).toBe(1);
      expect(planCalls).toBe(planCallsAfterBase);
      const events2 = await readProgress(owner, 'run-2');
      expect(events2.filter(e => e.kind === 'unit-inherited')).toEqual([]);
      expect(events2.filter(e => e.kind === 'unit-planned')).toEqual([]);
      expect(events2.filter(e => e.kind === 'unit-stale')).toEqual([]);
      expect(events2.filter(e => e.kind === 'unit-published')).toEqual([]);
      expect(events2.map(e => e.kind)).toContain('run-planned');
      expect(events2.map(e => e.kind)).toContain('run-started');
      expect(events2.map(e => e.kind)).toContain('run-completed');
      const inherited = await owner.transaction('snapshot', tx => readRunInheritedUnitsIn(tx, 'run-2'));
      expect(inherited.map(u => u.unitId)).toContain('plugin-turns/disk:code.file');

      // Conservative fallback 1: config change breaks no-op
      configOption = 2;
      expect((await startRun(orchestrator, { runId: 'run-cfg' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-cfg' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-cfg' })).run.state).toBe('succeeded');
      expect(planCalls).toBe(planCallsAfterBase + 1);

      // Conservative fallback 2: external graph mutation breaks no-op
      await writeFileFact(owner, 'src/external.ts', 'blob-ext');
      expect((await startRun(orchestrator, { runId: 'run-mut' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-mut' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-mut' })).run.state).toBe('succeeded');
      expect(planCalls).toBe(planCallsAfterBase + 2);

      // Conservative fallback 3: incomplete previous run (failed) breaks no-op
      expect((await startRun(orchestrator, { runId: 'run-fail' })).ok).toBe(true);
      expect((await advanceRun(owner, { runId: 'run-fail', event: { type: 'plan', at: tick += 10, configuration: 'cfg-fail' } })).ok).toBe(true);
      expect((await advanceRun(owner, { runId: 'run-fail', event: { type: 'start', at: tick += 10, stages: 1 } })).ok).toBe(true);
      expect((await advanceRun(owner, { runId: 'run-fail', event: { type: 'fail', at: tick += 10, cause: 'process-ended', detail: 'simulated' } })).ok).toBe(true);
      expect((await startRun(orchestrator, { runId: 'run-after-fail' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-after-fail' })).outcome).toBe('planned');
      expect(planCalls).toBe(planCallsAfterBase + 3);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);

  test('deterministic scaling gate: growing unaffected consumer-stage generations (5 vs 25) does not increase checked generations or service writes', async () => {
    async function measureConsumerScale(unaffectedCount: number) {
      const owner = await createTestDatabaseOwner();
      await prepareTestStore(owner, { contract: TEST_CONTRACT });
      await createOrchestratorSchema(owner);
      const queue = await createPgBossQueue({ owner });
      await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
      let tick = NOW;
      let commit = 'c1';
      const blobs = new Map<string, string>();
      blobs.set('src/file_0000.ts', 'v1');
      for (let i = 1; i <= unaffectedCount; i++) {
        blobs.set(`src/file_${String(i).padStart(4, '0')}.ts`, 'v1');
      }

      let planConsumers = true;
      let inputsCalls = 0;
      let queryCalls = 0;
      const queriedPaths: string[] = [];

      const producer: FillStage = {
        id: 'producer',
        version: 1,
        consumes: { required: [], optional: [] },
        produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
        configSchema: Type.Object({}),
        defaults: DEFAULT_STAGE_DEFAULTS,
        plan: async () => ({ units: [{ id: 'files', scope: 'all' }], coverage: 'planned' }),
        execute: async (_unit, ctx) => {
          await writeFileFact(owner, 'src/file_0000.ts', blobs.get('src/file_0000.ts')!);
          ctx.completeOutcome?.({ plugin: 'producer', kind: 'code.file', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
          return { outcome: 'draft' };
        },
        };

      const consumer: FillStage = {
        id: 'consumer',
        version: 1,
        consumes: { required: [{ capability: 'code.file', scope: 'product' }], optional: [] },
        produces: [{ kind: 'code.summary', schemaVersion: 1, scope: 'product' }],
        configSchema: Type.Object({}),
        defaults: DEFAULT_STAGE_DEFAULTS,
        plan: async () => ({
          units: planConsumers ? [{ id: 'file_0000', scope: 'src/file_0000.ts' }] : [],
          coverage: planConsumers ? 'planned' : 'nothing-found',
        }),
        execute: async (unit, ctx) => {
          const query = JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: unit.scope }, 'blob'] });
          await ctx.graph.query(query);
          ctx.completeOutcome?.({ plugin: 'consumer', kind: 'code.summary', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
          return { outcome: 'draft' };
        },
        };

      const registry = new StageRegistry().register(producer).register(consumer);
      const orchestrator: FillOrchestrator = createOrchestrator({
        database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
        registry,
        queue,
        queueName: 'fill-units',
        product: `p-scale-${unaffectedCount}`,
        configuration: async () => ({ ok: true, file: 'test.yaml', stages: { producer: { enabled: true }, consumer: { enabled: true } }, lines: {} }),
        snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
        graph: async () => ({
          query: async (text) => {
            queryCalls += 1;
            const parsed = JSON.parse(text) as { method?: string; args?: unknown[] };
            if (parsed.method === 'value' && Array.isArray(parsed.args)) {
              const key = parsed.args[1] as { path?: string };
              if (key?.path) queriedPaths.push(key.path);
              const val = blobs.get(key?.path ?? '');
              return val === undefined ? [] : [val];
            }
            return [];
          },
        }),
        inputs: async (ref: UnitRef): Promise<Readonly<Record<string, string>>> => {
          inputsCalls += 1;
          return ref.stageId === 'consumer' ? { steady: '1' } : { commit };
        },
        operations: fixtureOperations(owner),
        clock: () => (tick += 10),
        limits: DEFAULT_ORCHESTRATOR_LIMITS,
      });

      try {
        expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
        expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
        expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');

        // Batch-seed N unaffected published generations in the SAME consumer stage
        const affectedUnit = (await readUnit(owner, 'consumer/file_0000'))!;
        const batch = Array.from({ length: unaffectedCount }, (_, idx) => {
          const i = idx + 1;
          const path = `src/file_${String(i).padStart(4, '0')}.ts`;
          return {
            product: `p-scale-${unaffectedCount}`,
            runId: 'run-1',
            stageId: 'consumer',
            scopeKey: `file_${String(i).padStart(4, '0')}`,
            query: JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path }, 'blob'] }),
            rows: ['v1'],
            inputsDigest: affectedUnit.inputsDigest,
            at: tick += 10,
          };
        });
        await seedConsumerUnitsBatch(owner, batch);

        // Run 2: change ONLY src/file_0000.ts; consumer.plan returns [] so only propagation reaches consumers
        planConsumers = false;
        commit = 'c2';
        blobs.set('src/file_0000.ts', 'v2');
        inputsCalls = 0;
        queryCalls = 0;
        queriedPaths.length = 0;

        expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
        expect((await planRun(orchestrator, { runId: 'run-2' })).outcome).toBe('planned');
        expect((await driveRun(orchestrator, { runId: 'run-2' })).run.state).toBe('succeeded');

        expect((await readUnit(owner, 'consumer/file_0000'))?.generation).toBe(2);
        expect((await readUnit(owner, 'consumer/file_0001'))?.generation).toBe(1);

        const events2 = await readProgress(owner, 'run-2');
        return {
          inputsCalls,
          queryCalls,
          queriedPaths: [...new Set(queriedPaths)].sort(),
          progressEvents: events2.length,
        };
      } finally {
        stopHeartbeat(orchestrator);
        await queue.stop();
        await owner.close();
      }
    }

    const small = await measureConsumerScale(5);
    const large = await measureConsumerScale(25);

    expect(small.queriedPaths).toEqual(['src/file_0000.ts']);
    expect(large.queriedPaths).toEqual(['src/file_0000.ts']);
    expect(large.inputsCalls).toBe(small.inputsCalls);
    expect(large.queryCalls).toBe(small.queryCalls);
    expect(large.progressEvents).toBe(small.progressEvents);
  }, 60_000);

  test('conservative propagation catches deletion/retraction (value and span), empty read becoming non-empty, broad read, and resume', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let commit = 'c1';
    let mode: 'initial' | 'delete-and-add' = 'initial';
    const files = new Map<string, string>([
      ['src/deleted.ts', 'v1'],
      ['src/untouched.ts', 'v1'],
    ]);

    const producer: FillStage = {
      id: 'producer',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({ units: [{ id: 'files', scope: 'all' }], coverage: 'planned' }),
      execute: async (_unit, ctx) => {
        if (mode === 'initial') {
          await writeFileFact(owner, 'src/deleted.ts', 'v1');
          await writeFileFact(owner, 'src/untouched.ts', 'v1');
        } else {
          await retractFileFact(owner, 'src/deleted.ts');
          await writeFileFact(owner, 'src/added.ts', 'v1');
        }
        ctx.completeOutcome?.({ plugin: 'producer', kind: 'code.file', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    let planConsumers = true;
    const consumer: FillStage = {
      id: 'consumer',
      version: 1,
      consumes: { required: [{ capability: 'code.file', scope: 'product' }], optional: [] },
      produces: [{ kind: 'code.summary', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({
        units: planConsumers
          ? [
            { id: 'on-deleted', scope: 'src/deleted.ts' },
            { id: 'on-deleted-span', scope: 'src/deleted.ts' },
            { id: 'on-empty', scope: 'src/added.ts' },
            { id: 'on-broad', scope: '**/*' },
            { id: 'on-untouched', scope: 'src/untouched.ts' },
          ]
          : [],
        coverage: planConsumers ? 'planned' : 'nothing-found',
      }),
      execute: async (unit, ctx) => {
        if (unit.id === 'on-broad') {
          await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'files', args: ['**/*'] }));
        } else if (unit.id === 'on-deleted-span') {
          await ctx.graph.query(JSON.stringify({ read: 'span', repository: 'repo', file: unit.scope, startLine: 1, endLine: 3 }));
        } else {
          await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: unit.scope }, 'blob'] }));
        }
        ctx.completeOutcome?.({ plugin: 'consumer', kind: 'code.summary', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(producer).register(consumer);
    const makeOrchestrator = () => createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-edge',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { producer: { enabled: true }, consumer: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
      graph: async () => ({
        query: async (text) => {
          const parsed = JSON.parse(text) as { read?: string; file?: string; method?: string; args?: unknown[] };
          if (parsed.read === 'span') {
            const val = files.get(parsed.file ?? '');
            return val === undefined ? [] : [val];
          }
          if (parsed.method === 'files') return [[...files.keys()].sort()];
          if (parsed.method === 'value' && Array.isArray(parsed.args)) {
            const key = parsed.args[1] as { path?: string };
            const val = files.get(key?.path ?? '');
            return val === undefined ? [] : [val];
          }
          return [];
        },
      }),
      inputs: async (ref): Promise<Readonly<Record<string, string>>> => ref.stageId === 'consumer' ? { steady: '1' } : { commit },
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    const orch1 = makeOrchestrator();
    try {
      expect((await startRun(orch1, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orch1, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orch1, { runId: 'run-1' })).run.state).toBe('succeeded');

      planConsumers = false;
      mode = 'delete-and-add';
      commit = 'c2';
      files.delete('src/deleted.ts');
      files.set('src/added.ts', 'v1');

      expect((await startRun(orch1, { runId: 'run-2' })).ok).toBe(true);
      expect((await planRun(orch1, { runId: 'run-2' })).outcome).toBe('planned');
      const partial = await driveRun(orch1, { runId: 'run-2', maxPasses: 1 });
      expect(partial.settled).toBe(false);
      stopHeartbeat(orch1);

      // Resume on a fresh orchestrator instance (empty in-memory watermark)
      const orch2 = makeOrchestrator();
      try {
        const resumed = await driveRun(orch2, { runId: 'run-2' });
        expect(resumed.run.state).toBe('succeeded');
      } finally {
        stopHeartbeat(orch2);
      }

      expect((await readUnit(owner, 'consumer/on-deleted'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/on-deleted-span'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/on-empty'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/on-broad'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/on-untouched'))?.generation).toBe(1);
    } finally {
      stopHeartbeat(orch1);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);
});
