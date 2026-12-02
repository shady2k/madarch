import { expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue, DEFAULT_QUEUE_SCHEMA } from '../src/adapters/pg-boss-queue.js';
import { driveFor } from '../src/fill/orchestrator-host.js';
import { admitUnits, createOrchestrator, planRun, startRun, stopHeartbeat } from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS } from '../src/fill/stage.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

test('the host keeps driving a ready unit whose job becomes claimable after an empty pass', async () => {
  const owner = await createTestDatabaseOwner();
  const queueName = 'fill-units';
  const run = { runId: 'ready-visibility' };
  try {
    const queue = await createPgBossQueue({ owner, supervise: false });
    await queue.declare({ name: queueName, leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    const registry = new StageRegistry().register({
      id: 'fixture', version: 1, configSchema: Type.Object({}), defaults: DEFAULT_STAGE_DEFAULTS,
      consumes: { required: [], optional: [] }, produces: [],
      plan: () => ({ units: [{ id: 'one', scope: 'one' }], coverage: 'planned' }),
      execute: () => ({ outcome: 'draft' }),
    });
    const orchestrator = createOrchestrator({
      database: owner, registry, queue, queueName, product: 'ready-product',
      configuration: () => undefined,
      snapshot: () => ({ repository: 'example.invalid/product', defaultBranch: 'main', commit: 'abc', registryHash: 'fixture' }),
      graph: () => ({ query: async () => [] }), inputs: () => ({}), operations: fixtureOperations(owner),
      clock: () => 10, limits: { retryDelayMs: 0 },
      sink: async (event) => {
        if (event.kind !== 'run-waiting') return;
        // The first claim sees a future start time. Make it due at the pass boundary.
        await owner.run(tx => tx.query(
          `UPDATE ${DEFAULT_QUEUE_SCHEMA}.job SET start_after = '-infinity' WHERE name = $1 AND singleton_key = $2`,
          [queueName, 'fixture/one'],
        ));
      },
    });
    try {
      expect((await startRun(orchestrator, run)).ok).toBe(true);
      expect((await planRun(orchestrator, run)).outcome).toBe('planned');
      const { admitted } = await admitUnits(orchestrator, run);
      expect(admitted).toHaveLength(1);
      const jobId = admitted[0]!.jobId;
      expect(jobId).toEqual(expect.any(String));
      await owner.run(tx => tx.query(`UPDATE ${DEFAULT_QUEUE_SCHEMA}.job SET start_after = 'infinity' WHERE id = $1`, [jobId]));

      const driven = await driveFor(orchestrator, run);

      expect(driven.run.state).toBe('succeeded');
      expect(driven.settled).toBe(true);
      expect(driven.work).toBe(1);
      expect((await readProgress(owner, run.runId)).filter(event => event.kind === 'run-waiting')).toHaveLength(1);
    } finally {
      stopHeartbeat(orchestrator);
    }
  } finally {
    await owner.close();
  }
});
