import { browserFetch } from './browser-session.js';
import { validateProductManifests } from '../src/graph/manifest-publication.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { claimFillRun, enqueueFillRun, openFillRunQueue, settleFillRun } from '../src/fill/run-jobs.js';
import { advanceChainIn, advanceRun, createRun, openChainIn, readRun } from '../src/graph/fill-state.js';
import { readFillEnd, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import type { StarterTemplate } from '../src/knowledge/starter-templates.js';
import { createStagesFill } from '../src/product/fill-stages.js';
import { createTestDatabaseOwner } from './test-database.js';
import { daemonFills } from '../src/product/daemon-fills.js';
import { daemonUpdateWatch } from '../src/product/daemon.js';
import { createDraft } from '../src/product/draft.js';
import { runGit } from '../src/product/git.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { gitEnv } from './git-env.js';
import { prepareTestProduct, startPreparedServer } from './prepared-server.js';

const identity = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };

const planningTemplate = {
  id: 'planning-test',
  title: { en: 'Planning', ru: 'Planning' },
  description: { en: 'A guide that needs an agent.', ru: 'A guide that needs an agent.' },
  kinds: ['guide', 'code.repository', 'code.directory', 'code.file', 'code.blob', 'code.gitlink', 'code.commit', 'code.author'],
} satisfies StarterTemplate;

function fixture(root: string, name = 'shop', template?: StarterTemplate) {
  const home = join(root, 'products');
  const draft = createDraft({
    home, name, gitEnv: gitEnv(identity),
    ...(template === undefined ? { template: 'none' } : { template: template.id, templates: [template] }),
  });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  return { home, product: { name, folder: draft.folder } };
}

function commit(folder: string) {
  for (const args of [['add', '-A'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Change the catalogue']]) {
    const result = runGit(folder, args);
    if (!result.ok) throw new Error(result.output);
  }
}

async function serverFor(root: string, home: string) {
  const appFolder = join(root, 'app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Wiki</title>');
  return await startPreparedServer({ productHome: home, appFolder, fillProcess: false, port: 0, log: () => undefined, errorLog: () => undefined });
}

async function runDetail(url: string, product: string, run: string) {
  const answer = await browserFetch(`${url}/products/${product}/api/fill-runs/${run}`);
  expect(answer.status).toBe(200);
  return (await answer.json()).run;
}

test('stage preparation refuses a product before its catalogue is published', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-unpublished-fill-'));
  const { product } = fixture(root, 'shop', planningTemplate);
  const owner = await createTestDatabaseOwner();
  try {
    await expect(createStagesFill({ product: product.folder, database: owner }))
      .rejects.toThrow(product.folder + '/workspace.yaml:1: the graph holds no published catalogue');
  } finally {
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a daemon fill whose catalogue needs an agent fails planning and releases the product', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-daemon-plan-error-'));
  const { home, product } = fixture(root, 'shop', planningTemplate);
  const fills = daemonFills(home, { unconfined: true, log: () => undefined });
  let server: Awaited<ReturnType<typeof serverFor>> | undefined;
  try {
    for (const file of ['catalog.yaml', 'plugins.lock']) {
      const path = join(product.folder, 'madarch', file);
      const manifest = parseDocument(readFileSync(path, 'utf8'));
      const plugins = manifest.toJS().plugins as { id: string }[];
      manifest.set('plugins', plugins.filter(plugin => ['disk', 'git', 'agent-fill'].includes(plugin.id)));
      writeFileSync(path, manifest.toString());
    }
    const kind = join(product.folder, 'madarch/kinds/documentation/document/guide.yaml');
    writeFileSync(kind, readFileSync(kind, 'utf8') + '\nagent: { plugin: agent-fill, fields: "*" }\n');
    commit(product.folder);
    server = await serverFor(root, home);
    const validated = validateProductManifests(product.folder);
    if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
    await fills.publishManifests(validated.value);
    const runId = 'update-needs-agent';
    await expect(fills.run({ product, runId })).rejects.toThrow(/to an agent, and none is chosen/);
    expect(await runDetail(server.url, product.name, runId)).toMatchObject({
      state: 'failed', final: true, finishedAt: expect.any(String),
    });
    const progress = await fills.progress(product.folder);
    expect(progress?.events).toContainEqual(expect.objectContaining({ type: 'run-failed', summary: expect.stringContaining('none is chosen') }));
    expect(await fills.activity({ product })).toMatchObject({ state: 'quiescent', activeRunId: null });
  } finally {
    await fills.stop();
    await server?.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test('the restarted daemon releases old planning runs when it reads the chain', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-daemon-planning-restart-'));
  const { home, product } = fixture(root);
  const fills = daemonFills(home);
  let release: Awaited<ReturnType<typeof prepareTestProduct>> | undefined;
  let owner: Awaited<ReturnType<typeof createDatabaseOwner>> | undefined;
  try {
    release = await prepareTestProduct(product.folder, home);
    const store = productStoreFolder(product.folder, knowledgeRootOf(home));
    owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
    const runId = 'update-interrupted';
    const createdId = 'request-interrupted';
    const graphContract = withManifestContract(await readPinnedGraphContract(product.folder));
    const database = { transaction: owner.transaction.bind(owner), graphContract };
    const at = Date.now() - 10 * 60_000;
    await createRun(database, { product: product.name, runId, at });
    await writeOrchestration(database, async tx => {
      await openChainIn(tx, { product: product.name, at });
      await advanceChainIn(tx, { product: product.name, event: { type: 'start', runId, at } });
    });
    expect((await advanceRun(database, { runId, event: { type: 'plan', at, configuration: 'fixture' } })).ok).toBe(true);
    const queue = await openFillRunQueue(owner);
    try {
      expect((await enqueueFillRun(queue, { product: product.folder, store, runId })).created).toBe(true);
      const claim = await claimFillRun(queue);
      if (claim === null) throw new Error('the fixture did not claim the queued fill');
      expect(await fills.activity({ product })).toMatchObject({ state: 'active', activeRunId: runId, activeRunState: 'planning' });
      expect(await settleFillRun(owner, queue, claim, { ok: true })).toBe('completed');
    } finally {
      await queue.stop();
    }
    await createRun(database, { product: product.name, runId: createdId, at: at + 1 });
    expect(await fills.activity({ product })).toMatchObject({ state: 'quiescent', activeRunId: null });
    expect(await readRun(owner, runId)).toMatchObject({ state: 'failed' });
    expect(await readFillEnd(owner, runId)).toMatchObject({ state: 'failed', message: 'the process that ran it ended' });
    // The first update-watch pass reads whether the product was filled, even if its head never moved.
    await fills.filled(product.folder);
    expect(await readRun(owner, createdId)).toMatchObject({ state: 'failed' });
  } finally {
    await fills.stop();
    await owner?.close();
    await release?.();
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);

test('the daemon update watcher uses the product agent choice in a custom products home', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-daemon-update-agent-'));
  const { home, product } = fixture(root);
  const { product: other } = fixture(root, 'other-shop');
  const settings = join(root, 'account', '.config', 'madarch');
  const previousHome = process.env.HOME;
  const started: string[] = [];
  const watch = daemonUpdateWatch(home, {
    filled: async () => true,
    publishedRepositories: async () => [],
    activity: async () => ({ state: 'idle', activeRunId: null, activeRunState: null }),
    run: async ({ product, runId }) => {
      started.push(product.name);
      return { ok: true, runId, state: 'succeeded', settled: true, units: [], passes: 0, work: 0, reused: [], retryWaitMs: 0, foundNothing: [] };
    },
  }, { debounceMs: 0, intervalMs: 0, log: () => undefined });
  try {
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, 'fill-agent.json'), JSON.stringify({ agent: 'claude' }));
    process.env.HOME = join(root, 'account');
    const store = productStoreFolder(other.folder, knowledgeRootOf(home));
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'writer.json'), JSON.stringify({ roles: { writing: { agent: 'claude-code' } } }));
    await watch.outset();
    for (const folder of [product.folder, other.folder]) {
      writeFileSync(join(folder, 'README.md'), 'A new commit\n');
      commit(folder);
    }
    await watch.pass();
    expect(started).toEqual([other.name]);
  } finally {
    watch.stop();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});
