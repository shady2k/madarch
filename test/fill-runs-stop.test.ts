/**
 * The run history is read from the graph, and a stop pressed on an api that did not start the run is answered from the
 * store (ALX-2160): a listing of many runs reads no run's trace and each run's selection once, the named run — the run's
 * own page — shares its one live index with the status answer beside it, and a stop without `?run=` after a restart ends
 * the run the product's chain holds — a paused one by cancelling it, a running one by the control the fill role's own poll
 * takes — and frees it for the next fill.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { createTestDatabaseOwner } from './test-database.js';
import { advanceChainIn, advanceRun, createRun, fillEdge, openChainIn, putFillVertexIn, readProductFillState, readRun, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { appendProgress, readRunControl, readRunPublicationFacts, recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { readKindAssertions } from '../src/graph/records.js';
import { newUid } from '../src/graph/uid.js';
import { createUnit } from './fill-unit-fixture.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { takeRunControl } from '../src/knowledge/fill-role.js';
import { cancelRun, startRun } from '../src/fill/orchestrator.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import type { FillStateDatabase } from '../src/graph/fill-state.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { SqlExecutor } from '../src/sql-driver.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

/** One OTLP span line, as the fill's own trace writes it. */
const span = (spanId: string, name = 'fill.unit'): string => JSON.stringify({
  traceId: 'run', spanId, name, startTimeUnixNano: '1000000', endTimeUnixNano: '2000000', attributes: [],
});

/**
 * A product shaped around one store folder, so its reads reach the fixture's runs and its trace folder: the graph is the
 * test's own owner, and the store folder is the one `productStoreFolder` derives from the product's name.
 */
function productOver(work: string, name: string, fields: Record<string, unknown> = {}): { product: KnowledgeProduct; store: string } {
  const productFolder = join(work, name);
  mkdirSync(productFolder, { recursive: true });
  const store = productStoreFolder(productFolder, join(work, 'knowledge'));
  mkdirSync(storeDatabasePath(store), { recursive: true });
  mkdirSync(join(store, 'traces'), { recursive: true });
  const product = Object.create(KnowledgeProduct.prototype) as KnowledgeProduct;
  Object.assign(product, {
    listeners: new Set(), revision: 0,
    options: { productFolder, storeRoot: join(work, 'knowledge') },
    open: async () => owner,
    openStore: async () => owner,
    fillDatabase: async () => owner as unknown as FillStateDatabase,
    product: () => ({ name }),
    fill: { state: 'idle' }, writer: { state: 'idle', units: [] },
    ...fields,
  });
  return { product, store };
}

/**
 * One fill of a fixture product, holding a unit that published its facts: the chain follows it, and the pages it rewrote
 * stay whatever a press ends it by (ALX-2160).
 */
async function startedFill(product: string, runId: string, at: number): Promise<void> {
  await writeOrchestration(owner, (tx) => openChainIn(tx, { product, at }));
  await createRun(owner, { runId, product, at });
  await writeOrchestration(owner, (tx) => advanceChainIn(tx, { product, event: { type: 'start', runId, at: at + 1 } }));
  await advanceRun(owner, { runId, event: { type: 'plan', at: at + 2, configuration: 'fixture' } });
  await advanceRun(owner, { runId, event: { type: 'start', at: at + 3, stages: 1 } });
  await createUnit(owner, { unitId: `${runId}-unit`, product, runId, stageId: 'fixture-stage', scopeKey: `${runId}-scope`, inputsDigest: 'fixture', retries: 0, at: at + 4 });
  await writeOrchestration(owner, (tx) => recordUnitPlanIn(tx, { unitId: `${runId}-unit`, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: `${runId}-scope`, stagePosition: 0, planPosition: 0, at: at + 4 }));
  await owner.transaction('write', async (tx) => {
    const unitUid = await readUnitGraphUidIn(tx, `${runId}-unit`, 1);
    if (unitUid === undefined) throw new Error('the fixture unit is absent');
    await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'published', published_at: at + 5, produced: 7 });
    const operationUid = newUid();
    await putFillVertexIn(tx, 'system.operation', operationUid, { key: 'complete', digest: 'fixture' }, [
      fillEdge('system.operation-unit', 'system.operation', operationUid, 'system.unit', unitUid),
    ]);
  });
}

/** What nothing holds: the evidence a drained pause and a settled run are written with. */
const NOTHING_LEFT = { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false };

/** The fill paused after its work drained: its role's poll ended with the pause, so nothing reads a control for it. */
async function drainedPause(runId: string, at: number): Promise<void> {
  await advanceRun(owner, { runId, event: { type: 'pause', at } });
  await advanceRun(owner, { runId, event: { type: 'drain', at: at + 1, evidence: NOTHING_LEFT } });
}

/** The `/api/status` poll, as the server makes it: the product reads the store's fill into this process's state. */
const pollStoreFill = async (product: KnowledgeProduct): Promise<void> => await (product as unknown as { followStoreFill(): Promise<void> }).followStoreFill();

/** The fill state this product answers with, as `/api/status` reports it. */
const fillOf = (product: KnowledgeProduct): unknown => (product as unknown as { fill: unknown }).fill;

/** The owner a product's reads pass through, recording every query that reads a run's selection (ALX-2160). */
function recordingOwner(): { owner: DatabaseOwner; selections: string[] } {
  const selections: string[] = [];
  const transaction: DatabaseOwner['transaction'] = (kind, work) => owner.transaction(kind, tx => {
    const query: SqlExecutor['query'] = (sql, values) => {
      // The kind is a parameter of the query, never part of its text: its entries' edges, then the entries themselves.
      const named = (values as readonly unknown[] | undefined)?.find((value) => typeof value === 'string' && value.startsWith('system.run-selection'));
      if (named !== undefined) selections.push(named === 'system.run-selection-run' ? 'edges' : 'entries');
      return tx.query(sql, values);
    };
    return work(new Proxy(tx, { get: (target, property, receiver) => property === 'query' ? query : Reflect.get(target, property, receiver) }));
  });
  return { owner: new Proxy(owner, { get: (target, property, receiver) => property === 'transaction' ? transaction : Reflect.get(target, property, receiver) }), selections };
}

/** Every run of the fixture product that holds a control action, with that action. */
async function controls(): Promise<{ runId: string; action: unknown }[]> {
  const rows = await owner.transaction('snapshot', async (tx) => readKindAssertions(tx, 'vertex', 'system.run', ['run_name', 'control_action'], { contract: owner.graphContract }));
  return rows.filter((row) => row.values['control_action'] !== undefined).map((row) => ({ runId: String(row.values['run_name']), action: row.values['control_action'] }));
}

test('a listing names the history from the graph and reads no run\'s trace', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-listing-'));
  try {
    const name = 'listing-shop';
    const { product, store } = productOver(work, name, { fill: { state: 'running' }, fillRunId: 'live' });
    for (const [runId, at] of [['archive', 1000], ['unreadable', 2000], ['live', 3000]] as const) {
      await createRun(owner, { runId, product: name, at });
      await advanceRun(owner, { runId, event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
      await advanceRun(owner, { runId, event: { type: 'start', at: at + 2, stages: 1 } });
      // A unit is identified by its product, stage and scope: each run's fixture unit keeps a scope of its own.
      await createUnit(owner, { unitId: `${runId}-unit`, product: name, runId, stageId: 'fixture-stage', scopeKey: `${runId}-scope`, inputsDigest: 'fixture', retries: 0, at: at + 3 });
      await writeOrchestration(owner, (tx) => recordUnitPlanIn(tx, { unitId: `${runId}-unit`, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: `${runId}-scope`, stagePosition: 0, planPosition: 0, at: at + 3 }));
    }
    // The archive run published one unit with seven facts: the listing states the run's own numbers without its trace.
    await owner.transaction('write', async (tx) => {
      const unitUid = await readUnitGraphUidIn(tx, 'archive-unit', 1);
      if (unitUid === undefined) throw new Error('the fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'published', published_at: 1010, produced: 7 });
      const operationUid = newUid();
      await putFillVertexIn(tx, 'system.operation', operationUid, { key: 'complete', digest: 'fixture' }, [
        fillEdge('system.operation-unit', 'system.operation', operationUid, 'system.unit', unitUid),
      ]);
    });
    // A blocked generation keeps the reason it was blocked for, and a history page still states it.
    await owner.transaction('write', async (tx) => {
      const unitUid = await readUnitGraphUidIn(tx, 'unreadable-unit', 1);
      if (unitUid === undefined) throw new Error('the fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'blocked' });
    });
    await appendProgress(owner, { runId: 'unreadable', at: 2010, stage: 'fixture-stage', unitId: 'unreadable-unit', generation: 1, kind: 'unit-blocked', summary: 'the unit is blocked: the fixture says so' });
    // The archive is readable; the live one grows as a fill runs; the third cannot be parsed at all, so a reader of it
    // fails by its own file and line.
    writeFileSync(join(store, 'traces', 'archive.jsonl'), span('a1') + '\n' + span('a2') + '\n');
    writeFileSync(join(store, 'traces', 'live.jsonl'), span('l1') + '\n' + span('l2') + '\n');
    writeFileSync(join(store, 'traces', 'unreadable.jsonl'), 'this line is not a span\n');

    // The listing: every run, from the graph, and no trace file at all — a read of that third file would have thrown.
    const listed = await product.fillRuns();
    expect(listed.map((run) => run.runId)).toEqual(['live', 'unreadable', 'archive']);
    for (const run of listed) {
      expect(run.summary).toMatchObject({ spans: 0, steps: [], slowest: [] });
      // The wall clock is the run's own row, not a trace's span times: the fixture's spans all cover one millisecond.
      expect(run.summary?.wallMs).toBe(new Date(run.updatedAt).getTime() - new Date(run.startedAt).getTime());
    }
    const archive = listed.find((run) => run.runId === 'archive')!;
    expect(archive).toMatchObject({ state: 'running', publishedUnits: 1, records: 7, units: [{ unitId: 'archive-unit', status: 'published' }] });
    expect(listed.find((run) => run.runId === 'unreadable')?.units.find((unit) => unit.unitId === 'unreadable-unit'))
      .toMatchObject({ status: 'blocked', blockedBecause: 'the unit is blocked: the fixture says so' });

    // The run's own page reads its trace: the live one follows the bytes the fill appends, and the unreadable one fails.
    expect((await product.fillRuns('live'))[0]?.summary?.spans).toBe(2);
    appendFileSync(join(store, 'traces', 'live.jsonl'), span('l3') + '\n');
    expect((await product.fillRuns('live'))[0]?.summary?.spans).toBe(3);
    await expect(product.fillRuns('unreadable')).rejects.toThrow(`${join(store, 'traces', 'unreadable.jsonl')}:1: the trace line is not JSON`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);

test('a stop pressed on a restarted api ends the chain\'s run and frees the product', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-stop-'));
  try {
    const name = 'resumed-shop';
    // The fill another process continues: the chain follows it, and it published one unit whose facts stay.
    await writeOrchestration(owner, (tx) => openChainIn(tx, { product: name, at: 100 }));
    await createRun(owner, { runId: 'resumed', product: name, at: 100 });
    await writeOrchestration(owner, (tx) => advanceChainIn(tx, { product: name, event: { type: 'start', runId: 'resumed', at: 101 } }));
    await advanceRun(owner, { runId: 'resumed', event: { type: 'plan', at: 102, configuration: 'fixture' } });
    await advanceRun(owner, { runId: 'resumed', event: { type: 'start', at: 103, stages: 1 } });
    await createUnit(owner, { unitId: 'resumed-unit', product: name, runId: 'resumed', stageId: 'fixture-stage', scopeKey: 'resumed-scope', inputsDigest: 'fixture', retries: 0, at: 104 });
    await writeOrchestration(owner, (tx) => recordUnitPlanIn(tx, { unitId: 'resumed-unit', generation: 1, runId: 'resumed', stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: 'resumed-scope', stagePosition: 0, planPosition: 0, at: 104 }));
    await owner.transaction('write', async (tx) => {
      const unitUid = await readUnitGraphUidIn(tx, 'resumed-unit', 1);
      if (unitUid === undefined) throw new Error('the fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'published', published_at: 105, produced: 7 });
      const operationUid = newUid();
      await putFillVertexIn(tx, 'system.operation', operationUid, { key: 'complete', digest: 'fixture' }, [
        fillEdge('system.operation-unit', 'system.operation', operationUid, 'system.unit', unitUid),
      ]);
    });
    // A request pressed after it is the newest row of the history, and it must not be the run a stop ends.
    await createRun(owner, { runId: 'queued-next', product: name, at: 200 });
    const { product } = productOver(work, name);

    // The api restarted: it holds no promise of the run, and the first press only says what the run keeps.
    const asked = await product.stopRun();
    expect(asked).toMatchObject({ ok: false, status: 409 });
    if (asked.ok) throw new Error('the unconfirmed stop was accepted');
    expect(asked.message).toContain('1 page has already been rewritten');
    expect(await controls()).toEqual([]);
    expect((await readRun(owner, 'resumed'))?.state).toBe('running');

    // The confirmed press writes the stop for the chain's run, not for the newer request.
    expect(await product.stopRun({ confirm: true })).toMatchObject({ ok: true });
    expect(await controls()).toEqual([{ runId: 'resumed', action: 'stop' }]);

    // The fill role's own poll — the step `--role fill` takes every quarter second — reads that control and takes it on
    // the run it holds; the chain, the product and the published facts follow.
    const taken = await takeRunControl(
      { control: async (action) => await cancelRun({ database: owner, product: name, clock: Date.now, authority: new Map(), sink: undefined, operations: { setRunState: async () => undefined } }, { runId: 'resumed', cause: `the person ${action === 'stop' ? 'stopped' : 'paused'} the run` }) },
      async () => await readRunControl(owner, 'resumed'),
    );
    expect(taken).toBe('stop');
    expect((await readRun(owner, 'resumed'))?.state).toBe('cancelled');
    expect(await readRunPublicationFacts(owner, 'resumed')).toBe(7);
    expect((await readProductFillState(owner, name)).chain?.state).not.toBe('active');
    // The role's read consumed the control: the run holds none that a later step would read again.
    expect(await controls()).toEqual([{ runId: 'resumed', action: '' }]);
    expect((await readRun(owner, 'queued-next'))?.state).toBe('created');
    // The freed chain admits the next fill in the same process: no restart is needed to press again.
    expect(await startRun({ database: owner, product: name, clock: () => 300 } as unknown as Parameters<typeof startRun>[0], { runId: 'next-fill' })).toMatchObject({ ok: true });
    expect((await readProductFillState(owner, name)).chain).toMatchObject({ state: 'active', context: { activeRunId: 'next-fill' } });

    // A product whose chain follows no run has nothing to stop, whatever rows its history keeps: the newest request is
    // not taken for a fill nobody holds, and no control is written to it.
    await createRun(owner, { runId: 'queued-only', product: 'idle-shop', at: 400 });
    const idle = productOver(work, 'idle-shop').product;
    expect(await idle.stopRun({ confirm: true })).toMatchObject({ ok: false, status: 409 });
    expect(await controls()).toEqual([{ runId: 'resumed', action: '' }]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);

test('the run page and the status answer hold one live index of the active trace', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-index-'));
  try {
    const name = 'index-shop';
    await startedFill(name, 'indexed', 1000);
    const { product, store } = productOver(work, name);
    const lines = Array.from({ length: 20 }, (_, index) => span(`once-${index}`));
    writeFileSync(join(store, 'traces', 'indexed.jsonl'), `${lines.join('\n')}\n`);
    const folds = (calls: readonly unknown[][]): number => calls.filter(([text]) => typeof text === 'string' && text.includes('"once-')).length;

    // The run page and the status answer ask at once on a cold api: the store names one fill, so one index reads its trace.
    const parsed = spyOn(JSON, 'parse');
    try {
      const [status, page] = await Promise.all([product.runView(), product.fillRuns('indexed')]);
      expect(status).toMatchObject({ runId: 'indexed', state: 'running' });
      expect(page[0]?.summary).toEqual(status!);
      expect(folds(parsed.mock.calls), 'the trace lines folded once by the pair').toBe(lines.length);
    } finally { parsed.mockRestore(); }

    // The listing of the same history reads no line of that trace at all.
    const listed = spyOn(JSON, 'parse');
    try {
      expect((await product.fillRuns()).map((run) => run.runId)).toEqual(['indexed']);
      expect(folds(listed.mock.calls), 'the listing folded the live trace').toBe(0);
    } finally { listed.mockRestore(); }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);

test('a confirmed stop ends the paused run a status poll read back', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-paused-'));
  try {
    const name = 'paused-shop';
    await startedFill(name, 'paused-run', 1000);
    await drainedPause('paused-run', 1010);
    // A request pressed after the pause is the newest row of the history, and it is not the fill.
    await createRun(owner, { runId: 'pressed-next', product: name, at: 2000 });
    const { product, store } = productOver(work, name, { reader: { owner, seq: 0 } });
    writeFileSync(join(store, 'pause.json'), JSON.stringify({ fill: { state: 'paused', runId: 'paused-run', startedAt: new Date(1000).toISOString() }, writer: { state: 'paused', units: [] } }));

    // The api restarted and served `/api/status`: the paused run is this process's state now, and nothing holds it.
    await pollStoreFill(product);
    expect(fillOf(product)).toMatchObject({ state: 'paused', runId: 'paused-run' });

    // The first press keeps its two-step answer, and writes nothing.
    expect(await product.stopRun()).toMatchObject({ ok: false, status: 409 });
    expect((await readRun(owner, 'paused-run'))?.state).toBe('paused');

    // The confirmed press ends it in the store — not in this process's memory of a pause — and the pause goes with it.
    expect(await product.stopRun({ confirm: true })).toMatchObject({ ok: true });
    expect((await readRun(owner, 'paused-run'))?.state).toBe('cancelled');
    expect((await controls()).filter((held) => held.runId === 'paused-run'), 'a paused run takes no control').toEqual([]);
    expect(existsSync(join(store, 'pause.json'))).toBe(false);
    expect((await readProductFillState(owner, name)).chain?.state).not.toBe('active');
    expect(await readRunPublicationFacts(owner, 'paused-run')).toBe(7);
    expect((await readRun(owner, 'pressed-next'))?.state).toBe('created');
    // The freed chain admits the next fill in the same process: no restart is needed to press again.
    expect(await startRun({ database: owner, product: name, clock: () => 3000 } as unknown as Parameters<typeof startRun>[0], { runId: 'after-pause' })).toMatchObject({ ok: true });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);

test('a stop decides the run\'s state under the write lock, not the one it read', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-race-'));
  try {
    // The run drains between the press's read and the graph's write lock: the pause ends the fill role's poll, so the stop
    // is a cancellation there, never a control nobody reads.
    await startedFill('raced-shop', 'raced', 1000);
    await advanceRun(owner, { runId: 'raced', event: { type: 'pause', at: 1010 } });
    let drained = false;
    const racer = productOver(work, 'raced-shop', {
      fillDatabase: async () => {
        if (!drained) {
          drained = true;
          await advanceRun(owner, { runId: 'raced', event: { type: 'drain', at: 1011, evidence: NOTHING_LEFT } });
        }
        return owner as unknown as FillStateDatabase;
      },
    }).product;
    expect(await racer.controlFillRun('raced', 'stop')).toMatchObject({ ok: true });
    expect(drained).toBe(true);
    expect((await readRun(owner, 'raced'))?.state).toBe('cancelled');
    expect((await controls()).filter((held) => held.runId === 'raced')).toEqual([]);
    expect((await readProductFillState(owner, 'raced-shop')).chain?.state).not.toBe('active');
    expect(await readRunPublicationFacts(owner, 'raced')).toBe(7);

    // A run that ends before the lock takes no control at all: the press says so instead of writing to nobody.
    await startedFill('ended-shop', 'ended', 2000);
    let ended = false;
    const late = productOver(work, 'ended-shop', {
      fillDatabase: async () => {
        if (!ended) {
          ended = true;
          await advanceRun(owner, { runId: 'ended', event: { type: 'cancel', at: 2006, cause: 'the fixture ran it out' } });
        }
        return owner as unknown as FillStateDatabase;
      },
    }).product;
    expect(await late.controlFillRun('ended', 'stop')).toMatchObject({ ok: false, status: 409 });
    expect(ended).toBe(true);
    // The fixture's own cancellation left the run cancelling: nothing reads a control for a run that is leaving.
    expect((await readRun(owner, 'ended'))?.state).toBe('cancelling');
    expect((await controls()).filter((held) => held.runId === 'ended')).toEqual([]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);

test('a listing reads each run\'s selection once, one run after another', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-selection-'));
  try {
    const name = 'selection-shop';
    const selection = { selected: ['note'], order: ['note'] };
    for (const [runId, at] of [['older', 1000], ['newer', 2000], ['newest', 3000]] as const) {
      await createRun(owner, { runId, product: name, at, selection });
    }
    const recording = recordingOwner();
    const listed = productOver(work, name, { open: async () => recording.owner, openStore: async () => recording.owner }).product;
    expect((await listed.fillRuns()).map((run) => run.runId)).toEqual(['newest', 'newer', 'older']);
    // Two queries name each run's selection — its entries' edges and the entries — and the history holds three runs: a
    // listing reads each run's plan once, and reads one run's plan at a time (ALX-2160).
    expect(recording.selections).toEqual(['edges', 'entries', 'edges', 'entries', 'edges', 'entries']);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30_000);
