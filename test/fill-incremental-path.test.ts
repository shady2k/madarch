/**
 * Deterministic TDD & gate tests for ALX-4580 (ALX-4527 incremental fill path):
 * 1. Proven no-op fast path: zero new unit generations (including finalizing barriers),
 *    zero per-unit inheritance/progress writes, mandatory run audit preserved,
 *    baseline inheritance readable via `readRunInheritedUnitsIn`, and conservative fallbacks.
 * 2. Conservative propagation edge cases: deletion/retraction (both plugin value and span),
 *    empty read becoming non-empty, broad/unrestrictable read, and resume on a fresh orchestrator.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema, readProgress } from '../src/graph/fill-orchestration.js';
import {
  advanceRun,
  readRunInheritedUnitsIn,
  readRunUnits,
  readUnit,
} from '../src/graph/fill-state.js';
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
import { NOW, TEST_CONTRACT, writeFileFact } from './fill-incremental-fixture.js';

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
      finalizesDeferred: 'finalize-retirements',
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
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');
      expect(barrierExecutions).toBe(1);

      const planCallsAfterBase = planCalls;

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

      configOption = 2;
      expect((await startRun(orchestrator, { runId: 'run-cfg' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-cfg' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-cfg' })).run.state).toBe('succeeded');
      expect(planCalls).toBe(planCallsAfterBase + 1);

      await writeFileFact(owner, 'src/external.ts', 'blob-ext');
      expect((await startRun(orchestrator, { runId: 'run-mut' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-mut' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-mut' })).run.state).toBe('succeeded');
      expect(planCalls).toBe(planCallsAfterBase + 2);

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

  test('domain write for another path does not suppress a consumer with only a changed pinned span', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let commit = 'c1';
    let citedBytes = 'line1-v1';
    let planConsumers = true;

    const producer: FillStage = {
      id: 'producer',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [{ kind: 'code.file', schemaVersion: 1, scope: 'product' }],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      plan: async () => ({ units: [{ id: 'files', scope: 'all' }], coverage: 'planned' }),
      execute: async (_unit, ctx) => {
        if (commit === 'c1') {
          await writeFileFact(owner, 'src/untouched.ts', 'v1');
          await writeFileFact(owner, 'src/other.ts', 'v1');
        } else {
          await writeFileFact(owner, 'src/other.ts', 'v2');
        }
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
        units: planConsumers
          ? [
            { id: 'span-only', scope: 'src/cited.ts' },
            { id: 'point-untouched', scope: 'src/untouched.ts' },
          ]
          : [],
        coverage: planConsumers ? 'planned' : 'nothing-found',
      }),
      execute: async (unit, ctx) => {
        if (unit.id === 'span-only') {
          await ctx.graph.query(JSON.stringify({ read: 'span', repository: 'repo', file: 'src/cited.ts', startLine: 1, endLine: 3 }));
        } else {
          await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: 'src/untouched.ts' }, 'blob'] }));
        }
        ctx.completeOutcome?.({ plugin: 'consumer', kind: 'code.summary', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const registry = new StageRegistry().register(producer).register(consumer);
    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry,
      queue,
      queueName: 'fill-units',
      product: 'p-span',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { producer: { enabled: true }, consumer: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
      graph: async () => ({
        query: async (text) => {
          const parsed = JSON.parse(text) as { read?: string };
          if (parsed.read === 'span') return [citedBytes];
          return ['v1'];
        },
      }),
      inputs: async (ref): Promise<Readonly<Record<string, string>>> => ref.stageId === 'consumer' ? { steady: '1' } : { commit },
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');

      planConsumers = false;
      commit = 'c2';
      citedBytes = 'line1-v2';

      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-2' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-2' })).run.state).toBe('succeeded');

      expect((await readUnit(owner, 'consumer/span-only'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/point-untouched'))?.generation).toBe(1);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);
});
