/**
 * Conservative propagation edge-case tests for ALX-4580 (ALX-4527 incremental fill path):
 * deletion/retraction (both plugin value and span), empty read becoming non-empty,
 * broad/unrestrictable read, and resume on a fresh orchestrator.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema } from '../src/graph/fill-orchestration.js';
import { readUnit } from '../src/graph/fill-state.js';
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

describe('ALX-4580 conservative propagation', () => {
  test('catches deletion/retraction (value and span), empty read becoming non-empty, broad read, and resume', async () => {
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
