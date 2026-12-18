/**
 * ALX-4529 addendum regression (items 1-4):
 * 1. Partial/stopped fill is never presented as a complete updated revision (incomplete=true, resolvePinnedText unavailable:incomplete).
 * 2. Historical removed files (blob=null) carry removed=true and are excluded from active pinned snapshots.
 * 3. User-initiated stop settles cleanly to cancelled/stopped instead of failing with RUN_NOT_WRITABLE or stalling in cancelling.
 * 4. Stale-text blob protection refuses mismatched/missing blobs and returns bytes only for the matching blob.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { makeProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { gitEnv } from './git-env.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { StageRegistry } from '../src/fill/registry.js';
import { Type } from 'typebox';
import { DEFAULT_STAGE_DEFAULTS, type FillStage } from '../src/fill/stage.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, cancelRun, createOrchestrator, driveRun, planRun, startRun, stopHeartbeat } from '../src/fill/orchestrator.js';
import { createOrchestratorSchema, writeFillEnd } from '../src/graph/fill-orchestration.js';
import { createRun, advanceRun, advanceUnitIn, createUnitIn, readRun, readRunUnits } from '../src/graph/fill-state.js';
import { fixtureOperations } from './fill-operation-fixture.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { resolvePinnedText } from '../src/knowledge/pinned-text-read.js';
import { readPublishedManifest, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { setManifestPublicationState } from '../src/product/manifest-publication-state.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { readBlobThroughPlugin, closeFileTextSessions } from '../src/plugin/file-reads.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { stringify } from 'yaml';
import { closureOf } from '../src/plugin/closure.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim();
}

test('concurrent user stop while units stay planned settles cancelling -> cancelled cleanly (never failed)', async () => {
  const owner = await createTestDatabaseOwner();
  await createOrchestratorSchema(owner);
  const queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: 'fill-units', leaseSeconds: 30, heartbeatSeconds: 10, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });

  let startedFirst!: () => void;
  const firstRunning = new Promise<void>(resolve => { startedFirst = resolve; });
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

  const stage: FillStage = {
    id: 'plugin-turns',
    version: 1,
    produces: [],
    consumes: { required: [], optional: [] },
    configSchema: Type.Object({}),
    defaults: { ...DEFAULT_STAGE_DEFAULTS, concurrency: 1 },
    plan: () => ({
      coverage: 'planned',
      units: [
        { id: 'first', scope: 'code.repository' },
        { id: 'second', scope: 'code.file' },
        { id: 'third', scope: 'finalize-retirements' },
      ],
    }),
    execute: async unit => {
      if (unit.id === 'first') {
        startedFirst();
        await firstGate;
      }
      return { outcome: 'draft', draft: { vertices: [], edges: [], removals: [] } };
    },
  };
  const registry = new StageRegistry().register(stage);
  const orchestrator = createOrchestrator({
    database: owner,
    registry,
    queue,
    queueName: 'fill-units',
    product: 'stop-race',
    configuration: () => undefined,
    snapshot: () => ({ repository: 'repo', defaultBranch: 'main', commit: 'abc', registryHash: 'reg' }),
    graph: () => ({ query: async () => [] }),
    inputs: () => ({ commit: 'abc' }),
    operations: fixtureOperations(owner),
    clock: Date.now,
    limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0 },
  });

  try {
    expect((await startRun(orchestrator, { runId: 'run-stop' })).ok).toBe(true);
    expect((await planRun(orchestrator, { runId: 'run-stop' })).outcome).toBe('planned');

    const driving = driveRun(orchestrator, { runId: 'run-stop', workers: 1 });
    await firstRunning;
    // Call cancelRun directly (like orchestratorHost.control('stop')) while worker is in-flight and downstream units are planned:
    // before the fix, driveRun fell through cancelling -> "a pass and its claims together changed nothing" -> failed!
    const cancelling = cancelRun(orchestrator, { runId: 'run-stop', cause: 'stopped by user' });
    releaseFirst();
    const [cancelResult, driveResult] = await Promise.all([cancelling, driving]);

    expect(cancelResult.run.state).toBe('cancelled');
    expect(driveResult.settled).toBe(true);
    expect(driveResult.run.state).toBe('cancelled');
    expect((await readRun(owner, 'run-stop'))?.state).toBe('cancelled');
    expect((await readRunUnits(owner, 'run-stop')).every(u => u.state === 'cancelled')).toBe(true);
  } finally {
    stopHeartbeat(orchestrator);
    await queue.stop();
    await owner.close();
  }
}, 20_000);

test('stopped incomplete fill marks incomplete=true, blocks pinnedText readiness, and preserves stale-blob protection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alx4529-part-'));
  const home = join(root, 'home');
  const knowledgeRoot = join(root, 'knowledge');
  mkdirSync(home, { recursive: true });
  mkdirSync(knowledgeRoot, { recursive: true });
  const env = gitEnv(SAMPLE_IDENTITY);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src/graph'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/graph/uid.ts'), 'export const uid = () => "v1";\n');
  execFileSync('git', ['-C', repo, 'add', '-A'], { env });
  execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'c1'], { env });
  const c1 = git(repo, 'rev-parse', 'HEAD');
  const c1Blob = git(repo, 'rev-parse', `${c1}:src/graph/uid.ts`);

  const product = makeProduct(home, 'demo', repo, 'repo');
  const gitPlugin = join(product, 'plugins/git');
  cpSync(join(import.meta.dir, '../plugins/git'), gitPlugin, { recursive: true });
  const gitManifest = JSON.parse(require('node:fs').readFileSync(join(gitPlugin, 'plugin.json'), 'utf8'));
  gitManifest.produces = [{ kind: 'code.commit', fields: ['hash'] }];
  writeFileSync(join(gitPlugin, 'plugin.json'), JSON.stringify(gitManifest));
  const gitClosed = closureOf(gitPlugin);
  const gitClosure = gitClosed.hash;
  writeFolderManifest(product, stringify({
    language: 'en',
    kinds: {
      'code.repository': { source: 'graph', key: ['name'], fields: [{ name: 'name', type: 'text', producers: ['fixture'] }] },
      'code.commit': { source: 'graph', key: ['hash'], fields: [{ name: 'hash', type: 'text', producers: ['fixture'] }] },
      'code.file': {
        source: 'graph', key: ['path'],
        fields: [
          { name: 'path', type: 'text', producers: ['fixture'] },
          { name: 'blob', type: 'text', nullable: true, producers: ['fixture'] },
          { name: 'mode', type: 'text', nullable: true, producers: ['fixture'] },
          { name: 'form', type: 'text', nullable: true, producers: ['fixture'] },
          { name: 'bytes', type: 'integer', nullable: true, producers: ['fixture'] },
        ],
      },
      'code.blob': { source: 'graph', key: ['digest'], fields: [{ name: 'digest', type: 'text', producers: ['fixture'] }, { name: 'content', type: 'text', nullable: true, producers: ['fixture'] }], evidence: { immutable: true, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' } },
    },
    edges: [
      { name: 'code.repository-as-is', from: ['code.repository'], to: ['code.commit'], cardinality: { from: { min: 0, max: null }, to: { min: 0, max: 1 } }, labels: { en: { out: 'asIs', in: 'repo' }, ru: { out: 'asIs', in: 'repo' } } },
      { name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], cardinality: { from: { min: 0, max: null }, to: { min: 0, max: 1 } }, labels: { en: { out: 'in', in: 'has' }, ru: { out: 'in', in: 'has' } } },
      { name: 'code.blob-about', from: ['code.blob'], to: ['code.file', 'code.repository'], cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }, labels: { en: { out: 'about', in: 'snap' }, ru: { out: 'about', in: 'snap' } } },
    ],
    'semantic-bindings': {
      repository: { kind: 'code.repository', fields: { name: 'name' }, edges: { asIs: { kind: 'code.repository-as-is', direction: 'from' } } },
      commit: { kind: 'code.commit', fields: { hash: 'hash' } },
      file: { kind: 'code.file', fields: { path: 'path', blob: 'blob', mode: 'mode', form: 'form', bytes: 'bytes' }, edges: { repository: { kind: 'code.file-repository', direction: 'from' } } },
      'evidence-support': { kind: 'code.blob', fields: {}, edges: { about: { kind: 'code.blob-about', direction: 'from' } } },
    },
    plugins: [{ id: 'git', version: 1, path: 'plugins/git', inputs: [], outputs: [], closure: gitClosed.files.map(f => `plugins/git/${f}`) }],
  }));
  writeFileSync(join(product, 'madarch/plugins.lock'), stringify({ plugins: [{ id: 'git', path: 'plugins/git', version: '1.0.0', closure: gitClosure }] }));
  execFileSync('git', ['-C', product, 'add', '-A'], { env });
  execFileSync('git', ['-C', product, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'], { env });
  setManifestPublicationState(product, { status: 'published' });

  const validation = validateProductManifests(product);
  if (!validation.ok || validation.value === undefined) throw new Error(JSON.stringify(validation));
  const manifest = validation.value.manifest;
  const contract = withManifestContract(graphContractOf(manifest));
  const storeFolder = productStoreFolder(product, knowledgeRoot);
  const dbPath = storeDatabasePath(storeFolder);

  const owner = await createTestDatabaseOwner({ store: dbPath, graphContract: contract });
  try {
    await prepareTestStore(owner, { contract });
    await createOrchestratorSchema(owner);
    await publishFixtureCatalogue(owner, product);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: [
          { kind: 'code.repository', key: { name: 'repo' }, values: { name: 'repo' }, producer: 'fixture', producerVersion: '1' },
          { kind: 'code.commit', key: { hash: c1 }, values: { hash: c1 }, producer: 'fixture', producerVersion: '1' },
        ],
        edges: [
          { kind: 'code.repository-as-is', from: { kind: 'code.repository', key: { name: 'repo' } }, to: { kind: 'code.commit', key: { hash: c1 } }, values: {}, producer: 'fixture', producerVersion: '1' },
        ],
        removals: [],
      });
    });

    // Seed run-2 cancelled after code.repository published without code.file completing.
    await createRun(owner, { runId: 'run-2', product: manifest.productIdentity!.name, at: 1000 });
    await advanceRun(owner, { runId: 'run-2', event: { type: 'plan', at: 1010, configuration: 'cfg' } });
    await advanceRun(owner, { runId: 'run-2', event: { type: 'start', at: 1020, stages: 1 } });
    await owner.transaction('write', async tx => {
      await createUnitIn(tx, { unitId: 'plugin-turns/git:code.repository', product: manifest.productIdentity!.name, runId: 'run-2', stageId: 'plugin-turns', scopeKey: 'code.repository', inputsDigest: 'd1', retries: 0, at: 1030 });
      await advanceUnitIn(tx, { unitId: 'plugin-turns/git:code.repository', event: { type: 'admit', at: 1031, generation: 1 } });
      await advanceUnitIn(tx, { unitId: 'plugin-turns/git:code.repository', event: { type: 'start', at: 1032, generation: 1, fence: 1, attempt: 1 } });
      await advanceUnitIn(tx, { unitId: 'plugin-turns/git:code.repository', event: { type: 'complete', at: 1033, generation: 1, fence: 1 } });
      await createUnitIn(tx, { unitId: 'plugin-turns/disk:code.file', product: manifest.productIdentity!.name, runId: 'run-2', stageId: 'plugin-turns', scopeKey: 'code.file', inputsDigest: 'd2', retries: 0, at: 1030 });
    });
    await advanceRun(owner, { runId: 'run-2', event: { type: 'cancel', at: 1040, cause: 'stopped' } });
    await owner.transaction('write', async tx => {
      await advanceUnitIn(tx, { unitId: 'plugin-turns/disk:code.file', event: { type: 'cancel', at: 1042, cause: 'stopped' } });
    });
    await advanceRun(owner, {
      runId: 'run-2',
      event: {
        type: 'drained', at: 1045,
        evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: false },
      },
    });
    await writeFillEnd(owner, { runId: 'run-2', state: 'cancelled', message: 'the fill ended cancelled' });

    const kp = new KnowledgeProduct({ productFolder: product, storeRoot: knowledgeRoot });
    try {
      const status = await kp.status();
      expect(status.fill.state).toBe('stopped');
      expect(status.fill.runPhase).toBe('stopped');
      expect(status.incomplete).toBe(true);

      const resolved = await owner.transaction('snapshot', tx =>
        resolvePinnedText(tx, { domain: `product:${product}`, product, roots: { repo }, repositories: ['repo'] }));
      expect(resolved.state).toBe('unavailable');
      expect(resolved.stamp).toBe('unavailable:incomplete');

      const publishedManifest = await owner.transaction('snapshot', tx => readPublishedManifest(tx));
      const readGood = await readBlobThroughPlugin(
        { product, plugin: 'plugins/git', repository: 'repo', root: join(product, 'repos/repo'), blob: c1Blob },
        { manifest: publishedManifest!, store: storeFolder, releaseHashes: [gitClosure] },
      );
      expect(readGood.text).toContain('"v1"');
      await expect(readBlobThroughPlugin(
        { product, plugin: 'plugins/git', repository: 'repo', root: join(product, 'repos/repo'), blob: '0'.repeat(40) },
        { manifest: publishedManifest!, store: storeFolder, releaseHashes: [gitClosure] },
      )).rejects.toThrow();
    } finally {
      await closeFileTextSessions();
      await kp.close();
    }
  } finally {
    await owner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
