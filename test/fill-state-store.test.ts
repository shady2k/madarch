import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { FillStateDatabase } from '../src/graph/fill-state.js';
import { readProductFillState, readStoreStamp, hasSuccessfulFill, advanceChainIn, advanceRun, advanceUnitIn, readUnitIn, createRun, readRun, readUnit, readUnitGeneration, readUnitGraphUidIn, putFillVertexIn, replaceStaleGenerationIn } from '../src/graph/fill-state.js';
import { createOrchestratorSchema, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, cancelRun, createOrchestrator, invalidateStaleUnits, planRun, schedulerPass, type FillOrchestrator, type HumanEditGuard } from '../src/fill/orchestrator.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { createUnit } from './fill-unit-fixture.js';
import type { RunEvidence } from '../src/fill/fsm.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { bindWriteCapability, requireWriteCapability } from '../src/graph/write.js';
import { readKindAssertions } from '../src/graph/records.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';

const NOW = 1_700_000_000_000;
const settled: RunEvidence = { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true };

let database: TestDatabaseOwner;

beforeAll(async () => {
  // The process's one database owner, as the background server lends it: the store borrows the
  // owner's transactions and opens nothing of its own (madarch-tzte.19.1, madarch-tzte.19.5).
  database = await createTestDatabaseOwner();

});

afterAll(async () => {
  await database.close();
});

/** Drives one unit to a leased, running state under fence 1 and answers the record it reached. */
async function runningUnit(unitId: string) {
  await createRun(database, {runId:`run-of-${unitId}`,product:`product-of-${unitId}`,at:NOW});
  await createUnit(database, { unitId, product: `product-of-${unitId}`, runId: `run-of-${unitId}`, stageId: 'inventory', scopeKey: 'src', inputsDigest: 'digest-1', retries: 2, at: NOW });
  const admitted = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 1, generation: 1 } }));
  expect(admitted.ok).toBe(true);
  const started = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 3, generation: 1, fence: 1 } }));
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error('the unit did not reach running');
  return started.record;
}

async function publishedUnit(unitId: string) {
  await runningUnit(unitId);
  const published = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 6, generation: 1, fence: 1 } }));
  if(!published.ok) throw new Error(JSON.stringify(published));
  expect(published.ok).toBe(true);
}

async function expectAsyncError(work: () => Promise<unknown>): Promise<Error> {
  try {
    await work();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the call to raise');
}


test('product fill state reads its stamp, chain and newest-first runs in one snapshot', async () => {
  await createRun(database, { runId: 'snapshot-old', product: 'snapshot-product', at: NOW });
  await createRun(database, { runId: 'snapshot-new', product: 'snapshot-product', at: NOW + 1 });
  const transactions: string[] = [];
  const snapshot = await readProductFillState({ transaction: (kind, work) => {
    transactions.push(kind);
    return database.transaction(kind, work);
  } }, 'snapshot-product');
  expect(transactions).toEqual(['snapshot']);
  expect(snapshot.stamp).toBe(await readStoreStamp(database));
  expect(snapshot.chain?.product).toBe('snapshot-product');
  expect(snapshot.runs.map(run => run.runId)).toEqual(['snapshot-new', 'snapshot-old']);
});

describe('the chain of runs', () => {
  
  
  test('an unopened chain cannot be advanced, and the error names the file and the line', async () => {
    const caught = await expectAsyncError(() => writeOrchestration(database, tx => advanceChainIn(tx, { product: 'product-missing', event: { type: 'start', at: NOW, runId: 'run-a' } })));
    expect(caught.message).toContain('graph system.chain: no chain for product-missing');
    expect(caught.message.startsWith(fileURLToPath(new URL('../src/graph/fill-state.ts', import.meta.url)))).toBe(true);
    expect(caught.message).toMatch(/src\/graph\/fill-state\.ts:\d+:\d+:/);
  });
});

describe('a fill run', () => {
  test('walks created → planning → running → succeeded with what it observed and what it recorded', async () => {
    const created = await createRun(database, { runId: 'run-completed', product: 'product-run', at: NOW });
    expect(created.state).toBe('created');
    expect(created.context).toEqual({ planningEpoch: 0, planningClosed: false });

    const planned = await advanceRun(database, { runId: 'run-completed', event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } });
    expect(planned.ok).toBe(true);
    const started = await advanceRun(database, { runId: 'run-completed', event: { type: 'start', at: NOW + 2, stages: 3 } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.record.state).toBe('running');
    expect(started.record.context).toEqual({ planningEpoch: 1, planningClosed: true });

    const completed = await advanceRun(database, { runId: 'run-completed', event: { type: 'complete', at: NOW + 3, evidence: settled } });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;
    expect(completed.record.state).toBe('succeeded');
    expect(completed.effects).toEqual(['record-completion', 'emit-progress']);
    expect(await readRun(database, 'run-completed')).toEqual(completed.record);
  }, 15_000);

  test('refuses completion while a unit is still runnable, naming the guard', async () => {
    await createRun(database, { runId: 'run-refused', product: 'product-run', at: NOW });
    await advanceRun(database, { runId: 'run-refused', event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } });
    await advanceRun(database, { runId: 'run-refused', event: { type: 'start', at: NOW + 2, stages: 1 } });
    const refused = await advanceRun(database, { runId: 'run-refused', event: { type: 'complete', at: NOW + 3, evidence: { ...settled, runnable: 2 } } });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.refusal.code).toBe('fill-run/guard-refused');
    expect(refused.refusal.guard).toBe('nothing-runnable-in-flight-or-waiting');
    expect((await readRun(database, 'run-refused'))?.state).toBe('running');
  });

  
  test('cancels through cancelling, and a run that ended stays ended', async () => {
    await createRun(database, { runId: 'run-cancelled', product: 'product-run', at: NOW });
    await advanceRun(database, { runId: 'run-cancelled', event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } });
    await advanceRun(database, { runId: 'run-cancelled', event: { type: 'start', at: NOW + 2, stages: 1 } });
    const cancelling = await advanceRun(database, { runId: 'run-cancelled', event: { type: 'cancel', at: NOW + 3, cause: 'the person stopped the run' } });
    expect(cancelling.ok).toBe(true);
    if (!cancelling.ok) return;
    expect(cancelling.record.state).toBe('cancelling');
    expect(cancelling.effects).toEqual(['revoke-run-authority', 'record-cancel-intent', 'emit-progress']);
    const cancelled = await advanceRun(database, { runId: 'run-cancelled', event: { type: 'drained', at: NOW + 4, evidence: settled } });
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.record.state).toBe('cancelled');

    const tooLate = await advanceRun(database, { runId: 'run-cancelled', event: { type: 'cancel', at: NOW + 5, cause: 'again' } });
    expect(tooLate.ok).toBe(false);
    if (tooLate.ok) return;
    expect(tooLate.refusal.code).toBe('fill-run/no-transition');
    expect(tooLate.refusal.reason).toContain('event "cancel"');
    expect(await readRun(database, 'run-cancelled')).toEqual(cancelled.record);
    expect(await readRun(database, 'run-never-created')).toBeNull();
  });
});

describe('a unit generation', () => {
  test('operation retries share the scheduler stream and read back their exact record', async () => {
    const unitId = 'unit-operation-retry-stream';
    await runningUnit(unitId);
    for (const attempt of [1, 2]) {
      const at = NOW + attempt * 10;
      const retried = await database.transaction('write', async tx => {
        const installed = await startupBinding(tx, database.graphContract, 'retry-operation-fixture');
        const unitUid = (await readUnitGraphUidIn(tx, unitId))!;
        const caller = { ...installed.binding, unitUid, permissions: [] };
        bindWriteCapability(tx, caller);
        const fillStateSource = (await readKindAssertions(tx, 'vertex', 'plugin', ['label'], {
          validAt: new Date().toISOString(), recordedAt: new Date().toISOString(),
        })).find(record => record.values['label'] === 'fill-state')!.uid;
        const operationCount = async () => (await tx.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.operation'",
        )).rows[0]!.count;
        const operationsBefore = await operationCount();
        const step = await advanceUnitIn(tx, { unitId, event: { type: 'retry', at, generation: 1,
          cause: 'transient-failure', retryAt: at + 1, fence: attempt } }, { contract: installed.contract, operationUid: installed.binding.operationUid, unitUid });
        expect(step.ok).toBe(true);
        if (!step.ok) throw new Error(JSON.stringify(step));
        // The returned FSM record must be the graph record, even on the second retry.
        expect(await readUnitIn(tx, unitId)).toEqual(step.record);
        expect(step.record.state).toBe('retry_wait');
        expect(step.record.context).toMatchObject({ attempt, retriesLeft: 2 - attempt, retryAt: at + 1 });
        expect(requireWriteCapability(tx)).toEqual(caller);
        expect(await operationCount()).toBe(operationsBefore);
        if (attempt === 2) {
          const records = await readKindAssertions(tx, 'vertex', 'system.unit', ['state'], {
            subjectUids: [unitUid], validAt: new Date().toISOString(), recordedAt: new Date().toISOString(),
          });
          const selected = records[0]!.selectedAssertions.find(assertion => assertion.property === 'state')!;
          expect(selected.source).toBe(fillStateSource);
          const lineage = await tx.query<{relation:string;uid:string}>(`SELECT k.name AS relation,n.uid::text AS uid
            FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node n ON n.id=e.to_node
            WHERE e.from_node=(SELECT id FROM node WHERE uid=$1::uuid)
            AND k.name IN ('system.assertion-operation','system.assertion-unit','system.assertion-author')`, [selected.id]);
          expect(lineage.rows).toEqual(expect.arrayContaining([
            { relation: 'system.assertion-operation', uid: installed.binding.operationUid },
            { relation: 'system.assertion-unit', uid: unitUid },
            { relation: 'system.assertion-author', uid: fillStateSource },
          ]));
        }
        const transitions = await tx.query<{uid:string}>(`SELECT n.uid::text AS uid
          FROM node n JOIN entity k ON k.id=n.entity_id
          JOIN edge subject ON subject.from_node=n.id JOIN entity sk ON sk.id=subject.entity_id
          JOIN node unit ON unit.id=subject.to_node
          WHERE k.name='system.fill-transition' AND sk.name='system.fill-transition-subject' AND unit.uid=$1::uuid`, [unitUid]);
        const journal = await readKindAssertions(tx, 'vertex', 'system.fill-transition', ['to_state', 'at'], {
          subjectUids: transitions.rows.map(row => row.uid),
          validAt: new Date().toISOString(), recordedAt: new Date().toISOString(),
        });
        const transition = journal.find(row => row.values['to_state'] === 'retry_wait' && Number(row.values['at']) === at)!;
        expect(transition).toBeDefined();
        expect(transition.selectedAssertions.length).toBeGreaterThan(0);
        for (const assertion of transition.selectedAssertions) {
          expect(assertion.source).toBe(fillStateSource);
          const lineage = await tx.query<{uid:string}>(`SELECT op.uid::text AS uid
            FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node op ON op.id=e.to_node
            WHERE e.from_node=(SELECT id FROM node WHERE uid=$1::uuid) AND k.name='system.assertion-operation'`, [assertion.id]);
          expect(lineage.rows).toEqual([{ uid: installed.binding.operationUid }]);
        }
        return step.record;
      });
      expect(await readUnit(database, unitId)).toEqual(retried);
      if (attempt === 1) {
        await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'retry', at: at + 1, generation: 1,
          cause: 'transient-failure', retryAt: at + 1, fence: 1 } }));
        const started = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: at + 2, generation: 1, fence: 2 } }));
        expect(started.ok).toBe(true);
        expect((await readUnit(database, unitId))?.state).toBe('running');
      }
    }
  });

  
  
  test('records queue attempt zero at start and the next externally supplied attempt after retry', async () => {
    const unitId = 'unit-queue-attempt';
    await createRun(database,{runId:'run-queue-attempt',product:'product-queue-attempt',at:NOW});
    await createUnit(database, { unitId, product: 'product-queue-attempt', runId: 'run-queue-attempt', stageId: 'inventory', scopeKey: 'src', inputsDigest: 'digest-1', retries: 2, at: NOW });
    await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 1, generation: 1 } }));
    const started = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 2, generation: 1, fence: 0, attempt: 1 } }));
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.record.context.fence).toBe(0);
    expect(started.record.context.attempt).toBe(1);

    await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'retry', at: NOW + 3, generation: 1, cause: 'lease-expired', retryAt: NOW + 4, fence: null } }));
    await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'retry', at: NOW + 4, generation: 1, cause: 'lease-expired', retryAt: NOW + 4, fence: null } }));
    const restarted = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 5, generation: 1, fence: 1, attempt: 2 } }));
    expect(restarted.ok).toBe(true);
    if (!restarted.ok) return;
    expect(restarted.record.context.fence).toBe(1);
    expect(restarted.record.context.attempt).toBe(2);
    const late = await writeOrchestration(database,tx => advanceUnitIn(tx,{unitId,event:{type:'complete',at:NOW+6,generation:1,fence:0}}));
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.refusal.guard).toBe('fence-current');
  }, 15_000);

  test('a token of the replaced generation cannot start, block or fail the generation that replaced it', async () => {
    const unitId = 'unit-replaced-fence';
    await publishedUnit(unitId);
    await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'invalidate', at: NOW + 7, replacement: 2, cause: 'inputs changed' } }));
    await createRun(database,{runId:'run-2',product:`product-of-${unitId}`,at:NOW+7});
    const replaced = await writeOrchestration(database, tx => replaceStaleGenerationIn(tx, { unitId, runId: 'run-2', inputsDigest: 'digest-2', retries: 2, at: NOW + 8 }));
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    const admitted = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 9, generation: 2 } }));
    expect(admitted.ok).toBe(true);
    const newFence = 0;
    const started = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 10, generation: 2, fence: newFence } }));
    expect(started.ok).toBe(true);

    for (const event of [
      { type: 'block', at: NOW + 12, generation: 2, fence: 1, reason: 'late' },
      { type: 'fail', at: NOW + 13, generation: 2, fence: 1, cause: 'budget-exhausted' },
    ] as const) {
      const refused = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event }));
      expect(refused.ok).toBe(false);
      if (refused.ok) continue;
      expect(refused.refusal.guard).toBe('fence-current');
    }
    // A message for the replaced generation is refused too, whatever token it names.
    const oldGeneration = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 14, generation: 1, fence: newFence } }));
    expect(oldGeneration.ok).toBe(false);
    if (oldGeneration.ok) return;
    expect(oldGeneration.refusal.guard).toBe('generation-current');
    expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 15, generation: 2, fence: newFence } }))).ok).toBe(true);
  }, 15_000);

  
  
  
  });

describe('the store keeps its state on disk', () => {
  });

describe('a failure of the borrowed database', () => {
  test('names the orchestration transaction and the tables it touched, at the transaction\'s own line', async () => {
    const failing: FillStateDatabase = {
      graphContract: database.graphContract,
      transaction: async () => {
        throw new Error('boom: connection closed');
      },
    };
    const caught = await expectAsyncError(() => writeOrchestration(failing, tx => advanceUnitIn(tx, { unitId: 'unit-a', event: { type: 'admit', at: NOW, generation: 1 } })));
    expect(caught.message).toContain('orchestration metadata failed on node, edge, assertion: boom: connection closed');
    expect(caught.message.startsWith(fileURLToPath(new URL('../src/graph/fill-orchestration.ts', import.meta.url)))).toBe(true);
    const line = Number(/fill-orchestration\.ts:(\d+):\d+:/.exec(caught.message)![1]);
    const source = await Bun.file(fileURLToPath(new URL('../src/graph/fill-orchestration.ts', import.meta.url))).text();
    expect(source.split('\n')[line - 1]).toContain('here()');
  });
});

test('a repository-free fill completion invalidates the store revision without another graph publication', async () => {
  const owner = await createTestDatabaseOwner();
  try {

    await createRun(owner, { runId: 'repository-free', product: 'empty-product', at: NOW });
    const before = await readStoreStamp(owner);
    expect(await hasSuccessfulFill(owner, 'empty-product')).toBe(false);
    // A fill can finish after its final publication. No node, operation or publication changes here.
    await advanceRun(owner,{runId:'repository-free',event:{type:'plan',configuration:'digest',at:NOW+1}});
    await advanceRun(owner,{runId:'repository-free',event:{type:'start',stages:1,at:NOW+2}});
    await advanceRun(owner,{runId:'repository-free',event:{type:'complete',evidence:settled,at:NOW+3}});
    expect(await hasSuccessfulFill(owner, 'empty-product')).toBe(true);
    const after = await readStoreStamp(owner);
    expect(after).not.toBe(before);
    expect(await readStoreStamp(owner)).toBe(after);
  } finally { await owner.close(); }
}, 15_000);

test('generation identities and replacement links live in the ordinary graph', async () => {
  const current = await readUnit(database, 'unit-replaced-fence');
  expect(current?.generation).toBe(2);
  expect((await readUnitGeneration(database,'unit-replaced-fence',1))?.state).toBe('stale');
  await database.transaction('snapshot',async tx=>{
    const first=await readUnitGraphUidIn(tx,'unit-replaced-fence',1),second=await readUnitGraphUidIn(tx,'unit-replaced-fence',2);
    expect(first).not.toBe(second);expect(first?.[14]).toBe('7');expect(second?.[14]).toBe('7');
    const tables=await tx.query<{name:string}>("SELECT tablename AS name FROM pg_tables WHERE schemaname=current_schema() AND tablename IN ('fill_chain','fill_run','fill_unit','fill_unit_generation','fill_transition')");
    expect(tables.rows).toEqual([]);
    const links=await tx.query<{count:string}>("SELECT count(*)::text AS count FROM edge e JOIN entity k ON k.id=e.entity_id JOIN node a ON a.id=e.from_node JOIN node b ON b.id=e.to_node WHERE k.name='system.unit-replacement' AND a.uid=$1::uuid AND b.uid=$2::uuid",[first,second]);
    expect(links.rows[0]?.count).toBe('1');
  });
});


test('a malformed attempt cannot enter the typed graph state and the prior record survives', async () => {
  const unitId = 'unit-malformed-attempt';
  await runningUnit(unitId);
  const before = await readUnit(database, unitId);
  await expect(database.transaction('write', async tx => {
    const uid = await readUnitGraphUidIn(tx, unitId, 1);
    if (uid === undefined) throw new Error('fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', uid, { attempt: 'one' });
  })).rejects.toThrow();
  expect(await readUnit(database, unitId)).toEqual(before);
});

// ------------------------------------------------------------------------------------------------
// A published generation outlives the run that published it (ALX-2098, madarch-47vw.10)
// ------------------------------------------------------------------------------------------------

/**
 * A published generation is not an attempt of its run still in flight: it is the immutable record of what that run
 * published, and the invalidate that marks it stale and links its replacement is its only outgoing transition. A run
 * that published a unit and then ended `failed` or `cancelled` must not freeze every later fill on that unit, while a
 * generation the run left live keeps taking nothing but the cancel the run's own end would send (madarch-47vw.10,
 * decision 0027).
 */

/** A unit published under a run of its own, planned and started the way the fill goes: nothing of it is a fixture shortcut. */
async function publishedUnderRun(unitId: string): Promise<string> {
  const runId = `run-of-${unitId}`;
  await createRun(database, { runId, product: `product-of-${unitId}`, at: NOW });
  expect((await advanceRun(database, { runId, event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } })).ok).toBe(true);
  expect((await advanceRun(database, { runId, event: { type: 'start', at: NOW + 2, stages: 1 } })).ok).toBe(true);
  await createUnit(database, { unitId, product: `product-of-${unitId}`, runId, stageId: 'inventory', scopeKey: 'src', inputsDigest: 'digest-1', retries: 2, at: NOW });
  expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 3, generation: 1 } }))).ok).toBe(true);
  expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 4, generation: 1, fence: 1 } }))).ok).toBe(true);
  const published = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'complete', at: NOW + 5, generation: 1, fence: 1 } }));
  expect(published.ok).toBe(true);
  return runId;
}

/** Ends the run the named way the fill's own paths end it: a process that ended, or a person who stopped it. */
async function endRun(runId: string, ended: 'failed' | 'cancelling' | 'cancelled'): Promise<void> {
  if (ended === 'failed') {
    expect((await advanceRun(database, { runId, event: { type: 'fail', at: NOW + 6, cause: 'process-ended', detail: 'the process that ran this fill ended after it published' } })).ok).toBe(true);
    return;
  }
  expect((await advanceRun(database, { runId, event: { type: 'cancel', at: NOW + 6, cause: 'the person stopped the run' } })).ok).toBe(true);
  if (ended === 'cancelled') expect((await advanceRun(database, { runId, event: { type: 'drained', at: NOW + 7, evidence: settled } })).ok).toBe(true);
}

describe('a published generation under a run that ended', () => {
  // The store's own guard, before the fix at src/graph/fill-state.ts:584 answered every one of these with
  // `fill-unit/no-transition` ("the run ... is failed, which revoked the authority of the units it planned");
  // a published generation has no other outgoing transition, so the unit could never move again.
  for (const ended of ['failed', 'cancelling', 'cancelled'] as const) {
    test(`a ${ended} run's published generation is invalidated and replaced under the next run`, async () => {
      const unitId = `unit-published-${ended}`;
      const runId = await publishedUnderRun(unitId);
      await endRun(runId, ended);
      expect(await readUnit(database, unitId)).toMatchObject({ generation: 1, runId, state: 'published', publishedAt: NOW + 5 });

      // The run that replaces the publication is the run the step stands under: the run that published it has ended,
      // and an ended run marks nothing stale, so the invalidate names a later run that still stands (ALX-2098).
      const nextRun = `run-next-${ended}`;
      await createRun(database, { runId: nextRun, product: `product-of-${unitId}`, at: NOW + 8 });
      const invalidated = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, actingRunId: nextRun, event: { type: 'invalidate', at: NOW + 8, replacement: 2, cause: 'the inputs this unit stands on moved' } }));
      expect(invalidated.ok).toBe(true);
      if (!invalidated.ok) return;
      expect(invalidated.record).toMatchObject({ unitId, runId, generation: 1, state: 'stale', staleAt: NOW + 8, publishedAt: NOW + 5 });
      expect(invalidated.record.context.replacedBy).toBe(2);

      const replaced = await writeOrchestration(database, tx => replaceStaleGenerationIn(tx, { unitId, runId: nextRun, inputsDigest: 'digest-2', retries: 2, at: NOW + 9 }));
      expect(replaced.ok).toBe(true);
      if (!replaced.ok) return;
      expect(replaced.record).toMatchObject({ unitId, runId: nextRun, generation: 2, state: 'planned', inputsDigest: 'digest-2', publishedAt: null, staleAt: null });
      expect(replaced.record.context.replacedBy).toBeNull();

      // The generation the first run published stays its immutable record, pointed at its replacement.
      expect(await readUnitGeneration(database, unitId, 1)).toEqual(invalidated.record);
      // And the unit's current generation is the replacement, never the record it replaced.
      expect((await readUnit(database, unitId))?.generation).toBe(2);
    }, 15_000);
  }

  test('a publication is marked stale only under a run that still stands', async () => {
    const unitId = 'unit-published-authority';
    const runId = await publishedUnderRun(unitId);
    await endRun(runId, 'cancelled');
    const published = await readUnit(database, unitId);

    // No acting run named: the step stands under the run of the generation, which has ended itself.
    const unnamed = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'invalidate', at: NOW + 8, replacement: 2, cause: 'the inputs moved' } }));
    expect(unnamed.ok).toBe(false);
    if (unnamed.ok) return;
    expect(unnamed.refusal.code).toBe('fill-unit/no-transition');
    expect(unnamed.refusal.reason).toContain(`the run "${runId}" that would mark unit "${unitId}" generation 1 stale stands cancelled`);
    expect(unnamed.refusal.reason).toContain('a run that ended marks nothing stale');

    // The run that would invalidate it has ended itself: a fill that was cancelled mid-read marks nothing stale.
    for (const ended of ['cancelling', 'cancelled', 'failed'] as const) {
      const acting = `run-acting-${ended}`;
      await createRun(database, { runId: acting, product: `product-of-${unitId}`, at: NOW });
      expect((await advanceRun(database, { runId: acting, event: ended === 'failed' ? { type: 'fail', at: NOW + 6, cause: 'process-ended', detail: 'the process that ran this fill ended' } : { type: 'cancel', at: NOW + 6, cause: 'the person stopped the run' } })).ok).toBe(true);
      if (ended === 'cancelled') expect((await advanceRun(database, { runId: acting, event: { type: 'drained', at: NOW + 7, evidence: settled } })).ok).toBe(true);
      const refused = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, actingRunId: acting, event: { type: 'invalidate', at: NOW + 10, replacement: 2, cause: 'the inputs moved' } }));
      expect(refused.ok).toBe(false);
      if (refused.ok) continue;
      expect(refused.refusal.code).toBe('fill-unit/no-transition');
      expect(refused.refusal.reason).toContain(`the run "${acting}" that would mark unit "${unitId}" generation 1 stale stands ${ended}`);
    }
    // Not one of them marked it stale: the publication stays its record.
    expect(await readUnit(database, unitId)).toEqual(published);
    expect(await readUnitGeneration(database, unitId, 2)).toBeNull();

    // A later run that stands invalidates it, and a later run that has ended opens no generation over it either.
    const nextRun = `run-next-${unitId}`;
    await createRun(database, { runId: nextRun, product: `product-of-${unitId}`, at: NOW + 12 });
    const invalidated = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, actingRunId: nextRun, event: { type: 'invalidate', at: NOW + 12, replacement: 2, cause: 'the inputs moved' } }));
    expect(invalidated.ok).toBe(true);
    if (!invalidated.ok) return;
    expect(invalidated.record).toMatchObject({ unitId, runId, generation: 1, state: 'stale', publishedAt: NOW + 5 });
    expect(invalidated.record.context.replacedBy).toBe(2);

    const endedRun = `run-ended-replacement-${unitId}`;
    await createRun(database, { runId: endedRun, product: `product-of-${unitId}`, at: NOW + 13 });
    expect((await advanceRun(database, { runId: endedRun, event: { type: 'cancel', at: NOW + 13, cause: 'the person stopped the run' } })).ok).toBe(true);
    expect((await advanceRun(database, { runId: endedRun, event: { type: 'drained', at: NOW + 14, evidence: settled } })).ok).toBe(true);
    const refusedReplacement = await writeOrchestration(database, tx => replaceStaleGenerationIn(tx, { unitId, runId: endedRun, inputsDigest: 'digest-2', retries: 2, at: NOW + 15 }));
    expect(refusedReplacement.ok).toBe(false);
    if (refusedReplacement.ok) return;
    expect(refusedReplacement.refusal.code).toBe('fill-unit/no-transition');
    expect(refusedReplacement.refusal.reason).toContain(`the run "${endedRun}" that would open generation 2 of unit "${unitId}" stands cancelled`);
    expect(await readUnitGeneration(database, unitId, 2)).toBeNull();
    expect(await readUnit(database, unitId)).toEqual(invalidated.record);
  }, 15_000);

  test('a failed run\'s live generation still refuses the invalidate and takes the cancel', async () => {
    const unitId = 'unit-live-planned-failed';
    const runId = `run-of-${unitId}`;
    await createRun(database, { runId, product: `product-of-${unitId}`, at: NOW });
    expect((await advanceRun(database, { runId, event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } })).ok).toBe(true);
    expect((await advanceRun(database, { runId, event: { type: 'start', at: NOW + 2, stages: 1 } })).ok).toBe(true);
    await createUnit(database, { unitId, product: `product-of-${unitId}`, runId, stageId: 'inventory', scopeKey: 'src', inputsDigest: 'digest-1', retries: 2, at: NOW });
    await endRun(runId, 'failed');

    const refused = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'invalidate', at: NOW + 8, replacement: 2, cause: 'the inputs moved' } }));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.refusal.code).toBe('fill-unit/no-transition');
    expect(refused.refusal.reason).toContain('which revoked the authority of the units it planned');
    expect(refused.refusal.reason).toContain('is failed');
    expect(refused.record.state).toBe('planned');

    const cancelled = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'cancel', at: NOW + 9, cause: `run "${runId}" ended without publishing generation 1` } }));
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.record.state).toBe('cancelled');
  }, 15_000);

  test('a cancelling run\'s running generation still refuses the invalidate and the block, and takes the cancel', async () => {
    const unitId = 'unit-live-running-cancelling';
    const runId = `run-of-${unitId}`;
    await createRun(database, { runId, product: `product-of-${unitId}`, at: NOW });
    expect((await advanceRun(database, { runId, event: { type: 'plan', at: NOW + 1, configuration: 'sha256:configuration' } })).ok).toBe(true);
    expect((await advanceRun(database, { runId, event: { type: 'start', at: NOW + 2, stages: 1 } })).ok).toBe(true);
    await createUnit(database, { unitId, product: `product-of-${unitId}`, runId, stageId: 'inventory', scopeKey: 'src', inputsDigest: 'digest-1', retries: 2, at: NOW });
    expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at: NOW + 3, generation: 1 } }))).ok).toBe(true);
    expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: NOW + 4, generation: 1, fence: 1 } }))).ok).toBe(true);
    await endRun(runId, 'cancelling');

    for (const event of [
      { type: 'invalidate', at: NOW + 8, replacement: 2, cause: 'the inputs moved' },
      { type: 'block', at: NOW + 8, generation: 1, fence: 1, reason: 'the attempt was cancelled' },
    ] as const) {
      const refused = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event }));
      expect(refused.ok).toBe(false);
      if (refused.ok) continue;
      expect(refused.refusal.code).toBe('fill-unit/no-transition');
      expect(refused.refusal.reason).toContain('which revoked the authority of the units it planned');
      expect(refused.refusal.reason).toContain('is cancelling');
    }
    expect((await readUnit(database, unitId))?.state).toBe('running');

    const cancelled = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'cancel', at: NOW + 9, cause: 'the person stopped the run' } }));
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.record.state).toBe('cancelled');
  }, 15_000);
});

/** A clock these cases move by hand: planning reads no real time. */
function handClock(start = NOW): { now(): number; advance(ms: number): void } {
  let current = start;
  return { now: () => current, advance: (ms: number) => { current += ms; } };
}

/** One fake stage: the units it plans now, and the facts it declares around them. */
function storeStage(id: string, options: { readonly units: () => readonly string[]; readonly produces?: readonly string[]; readonly consumes?: readonly string[] }): FillStage {
  return {
    id,
    version: 1,
    consumes: { required: (options.consumes ?? []).map(capability => ({ capability, scope: 'repository' as const })), optional: [] },
    produces: (options.produces ?? []).map(kind => ({ kind, schemaVersion: 1, scope: 'repository' as const })),
    configSchema: Type.Object({}),
    defaults: DEFAULT_STAGE_DEFAULTS,
    plan: () => ({ units: options.units().map(scope => ({ id: scope, scope })), coverage: 'planned' as const }),
    execute: () => ({ outcome: 'draft' as const }),
  };
}

/**
 * The orchestrator over this file's own database: the case's registry, a queue nothing here enqueues into, a graph that
 * answers nothing, and the pinned inputs one value the case moves.
 */
async function orchestratorOver(options: {
  registry: StageRegistry;
  product: string;
  commit: { value: string };
  clock: { now(): number };
  /** Runs before a unit's named inputs answer: a case cancels the run here, where the fill is still awaiting a read. */
  beforeInputs?: () => Promise<void> | void;
  guard?: HumanEditGuard;
}): Promise<{ orchestrator: FillOrchestrator; stop(): Promise<void> }> {
  await createOrchestratorSchema(database);
  const queue = await createPgBossQueue({ owner: database, supervise: false });
  const orchestrator = createOrchestrator({
    database,
    registry: options.registry,
    queue,
    queueName: 'fill-units',
    product: options.product,
    configuration: () => undefined,
    snapshot: () => ({ repository: 'example.com/acme/shop', defaultBranch: 'main', commit: options.commit.value, registryHash: 'sha256:registry' }),
    graph: () => ({ query: async () => [] }),
    inputs: async () => { await options.beforeInputs?.(); return { commit: options.commit.value }; },
    operations: fixtureOperations(database),
    clock: options.clock.now,
    limits: DEFAULT_ORCHESTRATOR_LIMITS,
    ...(options.guard === undefined ? {} : { guard: options.guard }),
  });
  return { orchestrator, stop: async () => { await queue.stop(); } };
}

/** Takes one planned generation of a unit the whole way to published, as a worker's attempt does. */
async function publishGeneration(unitId: string, generation: number, fence: number, at: number): Promise<void> {
  expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'admit', at, generation } }))).ok).toBe(true);
  expect((await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'start', at: at + 1, generation, fence } }))).ok).toBe(true);
  const published = await writeOrchestration(database, tx => advanceUnitIn(tx, { unitId, event: { type: 'complete', at: at + 2, generation, fence } }));
  expect(published.ok).toBe(true);
}

describe('a fill planning over what a failed run published', () => {
  test('the plan invalidates the published generation of the failed run and opens the next under itself', async () => {
    const product = 'product-replan-published';
    const commit = { value: 'a1b2c3d4' };
    const clock = handClock();
    const registry = new StageRegistry().register(storeStage('modules', { units: () => ['root'], produces: ['module-facts'] }));
    const { orchestrator, stop } = await orchestratorOver({ registry, product, commit, clock });
    try {
      await createRun(database, { runId: 'run-published-1', product, at: clock.now() });
      const first = await planRun(orchestrator, { runId: 'run-published-1' });
      expect(first.outcome).toBe('planned');
      if (first.outcome !== 'planned') return;
      expect(first.units.map(unit => ({ unitId: unit.unitId, generation: unit.generation, state: unit.state }))).toEqual([{ unitId: 'modules/root', generation: 1, state: 'planned' }]);

      await publishGeneration('modules/root', 1, 1, clock.now() + 10);
      expect((await advanceRun(database, { runId: 'run-published-1', event: { type: 'fail', at: clock.now() + 20, cause: 'process-ended', detail: 'the process that ran this fill ended after it published' } })).ok).toBe(true);

      // The named inputs moved: the published generation's cache key moved with them, so it is replaced, not inherited.
      commit.value = 'b2c3d4e5';
      await createRun(database, { runId: 'run-published-2', product, at: clock.now() + 30 });
      const second = await planRun(orchestrator, { runId: 'run-published-2' });
      // Before the fix this answered `refused` / `fill-unit/no-transition`: "the run of unit "modules/root" generation 1
      // is failed, which revoked the authority of the units it planned, so "invalidate" is not taken".
      expect(second.outcome).toBe('planned');
      if (second.outcome !== 'planned') return;
      expect(second.units.map(unit => ({ unitId: unit.unitId, generation: unit.generation, state: unit.state, created: unit.created }))).toEqual([{ unitId: 'modules/root', generation: 2, state: 'planned', created: true }]);
      expect(second.reused).toEqual([]);

      expect(await readUnit(database, 'modules/root')).toMatchObject({ generation: 2, runId: 'run-published-2', state: 'planned' });
      const stale = await readUnitGeneration(database, 'modules/root', 1);
      expect(stale).toMatchObject({ generation: 1, runId: 'run-published-1', state: 'stale', publishedAt: clock.now() + 12 });
      expect(stale?.context.replacedBy).toBe(2);
    } finally { await stop(); }
  }, 60_000);

  test('the staleness sweep invalidates a published generation of the failed run that this run\'s publication reached', async () => {
    const product = 'product-replan-sweep';
    const commit = { value: 'c1d2e3f4' };
    const clock = handClock();
    let overviewUnits: readonly string[] = ['product'];
    const registry = new StageRegistry()
      .register(storeStage('sweep-modules', { units: () => ['root'], produces: ['module-facts'] }))
      .register(storeStage('sweep-overview', { units: () => overviewUnits, consumes: ['module-facts'] }));
    const { orchestrator, stop } = await orchestratorOver({ registry, product, commit, clock });
    try {
      await createRun(database, { runId: 'run-sweep-1', product, at: clock.now() });
      const first = await planRun(orchestrator, { runId: 'run-sweep-1' });
      expect(first.outcome).toBe('planned');
      if (first.outcome !== 'planned') return;
      expect(first.units.map(unit => unit.unitId)).toEqual(['sweep-modules/root', 'sweep-overview/product']);

      await publishGeneration('sweep-overview/product', 1, 1, clock.now() + 10);
      expect((await advanceRun(database, { runId: 'run-sweep-1', event: { type: 'fail', at: clock.now() + 20, cause: 'process-ended', detail: 'the process that ran this fill ended after it published' } })).ok).toBe(true);

      // The overview stage finds nothing to plan this time, so its published generation is left for the sweep.
      overviewUnits = [];
      commit.value = 'd2e3f4a5';
      await createRun(database, { runId: 'run-sweep-2', product, at: clock.now() + 30 });
      const second = await planRun(orchestrator, { runId: 'run-sweep-2' });
      expect(second.outcome).toBe('planned');
      if (second.outcome !== 'planned') return;
      expect(second.units.map(unit => ({ unitId: unit.unitId, generation: unit.generation }))).toEqual([{ unitId: 'sweep-modules/root', generation: 2 }]);

      // What run 2 publishes is the change that reaches the overview's published generation over the graph's edges.
      await publishGeneration('sweep-modules/root', 2, 0, clock.now() + 40);
      const sweep = await invalidateStaleUnits(orchestrator, { runId: 'run-sweep-2' });
      // Before the fix the sweep answered the same `fill-unit/no-transition` refusal for "overview/product".
      expect(sweep.refused).toEqual([]);
      expect(sweep.invalidated.map(unit => ({ unitId: unit.unitId, generation: unit.generation, replacement: unit.replacement }))).toEqual([{ unitId: 'sweep-overview/product', generation: 1, replacement: 2 }]);
      expect(sweep.invalidated[0]!.cause).toContain('the change this run published reached it');

      const stale = await readUnitGeneration(database, 'sweep-overview/product', 1);
      expect(stale).toMatchObject({ generation: 1, runId: 'run-sweep-1', state: 'stale' });
      expect(stale?.context.replacedBy).toBe(2);
      expect(await readUnit(database, 'sweep-overview/product')).toMatchObject({ generation: 2, runId: 'run-sweep-2', state: 'planned' });
      // The run's own published generation is fresh against the commit it published on, so the sweep leaves it.
      expect(await readUnit(database, 'sweep-modules/root')).toMatchObject({ generation: 2, runId: 'run-sweep-2', state: 'published' });
    } finally { await stop(); }
  }, 60_000);
});

/**
 * A cancellation that lands while the fill waits on a read (ALX-2098, madarch-47vw.10). The queued fill role can
 * process Stop while a planning or sweeping step is still awaiting its read, and the step then resumes on a run that
 * has already ended. Each write that marks a publication stale and each write that opens its replacement re-reads the
 * acting run inside its own transaction, so what a cancelled run read before its cancellation marks nothing stale and
 * opens nothing under itself.
 */
describe('a cancellation that lands while the fill awaits a read', () => {
  test('the staleness sweep leaves its own publication in place', async () => {
    const product = 'product-sweep-cancelled';
    const commit = { value: 'e1f2a3b4' };
    const clock = handClock();
    const registry = new StageRegistry().register(storeStage('sweep-own', { units: () => ['root'], produces: ['own-facts'] }));
    const runId = 'run-sweep-cancelled';
    let cancelDuringReads = false;
    const cancelled: string[] = [];
    let orchestrator!: FillOrchestrator;
    const opened = await orchestratorOver({
      registry, product, commit, clock,
      beforeInputs: async () => {
        if (!cancelDuringReads) return;
        cancelDuringReads = false;
        const outcome = await cancelRun(orchestrator, { runId, cause: 'the person stopped the run' });
        cancelled.push(outcome.run.state);
      },
    });
    orchestrator = opened.orchestrator;
    try {
      await createRun(database, { runId, product, at: clock.now() });
      expect((await planRun(orchestrator, { runId })).outcome).toBe('planned');
      await publishGeneration('sweep-own/root', 1, 1, clock.now() + 10);
      const published = await readUnit(database, 'sweep-own/root');
      expect(published).toMatchObject({ generation: 1, runId, state: 'published' });

      // The inputs moved, so the sweep finds its own publication stale — and the cancellation lands while it reads them.
      commit.value = 'f2a3b4c5';
      cancelDuringReads = true;
      const sweep = await invalidateStaleUnits(orchestrator, { runId });
      expect(cancelled).toEqual(['cancelled']);
      expect(sweep.invalidated).toEqual([]);
      expect(sweep.refused.map(unit => ({ unitId: unit.unitId, code: unit.code }))).toEqual([{ unitId: 'sweep-own/root', code: 'fill-unit/no-transition' }]);
      expect(sweep.refused[0]!.reason).toContain(`the run "${runId}" that would mark unit "sweep-own/root" generation 1 stale stands cancelled`);

      // Generation 1 stands published, and no generation was opened under the cancelled run.
      expect(await readUnit(database, 'sweep-own/root')).toEqual(published);
      expect(await readUnitGeneration(database, 'sweep-own/root', 2)).toBeNull();
      expect((await readRun(database, runId))?.state).toBe('cancelled');
    } finally { await opened.stop(); }
  }, 60_000);

  test('planning over a failed run\'s publication writes nothing under the cancelled run', async () => {
    const product = 'product-plan-cancelled';
    const commit = { value: 'a1b2c3d4' };
    const clock = handClock();
    const registry = new StageRegistry().register(storeStage('replan', { units: () => ['root'], produces: ['replan-facts'] }));
    let cancelDuringReads = false;
    const cancelled: string[] = [];
    let orchestrator!: FillOrchestrator;
    const opened = await orchestratorOver({
      registry, product, commit, clock,
      beforeInputs: async () => {
        if (!cancelDuringReads) return;
        cancelDuringReads = false;
        const outcome = await cancelRun(orchestrator, { runId: 'run-plan-cancelled-2', cause: 'the person stopped the run' });
        cancelled.push(outcome.run.state);
      },
    });
    orchestrator = opened.orchestrator;
    try {
      await createRun(database, { runId: 'run-plan-cancelled-1', product, at: clock.now() });
      expect((await planRun(orchestrator, { runId: 'run-plan-cancelled-1' })).outcome).toBe('planned');
      await publishGeneration('replan/root', 1, 1, clock.now() + 10);
      expect((await advanceRun(database, { runId: 'run-plan-cancelled-1', event: { type: 'fail', at: clock.now() + 20, cause: 'process-ended', detail: 'the process that ran this fill ended after it published' } })).ok).toBe(true);
      const published = await readUnit(database, 'replan/root');

      // Run 2 plans over that publication with a moved cache key, and its cancellation lands while it reads the key.
      commit.value = 'b2c3d4e5';
      await createRun(database, { runId: 'run-plan-cancelled-2', product, at: clock.now() + 30 });
      cancelDuringReads = true;
      const second = await planRun(orchestrator, { runId: 'run-plan-cancelled-2' });
      expect(cancelled).toEqual(['cancelled']);
      expect(second.outcome).toBe('refused');
      if (second.outcome !== 'refused') return;
      expect(second.code).toBe('fill-unit/no-transition');
      expect(second.reason).toContain('could not be invalidated for run "run-plan-cancelled-2"');
      expect(second.reason).toContain('a run that ended marks nothing stale');

      // The publication of the failed run is what stands: nothing marked it stale, nothing replaced it.
      expect(await readUnit(database, 'replan/root')).toEqual(published);
      expect(await readUnitGeneration(database, 'replan/root', 2)).toBeNull();
      expect((await readRun(database, 'run-plan-cancelled-2'))?.state).toBe('cancelled');
    } finally { await opened.stop(); }
  }, 60_000);

  test('the human-edit guard leaves the publication it found in place', async () => {
    const product = 'product-guard-cancelled';
    const commit = { value: 'd4c3b2a1' };
    const clock = handClock();
    const registry = new StageRegistry().register(storeStage('guarded', { units: () => ['root'], produces: ['guarded-facts'] }));
    const runId = 'run-guard-cancelled';
    const checks: string[] = [];
    let orchestrator!: FillOrchestrator;
    const guard: HumanEditGuard = {
      check: async () => {
        const outcome = await cancelRun(orchestrator, { runId, cause: 'the person stopped the run' });
        checks.push(outcome.run.state);
        return 'conflict' as const;
      },
    };
    const opened = await orchestratorOver({ registry, product, commit, clock, guard });
    orchestrator = opened.orchestrator;
    try {
      await createRun(database, { runId, product, at: clock.now() });
      expect((await planRun(orchestrator, { runId })).outcome).toBe('planned');
      await publishGeneration('guarded/root', 1, 1, clock.now() + 10);
      const published = await readUnit(database, 'guarded/root');

      // A person's edit is reported, and the cancellation lands inside the check: the guard may mark nothing stale.
      const pass = await schedulerPass(orchestrator, { runId });
      expect(checks).toEqual(['cancelled']);
      expect(pass.guarded).toEqual(['guarded']);
      expect(pass.refused.map(unit => ({ unitId: unit.unitId, code: unit.code }))).toEqual([{ unitId: 'guarded/root', code: 'fill-unit/no-transition' }]);
      expect(pass.refused[0]!.reason).toContain(`the run "${runId}" that would mark unit "guarded/root" generation 1 stale stands cancelled`);

      // The generation stays published rather than going stale with no replacement.
      expect(await readUnit(database, 'guarded/root')).toEqual(published);
      expect(await readUnitGeneration(database, 'guarded/root', 2)).toBeNull();
    } finally { await opened.stop(); }
  }, 60_000);
});
