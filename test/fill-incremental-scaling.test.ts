/**
 * Deterministic scaling gate for ALX-4580 (ALX-4527 incremental fill path):
 * Growing unaffected published generations of a consumer stage (10 -> 200) does NOT increase
 * checked generations, read replays, service writes, or rows processed by downstream SQL joins,
 * and the B-tree index on `dependency_key` selects only the affected read row.
 */
import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { createOrchestratorSchema, readProgress } from '../src/graph/fill-orchestration.js';
import { readUnit } from '../src/graph/fill-state.js';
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
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { NOW, seedConsumerUnitsBatch, TEST_CONTRACT, writeFileFact } from './fill-incremental-fixture.js';

function countPlanRowsForRelations(node: unknown, relations: ReadonlySet<string>): number {
  if (typeof node !== 'object' || node === null) return 0;
  if (Array.isArray(node)) return node.reduce((acc, item) => acc + countPlanRowsForRelations(item, relations), 0);
  const rec = node as Record<string, unknown>;
  let total = 0;
  const rel = rec['Relation Name'];
  if (typeof rel === 'string' && relations.has(rel)) {
    const actual = typeof rec['Actual Rows'] === 'number' ? rec['Actual Rows'] : 0;
    const removed = typeof rec['Rows Removed by Filter'] === 'number' ? rec['Rows Removed by Filter'] : 0;
    const loops = typeof rec['Actual Loops'] === 'number' ? rec['Actual Loops'] : 1;
    total += (actual + removed) * loops;
  }
  return total + countPlanRowsForRelations(rec['Plan'], relations) + countPlanRowsForRelations(rec['Plans'], relations);
}

function countPrefixScanRows(node: unknown, relationPrefix: string): number {
  if (typeof node !== 'object' || node === null) return 0;
  if (Array.isArray(node)) return node.reduce((acc, item) => acc + countPrefixScanRows(item, relationPrefix), 0);
  const rec = node as Record<string, unknown>;
  let total = 0;
  const rel = rec['Relation Name'];
  if (typeof rel === 'string' && rel.startsWith(relationPrefix)) {
    const actual = typeof rec['Actual Rows'] === 'number' ? rec['Actual Rows'] : 0;
    const removed = typeof rec['Rows Removed by Filter'] === 'number' ? rec['Rows Removed by Filter'] : 0;
    const loops = typeof rec['Actual Loops'] === 'number' ? rec['Actual Loops'] : 1;
    total += (actual + removed) * loops;
  }
  return total + countPrefixScanRows(rec['Plan'], relationPrefix) + countPrefixScanRows(rec['Plans'], relationPrefix);
}

describe('ALX-4580 consumer scaling gate', () => {
  test('growing unaffected consumer-stage generations (10 vs 200) keeps checked generations, SQL join work, index scan rows, and service writes constant', async () => {
    async function measureConsumerScale(unaffectedCount: number) {
      const owner = await createTestDatabaseOwner();
      await prepareTestStore(owner, { contract: TEST_CONTRACT });
      await createOrchestratorSchema(owner);
      const queue = await createPgBossQueue({ owner });
      await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
      let tick = NOW;
      let commit = 'c1';
      let planConsumers = true;
      let inputsCalls = 0;
      let queryCalls = 0;
      const queriedPaths: string[] = [];
      const blobs = new Map<string, string>();
      blobs.set('src/file_0000.ts', 'v1');
      for (let i = 1; i <= unaffectedCount; i += 1) {
        blobs.set(`src/file_${String(i).padStart(4, '0')}.ts`, 'v1');
      }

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

      const capturedSelections: { sql: string; params: readonly unknown[] }[] = [];
      const instrumentedDatabase = {
        graphContract: TEST_CONTRACT,
        transaction: ((mode: 'snapshot' | 'write', work: (tx: Parameters<Parameters<typeof owner.transaction>[1]>[0]) => Promise<unknown>) =>
          owner.transaction(mode, async tx => {
            const wrappedTx = new Proxy(tx, {
              get(target, prop, receiver) {
                if (prop === 'query') {
                  return async (sql: string, params?: readonly unknown[]) => {
                    if (sql.includes('matched_read_units') && sql.includes('untracked_units')) {
                      capturedSelections.push({ sql, params: params ?? [] });
                    }
                    return await target.query(sql, params);
                  };
                }
                return Reflect.get(target, prop, receiver);
              },
            });
            return await work(wrappedTx);
          })) as typeof owner.transaction,
      };
      const registry = new StageRegistry().register(producer).register(consumer);
      const orchestrator: FillOrchestrator = createOrchestrator({
        database: instrumentedDatabase,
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
        await owner.transaction('write', async tx => {
          await tx.query('ANALYZE');
        });
        capturedSelections.length = 0;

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

        expect(capturedSelections.length).toBeGreaterThanOrEqual(1);
        const selectionQuery = capturedSelections[0]!;
        const { defaultPlan, indexedPlan } = await owner.transaction('snapshot', async tx => {
          const def = await tx.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${selectionQuery.sql}`, selectionQuery.params);
          await tx.query('SET LOCAL enable_seqscan = off');
          const idx = await tx.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${selectionQuery.sql}`, selectionQuery.params);
          return { defaultPlan: def.rows[0]?.['QUERY PLAN'], indexedPlan: idx.rows[0]?.['QUERY PLAN'] };
        });

        const downstreamRelations = new Set(['assertion_vertex_subject', 'edge', 'node']);
        const downstreamRows = countPlanRowsForRelations(defaultPlan, downstreamRelations);
        const indexedDepKeyRows = countPrefixScanRows(indexedPlan, 'a_');
        const events2 = await readProgress(owner, 'run-2');

        return {
          inputsCalls,
          queryCalls,
          queriedPaths: [...new Set(queriedPaths)].sort(),
          progressEvents: events2.length,
          downstreamRows,
          indexedDepKeyRows,
        };
      } finally {
        stopHeartbeat(orchestrator);
        await queue.stop();
        await owner.close();
      }
    }

    const small = await measureConsumerScale(10);
    const large = await measureConsumerScale(200);

    expect(small.queriedPaths).toEqual(['src/file_0000.ts']);
    expect(large.queriedPaths).toEqual(['src/file_0000.ts']);
    expect(large.inputsCalls).toBe(small.inputsCalls);
    expect(large.queryCalls).toBe(small.queryCalls);
    expect(large.progressEvents).toBe(small.progressEvents);
    // Downstream joins (assertion_vertex_subject, edge, node) touch the exact same bounded row count at N=10 and N=200.
    expect(large.downstreamRows).toBe(small.downstreamRows);
    expect(large.downstreamRows).toBeLessThanOrEqual(10);
    // The B-tree dependency_key index selects only the affected read row(s), never scanning the 200 unaffected consumers.
    expect(large.indexedDepKeyRows).toBe(small.indexedDepKeyRows);
    expect(large.indexedDepKeyRows).toBeLessThanOrEqual(5);
  }, 60_000);
});
