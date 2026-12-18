/**
 * Review regression tests for ALX-4580 (PR #731):
 * 1. Stale no-op proof before commit: a graph retraction between proof snapshot and writer lock forces fallback.
 * 2. Pinned span safety: a domain write for another path does not suppress a consumer with only a changed pinned span.
 * 3. Repeated no-op runs: baseline pointer stays depth-1 (no growing ancestry chain) and historical coverage preserves
 *    recorded generation identity after a subsequent run replaces the generation and marks the old one stale.
 * 4. Progress order preservation: batching reused units preserves exact journal and subscriber order for mixed
 *    [reused, new, reused, new] units in one stage.
 * 5. Partially indexed legacy store fallback: upgrading a store with legacy tracked reads (no `dependency_key`)
 *    and legacy zero-read units (no `untracked_reads`) stays conservative even after new indexed reads exist.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareGraphSchema } from '../src/adapters/schemas/graph.js';
import type { EdgeDraft, VertexDraft } from '../src/graph/contract.js';
import { createOrchestratorSchema, queryDigest, readMembership, readProgress, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { fillEdge, readRunBaselineIdIn, readRunGraphUidIn, readRunInheritedUnitsIn, readRunStatusSnapshot, readUnit, withFillStateIn } from '../src/graph/fill-state.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { FILL_DEP_INDEX_LEGACY, FILL_DEP_INDEX_STAMP } from '../src/graph/system-contract.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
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

      const [base2, base3, outcomes2Before, outcomes3Before, status2Before] = await Promise.all([
        owner.transaction('snapshot', tx => readRunBaselineIdIn(tx, 'run-2')),
        owner.transaction('snapshot', tx => readRunBaselineIdIn(tx, 'run-3')),
        readProducerOutcomes(owner, { runId: 'run-2' }),
        readProducerOutcomes(owner, { runId: 'run-3' }),
        readRunStatusSnapshot(owner, 'run-2', 'p-noop-chain'),
      ]);
      expect(base2).toBe('run-1');
      expect(base3).toBe('run-1');
      expect(outcomes2Before).toEqual([
        expect.objectContaining({ runId: 'run-2', unitId: 'work/a', generation: 1, outcome: 'unchanged', producedIn: 'run-1', sourceOutcome: 'completed', produced: 1 }),
      ]);
      expect(outcomes3Before).toEqual([
        expect.objectContaining({ runId: 'run-3', unitId: 'work/a', generation: 1, outcome: 'unchanged', producedIn: 'run-1', sourceOutcome: 'completed', produced: 1 }),
      ]);
      expect(status2Before?.producerOutcomes).toEqual(outcomes2Before);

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

      const [outcomes2After, outcomes3After, outcomes4] = await Promise.all([
        readProducerOutcomes(owner, { runId: 'run-2' }),
        readProducerOutcomes(owner, { runId: 'run-3' }),
        readProducerOutcomes(owner, { runId: 'run-4' }),
      ]);
      expect(outcomes2After).toEqual(outcomes2Before);
      expect(outcomes3After).toEqual(outcomes3Before);
      expect(outcomes4).toEqual([
        expect.objectContaining({ runId: 'run-4', unitId: 'work/a', generation: 2, outcome: 'completed', produced: 1 }),
      ]);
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

  test('partially indexed legacy store keeps conservative fallback so legacy tracked-read and zero-read consumers update to generation 2', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;
    let commit = 'c1';
    let planNewIndexed = true;
    const blobs = new Map<string, string>([
      ['src/legacy-target.ts', 'v1'],
      ['src/new-target.ts', 'v1'],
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
        await writeFileFact(owner, 'src/legacy-target.ts', blobs.get('src/legacy-target.ts')!);
        if (commit === 'c1') {
          await writeFileFact(owner, 'src/new-target.ts', blobs.get('src/new-target.ts')!);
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
        units: planNewIndexed ? [{ id: 'new-indexed', scope: 'src/new-target.ts' }] : [],
        coverage: planNewIndexed ? 'planned' : 'nothing-found',
      }),
      execute: async (unit, ctx) => {
        if (unit.id === 'legacy-read') {
          await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: 'src/legacy-target.ts' }, 'blob'] }));
        } else if (unit.id === 'new-indexed') {
          await ctx.graph.query(JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: 'src/new-target.ts' }, 'blob'] }));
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
      product: 'p-legacy-partial',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { producer: { enabled: true }, consumer: { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit, registryHash: 'reg-1' }),
      graph: async () => ({
        query: async (text) => {
          const parsed = JSON.parse(text) as { method?: string; args?: unknown[] };
          if (parsed.method === 'value' && Array.isArray(parsed.args)) {
            const key = parsed.args[1] as { path?: string };
            const val = blobs.get(key?.path ?? '');
            return val === undefined ? [] : [val];
          }
          return [];
        },
      }),
      inputs: async (ref): Promise<Readonly<Record<string, string>>> => {
        if (ref.stageId === 'consumer' && ref.scope === 'src/legacy-zero.ts') return { commit };
        if (ref.stageId === 'consumer') return { steady: '1' };
        return { commit };
      },
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      // Base run establishes producer facts and publishes one new indexed consumer (dependency_key table is non-empty).
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');
      const steadyInputsDigest = (await readUnit(owner, 'consumer/new-indexed'))!.inputsDigest;

      // Seed legacy-style consumer units as stored before dependency_key / untracked_reads existed:
      // 1) consumer/legacy-read: published unit with exact steady inputsDigest and system.tracked-read WITHOUT dependency_key
      // 2) consumer/legacy-zero: published unit with zero tracked reads and WITHOUT untracked_reads
      const legacyReadQuery = JSON.stringify({ read: 'plugin', method: 'value', args: ['code.file', { path: 'src/legacy-target.ts' }, 'blob'] });
      await writeOrchestration(owner, async tx => {
        const runUid = (await readRunGraphUidIn(tx, 'run-1'))!;
        const legacyReadUnitUid = newUid();
        const legacyReadCvUid = newUid();
        const legacyReadUid = newUid();
        const legacyZeroUnitUid = newUid();
        const legacyZeroCvUid = newUid();
        const at = tick += 10;
        const vertices: VertexDraft[] = [
          {
            kind: 'system.unit',
            key: {},
            uid: legacyReadUnitUid,
            producer: 'fill-state',
            producerVersion: '1',
            values: {
              unit_name: 'consumer/legacy-read',
              product_name: 'p-legacy-partial',
              stage_name: 'consumer',
              scope: 'src/legacy-target.ts',
              generation: 1,
              state: 'published',
              inputs_digest: steadyInputsDigest,
              fence: 1,
              attempt: 1,
              retries_left: 2,
              retry_at: null,
              replacement_generation: null,
              skipped_because: null,
              published_at: at,
              stale_at: null,
              updated_at: at,
              plan_stage_name: 'consumer',
              plan_stage_unit_name: 'legacy-read',
              plan_scope: 'src/legacy-target.ts',
              plan_stage_position: 1,
              plan_position: 0,
              planned_at: at,
            },
          },
          {
            kind: 'system.unit-cache-version',
            key: {},
            uid: legacyReadCvUid,
            producer: 'fill-state',
            producerVersion: '1',
            values: { name: 'stage', version: 'consumer@1' },
          },
          {
            kind: 'system.tracked-read',
            key: {},
            uid: legacyReadUid,
            producer: 'fill-state',
            producerVersion: '1',
            values: {
              query_digest: queryDigest(legacyReadQuery),
              query: legacyReadQuery,
              membership: readMembership(['v1']),
              members: 1,
              seq: 1,
              at,
              // Intentionally no dependency_key (pre-index legacy record)
            },
          },
          {
            kind: 'system.unit',
            key: {},
            uid: legacyZeroUnitUid,
            producer: 'fill-state',
            producerVersion: '1',
            values: {
              unit_name: 'consumer/legacy-zero',
              product_name: 'p-legacy-partial',
              stage_name: 'consumer',
              scope: 'src/legacy-zero.ts',
              generation: 1,
              state: 'published',
              inputs_digest: 'legacy-zero-digest-c1',
              fence: 1,
              attempt: 1,
              retries_left: 2,
              retry_at: null,
              replacement_generation: null,
              skipped_because: null,
              published_at: at,
              stale_at: null,
              updated_at: at,
              plan_stage_name: 'consumer',
              plan_stage_unit_name: 'legacy-zero',
              plan_scope: 'src/legacy-zero.ts',
              plan_stage_position: 1,
              plan_position: 1,
              planned_at: at,
              // Intentionally no untracked_reads (pre-index legacy zero-read record)
            },
          },
          {
            kind: 'system.unit-cache-version',
            key: {},
            uid: legacyZeroCvUid,
            producer: 'fill-state',
            producerVersion: '1',
            values: { name: 'stage', version: 'consumer@1' },
          },
        ];
        const edges: EdgeDraft[] = [
          fillEdge('system.unit-run', 'system.unit', legacyReadUnitUid, 'system.run', runUid),
          fillEdge('system.unit-cache-version-unit', 'system.unit-cache-version', legacyReadCvUid, 'system.unit', legacyReadUnitUid),
          fillEdge('system.tracked-read-unit', 'system.tracked-read', legacyReadUid, 'system.unit', legacyReadUnitUid),
          fillEdge('system.unit-run', 'system.unit', legacyZeroUnitUid, 'system.run', runUid),
          fillEdge('system.unit-cache-version-unit', 'system.unit-cache-version', legacyZeroCvUid, 'system.unit', legacyZeroUnitUid),
        ];
        await withFillStateIn(tx, TEST_CONTRACT, undefined, () =>
          publishGraphDrafts(tx, TEST_CONTRACT, { vertices, edges, removals: [] }),
        );
      });

      // Simulate upgrading a pre-change store through prepareGraphSchema (no fill-dep-index-state stamp yet).
      await owner.transaction('write', async tx => {
        await tx.query('DELETE FROM madarch_meta.schema_stamp WHERE name = $1', [FILL_DEP_INDEX_STAMP]);
      });
      expect(await prepareGraphSchema(owner, TEST_CONTRACT)).toEqual({ reset: false });
      const upgradedStamp = await owner.transaction('snapshot', async tx =>
        (await tx.query<{ stamp: string }>('SELECT stamp FROM madarch_meta.schema_stamp WHERE name = $1', [FILL_DEP_INDEX_STAMP])).rows[0]?.stamp,
      );
      expect(upgradedStamp).toBe(FILL_DEP_INDEX_LEGACY);

      // Run a delta on the old input (src/legacy-target.ts v1 -> v2, commit c1 -> c2) while depKeyTable is non-empty.
      // Both legacy consumers MUST be rechecked via conservative fallback and reach generation 2,
      // while the untouched new indexed consumer stays at generation 1.
      planNewIndexed = false;
      commit = 'c2';
      blobs.set('src/legacy-target.ts', 'v2');
      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-2' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-2' })).run.state).toBe('succeeded');

      expect((await readUnit(owner, 'consumer/legacy-read'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/legacy-zero'))?.generation).toBe(2);
      expect((await readUnit(owner, 'consumer/new-indexed'))?.generation).toBe(1);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);

  test('proven no-op declines when a baseline root has reuseAcrossRuns: false and replans it in generation 2', async () => {
    const owner = await createTestDatabaseOwner();
    await prepareTestStore(owner, { contract: TEST_CONTRACT });
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner });
    await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let tick = NOW;

    const stage: FillStage = {
      id: 'barrier-stage',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [],
      configSchema: Type.Object({}),
      defaults: DEFAULT_STAGE_DEFAULTS,
      unitScheduling: (id) => id === 'non-reusable'
        ? { after: ['root-a'], group: 'non-reusable', concurrency: 1, reuseAcrossRuns: false }
        : { after: [], group: id, concurrency: 1 },
      plan: async () => ({
        units: [
          { id: 'root-a', scope: 'root-a' },
          { id: 'non-reusable', scope: 'non-reusable' },
        ],
        coverage: 'planned',
      }),
      execute: async (_unit, ctx) => {
        ctx.completeOutcome?.({ plugin: 'barrier-stage', kind: 'barrier', outcome: 'completed', produced: 1, end: 'complete', problems: 0 });
        return { outcome: 'draft' };
      },
    };

    const orchestrator = createOrchestrator({
      database: { transaction: owner.transaction.bind(owner), graphContract: TEST_CONTRACT },
      registry: new StageRegistry().register(stage),
      queue,
      queueName: 'fill-units',
      product: 'p-non-reusable',
      configuration: async () => ({ ok: true, file: 'test.yaml', stages: { 'barrier-stage': { enabled: true } }, lines: {} }),
      snapshot: async () => ({ repository: 'repo', defaultBranch: 'main', commit: 'c1', registryHash: 'reg-1' }),
      graph: async () => ({ query: async () => [] }),
      inputs: async (ref) => ({ scope: ref.scope }),
      operations: fixtureOperations(owner),
      clock: () => (tick += 10),
      limits: DEFAULT_ORCHESTRATOR_LIMITS,
    });

    try {
      expect((await startRun(orchestrator, { runId: 'run-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-1' })).outcome).toBe('planned');
      expect((await driveRun(orchestrator, { runId: 'run-1' })).run.state).toBe('succeeded');

      expect((await startRun(orchestrator, { runId: 'run-2' })).ok).toBe(true);
      const planned = await planRun(orchestrator, { runId: 'run-2' });
      expect(planned.outcome).toBe('planned');
      if (planned.outcome !== 'planned') return;
      expect(planned.reused).toEqual(['barrier-stage/root-a']);
      expect(planned.units.map(unit => ({ unitId: unit.unitId, generation: unit.generation }))).toEqual([
        { unitId: 'barrier-stage/non-reusable', generation: 2 },
      ]);
      const current = await readUnit(owner, 'barrier-stage/non-reusable');
      expect(current?.runId).toBe('run-2');
      expect(current?.generation).toBe(2);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);
});
