import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { advanceRun, createRun } from '../src/graph/fill-state.js';
import { appendProgress } from '../src/graph/fill-orchestration.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import * as fillRunsModule from '../src/knowledge/fill-runs.js';
import * as fillStagesModule from '../src/product/fill-stages.js';
import { createDraft } from '../src/product/draft.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
beforeAll(async () => { owner = await createTestDatabaseOwner(); });
afterAll(async () => { await owner?.close(); });

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()!();
});

function productOver(work: string, name: string, now?: () => Date): KnowledgeProduct {
  const productFolder = join(work, name);
  const storeRoot = join(work, 'knowledge');
  mkdirSync(productFolder, { recursive: true });
  const store = productStoreFolder(productFolder, storeRoot);
  mkdirSync(storeDatabasePath(store), { recursive: true });
  mkdirSync(join(store, 'traces'), { recursive: true });
  const product = new KnowledgeProduct({ productFolder, storeRoot, ...(now === undefined ? {} : { now }) });
  Object.assign(product, {
    open: async () => owner,
    openStore: async () => owner,
    product: () => ({ name, folder: productFolder }),
  });
  return product;
}

test('fillRuns(runId) memoizes by store stamp, coalesces concurrent reads, and updates elapsed time for live runs', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-memo-'));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  let clock = 10_000;
  const product = productOver(work, 'memo-product', () => new Date(clock));
  cleanup.push(() => product.close());
  await createRun(owner, { runId: 'memo-run', product: 'memo-product', at: 5_000 });
  await advanceRun(owner, { runId: 'memo-run', event: { type: 'plan', at: 5_100, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'memo-run', event: { type: 'start', at: 5_200, stages: 1 } });

  const spy = spyOn(fillRunsModule, 'readFillRunDetail');
  cleanup.push(() => spy.mockRestore());

  // Two concurrent reads at the same store stamp coalesce into one detail read.
  const [first, second] = await Promise.all([product.fillRuns('memo-run'), product.fillRuns('memo-run')]);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(first[0]?.elapsedMs).toBe(5_000);
  expect(second[0]?.elapsedMs).toBe(5_000);

  // A repeated read at the same store stamp hits the cache while projecting fresh elapsedMs.
  clock = 12_500;
  const third = await product.fillRuns('memo-run');
  expect(spy).toHaveBeenCalledTimes(1);
  expect(third[0]?.elapsedMs).toBe(7_500);

  // A new committed write advances the store stamp and invalidates the cached detail,
  // passing the prior step history so incremental reads scan only newer assertions.
  await appendProgress(owner, { runId: 'memo-run', at: 12_600, stage: 'plugin-turns', unitId: 'u1', generation: null, kind: 'run-started', summary: 'moved' });
  const fourth = await product.fillRuns('memo-run');
  expect(spy).toHaveBeenCalledTimes(2);
  expect(spy.mock.calls[1]?.[2]?.previousStepHistory).toBeDefined();
  expect(fourth[0]?.runId).toBe('memo-run');
});

test('fillRuns(runId) never joins an older in-flight snapshot after a newer terminal state commits', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-race-'));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  const product = productOver(work, 'race-product');
  cleanup.push(() => product.close());
  await createRun(owner, { runId: 'race-run', product: 'race-product', at: 5_000 });
  await advanceRun(owner, { runId: 'race-run', event: { type: 'plan', at: 5_100, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'race-run', event: { type: 'start', at: 5_200, stages: 1 } });

  const original = fillRunsModule.readFillRunDetail;
  let releaseFirst!: () => void;
  const firstEntered = new Promise<void>(resolve => {
    let calls = 0;
    const spy = spyOn(fillRunsModule, 'readFillRunDetail').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 1) {
        resolve();
        await new Promise<void>(done => { releaseFirst = done; });
      }
      return await original(...args);
    });
    cleanup.push(() => spy.mockRestore());
  });

  const firstPromise = product.fillRuns('race-run');
  await firstEntered;

  // Commit terminal state while the first snapshot read is still in-flight.
  await advanceRun(owner, { runId: 'race-run', event: { type: 'complete', at: 5_500, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });

  // A second read at the newer stamp must NOT receive the stale running snapshot from the first read.
  const second = await product.fillRuns('race-run');
  expect(second[0]?.state).toBe('succeeded');
  expect(second[0]?.final).toBe(true);

  releaseFirst();
  const first = await firstPromise;
  expect(first[0]?.state).toBe('running');
});

test('fillRuns(runId) refreshes trace summary for a finalized run until trace.summary seals it', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-fill-trace-seal-'));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  const product = productOver(work, 'seal-product');
  cleanup.push(() => product.close());
  await createRun(owner, { runId: 'seal-run', product: 'seal-product', at: 5_000 });
  await advanceRun(owner, { runId: 'seal-run', event: { type: 'plan', at: 5_100, configuration: 'fixture' } });
  await advanceRun(owner, { runId: 'seal-run', event: { type: 'start', at: 5_200, stages: 1 } });
  await advanceRun(owner, { runId: 'seal-run', event: { type: 'complete', at: 5_500, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });

  const traceFile = join(productStoreFolder(join(work, 'seal-product'), join(work, 'knowledge')), 'traces', 'seal-run.jsonl');
  const span1 = JSON.stringify({
    traceId: '11111111111111111111111111111111', spanId: '1111111111111111',
    name: 'fill.run', startTimeUnixNano: '5000000000', endTimeUnixNano: '5400000000', attributes: [],
  });
  writeFileSync(traceFile, `${span1}\n`, 'utf8');

  const spy = spyOn(fillRunsModule, 'readFillRunDetail');
  cleanup.push(() => spy.mockRestore());

  const beforeClose = await product.fillRuns('seal-run');
  expect(beforeClose[0]?.final).toBe(true);
  expect(beforeClose[0]?.traceSealed).toBe(false);
  expect(beforeClose[0]?.summary?.spans).toBe(1);

  // Worker finishes closeTrace and appends trace.summary after DB terminal state committed.
  const summarySpan = JSON.stringify({
    traceId: '11111111111111111111111111111111', spanId: '2222222222222222',
    name: 'trace.summary', startTimeUnixNano: '5500000000', endTimeUnixNano: '5500000000', attributes: [],
  });
  appendFileSync(traceFile, `${summarySpan}\n`, 'utf8');

  const afterClose = await product.fillRuns('seal-run');
  expect(afterClose[0]?.final).toBe(true);
  expect(afterClose[0]?.traceSealed).toBe(true);
  expect(afterClose[0]?.summary?.spans).toBe(2);
  // DB snapshot was reused; only the trace file was re-read.
  expect(spy).toHaveBeenCalledTimes(1);
});

test('fillPlan coalesces concurrent forecast reads, invalidates on origin/shallow changes, and never joins an older in-flight stamp', async () => {
  const work = mkdtempSync(join(tmpdir(), 'madarch-plan-memo-'));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  const draft = createDraft({ home: join(work, 'home'), name: 'plan-product', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(draft.message);
  const validated = validateProductManifests(draft.folder);
  if (!validated.ok) throw new Error(JSON.stringify(validated.findings));
  if (validated.value === undefined) throw new Error('validated manifests missing');
  const planOwner = await createTestDatabaseOwner();
  cleanup.push(() => planOwner.close());
  const contract = withManifestContract(graphContractOf(validated.value.manifest));
  await prepareTestStore(planOwner, { contract });
  await publishValidatedManifests(planOwner, validated.value, contract);

  const storeRoot = join(work, 'knowledge');
  const product = new KnowledgeProduct({ productFolder: draft.folder, storeRoot });
  Object.assign(product, {
    open: async () => planOwner,
    openStore: async () => planOwner,
  });
  cleanup.push(() => product.close());

  const spy = spyOn(fillStagesModule, 'previewStagesFill');
  cleanup.push(() => spy.mockRestore());

  const [first, second] = await Promise.all([
    product.fillPlan(['code.file'], true),
    product.fillPlan(['code.file'], true),
  ]);
  expect(first.planDigest).toBe(second.planDigest);
  expect(spy).toHaveBeenCalledTimes(1);

  const third = await product.fillPlan(['code.file'], true);
  expect(third.planDigest).toBe(first.planDigest);
  expect(spy).toHaveBeenCalledTimes(1);

  // Changing origin URL at the same HEAD invalidates the forecast cache.
  execFileSync('git', ['-C', draft.folder, 'remote', 'add', 'origin', 'https://example.com/plan-product.git'], { env: gitEnv(SAMPLE_IDENTITY) });
  await product.fillPlan(['code.file'], true);
  expect(spy).toHaveBeenCalledTimes(2);

  // Adding and removing a shallow history boundary at the same HEAD invalidates the forecast cache.
  const head = execFileSync('git', ['-C', draft.folder, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: gitEnv(SAMPLE_IDENTITY) }).trim();
  const shallowPath = join(draft.folder, '.git', 'shallow');
  writeFileSync(shallowPath, `${head}\n`, 'utf8');
  await product.fillPlan(['code.file'], true);
  expect(spy).toHaveBeenCalledTimes(3);
  rmSync(shallowPath, { force: true });
  await product.fillPlan(['code.file'], true);
  expect(spy).toHaveBeenCalledTimes(4);

  // A newer store stamp must not join an older in-flight forecast.
  spy.mockRestore();
  const originalPreview = fillStagesModule.previewStagesFill;
  let releasePreview!: () => void;
  let previewCalls = 0;
  const previewEntered = new Promise<void>(resolve => {
    const raceSpy = spyOn(fillStagesModule, 'previewStagesFill').mockImplementation(async (...args) => {
      previewCalls += 1;
      if (previewCalls === 1) {
        resolve();
        await new Promise<void>(done => { releasePreview = done; });
      }
      return await originalPreview(...args);
    });
    cleanup.push(() => raceSpy.mockRestore());
  });
  await createRun(planOwner, { runId: 'plan-race-1', product: 'plan-product', at: 6_000 });
  const staleForecast = product.fillPlan(['code.file'], true);
  await previewEntered;
  await createRun(planOwner, { runId: 'plan-race-2', product: 'plan-product', at: 6_100 });
  const freshForecast = await product.fillPlan(['code.file'], true);
  expect(freshForecast.planDigest).toBe(first.planDigest);
  expect(previewCalls).toBe(2);
  releasePreview();
  await staleForecast;
});
