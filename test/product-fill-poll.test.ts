import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDraft } from '../src/product/draft.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { createRun, advanceRun, advanceChainIn, readChainRecordIn, lockFillScope, putFillVertexIn, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { createUnit } from './fill-unit-fixture.js';
import { appendProgress, appendProgressIn, recordRunBoundsIn, writeFillEnd, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { publishValidatedManifests, validateProductManifests, readPublishedManifest } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { AGENT_USAGE, withAssertionContract } from '../src/graph/system-contract.js';
import type { AgentUsageRecord } from '../src/graph/agent-usage.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { openTrace, runInTrace, closeTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { prepareTestProduct } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import type { ChangeNotice } from '../src/knowledge/model.js';
import { writeUsageFixture } from './agent-usage-fixture.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

/**
 * The kinds this file's own commits write (ALX-3478): kinds the starter product declares, whose every field is optional
 * and whose identity is random, so a case states a movement of facts without stating a value.
 */
const FIRST_FACT = 'code.cycle';
const SECOND_FACT = 'responsibility';
const THIRD_FACT = 'screen';

/**
 * One commit of a fill's unit (ALX-3478): the facts the unit wrote and the progress rows that say how many facts it
 * published, committed together — the store's own wake then names every kind that one movement wrote.
 */
async function publishUnitCommit(runId: string, facts: readonly string[], events: readonly { readonly at: number; readonly unitId: string; readonly summary: string }[]): Promise<void> {
  await database.transaction('write', async tx => {
    await bindTestWriteCapability(tx, database.graphContract);
    await publishGraphDrafts(tx, database.graphContract, {
      vertices: facts.map(kind => ({ kind, key: {}, values: {}, producer: 'fixture', producerVersion: '1' })),
      removals: [],
    });
    for (const event of events) {
      await appendProgressIn(tx, { runId, at: event.at, stage: '', unitId: event.unitId, generation: null, kind: 'unit-published', summary: event.summary });
    }
  });
}

/**
 * Follows a run on the product's chain, as pressing a fill does (ALX-2181): the store's wake reads a fact movement
 * through the run the chain follows, so a case about that wake needs the run named there.
 */
async function followRunOnChain(runId: string, at: number): Promise<void> {
  await database.transaction('write', async tx => {
    const chain = await readChainRecordIn(tx, 'poll');
    await advanceChainIn(tx, { product: 'poll', event: chain?.state === 'quiescent' ? { type: 'wake', at, runId } : { type: 'start', at, runId } });
  });
}

/**
 * Ends the chain's following of a run whose work is done, so a later case reads the newest run as the fill does. A chain
 * no run follows is left as it stands, so a case that failed before its own end still leaves the next one its own run.
 */
async function settleChain(at: number): Promise<void> {
  await database.transaction('write', async tx => {
    const chain = await readChainRecordIn(tx, 'poll');
    if (chain?.state !== 'active') return;
    await advanceChainIn(tx, { product: 'poll', event: { type: 'settle', at, evidence: { runnable: 0, inFlight: 0, waiting: 0 } } });
  });
}

/** Leaves behind the wakes the run's own transitions raised, so a case reads the notice of its own movement alone. */
async function settledWakes(notices: ChangeNotice[]): Promise<void> {
  await until(() => notices.some(notice => notice.run !== undefined));
  // The last of those wakes is collected within the listener's own window before the case's commit raises the next one.
  await Bun.sleep(150);
  notices.length = 0;
}

const spend: AgentUsageRecord = {
  run: 'first', unit: 'kind:note', plugin: 'fixture', pluginVersion: '1', kind: 'note', field: '',
  model: 'fixture', inputTokens: 80, outputTokens: 20, cachedWriteTokens: 0, cachedReadTokens: 0,
  totalTokens: 100, cost: null, turns: 1, reported: true, stopped: null, stoppedScope: null,
};

let root: string;
let storeRoot: string;
let storeFolder: string;
let reader: KnowledgeProduct;
let owner: DatabaseOwner;
let release: () => Promise<void>;
let database: import('../src/graph/fill-state.js').FillStateDatabase;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-fill-poll-'));
  const home = join(root, 'products');
  storeRoot = join(root, 'stores');
  const draft = createDraft({ home, name: 'poll', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  release = await prepareTestProduct(draft.folder, home, storeRoot);
  reader = new KnowledgeProduct({ productFolder: draft.folder, storeRoot });
  storeFolder = productStoreFolder(draft.folder, storeRoot);
  owner = await createDatabaseOwner({ store: storeDatabasePath(storeFolder), connectOnly: true });
  const validated = validateProductManifests(draft.folder);
  if (!validated.ok || validated.value === undefined) throw new Error('fixture manifest validation failed');
  await publishValidatedManifests(owner, validated.value);
  const manifest = await owner.run(tx => readPublishedManifest(tx));
  if (manifest === undefined) throw new Error('fixture published manifest missing');
  database = { transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(withManifestContract(graphContractOf(manifest))) };
}, 120_000);
afterAll(async () => {
  await reader?.close(); await owner?.close(); await release?.();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

async function statusWithoutAssertionReads(runId: string) {
  const trace = openTrace({ store: join(root, 'poll-traces'), runId, console: false });
  const status = await runInTrace(trace, () => reader.status()).finally(() => closeTrace(trace));
  const spans = readTraceSpans(trace.file);
  const reads = ['graph.assertions.read', 'graph.records.batch'].filter(name =>
    spans.some(span => span.name === name || Number(span.attributes[`agg.${name}.count`] ?? 0) > 0));
  expect(reads).toEqual([]);
  return status;
}

test('unchanged active and settled status polls read no assertions, while run, usage and progress writes invalidate them', async () => {
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  let traceIndex = 0;
  const unchangedPoll = () => statusWithoutAssertionReads(`poll-${String(traceIndex++)}`);
  try {
    // A page that shows the fill opens the store's observation, which is what names a movement's kinds (ALX-3478).
    await reader.changes.watch();
    await reader.status();
    await createRun(database, { runId: 'first', product: 'poll', at: 100 });
    await followRunOnChain('first', 100);
    expect((await reader.status()).fill.run).toMatchObject({ runId: 'first', state: 'created' });
    await unchangedPoll();
    await writeUsageFixture(owner, [spend]);
    expect((await reader.status()).fill.run?.agentUsage.totalTokens).toBe(100);
    expect((await unchangedPoll()).fill.run?.agentUsage.totalTokens).toBe(100);
    await advanceRun(database, { runId: 'first', event: { type: 'plan', at: 101, configuration: 'fixture' } });
    expect((await reader.status()).fill.run?.state).toBe('planning');
    await settledWakes(notices);
    // One commit: the fact the unit wrote and the progress row that says it published three facts. The notice is the
    // store's own wake, and its list is every kind that commit wrote — never the unit ids of the progress rows, whose
    // names are the units' kinds and no account of what their facts changed (ALX-3478).
    await publishUnitCommit('first', [FIRST_FACT], [{ at: 102, unitId: 'kind:note', summary: 'published 3 facts' }]);
    expect(await until(() => notices.some(notice => notice.facts !== undefined))).toBe(true);
    const factual = notices.filter(notice => notice.facts !== undefined);
    expect(factual).toHaveLength(1);
    expect(factual[0]).toMatchObject({ facts: 3 });
    expect(factual[0]?.kinds).toEqual(expect.arrayContaining([FIRST_FACT, 'system.progress', 'system.progress-run']));
    // The progress rows' unit ids name kinds of their own; the store's list never carries those as the movement's kinds.
    expect(factual[0]?.kinds).not.toContain('note');
    expect((await reader.status()).kinds.find(kind => kind.kind === FIRST_FACT)?.count).toBe(1);
    await unchangedPoll();
    await advanceRun(database, { runId: 'first', event: { type: 'start', at: 103, stages: 1 } });
    await advanceRun(database, { runId: 'first', event: { type: 'complete', at: 104, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
    await writeFillEnd(database, { runId: 'first', state: 'succeeded' });
    await settleChain(104);
    expect((await reader.status()).filled).toBe(true);
    await unchangedPoll();
    await createRun(database, { runId: 'second', product: 'poll', at: 200 });
    expect(await reader.runView()).toMatchObject({ runId: 'second', state: 'created' });
    expect((await reader.status()).fill.run?.runId).toBe('second');
    await unchangedPoll();
  } finally {
    unsubscribe();
    await settleChain(104);
  }
}, 60_000);

test('optional producer outcome read failure does not fail status or poison its next poll', async () => {
  const runId = 'outcomes-retry';
  const unitId = 'retry-outcomes-unit';
  await createRun(database, { runId, product: 'poll', at: 225 });
  await createUnit(database, { unitId, product: 'poll', runId, stageId: 'outcomes-retry', scopeKey: 'note', inputsDigest: 'fixture', retries: 0, at: 226 });
  await database.transaction('write', async tx => {
    const uid = await readUnitGraphUidIn(tx, unitId, 1);
    if (uid === undefined) throw new Error('fixture unit missing');
    await putFillVertexIn(tx, 'system.unit', uid, { producer: 'fixture', produced_kind: 'note', outcome: 'completed', produced: 3 });
  });
  await advanceRun(database, { runId, event: { type: 'plan', at: 227, configuration: 'fixture' } });
  await advanceRun(database, { runId, event: { type: 'start', at: 228, stages: 1 } });
  await advanceRun(database, { runId, event: { type: 'complete-partial', at: 229, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } } });
  await writeFillEnd(database, { runId, state: 'completed_partial' });
  await reader.status();
  const cached = reader as unknown as { reader: { owner: DatabaseOwner; seq: number }; fillStateMemo: unknown };
  const original = cached.reader;
  const transaction = original.owner.transaction.bind(original.owner);
  const queryFault: DatabaseOwner = Object.create(original.owner) as DatabaseOwner;
  let failedReads = 0;
  queryFault.transaction = (kind, work, options) => transaction(kind, tx => work({
    ...tx,
    query: (sql, values) => {
      if (failedReads === 0 && sql.includes("name='system.unit-run'") && sql.includes("name='system.run-inherited-unit'")) {
        failedReads += 1;
        return tx.query('SELECT 1 / 0');
      }
      return tx.query(sql, values);
    },
  }), options);
  // Keep the same owner and store stamp across both polls so the second exercises memo reuse.
  cached.reader = { ...original, owner: queryFault };
  cached.fillStateMemo = undefined;
  try {
    const first = await reader.status();
    expect(failedReads).toBe(1);
    expect(first.fill.run?.runId).toBe(runId);
    expect(first.fill.outcomes ?? []).toEqual([]);
    const retry = await reader.status();
    expect(retry.fill.run?.runId).toBe(runId);
    expect(retry.fill.outcomes).toEqual([{ runId, unitId, generation: 1, plugin: 'fixture', kind: 'note', outcome: 'completed', produced: 3 }]);
  } finally { cached.reader = original; cached.fillStateMemo = undefined; }
}, 60_000);

test('a failed usage query keeps the current run and retries at the same store stamp', async () => {
  await reader.status();
  const runId = 'usage-retry';
  await createRun(database, { runId, product: 'poll', at: 250 });
  await writeUsageFixture(owner, [{ ...spend, run: runId }]);
  const cached = reader as unknown as { reader: { owner: DatabaseOwner; seq: number }; fillStateMemo: unknown };
  const original = cached.reader;
  const transaction = original.owner.transaction.bind(original.owner);
  const queryFault: DatabaseOwner = Object.create(original.owner) as DatabaseOwner;
  let failedReads = 0;
  queryFault.transaction = (kind, work, options) => transaction(kind, tx => work({
    ...tx,
    query: (sql, values) => {
      if (values?.[0] === AGENT_USAGE && failedReads === 0) {
        failedReads += 1;
        return tx.query('SELECT 1 / 0');
      }
      return tx.query(sql, values);
    },
  }), options);
  cached.reader = { ...original, owner: queryFault };
  cached.fillStateMemo = undefined;
  try {
    expect((await reader.status()).fill.run).toMatchObject({ runId, agentUsage: { accuracy: 'unknown' } });
    expect(failedReads).toBe(1);
    expect((await reader.status()).fill.run).toMatchObject({ runId, agentUsage: { accuracy: 'reported', totalTokens: 100 } });
  } finally { cached.reader = original; cached.fillStateMemo = undefined; }
}, 60_000);

for (const terminal of ['completed_partial', 'blocked'] as const) {
  test(`HTTP status follows another process's ${terminal} end and keeps the run's limits`, async () => {
    const routes = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, reader, () => []);
    const status = async () => {
      const { response } = await routes.status(new Request('http://wiki.test/api/status'));
      expect(response.status).toBe(200);
      return (await response.json()).fill;
    };
    await createRun(database, { runId: terminal, product: 'poll', at: terminal === 'completed_partial' ? 300 : 400 });
    await advanceRun(database, { runId: terminal, event: { type: 'plan', at: 401, configuration: 'fixture' } });
    await advanceRun(database, { runId: terminal, event: { type: 'start', at: 402, stages: 1 } });
    const limits = { maxUnits: 2, retries: 0 };
    await writeOrchestration(database, async tx => {
      await lockFillScope(tx, terminal);
      await recordRunBoundsIn(tx, { runId: terminal, ...limits, plannedUnits: 2, leftOutUnits: 1 });
    });
    expect(await status()).toMatchObject({ state: 'running', run: { runId: terminal }, limits });
    await advanceRun(database, { runId: terminal, event: terminal === 'completed_partial'
      ? { type: 'complete-partial', at: 403, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } }
      : { type: 'block', at: 403, starvationPath: 'consumer → capability → producer' } });
    await writeFillEnd(database, { runId: terminal, state: terminal });
    expect(await status()).toMatchObject({
      state: 'failed', runPhase: terminal === 'completed_partial' ? 'partial' : 'failed', run: { runId: terminal, state: terminal }, limits,
    });
  }, 60_000);
}

test('unreadable run state retains the last fill answer and does not fail fileText', async () => {
  const before = await reader.status();
  const transaction = owner.transaction.bind(owner);
  const queryFault: DatabaseOwner = Object.create(owner) as DatabaseOwner;
  let invalidStates = 0;
  queryFault.transaction = (kind, work, options) => transaction(kind, tx => work({
    ...tx,
    query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      const result = await tx.query<Row>(sql, values);
      if (!values?.includes('system.run')) return result;
      return { ...result, rows: result.rows.map(row => {
        if (!('property' in row) || row.property !== 'state') return row;
        invalidStates += 1;
        return { ...row, value: 'unknown-fixture-state' };
      }) };
    },
  }), options);
  // Replace the private reader only to inject a database fault; clearing the memo forces the real snapshot path.
  const cached = reader as unknown as { reader: { owner: DatabaseOwner; seq: number }; fillStateMemo: unknown };
  const original = cached.reader;
  cached.reader = { ...original, owner: queryFault };
  cached.fillStateMemo = undefined;
  try {
    const status = await reader.status();
    expect(status.fill.state).toBe(before.fill.state);
    expect(status.fill.runPhase).toBe(before.fill.runPhase);
    expect(await reader.fileText('poll', 'missing.txt')).toBeUndefined();
    expect(invalidStates).toBeGreaterThan(0);
  } finally { cached.reader = original; cached.fillStateMemo = undefined; }
}, 60_000);

test('producer outcomes stay with the fill snapshot when a publication moves its stamp', async () => {
  await createRun(database, { runId: 'outcomes', product: 'poll', at: 500 });
  await createUnit(database, { unitId: 'outcome-unit', product: 'poll', runId: 'outcomes', stageId: 'fixture', scopeKey: 'note', inputsDigest: 'fixture', retries: 0, at: 501 });
  await database.transaction('write', async tx => {
    const uid = await readUnitGraphUidIn(tx, 'outcome-unit', 1);
    if (uid === undefined) throw new Error('fixture unit missing');
    await putFillVertexIn(tx, 'system.unit', uid, { producer: 'fixture', produced_kind: 'note', outcome: 'completed', produced: 3 });
  });
  await advanceRun(database, { runId: 'outcomes', event: { type: 'plan', at: 502, configuration: 'fixture' } });
  await advanceRun(database, { runId: 'outcomes', event: { type: 'start', at: 503, stages: 1 } });
  await advanceRun(database, { runId: 'outcomes', event: { type: 'complete-partial', at: 504, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false } } });
  await writeFillEnd(database, { runId: 'outcomes', state: 'completed_partial' });
  const cached = reader as unknown as { followStoreFill: () => Promise<void>; fillStateMemo: unknown };
  // Intercept the private follow boundary to commit deterministically between the snapshot and the outcome answer.
  const follow = cached.followStoreFill.bind(reader);
  cached.fillStateMemo = undefined;
  cached.followStoreFill = async () => {
    await follow();
    await appendProgress(database, { runId: 'outcomes', at: 502, stage: '', unitId: 'fixture', generation: null, kind: 'unit-published', summary: 'published 0 facts' });
  };
  try {
    expect((await reader.status()).fill.outcomes).toEqual([
      { runId: 'outcomes', unitId: 'outcome-unit', generation: 1, plugin: 'fixture', kind: 'note', outcome: 'completed', produced: 3 },
    ]);
  } finally { cached.followStoreFill = follow; cached.fillStateMemo = undefined; }
}, 60_000);

test('a running fill reports its units from the graph, with no trace file to read', async () => {
  await createRun(database, { runId: 'units-run', product: 'poll', at: 500 });
  await advanceRun(database, { runId: 'units-run', event: { type: 'plan', at: 501, configuration: 'fixture' } });
  await advanceRun(database, { runId: 'units-run', event: { type: 'start', at: 502, stages: 1 } });
  await createUnit(database, { unitId: 'unit:one', product: 'poll', runId: 'units-run', stageId: 'code-points', scopeKey: 'one', inputsDigest: 'fixture', retries: 0, at: 503 });
  await createUnit(database, { unitId: 'unit:two', product: 'poll', runId: 'units-run', stageId: 'code-points', scopeKey: 'two', inputsDigest: 'fixture', retries: 0, at: 504 });
  // The store holds no trace folder at all: the poll's progress comes from the run's units, never a raw trace.
  expect(existsSync(join(storeFolder, 'traces'))).toBe(false);
  const status = await reader.status();
  expect(status.fill.state).toBe('running');
  expect(status.fill.progress).toMatchObject({
    units: 2,
    planned: 2,
    published: 0,
    stages: { 'code-points': { planned: 2, published: 0, failed: 0, blocked: 0 } },
    last: 'unit unit:two (planned)',
  });
}, 60_000);

test('a commit another process makes wakes the product without any read of its own', async () => {
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  // The pages that are open ask the store to wake them (ALX-2181): one LISTEN connection, and every commit of the store
  // is the signal — no page asks the server on a timer, and no read is what produces the notice.
  await reader.changes.watch();
  try {
    await createRun(database, { runId: 'woken', product: 'poll', at: 900 });
    const started = performance.now();
    while (performance.now() - started < 8_000 && !notices.some(notice => notice.run !== undefined)) await Bun.sleep(25);
    const woken = notices.find(notice => notice.run !== undefined);
    expect(woken).toBeDefined();
    expect(reader.changes.revisions().run).not.toBe('');
    // The notice is a signal: the answer the page reads next names the run the store committed.
    expect((await reader.status()).fill.run?.runId).toBe('woken');
  } finally { unsubscribe(); }
}, 60_000);

/** Waits for a condition under a bound of this case's own: a wake arrives when the store's notification does. */
async function until(condition: () => boolean, boundMs = 8_000): Promise<boolean> {
  const started = performance.now();
  while (performance.now() - started < boundMs) {
    if (condition()) return true;
    await Bun.sleep(25);
  }
  return condition();
}

test('a wake reads the store\u2019s revision and none of the run\u2019s history or the repositories', async () => {
  const held = reader as unknown as { loadPins: (owner: unknown) => Promise<void>; productFillState: (owner: unknown, product: string) => Promise<unknown> };
  // The first open reads the pins; the wake after it must not (the review of ALX-2200, finding 1).
  await reader.status();
  const loadPins = held.loadPins.bind(reader);
  let pins = 0;
  held.loadPins = async (owner) => { pins += 1; return await loadPins(owner); };
  const snapshot = held.productFillState.bind(reader);
  let snapshots = 0;
  held.productFillState = async (owner, product) => { snapshots += 1; return await snapshot(owner, product); };
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  try {
    await reader.changes.watch();
    await createRun(database, { runId: 'cheap-wake', product: 'poll', at: 1_100 });
    expect(await until(() => notices.some(notice => notice.run !== undefined))).toBe(true);
    // The wake's whole work is the stamp, the cache invalidation and the notice: the pins and the run's history are the
    // request's to read, and the request that follows the notice reads them.
    expect({ pins, snapshots }).toEqual({ pins: 0, snapshots: 0 });
  } finally {
    held.loadPins = loadPins;
    held.productFillState = snapshot;
    unsubscribe();
  }
}, 60_000);

test('a delayed wake preserves the status cache and still announces its committed kinds', async () => {
  await reader.status();
  const held = reader as unknown as {
    reader: { owner: DatabaseOwner; seq: number };
    followStoreFill(): Promise<void>;
    wakeStore(scopes: ReadonlySet<'run'>, kinds: readonly string[]): Promise<void>;
  };
  const store = held.reader.owner;
  const original = store.transaction;
  const transaction = original.bind(store);
  const follow = held.followStoreFill;
  const stampRead = Promise.withResolvers<void>();
  const releaseWake = Promise.withResolvers<void>();
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  store.transaction = async (kind, work, options) => {
    store.transaction = original;
    const result = await transaction(kind, work, options).catch(error => {
      stampRead.reject(error);
      throw error;
    });
    stampRead.resolve();
    await releaseWake.promise;
    return result;
  };
  const wake = held.wakeStore(new Set(['run']), ['system.run']);
  try {
    await stampRead.promise;
    const runId = 'after-delayed-wake';
    await createRun(database, { runId, product: 'poll', at: 2_900 });
    expect((await reader.status()).fill.run?.runId).toBe(runId);
    const seq = held.reader.seq;
    notices.length = 0;
    held.followStoreFill = async () => {
      await follow.call(reader);
      // Deliver the older stamp after this poll checks its fill memo and before it reads the catalogue.
      releaseWake.resolve();
      await wake;
    };
    const status = await statusWithoutAssertionReads('delayed-wake');
    expect(status.fill.run?.runId).toBe(runId);
    expect(notices).toMatchObject([{ run: expect.any(String), kinds: ['system.run'] }]);
    expect(held.reader.seq).toBe(seq);
  } finally {
    held.followStoreFill = follow;
    store.transaction = original;
    releaseWake.resolve();
    await wake;
    unsubscribe();
  }
}, 60_000);

test('a fact-only commit wakes the reader even before any unit publication', async () => {
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  try {
    await reader.changes.watch();
    notices.length = 0;
    await publishUnitCommit('merged-kinds', [THIRD_FACT], []);
    expect(await until(() => notices.some(notice => notice.kinds?.includes(THIRD_FACT)))).toBe(true);
    const published = notices.filter(notice => notice.kinds?.includes(THIRD_FACT));
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ fact: expect.any(String) });
    expect(published[0]?.facts).toBeUndefined();
  } finally { unsubscribe(); }
}, 60_000);

test('the unit publications of one wake are one notice, naming every kind it moved', async () => {
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  try {
    await reader.changes.watch();
    await createRun(database, { runId: 'merged-kinds', product: 'poll', at: 3_000 });
    await followRunOnChain('merged-kinds', 3_000);
    await advanceRun(database, { runId: 'merged-kinds', event: { type: 'plan', at: 3_001, configuration: 'fixture' } });
    await advanceRun(database, { runId: 'merged-kinds', event: { type: 'start', at: 3_002, stages: 1 } });
    await reader.status();
    await settledWakes(notices);
    // Two facts of two kinds and two unit publications in one commit: the store states one wake for all of them, and the
    // list it hands over is every kind the commit wrote, not the first of them (ALX-3478).
    await publishUnitCommit('merged-kinds', [SECOND_FACT, THIRD_FACT], [
      { at: 3_003, unitId: 'kind:alpha', summary: 'published 2 facts' },
      { at: 3_004, unitId: 'kind:beta', summary: 'published 1 fact' },
    ]);
    expect(await until(() => notices.some(notice => notice.facts !== undefined))).toBe(true);
    const factual = notices.filter(notice => notice.facts !== undefined);
    expect(factual).toHaveLength(1);
    expect(factual[0]).toMatchObject({ facts: 3 });
    // Both kinds the commit wrote, never the first of them, and never the units' own names instead.
    expect(factual[0]?.kinds).toEqual(expect.arrayContaining([SECOND_FACT, THIRD_FACT, 'system.progress', 'system.progress-run']));
    expect(factual[0]?.kinds).not.toContain('alpha');
    expect(factual[0]?.kinds).not.toContain('beta');
  } finally {
    unsubscribe();
    await settleChain(3_005);
  }
}, 60_000);

/**
 * The boundary of the wake (ALX-3478): a movement the store's own wake did not state is told without a list of kinds,
 * because a page that reads no list re-reads every kind it shows. Silence would lose the movement, and a shortened list
 * is what the review refused.
 */
test('a movement the request finds and no wake stated is told without a list of kinds', async () => {
  const notices: ChangeNotice[] = [];
  const unsubscribe = reader.changes.subscribe(notice => notices.push(notice));
  const held = reader as unknown as { changeListener?: unknown };
  try {
    // No observation stands on the store, so no wake reaches this process: the request's own reconciliation is what
    // finds the unit publication, and it is what must tell the page.
    expect(await until(() => held.changeListener === undefined, 2_000)).toBe(true);
    await reader.status();
    notices.length = 0;
    await appendProgress(database, { runId: 'merged-kinds', at: 3_006, stage: '', unitId: 'kind:gamma', generation: null, kind: 'unit-published', summary: 'published 3 facts' });
    await reader.status();
    const factual = notices.filter(notice => notice.facts !== undefined);
    expect(factual).toHaveLength(1);
    expect(factual[0]).toMatchObject({ facts: 3 });
    expect(factual[0]?.kinds).toBeUndefined();
  } finally { unsubscribe(); }
}, 60_000);

test('a commit that landed while no page listened is named when the stream opens again', async () => {
  const held = reader as unknown as { changeListener?: unknown };
  const first: ChangeNotice[] = [];
  const opening = reader.changes.subscribe(notice => first.push(notice));
  await reader.changes.watch();
  expect(held.changeListener).toBeDefined();
  opening();
  // The observation ends with its last listener, so the commit below raises a wake into nothing.
  expect(await until(() => held.changeListener === undefined, 2_000)).toBe(true);
  await createRun(database, { runId: 'unheard', product: 'poll', at: 4_000 });
  const again: ChangeNotice[] = [];
  const reconnected = reader.changes.subscribe(notice => again.push(notice));
  try {
    await reader.changes.watch();
    // What the missed commit moved is not recorded anywhere: the store's revision is compared on opening the `LISTEN`,
    // and every scope is named rather than a page left showing the run before it.
    expect(again.some(notice => notice.run !== undefined && notice.catalogue !== undefined && notice.fact !== undefined)).toBe(true);
    expect(reader.changes.revisions().run).not.toBe('');
  } finally { reconnected(); }
}, 60_000);

test('a page that listens keeps the reader, and the reader and its observation end together', async () => {
  const held = reader as unknown as { lastUse: number; closeIfIdle(): Promise<void>; changeListener?: unknown; reader?: unknown };
  const listening = reader.changes.subscribe(() => undefined);
  await reader.changes.watch();
  try {
    expect(held.changeListener).toBeDefined();
    held.lastUse = 0;
    await held.closeIfIdle();
    // A page that reads nothing for ten minutes still shows the store: its reader stands while its stream is open.
    expect(held.reader).toBeDefined();
  } finally { listening(); }
  expect(await until(() => held.changeListener === undefined, 2_000)).toBe(true);
  held.lastUse = 0;
  await held.closeIfIdle();
  // The observation never outlives the reader it reads through: a wake with no reader would hand its pages a stale stamp.
  expect(held.reader).toBeUndefined();
  expect(held.changeListener).toBeUndefined();
  expect((await reader.status()).product.name).toBe('poll');
}, 60_000);

test('a stale store stamp read never moves the reader back or drops the cached counts of the newer revision', async () => {
  await reader.status();
  const internals = reader as unknown as {
    adoptStoreStamp(owner: DatabaseOwner, stamp: string): boolean;
    storeStamp: string | undefined;
  };
  const current = internals.storeStamp;
  if (current === undefined || current === '-') throw new Error('fixture store has no stamp');
  // A wake that read the store before the latest commit arrives after the reader already adopted it: its stamp is
  // behind the reader, so it neither moves the reader back nor invalidates counts the newer revision already cached.
  expect(internals.adoptStoreStamp(owner, (BigInt(current) - 1n).toString())).toBe(false);
  expect(internals.storeStamp).toBe(current);
  const trace = openTrace({ store: join(root, 'poll-traces'), runId: 'stale-stamp', console: false });
  try {
    await runInTrace(trace, () => reader.status());
  } finally { closeTrace(trace); }
  const spans = readTraceSpans(trace.file);
  const reads = ['graph.assertions.read', 'graph.records.batch'].filter(name =>
    spans.some(span => span.name === name || Number(span.attributes[`agg.${name}.count`] ?? 0) > 0));
  expect(reads).toEqual([]);
}, 60_000);

test('a page that opens while the catalogue is publishing hears the store once it can be read', async () => {
  const { setManifestPublicationState } = await import('../src/product/manifest-publication-state.js');
  const notices: ChangeNotice[] = [];
  const coldReader = new KnowledgeProduct({ productFolder: reader.folder, storeRoot });
  setManifestPublicationState(coldReader.folder, { status: 'pending' });
  const unsubscribe = coldReader.changes.subscribe(notice => notices.push(notice));
  try {
    await coldReader.changes.watch();
    expect(notices).toEqual([]);
    // Keep the reader out until the stamp has moved and the commit's wake has already been sent.
    await createRun(database, { runId: 'after-publishing', product: 'poll', at: 5_000 });
    setManifestPublicationState(coldReader.folder, { status: 'published' });
    expect(await until(() => notices.some(notice => notice.run !== undefined && notice.catalogue !== undefined && notice.fact !== undefined))).toBe(true);
    expect((await coldReader.status()).fill.run?.runId).toBe('after-publishing');
  } finally {
    unsubscribe();
    setManifestPublicationState(coldReader.folder, { status: 'published' });
    await coldReader.close();
  }
}, 60_000);
