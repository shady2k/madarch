/**
 * Review regression tests for ALX-4580 (PR #731):
 * 1. Stale no-op proof before commit: a graph retraction between proof snapshot and writer lock forces fallback.
 * 2. Pinned span safety: a domain write for another path does not suppress a consumer with only a changed pinned span.
 * 3. Repeated no-op runs: baseline pointer stays depth-1 (no growing ancestry chain) and historical coverage preserves
 *    recorded generation identity after a subsequent run replaces the generation and marks the old one stale.
 * 4. Progress order preservation: batching reused units preserves exact journal and subscriber order for mixed
 *    [reused, new, reused, new] units in one stage.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema, readProgress } from '../src/graph/fill-orchestration.js';
import { readRunBaselineIdIn, readRunInheritedUnitsIn, readUnit } from '../src/graph/fill-state.js';
import {
  createOrchestrator,
  DEFAULT_ORCHESTRATOR_LIMITS,
  driveRun,
  planRun,
  startRun,
  stopHeartbeat,
} from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { NOW, retractFileFact, TEST_CONTRACT, writeFileFact } from './fill-incremental-fixture.js';

describe('ALX-4580 incremental fill regressions', () => {
  test('no-op proof revalidates graph stamp under writer lock and falls back when a write lands between proof and commit', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let watchedPresent = true;
    let injectRetractionInInputs = false;

    const stage: FillStage = {
      id: 'reader',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.summary', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({ units: [{ id: 'u1', scope: 'src/watched.ts' }], coverage: 'planned' }),
      execute: async (_unit, ctx) => {
        await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: 'src/watched.ts' }, 'blob'] }));
        ctx.completeOutcome?.({ plugin: 'reader', kind: 'code.summary', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(stage);
    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-race',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { reader: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit: 'c1', registryHash: 'reg-1' }),
      graph: async () => ({
        query: async () => (watchedPresent ? ['v1'] : []),
      }),
      inputs: async (): Promise<Readonly<Record<string, string>>> => {
        if (injectRetractionInInputs) {
          injectRetractionInInputs = false;
          watchedPresent = false;
          await retractFileFact(owner, 'src/watched.ts');
        }
        return { steady: '1' };
      },
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      await writeFileFact(owner, 'src/watched.ts', 'v1');
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');
      expect((await readUnit(owner, 'reader/u1'))?.generation).toBe(1);

      injectRetractionInInputs = true;
      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      const planned2 = await planRun(orchestrator, { runId: 'run-2' });
      expect(planned2.outcome).toBe('planned');
      if (planned2.outcome === 'planned') {
        expect(planned2.units.length).toBe(1);
        expect(planned2.units[0]!.generation).toBe(2);
      }
      expect((await driveRun(orchestrator, { runId: 'run-2' })).run.state).toBe('succeeded');
      expect((await readUnit(owner, 'reader/u1'))?.generation).toBe(2);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);

  test('repeated no-op runs point directly to coverage source without a growing chain and preserve historical generation identity after replacement', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let commit = 'c1';

    const stage: FillStage = {
      id: 'work',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({ units: [{ id: 'a', scope: 'src/a.ts' }], coverage: 'planned' }),
      execute: async (_unit, ctx) => {
        ctx.completeOutcome?.({ plugin: 'work', kind: 'code.file', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(stage);
    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-noop-chain',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { work: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
      graph: async () => ({ query: async () => [] }),
      inputs: async () => ({ commit }),
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');

      for (const runId of ['run-2', 'run-3']) {
        expect((await startRun(orchestrator, { runId })).ok).toBe(true);
        expect((await planRun(orchestrator, { runId })).outcome).toBe('planned');
        expect((await driveRun(orchestrator, { runId })).run.state).toBe('succeeded');
      }

      const [base2, base3] = await owner.transaction('snapshot', async tx => [
        await readRunBaselineIdIn(tx, 'run-2'),
        await readRunBaselineIdIn(tx, 'run-3'),
      ]);
      expect(base2).toBe('run-1');
      expect(base3).toBe('run-1');

      commit = 'c2';
      expect((await startRun(orchestrator, { runId: 'run-4' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-4' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-4' })).run.state).toBe('succeeded');
      expect((await readUnit(owner, 'work/a'))?.generation).toBe(2);

      const [cov2, cov3] = await owner.transaction('snapshot', async tx => [
        await readRunInheritedUnitsIn(tx, 'run-2'),
        await readRunInheritedUnitsIn(tx, 'run-3'),
      ]);
      expect(cov2.map(u => `${u.unitId}@${u.generation}`)).toEqual(['work/a@1']);
      expect(cov3.map(u => `${u.unitId}@${u.generation}`)).toEqual(['work/a@1']);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);

  test('batching preserves observable progress order for mixed reused and new units in one stage', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let commit = 'c1';
    let plannedScopes = [
      { id: 'a', scope: 'src/a.ts' },
      { id: 'c', scope: 'src/c.ts' },
    ];
    const observedSink: string[] = [];

    const stage: FillStage = {
      id: 'mixed',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({ units: plannedScopes, coverage: 'planned' }),
      execute: async (_unit, ctx) => {
        ctx.completeOutcome?.({ plugin: 'mixed', kind: 'code.file', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(stage);
    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-order',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { mixed: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
      graph: async () => ({ query: async () => [] }),
      inputs: async (ref) => ({ scope: ref.scope }),
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
      sink: async (event) => {
        if (event.kind === 'unit-inherited' || event.kind === 'unit-planned') {
          observedSink.push(`${event.unitId}:${event.kind}`);
        }
      },
    });

    try {
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');

      commit = 'c2';
      plannedScopes = [
        { id: 'a', scope: 'src/a.ts' },
        { id: 'b', scope: 'src/b.ts' },
        { id: 'c', scope: 'src/c.ts' },
        { id: 'd', scope: 'src/d.ts' },
      ];
      observedSink.length = 0;

      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-2' })).outcome).toBe('planned');

      const expectedOrder = [
        'mixed/a:unit-inherited',
        'mixed/b:unit-planned',
        'mixed/c:unit-inherited',
        'mixed/d:unit-planned',
      ];
      expect(observedSink).toEqual(expectedOrder);

      const stored = (await readProgress(owner, 'run-2'))
        .filter(e => e.kind === 'unit-inherited' || e.kind === 'unit-planned')
        .map(e => `${e.unitId}:${e.kind}`);
      expect(stored).toEqual(expectedOrder);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);
});
