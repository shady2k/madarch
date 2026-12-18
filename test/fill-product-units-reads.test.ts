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
  readProductUnits,
  readRunGraphUidIn,
  replaceStaleGenerationIn,
  withFillStateIn,
  type FillStateSnapshotDatabase,
} from '../src/graph/fill-state.js';
import { EMPTY_CONTRACT, type EdgeDraft, type VertexDraft } from '../src/graph/contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { createOrchestratorSchema, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { Type } from 'typebox';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, createOrchestrator, invalidateStaleUnits, planRun, startRun, stopHeartbeat } from '../src/fill/orchestrator.js';
import { newUid } from '../src/graph/uid.js';
import type { OuterTransaction } from '../src/history-types.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { seamsStage } from './fill-barrier-fixture.js';

const NOW = 1_760_000_000_000;
const FILL_CONTRACT = withAssertionContract(withManifestContract(EMPTY_CONTRACT));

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
    const vertices: VertexDraft[] = [];
    const edges: EdgeDraft[] = [];
    for (let i = 0; i < count; i++) {
      const uid = newUid();
      const idx = offset + i;
      vertices.push({
        kind: 'system.unit',
        key: {},
        uid,
        producer: 'fill-state',
        producerVersion: '1',
        values: {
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
        },
      });
      edges.push(fillEdge('system.unit-run', 'system.unit', uid, 'system.run', runUid));
    }
    await withFillStateIn(tx, FILL_CONTRACT, undefined, () =>
      publishGraphDrafts(tx, FILL_CONTRACT, { vertices, edges, removals: [] }),
    );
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
  [smallDb, largeDb] = await Promise.all([createTestDatabaseOwner(), createTestDatabaseOwner()]);

  await Promise.all([
    // Small store: 2 published units for product 'p', 1 published unit for 'target'.
    (async () => {
      await seedUnits(smallDb, 'p', 'run-small-0', 2, 0);
      await seedUnits(smallDb, 'target', 'run-target-small', 1, 500);
    })(),
    // Large store: 20 published units across 2 runs for 'p', 3 failed units for 'p',
    // 1 published unit for 'target', plus a replaced stale generation and an unreplaced stale generation.
    (async () => {
      await seedUnits(largeDb, 'p', 'run-large-0', 10, 0);
      await seedUnits(largeDb, 'p', 'run-large-1', 10, 100);
      await seedUnits(largeDb, 'p', 'run-large-failed', 3, 300, 'failed');
      await seedUnits(largeDb, 'target', 'run-target-large', 1, 500);
    })(),
  ]);

  // In both stores:
  // 1) A unit with gen 1 invalidated (stale) and replaced by gen 2 (published).
  // 2) A unit with gen 1 invalidated (stale) and NOT replaced.
  await Promise.all(([[smallDb, 'run-small-0'], [largeDb, 'run-large-1']] as const).map(async ([owner, runId]) => {
    await writeOrchestration(owner, async tx => {
      const runUid = (await readRunGraphUidIn(tx, runId))!;
      const gen1Uid = newUid();
      const gen2Uid = newUid();
      const unreplacedUid = newUid();
      const vertices: VertexDraft[] = [
        {
          kind: 'system.unit', key: {}, uid: gen1Uid, producer: 'fill-state', producerVersion: '1',
          values: {
            unit_name: 'stage-gen/scope-replaced', product_name: 'p', stage_name: 'stage-gen', scope: 'scope-replaced',
            generation: 1, state: 'stale', inputs_digest: 'digest-g1', fence: 1, attempt: 1, retries_left: 2,
            retry_at: null, replacement_generation: 2, skipped_because: null,
            published_at: NOW + 10_003, stale_at: NOW + 10_004, updated_at: NOW + 10_004,
          },
        },
        {
          kind: 'system.unit', key: {}, uid: gen2Uid, producer: 'fill-state', producerVersion: '1',
          values: {
            unit_name: 'stage-gen/scope-replaced', product_name: 'p', stage_name: 'stage-gen', scope: 'scope-replaced',
            generation: 2, state: 'published', inputs_digest: 'digest-g2', fence: 2, attempt: 1, retries_left: 2,
            retry_at: null, replacement_generation: null, skipped_because: null,
            published_at: NOW + 10_008, stale_at: null, updated_at: NOW + 10_008,
          },
        },
        {
          kind: 'system.unit', key: {}, uid: unreplacedUid, producer: 'fill-state', producerVersion: '1',
          values: {
            unit_name: 'stage-gen/scope-stale-unreplaced', product_name: 'p', stage_name: 'stage-gen', scope: 'scope-stale-unreplaced',
            generation: 1, state: 'stale', inputs_digest: 'digest-stale-g1', fence: 1, attempt: 1, retries_left: 2,
            retry_at: null, replacement_generation: 2, skipped_because: null,
            published_at: NOW + 10_013, stale_at: NOW + 10_014, updated_at: NOW + 10_014,
          },
        },
      ];
      const edges: EdgeDraft[] = [
        fillEdge('system.unit-run', 'system.unit', gen1Uid, 'system.run', runUid),
        fillEdge('system.unit-run', 'system.unit', gen2Uid, 'system.run', runUid),
        fillEdge('system.unit-replacement', 'system.unit', gen1Uid, 'system.unit', gen2Uid),
        fillEdge('system.unit-run', 'system.unit', unreplacedUid, 'system.run', runUid),
      ];
      await withFillStateIn(tx, FILL_CONTRACT, undefined, () =>
        publishGraphDrafts(tx, FILL_CONTRACT, { vertices, edges, removals: [] }),
      );
    });
  }));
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

    // Exact semantics: 2 + gen2 = 3 in smallDb, 20 + gen2 = 21 in largeDb; stale/failed/other-product excluded.
    expect(small.value).toHaveLength(3);
    expect(large.value).toHaveLength(21);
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
    const owner = smallDb;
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
    }
  }, 60_000);
});

describe('invalidateStaleUnits stage-scoped propagation and batched plan reads', () => {
  function simpleStage(options: {
    readonly id: string;
    readonly produces?: readonly string[];
    readonly consumes?: readonly string[];
    readonly roots?: readonly string[];
  }): FillStage {
    return {
      id: options.id,
      version: 1,
      produces: (options.produces ?? []).map((kind) => ({ kind, schemaVersion: 1, scope: 'product' })),
      consumes: {
        required: (options.consumes ?? []).map((capability) => ({ capability, scope: 'product' })),
        optional: [],
      },
      configSchema: Type.Object({}),
      defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 4 },
      plan: () => ({
        units: (options.roots ?? []).map((root) => ({ id: root, scope: root })),
        coverage: 'planned',
      }),
      execute: () => ({ outcome: 'draft' }),
    };
  }

  test('does not scale SQL/rows with unrelated published or replaced generations and batches consumer plan reads without re-reading own plans', async () => {
    await createOrchestratorSchema(largeDb);
    const [queueSmall, queueLarge] = await Promise.all([
      createPgBossQueue({ owner: smallDb, supervise: false }),
      createPgBossQueue({ owner: largeDb, supervise: false }),
    ]);
    await Promise.all([
      queueSmall.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true }),
      queueLarge.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true }),
    ]);
    async function measureScenario(options: {
      readonly owner: TestDatabaseOwner;
      readonly queue: Awaited<ReturnType<typeof createPgBossQueue>>;
      readonly product: string;
      readonly runPrev: string;
      readonly runCur: string;
      readonly otherPublished: number;
      readonly otherReplaced: number;
      readonly consumers: number;
      readonly offset: number;
    }) {
      const { owner, queue } = options;
      const prodRoot = `${options.product}-p-0`;
      const registry = new StageRegistry()
        .register(simpleStage({ id: 'stage-prod', produces: ['fact.alpha'], roots: [prodRoot] }))
        .register(simpleStage({ id: 'stage-cons', consumes: ['fact.alpha'], roots: [] }))
        .register(simpleStage({ id: 'stage-other', produces: ['fact.beta'], roots: [] }));
      let snapshotTxCount = 0;
      let planReadTxCount = 0;
      let sqlStatements = 0;
      let sqlRowsReturned = 0;
      let measuring = false;

      const countedDb: typeof owner = Object.assign(Object.create(Object.getPrototypeOf(owner)), owner, {
        transaction: <T>(mode: Parameters<typeof owner.transaction>[0], fn: (tx: OuterTransaction) => Promise<T>) =>
          owner.transaction(mode, async (tx) => {
            if (!measuring) return await fn(tx);
            if (mode === 'snapshot') snapshotTxCount += 1;
            let readPlanInTx = false;
            const wrappedTx: OuterTransaction = {
              ...(tx.afterCommit === undefined ? {} : { afterCommit: tx.afterCommit.bind(tx) }),
              query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
                sqlStatements += 1;
                if (sql.includes('plan_stage_name')) readPlanInTx = true;
                const answer = await tx.query<Row>(sql, values);
                sqlRowsReturned += answer.rows.length;
                return answer;
              },
            };
            const out = await fn(wrappedTx);
            if (mode === 'snapshot' && readPlanInTx) planReadTxCount += 1;
            return out;
          }),
      });

      const orchestrator = createOrchestrator({
        database: countedDb,
        registry,
        queue,
        queueName: 'fill-units',
        product: options.product,
        configuration: () => ({
          ok: true,
          file: '/product/workspace.yaml',
          stages: { 'stage-prod': {}, 'stage-cons': {}, 'stage-other': {} },
          lines: { 'stage-prod': 1, 'stage-cons': 2, 'stage-other': 3 },
        }),
        snapshot: () => ({ repository: 'example.invalid/product', defaultBranch: 'main', commit: 'abc', registryHash: 'registry' }),
        graph: () => ({ query: async () => [] }),
        inputs: () => ({ input: 'same' }),
        operations: fixtureOperations(owner),
        limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0 },
      });

      try {
        const base = NOW + options.offset;
        await createRun(owner, { runId: options.runPrev, product: options.product, at: base });
        await writeOrchestration(owner, async (tx) => {
          const prevRunUid = (await readRunGraphUidIn(tx, options.runPrev))!;
          const vertices: VertexDraft[] = [];
          const edges: EdgeDraft[] = [];
          for (let i = 0; i < options.consumers; i++) {
            const uid = newUid();
            const scope = `${options.product}-cons-${String(i).padStart(3, '0')}`;
            const unitId = `stage-cons/${scope}`;
            vertices.push({
              kind: 'system.unit',
              key: {},
              uid,
              producer: 'fill-state',
              producerVersion: '1',
              values: {
                unit_name: unitId,
                product_name: options.product,
                stage_name: 'stage-cons',
                scope,
                generation: 1,
                state: 'published',
                inputs_digest: 'stale-consumer-digest',
                fence: 1,
                attempt: 1,
                retries_left: 0,
                retry_at: null,
                replacement_generation: null,
                skipped_because: null,
                published_at: base + 40 + i,
                stale_at: null,
                updated_at: base + 40 + i,
                plan_stage_name: 'stage-cons',
                plan_stage_unit_name: scope,
                plan_scope: scope,
                plan_stage_position: 1,
                plan_position: i,
                planned_at: base + 10 + i,
              },
            });
            edges.push(fillEdge('system.unit-run', 'system.unit', uid, 'system.run', prevRunUid));
          }
          for (let i = 0; i < options.otherPublished; i++) {
            const uid = newUid();
            vertices.push({
              kind: 'system.unit',
              key: {},
              uid,
              producer: 'fill-state',
              producerVersion: '1',
              values: {
                unit_name: `stage-other/${options.product}-pub-${String(i).padStart(4, '0')}`,
                product_name: options.product,
                stage_name: 'stage-other',
                scope: `${options.product}-pub-${String(i).padStart(4, '0')}`,
                generation: 1,
                state: 'published',
                inputs_digest: `digest-pub-${String(i)}`,
                fence: 1,
                attempt: 1,
                retries_left: 0,
                retry_at: null,
                replacement_generation: null,
                skipped_because: null,
                published_at: base + 100 + i,
                stale_at: null,
                updated_at: base + 100 + i,
              },
            });
            edges.push(fillEdge('system.unit-run', 'system.unit', uid, 'system.run', prevRunUid));
          }

          for (let i = 0; i < options.otherReplaced; i++) {
            const oldUid = newUid();
            const newUidVal = newUid();
            const name = `stage-other/${options.product}-rep-${String(i).padStart(4, '0')}`;
            vertices.push({
              kind: 'system.unit',
              key: {},
              uid: oldUid,
              producer: 'fill-state',
              producerVersion: '1',
              values: {
                unit_name: name,
                product_name: options.product,
                stage_name: 'stage-other',
                scope: `${options.product}-rep-${String(i).padStart(4, '0')}`,
                generation: 1,
                state: 'stale',
                inputs_digest: `digest-rep-1-${String(i)}`,
                fence: 1,
                attempt: 1,
                retries_left: 0,
                retry_at: null,
                replacement_generation: 2,
                skipped_because: null,
                published_at: base + 500 + i,
                stale_at: base + 600 + i,
                updated_at: base + 600 + i,
              },
            });
            edges.push(fillEdge('system.unit-run', 'system.unit', oldUid, 'system.run', prevRunUid));
            vertices.push({
              kind: 'system.unit',
              key: {},
              uid: newUidVal,
              producer: 'fill-state',
              producerVersion: '1',
              values: {
                unit_name: name,
                product_name: options.product,
                stage_name: 'stage-other',
                scope: `${options.product}-rep-${String(i).padStart(4, '0')}`,
                generation: 2,
                state: 'failed',
                inputs_digest: `digest-rep-2-${String(i)}`,
                fence: 2,
                attempt: 1,
                retries_left: 0,
                retry_at: null,
                replacement_generation: null,
                skipped_because: null,
                published_at: null,
                stale_at: null,
                updated_at: base + 700 + i,
              },
            });
            edges.push(
              fillEdge('system.unit-run', 'system.unit', newUidVal, 'system.run', prevRunUid),
              fillEdge('system.unit-replacement', 'system.unit', oldUid, 'system.unit', newUidVal),
            );
          }
          if (vertices.length > 0) {
            await withFillStateIn(tx, FILL_CONTRACT, undefined, () =>
              publishGraphDrafts(tx, FILL_CONTRACT, { vertices, edges, removals: [] }),
            );
          }
        });

        // Direct stage-scoped readProductUnits check: empty stages returns [] with 0 SQL.
        const emptyStages = await measureSnapshot(owner, db => readProductUnits(db, { product: options.product, state: 'published', stages: [] }));
        expect(emptyStages.value).toEqual([]);
        expect(emptyStages.sqlStatements).toBe(0);

        const directStageRead = await measureSnapshot(owner, db => readProductUnits(db, { product: options.product, state: 'published', stages: ['stage-cons'] }));
        expect(directStageRead.value).toHaveLength(options.consumers);

        // Current run: seed 1 own published unit on stage-prod in one batch, then startRun + planRun is replaced by
        // startRun + planRun? Keep startRun + planRun so configuration digest and own plan are recorded by the orchestrator.
        expect((await startRun(orchestrator, { runId: options.runCur })).ok).toBe(true);
        expect((await planRun(orchestrator, { runId: options.runCur })).outcome).toBe('planned');
        await writeOrchestration(owner, async (tx) => {
          const unitId = `stage-prod/${prodRoot}`;
          await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: base + 1_000, generation: 1 } });
          await advanceUnitIn(tx, { unitId, event: { type: 'start', at: base + 1_001, generation: 1, fence: 1 } });
          await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: base + 1_002, generation: 1, fence: 1 } });
        });

        measuring = true;
        const sweep = await invalidateStaleUnits(orchestrator, { runId: options.runCur });
        measuring = false;
        return { sweep, directStageRead, snapshotTxCount, planReadTxCount, sqlStatements, sqlRowsReturned };
      } finally {
        stopHeartbeat(orchestrator);
      }
    }

    try {
      const [small, large] = await Promise.all([
        measureScenario({ owner: smallDb, queue: queueSmall, product: 'prop-small', runPrev: 'run-prev-s', runCur: 'run-cur-s', otherPublished: 0, otherReplaced: 0, consumers: 2, offset: 0 }),
        measureScenario({ owner: largeDb, queue: queueLarge, product: 'prop-large', runPrev: 'run-prev-l', runCur: 'run-cur-l', otherPublished: 10, otherReplaced: 10, consumers: 2, offset: 10_000 }),
      ]);

      console.log('invalidateStaleUnits propagation', {
        small: { invalidated: small.sweep.invalidated.length, directStmts: small.directStageRead.sqlStatements, directRows: small.directStageRead.sqlRowsReturned, snapshotTx: small.snapshotTxCount, planTx: small.planReadTxCount, stmts: small.sqlStatements, rows: small.sqlRowsReturned },
        large: { invalidated: large.sweep.invalidated.length, directStmts: large.directStageRead.sqlStatements, directRows: large.directStageRead.sqlRowsReturned, snapshotTx: large.snapshotTxCount, planTx: large.planReadTxCount, stmts: large.sqlStatements, rows: large.sqlRowsReturned },
      });

      // Functional correctness: both K=2 consumers are invalidated (their digest moved); own unit stays fresh.
      expect(small.sweep.invalidated.map((u) => u.unitId)).toEqual(['stage-cons/prop-small-cons-000', 'stage-cons/prop-small-cons-001']);
      expect(large.sweep.invalidated.map((u) => u.unitId)).toEqual(['stage-cons/prop-large-cons-000', 'stage-cons/prop-large-cons-001']);

      // Direct stage-scoped readProductUnits: independent of unrelated published & replaced generations.
      expect(large.directStageRead.sqlStatements).toBe(small.directStageRead.sqlStatements);
      expect(large.directStageRead.sqlRowsReturned).toBe(small.directStageRead.sqlRowsReturned);

      // End-to-end invalidateStaleUnits: SQL statement count and returned rows do not scale with
      // unrelated published or replaced generations of the SAME product.
      expect(large.sqlStatements).toBe(small.sqlStatements);
      expect(large.sqlRowsReturned).toBe(small.sqlRowsReturned);

      // Plan reads: 1 runPlans tx at sweep start + 1 batched readUnitPlans tx for all K=2 consumers = 2 total
      // (0 extra readUnitPlan for own, 0 second readUnitPlan in generationFresh; before fix this was 1 + 1 + 2*K = 6).
      expect(small.planReadTxCount).toBe(2);
      expect(large.planReadTxCount).toBe(2);
    } finally {
      await Promise.all([queueSmall.stop(), queueLarge.stop()]);
    }
  }, 60_000);
});
