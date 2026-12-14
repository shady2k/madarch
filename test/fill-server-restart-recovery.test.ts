import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { claimFillRun, enqueueFillRun, FILL_RUN_QUEUE, openFillRunQueue } from '../src/fill/run-jobs.js';
import { FILL_UNIT_QUEUE } from '../src/fill/queue-limits.js';
import { startRun, type FillOrchestrator } from '../src/fill/orchestrator.js';
import { advanceChainIn, advanceRun, createRun, createUnitIn, openChainIn, readProductFillState } from '../src/graph/fill-state.js';
import { recordUnitPlanIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import type { StarterTemplate } from '../src/knowledge/starter-templates.js';
import { createDraft } from '../src/product/draft.js';
import { runGit } from '../src/product/git.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { browserSession } from './browser-session.js';
import { gitEnv } from './git-env.js';
import { prepareTestProduct, startPreparedServer } from './prepared-server.js';

const PREVIOUS_DAEMON_RUN_AT = Date.UTC(2020, 0, 1);

const identity = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };

const restartTemplate = {
  id: 'restart-recovery-test',
  title: { en: 'Restart Recovery', ru: 'Restart Recovery' },
  description: { en: 'Minimal kinds for server restart recovery.', ru: 'Minimal kinds for server restart recovery.' },
  kinds: ['guide', 'code.repository', 'code.directory', 'code.file', 'code.blob', 'code.gitlink', 'code.commit', 'code.author'],
} satisfies StarterTemplate;

function makeFixture(root: string, name: string) {
  const home = join(root, 'products');
  const draft = createDraft({
    home, name, gitEnv: gitEnv(identity),
    template: restartTemplate.id, templates: [restartTemplate],
  });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  for (const file of ['catalog.yaml', 'plugins.lock']) {
    const path = join(draft.folder, 'madarch', file);
    const manifest = parseDocument(readFileSync(path, 'utf8'));
    const plugins = manifest.toJS().plugins as { id: string }[];
    manifest.set('plugins', plugins.filter(plugin => ['disk', 'git', 'agent-fill'].includes(plugin.id)));
    writeFileSync(path, manifest.toString());
  }
  for (const args of [['add', '-A'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Filter plugins']]) {
    const result = runGit(draft.folder, args);
    if (!result.ok) throw new Error(result.output);
  }
  return { home, product: { name, folder: draft.folder } };
}

async function serverFor(root: string, home: string) {
  const appFolder = join(root, 'app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Wiki</title>');
  return await startPreparedServer({ productHome: home, appFolder, fillProcess: false, port: 0, log: () => undefined, errorLog: () => undefined });
}

async function runDetail(read: Awaited<ReturnType<typeof browserSession>>, product: string, run: string) {
  const answer = await read(`/products/${product}/api/fill-runs/${run}`);
  expect(answer.status, await answer.clone().text()).toBe(200);
  return (await answer.json()).run;
}

test('starting the server over an unfinished running run marks it terminal, frees the slot, and allows a new fill', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-server-restart-unfinished-'));
  const { home, product } = makeFixture(root, 'control-check');
  let release: Awaited<ReturnType<typeof prepareTestProduct>> | undefined;
  let owner: Awaited<ReturnType<typeof createDatabaseOwner>> | undefined;
  let server: Awaited<ReturnType<typeof serverFor>> | undefined;
  try {
    release = await prepareTestProduct(product.folder, home);
    const store = productStoreFolder(product.folder, knowledgeRootOf(home));
    owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
    const graphContract = withManifestContract(await readPinnedGraphContract(product.folder));
    const database = { transaction: owner.transaction.bind(owner), graphContract };
    const runId = 'update-control-check-6feb1d09d64e';
    // The persisted run belongs to the previous daemon, not this test process.
    const at = PREVIOUS_DAEMON_RUN_AT;
    await createRun(database, { product: product.name, runId, at });
    await writeOrchestration(database, async (tx) => {
      await openChainIn(tx, { product: product.name, at });
      await advanceChainIn(tx, { product: product.name, event: { type: 'start', runId, at } });
    });
    expect((await advanceRun(database, { runId, event: { type: 'plan', at, configuration: 'fixture' } })).ok).toBe(true);
    expect((await advanceRun(database, { runId, event: { type: 'start', at, stages: 1 } })).ok).toBe(true);
    await writeOrchestration(database, async (tx) => {
      await createUnitIn(tx, { unitId: 'stuck-unit', product: product.name, runId, stageId: 'fixture-stage', scopeKey: 'stuck-unit', inputsDigest: 'fixture', retries: 0, at });
      await recordUnitPlanIn(tx, { unitId: 'stuck-unit', generation: 1, runId, stageId: 'fixture-stage', stageUnitId: 'stuck-unit', scope: 'stuck-unit', stagePosition: 0, planPosition: 0, at });
    });
    const queue = await openFillRunQueue(owner);
    try {
      await queue.declare({ name: FILL_UNIT_QUEUE, leaseSeconds: 300, heartbeatSeconds: 30, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
      await queue.enqueue({ queue: FILL_UNIT_QUEUE, data: { unitId: 'stuck-unit', generation: 1 }, singletonKey: 'stuck-unit' });
    } finally {
      await queue.stop();
    }

    server = await serverFor(root, home);
    const session = await browserSession(server.url, home);
    const detail = await runDetail(session, product.name, runId);
    expect(detail).toMatchObject({ state: 'failed', final: true, finishedAt: expect.any(String) });
    expect((await readProductFillState(database, product.name)).chain?.state).toBe('quiescent');

    const started = await session(`/products/${product.name}/api/fill-runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: null, pluginsOnly: true }),
    });
    expect(started.status, await started.clone().text()).toBe(202);
    const { fill: { runId: nextRunId } } = await started.json() as { fill: { runId: string } };
    expect(nextRunId).not.toBe(runId);

    const nextQueue = await openFillRunQueue(owner);
    try {
      let claimed = await claimFillRun(nextQueue);
      for (let i = 0; i < 50 && claimed === null; i += 1) {
        await Bun.sleep(20);
        claimed = await claimFillRun(nextQueue);
      }
      if (claimed === null || claimed.data.runId !== nextRunId) throw new Error(`expected queued job for ${nextRunId}, got ${claimed?.data.runId ?? 'none'}`);
      const admitted = await startRun({ database, product: product.name, clock: Date.now } as unknown as FillOrchestrator, {
        runId: nextRunId,
        claim: { queueService: nextQueue, queue: FILL_RUN_QUEUE, job: claimed },
      });
      expect(admitted).toMatchObject({ ok: true, chain: { state: 'active', context: { activeRunId: nextRunId } } });
      await nextQueue.complete(FILL_RUN_QUEUE, claimed);
    } finally {
      await nextQueue.stop();
    }
  } finally {
    await server?.stop();
    await owner?.close();
    await release?.();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test('starting the server preserves a running run held by a live fill-runs claim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-server-restart-live-claim-'));
  const { home, product } = makeFixture(root, 'live-shop');
  let release: Awaited<ReturnType<typeof prepareTestProduct>> | undefined;
  let owner: Awaited<ReturnType<typeof createDatabaseOwner>> | undefined;
  let server: Awaited<ReturnType<typeof serverFor>> | undefined;
  let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
  let claimed: Awaited<ReturnType<typeof claimFillRun>> = null;
  try {
    release = await prepareTestProduct(product.folder, home);
    const store = productStoreFolder(product.folder, knowledgeRootOf(home));
    owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
    const graphContract = withManifestContract(await readPinnedGraphContract(product.folder));
    const database = { transaction: owner.transaction.bind(owner), graphContract };
    const runId = 'fill-live-worker';
    const at = PREVIOUS_DAEMON_RUN_AT;
    await createRun(database, { product: product.name, runId, at });
    await writeOrchestration(database, async (tx) => {
      await openChainIn(tx, { product: product.name, at });
      await advanceChainIn(tx, { product: product.name, event: { type: 'start', runId, at } });
    });
    expect((await advanceRun(database, { runId, event: { type: 'plan', at, configuration: 'fixture' } })).ok).toBe(true);
    expect((await advanceRun(database, { runId, event: { type: 'start', at, stages: 1 } })).ok).toBe(true);
    queue = await openFillRunQueue(owner);
    expect((await enqueueFillRun(queue, { product: product.folder, store, runId })).created).toBe(true);
    claimed = await claimFillRun(queue);
    if (claimed === null) throw new Error('expected to claim fill-live-worker');

    server = await serverFor(root, home);
    const session = await browserSession(server.url, home);
    const detail = await runDetail(session, product.name, runId);
    expect(detail).toMatchObject({ state: 'running', final: false });
  } finally {
    if (queue !== undefined && claimed !== null) await queue.complete(FILL_RUN_QUEUE, claimed).catch(() => undefined);
    await queue?.stop();
    await server?.stop();
    await owner?.close();
    await release?.();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
