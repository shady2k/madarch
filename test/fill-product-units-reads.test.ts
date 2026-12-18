/**
 * Targeted regression test for ALX-4527 / ALX-4555: `readProductUnits` must
 * walk the product's chain -> runs -> unreplaced units in bounded, batched SQL
 * queries rather than scanning every `system.unit` in the store and running
 * per-unit `unitRecord` (`system.run`) N+1 lookups.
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
import { writeOrchestration } from '../src/graph/fill-orchestration.js';
import { newUid } from '../src/graph/uid.js';
import type { OuterTransaction } from '../src/history-types.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';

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

  // Large store: 60 published units across 2 runs for 'p', 10 failed units for 'p',
  // 1 published unit for 'target', plus a replaced generation (gen 1 -> gen 2) for 'p'.
  await seedUnits(largeDb, 'p', 'run-large-0', 30, 0);
  await seedUnits(largeDb, 'p', 'run-large-1', 30, 100);
  await seedUnits(largeDb, 'p', 'run-large-failed', 10, 300, 'failed');
  await seedUnits(largeDb, 'target', 'run-target-large', 1, 500);

  // Create a unit with gen 1 invalidated/replaced by gen 2 (published) in both stores.
  for (const [db, runId] of [[smallDb, 'run-small-0'], [largeDb, 'run-large-1']] as const) {
    const unitId = 'stage-gen/scope-replaced';
    await writeOrchestration(db, async tx => {
      await createUnitIn(tx, {
        unitId,
        product: 'p',
        runId,
        stageId: 'stage-gen',
        scopeKey: 'scope-replaced',
        inputsDigest: 'digest-g1',
        retries: 2,
        at: NOW + 10_000,
      });
      await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 10_001, generation: 1 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 10_002, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 10_003, generation: 1, fence: 1 } });
      await advanceUnitIn(tx, { unitId, actingRunId: runId, event: { type: 'invalidate', at: NOW + 10_004, replacement: 2, cause: 'stale' } });
      const opened = await replaceStaleGenerationIn(tx, {
        unitId,
        runId,
        inputsDigest: 'digest-g2',
        retries: 2,
        at: NOW + 10_005,
      });
      expect(opened.ok).toBe(true);
      await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 10_006, generation: 2 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 10_007, generation: 2, fence: 2 } });
      await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 10_008, generation: 2, fence: 2 } });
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

    // Exact semantics: 2 + gen2 = 3 in smallDb, 60 + gen2 = 61 in largeDb; gen 1 excluded; failed excluded; other product excluded.
    expect(small.value).toHaveLength(3);
    expect(large.value).toHaveLength(61);
    expect(small.value.every(u => u.product === 'p' && u.state === 'published')).toBe(true);
    expect(large.value.every(u => u.product === 'p' && u.state === 'published')).toBe(true);

    // Replaced generation 1 is excluded; generation 2 is returned with its owning run.
    const genUnit = large.value.find(u => u.unitId === 'stage-gen/scope-replaced');
    expect(genUnit?.generation).toBe(2);
    expect(genUnit?.runId).toBe('run-large-1');

    // Sorted by code point then generation.
    const unitIds = large.value.map(u => u.unitId);
    const sorted = [...unitIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(unitIds).toEqual(sorted);

    // Primary invariant: SQL statement count does not scale with unit count (no N+1).
    expect(large.sqlStatements).toBe(small.sqlStatements);
    expect(large.sqlStatements).toBeLessThanOrEqual(20);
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
    // regardless of the 140+ units belonging to product 'p'.
    expect(large.sqlStatements).toBe(small.sqlStatements);
    expect(large.sqlRowsReturned).toBe(small.sqlRowsReturned);
  });

  test('returns empty array for unknown product or unmatched state', async () => {
    const missing = await readProductUnits(largeDb, { product: 'no-such-product', state: 'published' });
    expect(missing).toEqual([]);
    const unmatched = await readProductUnits(smallDb, { product: 'p', state: 'failed' });
    expect(unmatched).toEqual([]);
  });
});
