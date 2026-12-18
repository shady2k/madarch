/**
 * Targeted regression test for ALX-4527 / ALX-4555:
 * - `readProductUnits` resolves units by their stored `product_name` value table and batched
 *   `system.unit` / `system.run` reads (constant SQL statements, no full `system.unit` kind scan,
 *   no per-unit `system.run` N+1, and independent of which product owns the attached run).
 * - `system.unit-replacement` excludes replaced generations even when queried in `stale` state.
 * - `propagatedUnits` (via `invalidateStaleUnits`) still verifies the recorded run configuration
 *   digest when `movedKinds` is empty (a run with no published units).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  advanceUnitIn,
  createRun,
  createUnitIn,
  fillEdge,
  putFillVertexIn,
  readProductUnits,
  readRunGraphUidIn,
  replaceStaleGenerationIn,
  type FillStateSnapshotDatabase,
} from '../src/graph/fill-state.js';
import { createOrchestratorSchema, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, createOrchestrator, invalidateStaleUnits, planRun, startRun, stopHeartbeat } from '../src/fill/orchestrator.js';
import { newUid } from '../src/graph/uid.js';
import type { OuterTransaction } from '../src/history-types.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { seamsStage } from './fill-barrier-fixture.js';

const NOW = 1_760_000_000_000;

let smallDb: TestDatabaseOwner;
let largeDb: TestDatabaseOwner;

async function seedUnits(
  owner: TestDatabaseOwner,
  product: string,
  runId: string,
  count: number,
  offset: number,
  state: 'published' | 'failed' | 'stale' = 'published',
): Promise<void> {
  await createRun(owner, { runId, product, at: NOW + offset });
  await writeOrchestration(owner, async tx => {
    const runUid = (await readRunGraphUidIn(tx, runId))!;
    for (let i = 0; i < count; i++) {
      const uid = newUid();
      const idx = offset + i;
      await putFillVertexIn(tx, 'system.unit', uid, {
        unit_name: `stage-hist/scope-${String(idx).padStart(4, '0')}`,
        product_name: product,
        stage_name: 'stage-hist',
        scope: `scope-${String(idx).padStart(4, '0')}`,
        generation: 1,
        state,
        inputs_digest: `digest-${String(idx)}`,
        fence: 1,
        attempt: 1,
        retries_left: 2,
        retry_at: null,
        replacement_generation: null,
        skipped_because: null,
        published_at: state === 'published' ? NOW + idx : null,
        stale_at: state === 'stale' ? NOW + idx : null,
        updated_at: NOW + idx,
      }, [fillEdge('system.unit-run', 'system.unit', uid, 'system.run', runUid)]);
    }
  });
}

interface SnapshotMeasure<T> {
  readonly value: T;
  readonly sqlStatements: number;
  readonly sqlRowsReturned: number;
}

async function measureSnapshot<T>(
  owner: TestDatabaseOwner,
  work: (db: FillStateSnapshotDatabase) => Promise<T>,
): Promise<SnapshotMeasure<T>> {
  let sqlStatements = 0;
  let sqlRowsReturned = 0;
  const wrapped: FillStateSnapshotDatabase = {
    transaction: (mode, fn) => owner.transaction(mode, async tx => {
      const counted: OuterTransaction = {
        ...(tx.afterCommit === undefined ? {} : { afterCommit: tx.afterCommit.bind(tx) }),
        query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
          sqlStatements += 1;
          const answer = await tx.query<Row>(sql, values);
          sqlRowsReturned += answer.rows.length;
          return answer;
        },
      };
      return await fn(counted);
    }),
  };
  const value = await work(wrapped);
  return { value, sqlStatements, sqlRowsReturned };
}

beforeAll(async () => {
  smallDb = await createTestDatabaseOwner();
  largeDb = await createTestDatabaseOwner();

  // Small store: 2 published units for product 'p', 1 published unit for 'target'.
  await seedUnits(smallDb, 'p', 'run-small-0', 2, 0);
  await seedUnits(smallDb, 'target', 'run-target-small', 1, 500);

  // Large store: 40 published units across 2 runs for 'p', 5 failed units for 'p',
  // 1 published unit for 'target', plus a replaced stale generation and an unreplaced stale generation.
  await seedUnits(largeDb, 'p', 'run-large-0', 20, 0);
  await seedUnits(largeDb, 'p', 'run-large-1', 20, 100);
  await seedUnits(largeDb, 'p', 'run-large-failed', 5, 300, 'failed');
  await seedUnits(largeDb, 'target', 'run-target-large', 1, 500);

  // In both stores:
  // 1) A unit with gen 1 invalidated (stale) and replaced by gen 2 (published).
  // 2) A unit with gen 1 invalidated (stale) and NOT replaced.
  for (const [owner, runId] of [[smallDb, 'run-small-0'], [largeDb, 'run-large-1']] as const) {
    await writeOrchestration(owner, async tx => {
      const replacedId = 'stage-gen/scope-replaced';
      await createUnitIn(tx, {
        unitId: replacedId,
        product: 'p',
        runId,
        stageId: 'stage-gen',
        scopeKey: 'scope-replaced',
        inputsDigest: 'digest-g1',
        retries: 2,
        at: NOW + 10_000,
      });
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'admit', at: NOW + 10_001, generation: 1 } });
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'start', at: NOW + 10_002, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'complete', at: NOW + 10_003, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId: replacedId, actingRunId: runId, event: { type: 'invalidate', at: NOW + 10_004, replacement: 2, cause: 'stale' } });
      const opened = await replaceStaleGenerationIn(tx, {
        unitId: replacedId,
        runId,
        inputsDigest: 'digest-g2',
        retries: 2,
        at: NOW + 10_005,
      });
      expect(opened.ok).toBe(true);
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'admit', at: NOW + 10_006, generation: 2 } });
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'start', at: NOW + 10_007, generation: 2, fence: 2 } });
      await advanceUnitIn(tx, { unitId: replacedId, event: { type: 'complete', at: NOW + 10_008, generation: 2, fence: 2 } });

      const unreplacedId = 'stage-gen/scope-stale-unreplaced';
      await createUnitIn(tx, {
        unitId: unreplacedId,
        product: 'p',
        runId,
        stageId: 'stage-gen',
        scopeKey: 'scope-stale-unreplaced',
        inputsDigest: 'digest-stale-g1',
        retries: 2,
        at: NOW + 10_010,
      });
      await advanceUnitIn(tx, { unitId: unreplacedId, event: { type: 'admit', at: NOW + 10_011, generation: 1 } });
      await advanceUnitIn(tx, { unitId: unreplacedId, event: { type: 'start', at: NOW + 10_012, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId: unreplacedId, event: { type: 'complete', at: NOW + 10_013, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId: unreplacedId, actingRunId: runId, event: { type: 'invalidate', at: NOW + 10_014, replacement: 2, cause: 'stale' } });
    });
  }
}, 60_000);

afterAll(async () => {
  await smallDb.close();
  await largeDb.close();
});

describe('readProductUnits batched product-scoped lookup', () => {
  test('uses constant SQL statement count independent of unit and run count (no N+1 system.run)', async () => {
    const small = await measureSnapshot(smallDb, db => readProductUnits(db, { product: 'p', state: 'published' }));
    const large = await measureSnapshot(largeDb, db => readProductUnits(db, { product: 'p', state: 'published' }));

    console.log('readProductUnits product=p', {
      small: { units: small.value.length, stmts: small.sqlStatements, rows: small.sqlRowsReturned },
      large: { units: large.value.length, stmts: large.sqlStatements, rows: large.sqlRowsReturned },
    });

    // Exact semantics: 2 + gen2 = 3 in smallDb, 40 + gen2 = 41 in largeDb; stale/failed/other-product excluded.
    expect(small.value).toHaveLength(3);
    expect(large.value).toHaveLength(41);
    expect(small.value.every(u => u.product === 'p' && u.state === 'published')).toBe(true);
    expect(large.value.every(u => u.product === 'p' && u.state === 'published')).toBe(true);

    // Generation 2 is returned with its owning run.
    const genUnit = large.value.find(u => u.unitId === 'stage-gen/scope-replaced');
    expect(genUnit?.generation).toBe(2);
    expect(genUnit?.runId).toBe('run-large-1');

    // Sorted by code point then generation.
    const unitIds = large.value.map(u => u.unitId);
    const sorted = [...unitIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(unitIds).toEqual(sorted);

    // Primary invariant: SQL statement count does not scale with unit count (no N+1).
    expect(large.sqlStatements).toBe(small.sqlStatements);
  });

  test('excludes replaced stale generations while returning unreplaced stale generations', async () => {
    const stale = await readProductUnits(largeDb, { product: 'p', state: 'stale' });
    // `stage-gen/scope-replaced` gen 1 is stale with a `system.unit-replacement` edge -> excluded.
    // `stage-gen/scope-stale-unreplaced` gen 1 is stale with no replacement edge -> returned.
    expect(stale.map(u => `${u.unitId}@${u.generation}`)).toEqual(['stage-gen/scope-stale-unreplaced@1']);
    expect(stale[0]?.runId).toBe('run-large-1');
  });

  test('reading a small product does not scan units of another large product in the same store', async () => {
    const small = await measureSnapshot(smallDb, db => readProductUnits(db, { product: 'target', state: 'published' }));
    const large = await measureSnapshot(largeDb, db => readProductUnits(db, { product: 'target', state: 'published' }));

    console.log('readProductUnits product=target', {
      small: { units: small.value.length, stmts: small.sqlStatements, rows: small.sqlRowsReturned },
      large: { units: large.value.length, stmts: large.sqlStatements, rows: large.sqlRowsReturned },
    });

    expect(small.value).toHaveLength(1);
    expect(large.value).toHaveLength(1);
    expect(large.value[0]?.runId).toBe('run-target-large');

    // Reading 'target' must execute identical SQL statements and return identical rows
    // regardless of the units belonging to product 'p'.
    expect(large.sqlStatements).toBe(small.sqlStatements);
    expect(large.sqlRowsReturned).toBe(small.sqlRowsReturned);
  });

  test('preserves lookup by stored unit product even when the owning run belongs to another product chain', async () => {
    // Create a run under product 'cross-B' and attach a unit whose stored product is 'cross-A'
    // through the store writers (`createUnitIn` and `replaceStaleGenerationIn`).
    await createRun(smallDb, { runId: 'run-cross-B', product: 'cross-B', at: NOW + 20_000 });
    await writeOrchestration(smallDb, async tx => {
      await createUnitIn(tx, {
        unitId: 'stage-cross/planned-in-A',
        product: 'cross-A',
        runId: 'run-cross-B',
        stageId: 'stage-cross',
        scopeKey: 'planned-in-A',
        inputsDigest: 'digest-cross-1',
        retries: 2,
        at: NOW + 20_001,
      });
    });

    // Even before 'cross-A' has any chain of its own, its planned unit must be returned.
    const plannedWithoutChain = await readProductUnits(smallDb, { product: 'cross-A', state: 'planned' });
    expect(plannedWithoutChain.map(u => ({ unitId: u.unitId, product: u.product, runId: u.runId, generation: u.generation }))).toEqual([
      { unitId: 'stage-cross/planned-in-A', product: 'cross-A', runId: 'run-cross-B', generation: 1 },
    ]);
    expect(await readProductUnits(smallDb, { product: 'cross-B', state: 'planned' })).toEqual([]);

    // Once 'cross-A' has a chain too, the cross-owned unit and a replacement generation attached
    // to 'run-cross-B' remain visible under 'cross-A'.
    await createRun(smallDb, { runId: 'run-cross-A', product: 'cross-A', at: NOW + 20_010 });
    const plannedWithChain = await readProductUnits(smallDb, { product: 'cross-A', state: 'planned' });
    expect(plannedWithChain.map(u => u.unitId)).toEqual(['stage-cross/planned-in-A']);

    await writeOrchestration(smallDb, async tx => {
      const unitId = 'stage-cross/planned-in-A';
      await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 20_011, generation: 1 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 20_012, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 20_013, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId, actingRunId: 'run-cross-B', event: { type: 'invalidate', at: NOW + 20_014, replacement: 2, cause: 'stale' } });
      const opened = await replaceStaleGenerationIn(tx, {
        unitId,
        runId: 'run-cross-B',
        inputsDigest: 'digest-cross-2',
        retries: 2,
        at: NOW + 20_015,
      });
      expect(opened.ok).toBe(true);
      await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 20_016, generation: 2 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 20_017, generation: 2, fence: 2 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 20_018, generation: 2, fence: 2 } });
    });

    const publishedA = await readProductUnits(smallDb, { product: 'cross-A', state: 'published' });
    expect(publishedA.map(u => ({ unitId: u.unitId, product: u.product, runId: u.runId, generation: u.generation }))).toEqual([
      { unitId: 'stage-cross/planned-in-A', product: 'cross-A', runId: 'run-cross-B', generation: 2 },
    ]);
    expect(await readProductUnits(smallDb, { product: 'cross-B', state: 'published' })).toEqual([]);
  });

  test('returns empty array for unknown product or unmatched state', async () => {
    const missing = await readProductUnits(largeDb, { product: 'no-such-product', state: 'published' });
    expect(missing).toEqual([]);
    const unmatched = await readProductUnits(smallDb, { product: 'p', state: 'failed' });
    expect(unmatched).toEqual([]);
  });
});

describe('propagatedUnits configuration digest guard', () => {
  test('still refuses changed fill.stages configuration when the run has no published units', async () => {
    const owner = await createTestDatabaseOwner();
    await createOrchestratorSchema(owner);
    const queue = await createPgBossQueue({ owner, supervise: false });
    await queue.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
    let concurrency = 2;
    const orchestrator = createOrchestrator({
      database: owner,
      registry: new StageRegistry().register(seamsStage({ roots: ['a'], barrier: false })),
      queue,
      queueName: 'fill-units',
      product: 'cfg-guard-product',
      configuration: () => ({ ok: true, file: '/product/workspace.yaml', stages: { seams: { concurrency } }, lines: { seams: 4 } }),
      snapshot: () => ({ repository: 'example.invalid/product', defaultBranch: 'main', commit: 'abc', registryHash: 'registry' }),
      graph: () => ({ query: async () => [] }),
      inputs: () => ({ input: 'same' }),
      operations: fixtureOperations(owner),
      limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0 },
    });
    try {
      expect((await startRun(orchestrator, { runId: 'run-cfg-1' })).ok).toBe(true);
      expect((await planRun(orchestrator, { runId: 'run-cfg-1' })).outcome).toBe('planned');
      // No units are published (movedKinds is empty). Mutate fill.stages before the stale sweep.
      concurrency = 4;
      await expect(invalidateStaleUnits(orchestrator, { runId: 'run-cfg-1' }))
        .rejects.toThrow(/fill configuration changed during run run-cfg-1/);
    } finally {
      stopHeartbeat(orchestrator);
      await queue.stop();
      await owner.close();
    }
  }, 60_000);
});
