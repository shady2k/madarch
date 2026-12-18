/**
 * Targeted regression test for ALX-4527 / ALX-4530: `createUnitIn` must use an
 * indexed subject lookup on `system.unit` rather than scanning every unit in
 * the store, so split child creation and repeat planning stay bounded as unit
 * history accumulates.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  advanceUnitIn,
  createRun,
  createUnitIn,
  fillEdge,
  putFillVertexIn,
  readRunGraphUidIn,
  readUnit,
  readUnitGenerationIn,
  readUnitIn,
  replaceStaleGenerationIn,
} from '../src/graph/fill-state.js';
import { writeOrchestration } from '../src/graph/fill-orchestration.js';
import { newUid } from '../src/graph/uid.js';
import type { SqlExecutor } from '../src/sql-driver.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';

const NOW = 1_760_000_000_000;
const PG_ROWS_SQL = 'SELECT coalesce(sum(seq_tup_read + idx_tup_fetch), 0)::bigint AS rows FROM pg_stat_xact_user_tables';

let smallDb: TestDatabaseOwner;
let largeDb: TestDatabaseOwner;

async function seedUnits(owner: TestDatabaseOwner, product: string, runId: string, count: number, offset: number): Promise<void> {
  await createRun(owner, { runId, product, at: NOW + offset });
  await writeOrchestration(owner, async tx => {
    const runUid = (await readRunGraphUidIn(tx, runId))!;
    for (let i = 0; i < count; i++) {
      const uid = newUid();
      const idx = offset + i;
      await putFillVertexIn(tx, 'system.unit', uid, {
        unit_name: `stage-hist/scope-${String(idx)}`,
        product_name: product,
        stage_name: 'stage-hist',
        scope: `scope-${String(idx)}`,
        generation: 1,
        state: 'published',
        inputs_digest: `digest-${String(idx)}`,
        fence: 1,
        attempt: 1,
        retries_left: 2,
        retry_at: null,
        replacement_generation: null,
        skipped_because: null,
        published_at: NOW + idx,
        stale_at: null,
        updated_at: NOW + idx,
      }, [fillEdge('system.unit-run', 'system.unit', uid, 'system.run', runUid)]);
    }
  });
}

interface MeasureResult<T> {
  readonly value: T;
  readonly sqlStatements: number;
  readonly sqlRowsReturned: number;
  readonly pgRowsRead: number;
}

async function measureWrite<T>(owner: TestDatabaseOwner, work: (tx: SqlExecutor) => Promise<T>): Promise<MeasureResult<T>> {
  let sqlStatements = 0;
  let sqlRowsReturned = 0;
  let pgRowsRead = 0;
  const value = await owner.transaction('write', async tx => {
    await tx.query('SET LOCAL enable_seqscan = off');
    await tx.query('SET LOCAL enable_indexonlyscan = off');
    const before = Number((await tx.query<{ rows: string }>(PG_ROWS_SQL)).rows[0]!.rows);
    const counted: SqlExecutor = {
      query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
        sqlStatements += 1;
        const answer = await tx.query<Row>(sql, values);
        sqlRowsReturned += answer.rows.length;
        return answer;
      },
    };
    const out = await work(counted);
    const after = Number((await tx.query<{ rows: string }>(PG_ROWS_SQL)).rows[0]!.rows);
    pgRowsRead = after - before;
    return out;
  });
  return { value, sqlStatements, sqlRowsReturned, pgRowsRead };
}

beforeAll(async () => {
  smallDb = await createTestDatabaseOwner();
  largeDb = await createTestDatabaseOwner();
  await seedUnits(smallDb, 'p', 'run-small-0', 2, 0);
  await createRun(smallDb, { runId: 'run-active', product: 'p', at: NOW + 10_000 });

  await seedUnits(largeDb, 'p', 'run-large-0', 60, 0);
  await seedUnits(largeDb, 'p', 'run-large-1', 60, 100);
  await createRun(largeDb, { runId: 'run-active', product: 'p', at: NOW + 10_000 });

  await smallDb.run(async tx => { await tx.query('VACUUM (ANALYZE)'); });
  await largeDb.run(async tx => { await tx.query('VACUUM (ANALYZE)'); });
}, 60_000);

afterAll(async () => {
  await smallDb.close();
  await largeDb.close();
});

describe('createUnitIn indexed lookup', () => {
  test('creating a new split child reads bounded rows independent of accumulated unit history', async () => {
    const childOpts = {
      unitId: 'plugin-turns/disk:code.file#part-01',
      product: 'p',
      runId: 'run-active',
      stageId: 'plugin-turns',
      scopeKey: 'disk:code.file#part-01',
      inputsDigest: 'digest-part-01',
      retries: 2,
      at: NOW + 20_000,
    } as const;

    const small = await measureWrite(smallDb, tx => createUnitIn(tx, childOpts));
    const large = await measureWrite(largeDb, tx => createUnitIn(tx, childOpts));

    console.log('createUnitIn new-child', {
      small: { stmts: small.sqlStatements, sqlRows: small.sqlRowsReturned, pgRows: small.pgRowsRead },
      large: { stmts: large.sqlStatements, sqlRows: large.sqlRowsReturned, pgRows: large.pgRowsRead },
    });

    expect(small.value.generation).toBe(1);
    expect(large.value.generation).toBe(1);
    // Primary invariant: exact SQL statement and returned-row counts do not grow
    // with the 120 unrelated historical units (165 vs 2,326 before fix).
    expect(large.sqlStatements).toBe(small.sqlStatements);
    expect(large.sqlRowsReturned).toBe(small.sqlRowsReturned);
    // Secondary PostgreSQL tuple-read guard: stays far below a full-kind scan
    // (~1,500-1,600 vs 28,239 before fix) while tolerating minor planner/page
    // variance between a 2-unit and a 120-unit store.
    expect(large.pgRowsRead).toBeLessThan(5_000);
  });

  test('re-creating an existing unit returns its latest generation with bounded reads', async () => {
    const unitId = 'plugin-turns/disk:code.file#gen-check';
    const baseOpts = {
      unitId,
      product: 'p',
      runId: 'run-active',
      stageId: 'plugin-turns',
      scopeKey: 'disk:code.file#gen-check',
      inputsDigest: 'digest-g1',
      retries: 2,
      at: NOW + 30_000,
    } as const;

    // Create gen 1, publish, invalidate, and open gen 2 in both stores.
    for (const db of [smallDb, largeDb]) {
      await writeOrchestration(db, async tx => {
        await createUnitIn(tx, baseOpts);
        await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 30_001, generation: 1 } });
        await advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 30_002, generation: 1, fence: 1 } });
        await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 30_003, generation: 1, fence: 1 } });
        await advanceUnitIn(tx, { unitId, actingRunId: 'run-active', event: { type: 'invalidate', at: NOW + 30_004, replacement: 2, cause: 'stale' } });
        const replaced = await replaceStaleGenerationIn(tx, { unitId, runId: 'run-active', inputsDigest: 'digest-g2', retries: 2, at: NOW + 30_005 });
        expect(replaced.ok).toBe(true);
      });
    }

    const small = await measureWrite(smallDb, tx => createUnitIn(tx, { ...baseOpts, inputsDigest: 'digest-other', at: NOW + 30_010 }));
    const large = await measureWrite(largeDb, tx => createUnitIn(tx, { ...baseOpts, inputsDigest: 'digest-other', at: NOW + 30_010 }));

    console.log('createUnitIn existing-gen2', {
      small: { stmts: small.sqlStatements, sqlRows: small.sqlRowsReturned, pgRows: small.pgRowsRead },
      large: { stmts: large.sqlStatements, sqlRows: large.sqlRowsReturned, pgRows: large.pgRowsRead },
    });

    // Latest generation (2) is returned; generation 1 remains preserved in history.
    expect(small.value.generation).toBe(2);
    expect(large.value.generation).toBe(2);
    expect(small.value.inputsDigest).toBe('digest-g2');
    expect(large.value.inputsDigest).toBe('digest-g2');
    const hist1 = await largeDb.transaction('snapshot', tx => readUnitGenerationIn(tx, unitId, 1));
    expect(hist1?.state).toBe('stale');

    // Bounded reads independent of the 120 unrelated historical units.
    expect(large.sqlStatements).toBe(small.sqlStatements);
    expect(large.sqlRowsReturned).toBe(small.sqlRowsReturned);
    // Exact SQL row count matches small store (43 vs 43, down from 2,221 before fix);
    // PG rows stay well below a full-kind scan (5,270 vs 282,735 before fix).
    expect(large.pgRowsRead).toBeLessThan(20_000);
  });

  test('same-transaction repeat createUnitIn sees its own uncommitted write and rollback leaves no trace', async () => {
    const unitId = 'plugin-turns/disk:code.file#tx-vis';
    const opts = {
      unitId,
      product: 'p',
      runId: 'run-active',
      stageId: 'plugin-turns',
      scopeKey: 'disk:code.file#tx-vis',
      inputsDigest: 'digest-tx',
      retries: 1,
      at: NOW + 40_000,
    } as const;

    // Rollback case: create then throw -> nothing persisted, no stale cache.
    await expect(writeOrchestration(smallDb, async tx => {
      const first = await createUnitIn(tx, opts);
      const second = await createUnitIn(tx, { ...opts, inputsDigest: 'digest-second' });
      expect(second.generation).toBe(1);
      expect(second.inputsDigest).toBe(first.inputsDigest);
      throw new Error('intentional rollback');
    })).rejects.toThrow('intentional rollback');

    expect(await readUnit(smallDb, unitId)).toBeNull();

    // Subsequent committed transaction creates generation 1 cleanly and sees its own write.
    const committed = await writeOrchestration(smallDb, async tx => {
      const first = await createUnitIn(tx, opts);
      const second = await createUnitIn(tx, { ...opts, inputsDigest: 'digest-ignored' });
      const readBack = await readUnitIn(tx, unitId);
      return { first, second, readBack };
    });
    expect(committed.first.generation).toBe(1);
    expect(committed.second.generation).toBe(1);
    expect(committed.second.inputsDigest).toBe('digest-tx');
    expect(committed.readBack?.generation).toBe(1);
  });
});
