/**
 * What a status poll reads, and what it must not (ALX-2211): no byte of a run's raw trace, the live run from the
 * snapshot the answer already holds rather than a second walk of the product's history, and the progress together with
 * the run of the one snapshot the answer started at — so a poll landing mid-answer changes neither.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDraft } from '../src/product/draft.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { advanceChainIn, advanceRun, createRun, readLiveRun } from '../src/graph/fill-state.js';
import { createUnit } from './fill-unit-fixture.js';
import { writeFillEnd } from '../src/graph/fill-orchestration.js';
import { publishValidatedManifests, validateProductManifests, readPublishedManifest } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { TraceSpanReader } from '../src/obs/trace-report.js';
import { prepareTestProduct } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

let root: string;
let storeFolder: string;
let reader: KnowledgeProduct;
let owner: DatabaseOwner;
let release: () => Promise<void>;
let database: import('../src/graph/fill-state.js').FillStateDatabase;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-poll-snapshot-'));
  const home = join(root, 'products'), storeRoot = join(root, 'stores');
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

test('a status poll reads no byte of a run whose trace stands in the store', async () => {
  await createRun(database, { runId: 'traced', product: 'poll', at: 600 });
  await advanceRun(database, { runId: 'traced', event: { type: 'plan', at: 601, configuration: 'fixture' } });
  await advanceRun(database, { runId: 'traced', event: { type: 'start', at: 602, stages: 1 } });
  // The run's trace stands in the store: the poll must answer without reading a byte of it (ALX-2211). The reader is
  // counted at the one place a trace is read, so the assertion is the bytes read and not the milliseconds taken.
  const folder = join(storeFolder, 'traces');
  mkdirSync(folder, { recursive: true });
  const line = (spanId: string): string => JSON.stringify({ traceId: 'trace', spanId, name: 'fill.unit', startTimeUnixNano: 1_000_000, endTimeUnixNano: 2_000_000, attributes: [] });
  writeFileSync(join(folder, 'traced.jsonl'), `${line('first')}\n${line('second')}\n`);
  const held = KnowledgeProduct as unknown as { traceReader: TraceSpanReader };
  const original = held.traceReader;
  let bytes = 0;
  held.traceReader = new TraceSpanReader((fd, buffer, offset, length, position) => {
    const read = readSync(fd, buffer, offset, length, position);
    bytes += read;
    return read;
  });
  try {
    bytes = 0;
    const status = await reader.status();
    expect(status.fill.run).toMatchObject({ runId: 'traced', state: 'running', spans: 0, steps: [] });
    expect(bytes).toBe(0);
    const again = await reader.status();
    expect(again.fill.run?.runId).toBe('traced');
    expect(bytes).toBe(0);
    // The run's own page is where its trace is asked for, and there it is read.
    const [run] = await reader.fillRuns('traced');
    expect(run?.summary?.spans).toBe(2);
    expect(bytes).toBeGreaterThan(0);
  } finally {
    held.traceReader = original;
  }
}, 60_000);

test('a poll states the progress of the snapshot it read, even when another poll lands mid-answer', async () => {
  await createRun(database, { runId: 'racing', product: 'poll', at: 700 });
  await advanceRun(database, { runId: 'racing', event: { type: 'plan', at: 701, configuration: 'fixture' } });
  await advanceRun(database, { runId: 'racing', event: { type: 'start', at: 702, stages: 1 } });
  await createUnit(database, { unitId: 'race:one', product: 'poll', runId: 'racing', stageId: 'code-points', scopeKey: 'racing-one', inputsDigest: 'fixture', retries: 0, at: 703 });
  await createUnit(database, { unitId: 'race:two', product: 'poll', runId: 'racing', stageId: 'code-points', scopeKey: 'racing-two', inputsDigest: 'fixture', retries: 0, at: 704 });
  const cached = reader as unknown as { manifestRead: (folder: string) => Promise<unknown> };
  const readManifest = cached.manifestRead.bind(reader);
  let landed = false;
  cached.manifestRead = async (folder: string) => {
    const answer = await readManifest(folder);
    if (!landed) {
      landed = true;
      // Another poll lands while this answer is being built: it reads a snapshot that holds a third unit and publishes
      // it as the process's newest. The answer in flight must keep the one it started at (ALX-2211).
      await createUnit(database, { unitId: 'race:three', product: 'poll', runId: 'racing', stageId: 'code-points', scopeKey: 'racing-three', inputsDigest: 'fixture', retries: 0, at: 705 });
      await reader.status();
    }
    return answer;
  };
  try {
    const status = await reader.status();
    expect(status.fill.state).toBe('running');
    expect(status.fill.progress).toMatchObject({ units: 2, planned: 2 });
  } finally {
    cached.manifestRead = readManifest;
  }
}, 60_000);

test('the live run is read without walking the product\'s history', async () => {
  // A history of finished fills stands beside one live run: the live run is the chain's own, and reading it costs the
  // handful of statements its record takes, never one run's plan per run of the history (ALX-2211).
  for (let at = 0; at < 12; at += 1) {
    const runId = `history-${String(at).padStart(2, '0')}`;
    await createRun(database, { runId, product: 'poll', at: 1_000 + at * 10 });
    await advanceRun(database, { runId, event: { type: 'plan', at: 1_001 + at * 10, configuration: 'fixture' } });
    await advanceRun(database, { runId, event: { type: 'start', at: 1_002 + at * 10, stages: 1 } });
    if (at === 11) await database.transaction('write', async tx => {
      expect((await advanceChainIn(tx, { product: 'poll', event: { type: 'start', runId, at: 1_002 + at * 10 } })).ok).toBe(true);
    });
    await advanceRun(database, { runId, event: { type: 'complete', at: 1_003 + at * 10, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
    await writeFillEnd(database, { runId, state: 'succeeded' });
    if (at === 11) await database.transaction('write', async tx => {
      expect((await advanceChainIn(tx, { product: 'poll', event: { type: 'settle', at: 1_004 + at * 10,
        evidence: { runnable: 0, inFlight: 0, waiting: 0 } } })).ok).toBe(true);
    });
  }
  await createRun(database, { runId: 'live-run', product: 'poll', at: 2_000 });
  await advanceRun(database, { runId: 'live-run', event: { type: 'plan', at: 2_001, configuration: 'fixture' } });
  await advanceRun(database, { runId: 'live-run', event: { type: 'start', at: 2_002, stages: 1 } });
  await database.transaction('write', async tx => {
    expect((await advanceChainIn(tx, { product: 'poll', event: { type: 'wake', runId: 'live-run', at: 2_003 } })).ok).toBe(true);
  });
  let statements = 0;
  const counted: typeof database = {
    graphContract: database.graphContract,
    transaction: (kind, work) => database.transaction(kind, async tx => await work({
      ...tx,
      query: async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
        statements += 1;
        return await tx.query<Row>(sql, values);
      },
    })),
  };
  const live = await readLiveRun(counted, 'poll');
  expect(live?.runId).toBe('live-run');
  // The chain, its active run and that run's own values: seven statements on the box of 2026-11-30 (mac-mini, arm64)
  // while fourteen runs stand, and never one read per run of the history.
  expect(statements).toBeLessThanOrEqual(8);
  expect(statements).toBeLessThan(14);
}, 60_000);
