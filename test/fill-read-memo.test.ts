import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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

  // A new committed write advances the store stamp and invalidates the cached detail.
  await appendProgress(owner, { runId: 'memo-run', at: 12_600, stage: 'plugin-turns', unitId: 'u1', generation: null, kind: 'run-started', summary: 'moved' });
  const fourth = await product.fillRuns('memo-run');
  expect(spy).toHaveBeenCalledTimes(2);
  expect(fourth[0]?.runId).toBe('memo-run');
});

test('fillPlan coalesces concurrent forecast reads and reuses the forecast at an unchanged stamp and commit', async () => {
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
});
