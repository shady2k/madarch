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
import { advanceChainIn, advanceRun, advanceRunIn, createRun, createRunIn, createUnitIn, fillEdge, openChainIn, putFillVertexIn, readProductFillState, readRun, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { appendProgress, readRunPublicationTotals, recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { readKindAssertions } from '../src/graph/records.js';
import { newUid } from '../src/graph/uid.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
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
  const storeRoot = join(work, 'knowledge');
  mkdirSync(productFolder, { recursive: true });
  const store = productStoreFolder(productFolder, storeRoot);
  mkdirSync(storeDatabasePath(store), { recursive: true });
  mkdirSync(join(store, 'traces'), { recursive: true });
  const product = new KnowledgeProduct({ productFolder, storeRoot });
  Object.assign(product, {
    open: async () => owner,
    openStore: async () => owner,
    fillDatabase: async () => owner as unknown as FillStateDatabase,
    product: () => ({ name, folder: productFolder }),
    ...fields,
  });
  return { product, store };
}

/**
 * One fill of a fixture product, holding a unit that published its facts: the chain follows it, and the pages it rewrote
 * stay whatever a press ends it by (ALX-2160).
 */
async function startedFill(product: string, runId: string, at: number): Promise<void> {
  await writeOrchestration(owner, async (tx) => {
    await openChainIn(tx, { product, at });
    await createRunIn(tx, { runId, product, at });
    await advanceChainIn(tx, { product, event: { type: 'start', runId, at: at + 1 } });
    await advanceRunIn(tx, { runId, event: { type: 'plan', at: at + 2, configuration: 'fixture' } });
    await advanceRunIn(tx, { runId, event: { type: 'start', at: at + 3, stages: 1 } });
    await createUnitIn(tx, { unitId: `${runId}-unit`, product, runId, stageId: 'fixture-stage', scopeKey: `${runId}-scope`, inputsDigest: 'fixture', retries: 0, at: at + 4 });
    await recordUnitPlanIn(tx, { unitId: `${runId}-unit`, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: `${runId}-scope`, stagePosition: 0, planPosition: 0, at: at + 4 });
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
    await writeOrchestration(owner, async (tx) => {
      for (const [runId, at] of [['archive', 1000], ['unreadable', 2000], ['live', 3000]] as const) {
        await createRunIn(tx, { runId, product: name, at });
        await advanceRunIn(tx, { runId, event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
        await advanceRunIn(tx, { runId, event: { type: 'start', at: at + 2, stages: 1 } });
        if (runId === 'live') continue;
        await createUnitIn(tx, { unitId: `${runId}-unit`, product: name, runId, stageId: 'fixture-stage', scopeKey: `${runId}-scope`, inputsDigest: 'fixture', retries: 0, at: at + 3 });
        await recordUnitPlanIn(tx, { unitId: `${runId}-unit`, generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'fixture-stage', scope: `${runId}-scope`, stagePosition: 0, planPosition: 0, at: at + 3 });
      }
      // The archive has a completion record alone; the blocked run keeps the reason its unit was blocked.
      const unitUid = await readUnitGraphUidIn(tx, 'archive-unit', 1);
      if (unitUid === undefined) throw new Error('the fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', unitUid, { state: 'published', published_at: 1010, produced: 7 });
      const operationUid = newUid();
      await putFillVertexIn(tx, 'system.operation', operationUid, { key: 'complete', digest: 'fixture' }, [
        fillEdge('system.operation-unit', 'system.operation', operationUid, 'system.unit', unitUid),
      ]);
      const blockedUid = await readUnitGraphUidIn(tx, 'unreadable-unit', 1);
      if (blockedUid === undefined) throw new Error('the blocked fixture unit is absent');
      await putFillVertexIn(tx, 'system.unit', blockedUid, { state: 'blocked' });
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
    expect(archive).toMatchObject({ state: 'running', publishedUnits: 1, recordCount: 0, totalUnits: 1 });
    expect(archive).not.toHaveProperty('units');
    expect((await product.fillRuns('archive'))[0]).toMatchObject({ records: 0, units: [{ unitId: 'archive-unit', status: 'published' }] });

    // The run's own page reads its trace: the live one follows the bytes the fill appends, and the unreadable one fails.
    expect((await product.fillRuns('live'))[0]?.summary?.spans).toBe(2);
    appendFileSync(join(store, 'traces', 'live.jsonl'), span('l3') + '\n');
    expect((await product.fillRuns('live'))[0]?.summary?.spans).toBe(3);
    await expect(product.fillRuns('unreadable')).rejects.toThrow(`${join(store, 'traces', 'unreadable.jsonl')}:1: the trace line is not JSON`);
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

test('a status poll updates the phase of an already observed running fill', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-status-stop-'));
  try {
    await startedFill('status-shop', 'status-run', 1000);
    const { product } = productOver(work, 'status-shop', { reader: { owner, seq: 0 } });
    await pollStoreFill(product);
    expect(fillOf(product)).toMatchObject({ state: 'running', runPhase: 'running' });
    await advanceRun(owner, { runId: 'status-run', event: { type: 'cancel', at: Date.now(), cause: 'fixture stop' } });
    await pollStoreFill(product);
    expect(fillOf(product)).toMatchObject({ state: 'running', runPhase: 'cancelling' });
  } finally { rmSync(work, { recursive: true, force: true }); }
});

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
    const publications = await readRunPublicationTotals(owner, 'paused-run');
    expect(publications).toMatchObject({ units: 1, facts: 0 });

    // The first press keeps its two-step answer, and writes nothing.
    expect(await product.stopRun()).toMatchObject({ ok: false, status: 409, message: expect.stringContaining('1 page has already been rewritten') });
    expect((await readRun(owner, 'paused-run'))?.state).toBe('paused');

    // The confirmed press ends it in the store — not in this process's memory of a pause — and the pause goes with it.
    expect(await product.stopRun({ confirm: true })).toMatchObject({ ok: true });
    expect((await readRun(owner, 'paused-run'))?.state).toBe('cancelled');
    expect((await controls()).filter((held) => held.runId === 'paused-run'), 'a paused run takes no control').toEqual([]);
    expect(existsSync(join(store, 'pause.json'))).toBe(false);
    expect((await readProductFillState(owner, name)).chain?.state).not.toBe('active');
    expect(await readRunPublicationTotals(owner, 'paused-run')).toEqual(publications);
    expect((await readRun(owner, 'pressed-next'))?.state).toBe('created');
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

test('history counts a completion only while its recorded key stands', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-runs-completion-'));
  try {
    const name = 'completion-shop';
    await startedFill(name, 'completion', 1_000);
    const { product } = productOver(work, name);
    expect((await product.fillRuns())[0]).toMatchObject({ publishedUnits: 1, totalUnits: 1, recordCount: 0 });
    await writeOrchestration(owner, async (tx) => {
      const unit = await readUnitGraphUidIn(tx, 'completion-unit', 1);
      if (unit === undefined) throw new Error('the fixture unit is absent');
      const { rows } = await tx.query<{ uid: string }>(`
        SELECT operation.uid::text AS uid
        FROM node unit
        JOIN edge link ON link.to_node=unit.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.operation-unit')
        JOIN node operation ON operation.id=link.from_node
        WHERE unit.uid=$1::uuid`, [unit]);
      expect(rows).toHaveLength(1);
      await putFillVertexIn(tx, 'system.operation', rows[0]!.uid, { key: 'other' });
    });
    expect((await product.fillRuns())[0]).toMatchObject({ publishedUnits: 0, totalUnits: 1, recordCount: 0 });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
