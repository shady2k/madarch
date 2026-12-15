import { expect } from 'bun:test';
import { parseDocument } from 'yaml';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { claimFillRun, FILL_RUN_QUEUE, openFillRunQueue } from '../src/fill/run-jobs.js';
import { readPublishedManifest } from '../src/graph/manifest-publication.js';
import { readFillEnd, readProgress, readRunConfiguration, readRunPlans } from '../src/graph/fill-orchestration.js';
import { runFillRole } from '../src/knowledge/fill-role.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { advanceRun, readRun } from '../src/graph/fill-state.js';
import { writePluginsUnconfined } from '../src/knowledge/settings.js';
import type { FillStep } from '../src/model/fill-step-view.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { withStorePreparationOwner } from '../src/product/store-preparation.js';
import { knowledgeRootOf, productStoreFolder } from '../src/product/store.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { commitProduct, makeProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { operationRequest } from './operation-request.js';
import { publishFixtureCatalogue } from './fill-publication-fixture.js';
import { browserFetch } from './browser-session.js';
import { startPreparedServer } from './prepared-server.js';
import type { StartedServer } from '../src/server/http.js';

interface BrowserAdmission {
  appFolder: string;
  confirm(input: {
    url: string;
    changeCondition(): Promise<void>;
    queued(): Promise<unknown[]>;
  }): Promise<Response>;
  observeRun(url: string, runId: string): Promise<void>;
}

export async function exerciseFillAdmission(scenario: 'dirty' | 'drift' | 'retry' | 'without-digest', browser?: BrowserAdmission): Promise<void> {
  await withStorePreparationOwner(async () => {
    const home = mkdtempSync(join(tmpdir(), 'madarch-admission-'));
    const source = join(home, 'source');
    cpSync(join(import.meta.dir, 'fixtures/observation-relay/repository'), source, { recursive: true });
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: source, env: gitEnv(SAMPLE_IDENTITY) });
    commitProduct(source, 'Add source');
    const folder = makeProduct(home, 'fixture', source, 'source');
    useFixturePlugins(folder, ['disk']);
    commitProduct(folder, 'Keep the deterministic repository inventory');
    const storeRoot = knowledgeRootOf(home);
    const store = productStoreFolder(folder, storeRoot);
    const product = new KnowledgeProduct({ productFolder: folder, storeRoot, fillQueued: true });
    const part = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const errors: string[] = [];
    const post = async (path: string, input: unknown) => (await operationRequest(part, new Request('http://localhost' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }), error => errors.push(error instanceof Error ? error.message : String(error)))).response;
    let owner: Awaited<ReturnType<typeof createDatabaseOwner>> | undefined;
    let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
    let server: StartedServer | undefined;
    try {
      const workspace = join(folder, 'workspace.yaml');
      const committedWorkspace = readFileSync(workspace, 'utf8');
      const lockFile = join(folder, 'madarch', 'plugins.lock');
      const committedLock = readFileSync(lockFile, 'utf8');
      const disabledStage = '\nfill:\n  stages:\n    plugin-turns:\n      enabled: false\n';
      const catalogueAtStart = readFolderManifestText(folder);
      if (browser !== undefined) {
        const env = { ...process.env, MADARCH_HOME: home };
        writePluginsUnconfined(env, true);
        server = await startPreparedServer({
          productFolder: folder, appFolder: browser.appFolder, knowledgeRoot: storeRoot, fillProcess: false, port: 0, env,
        });
      }
      const selection = { selected: ['code.directory'], pluginsOnly: true, retries: 2, ...(scenario === 'dirty' ? { language: 'ru' } : {}) };
      const initial = await post('/api/fill-plans', selection);
      const initialPlan = await initial.json();
      expect(initial.status, JSON.stringify({ response: initialPlan, errors })).toBe(200);
      if (scenario === 'dirty') {
        writeFileSync(workspace, manifestWithRepo(committedWorkspace, { name: 'draft-checkout', linked: true }) + disabledStage);
        writeFileSync(lockFile, 'plugins: [invalid');
      }
      const preview = await post('/api/fill-plans', selection);
      const body = await preview.json();
      expect(preview.status, JSON.stringify(body)).toBe(200);
      const planDigest = body.plan.planDigest as string;
      expect(typeof planDigest).toBe('string');
      expect(planDigest).toBe(initialPlan.plan.planDigest);
      expect(body.plan.executor).toEqual({ agent: null, model: null, reasoning: null });
      const previewSteps = body.plan.steps as FillStep[];
      expect(previewSteps.length).toBeGreaterThan(1);
      expect(previewSteps.every(step => step.forecast !== undefined)).toBe(true);
      expect(previewSteps).toContainEqual(expect.objectContaining({ state: 'waiting', wait: { reason: expect.any(String) } }));
      expect(previewSteps.every(step => step.attempt === 0 && step.attemptLimit === 3)).toBe(true);
      expect(previewSteps.every(step => step.changes.availability === 'unavailable')).toBe(true);
      owner = await createDatabaseOwner({ store: join(store, 'graph'), connectOnly: true });
      queue = await openFillRunQueue(owner);

      if (scenario === 'drift') {
        const conflict = await post('/api/fill-runs', { ...selection, selected: ['code.repository'], planDigest });
        expect(conflict.status, await conflict.clone().text()).toBe(409);
        expect(await conflict.json()).toEqual({ error: expect.objectContaining({ code: 'FILL_PLAN_CHANGED' }) });
        expect(await claimFillRun(queue)).toBeNull();

        const agent = { selected: ['code.directory'], agent: 'claude-code', model: 'fixture-a' };
        const agentPreview = await post('/api/fill-plans', agent);
        const agentPlan = (await agentPreview.json()).plan;
        expect(agentPreview.status).toBe(200);
        for (const changed of [{ model: 'fixture-b' }, { agent: 'omp' }]) {
          const refused = await post('/api/fill-runs', { ...agent, ...changed, planDigest: agentPlan.planDigest });
          expect(refused.status).toBe(409);
          expect((await refused.json()).error.code).toBe('FILL_PLAN_CHANGED');
          expect(await claimFillRun(queue)).toBeNull();
        }

        const settings = join(store, 'writer.json');
        writeFileSync(settings, JSON.stringify({ agent: 'claude-code', model: 'fixture-a' }));
        const fromDefaults = (await (await post('/api/fill-plans', { selected: ['code.directory'] })).json()).plan;
        expect(fromDefaults.executor).toEqual({ agent: 'claude-code', model: 'fixture-a', reasoning: null });
        writeFileSync(settings, JSON.stringify({ agent: 'claude-code', model: 'fixture-b' }));
        const staleDefault = await post('/api/fill-runs', { selected: ['code.directory'], planDigest: fromDefaults.planDigest });
        expect(staleDefault.status).toBe(409);
        expect((await staleDefault.json()).error.code).toBe('FILL_PLAN_CHANGED');
        expect(await claimFillRun(queue)).toBeNull();

        const unknown = await post('/api/fill-plans', { ...agent, agent: 'no-such-agent' });
        expect(unknown.status).toBe(409);
        expect((await unknown.json()).error).toMatchObject({ code: 'FILL_CONFLICT', message: expect.stringContaining('no-such-agent') });
        writeFileSync(settings, 'not JSON');
        const invalidSettings = await post('/api/fill-plans', { selected: selection.selected });
        expect(invalidSettings.status).toBe(409);
        expect((await invalidSettings.json()).error.message).toContain('writer.json:1:');
        writeFileSync(settings, JSON.stringify({ agent: 'claude-code', model: 'fixture-b' }));

        writeFileSync(workspace, committedWorkspace + disabledStage);
        commitProduct(folder, 'Disable the execution stage');
        await publishFixtureCatalogue(owner, folder);
        const disabled = await post('/api/fill-plans', selection);
        expect(disabled.status).toBe(409);
        const disabledError = (await disabled.json()).error;
        expect(disabledError.code).toBe('FILL_CONFLICT');
        expect(disabledError.message).toContain(workspace);
        expect(disabledError.message).toContain('plugin-turns is disabled');
        writeFileSync(workspace, committedWorkspace);
        writeFileSync(lockFile, 'plugins: [invalid');
        commitProduct(folder, 'Break the plugin lock');
        await expect(publishFixtureCatalogue(owner, folder)).rejects.toThrow('plugins.lock:1:');
        const lastPublished = await post('/api/fill-plans', selection);
        expect(lastPublished.status).toBe(409);
        expect((await lastPublished.json()).error.message).toContain('plugin-turns is disabled');
        writeFileSync(lockFile, committedLock);

        const catalogue = readFolderManifestText(folder);
        const changedRules = parseDocument(catalogue);
        changedRules.setIn(['kinds', 'code.directory', 'applicability'], { dependencies: ['code.repository'], markers: [] });
        writeFolderManifest(folder, changedRules.toString());
        commitProduct(folder, 'Change an applicability dependency');
        await publishFixtureCatalogue(owner, folder);
        const staleRules = await post('/api/fill-runs', { ...selection, planDigest });
        expect(staleRules.status).toBe(409);
        expect((await staleRules.json()).error.code).toBe('FILL_PLAN_CHANGED');
        expect(await claimFillRun(queue)).toBeNull();
        writeFolderManifest(folder, catalogue);

        const words = parseDocument(readFolderManifestText(folder));
        words.setIn(['kinds', 'code.directory', 'labels', 'en', 'one'], 'Directory record');
        writeFolderManifest(folder, words.toString());
        commitProduct(folder, 'Change the directory kind label');
        await publishFixtureCatalogue(owner, folder);
        const labelled = await post('/api/fill-plans', selection);
        const labelledPlan = (await labelled.json()).plan;
        expect(labelledPlan.planDigest).toBe(planDigest);
        expect(labelledPlan.kinds.find((kind: { kind: string }) => kind.kind === 'code.directory').labels.en.one).toBe('Directory record');
      }

      const confirmed = scenario !== 'without-digest';
      const queued = async () => (await owner!.run(tx => tx.query<{ data: unknown }>(
        "SELECT data FROM pgboss.job WHERE name = 'fill-runs' AND state = 'created'",
      ))).rows;
      const changeCondition = async () => {
        const changedRules = parseDocument(readFolderManifestText(folder));
        changedRules.setIn(['kinds', 'code.directory', 'applicability'], { dependencies: ['code.repository'], markers: [] });
        writeFolderManifest(folder, changedRules.toString());
        commitProduct(folder, 'Change the directory applicability dependency before confirmation');
        await publishFixtureCatalogue(owner!, folder);
      };
      const accepted = browser === undefined
        ? await post('/api/fill-runs', confirmed ? { ...selection, planDigest } : selection)
        : await browser.confirm({ url: server!.url, changeCondition, queued });
      const started = await accepted.json();
      expect(accepted.status, JSON.stringify(started)).toBe(202);
      const { runId } = started;
      const acceptedDigest = browser === undefined ? planDigest : started.plan.planDigest as string;
      const expectedSteps = confirmed ? previewSteps : previewSteps.map(({ forecast: _forecast, ...step }) => step);
      const acceptedSteps = browser === undefined ? expectedSteps : started.plan.steps as FillStep[];
      const attemptLimit = acceptedSteps[0]!.attemptLimit;
      expect(started.plan.steps).toEqual(acceptedSteps);
      if (confirmed) {
        // Read the durable job without claiming it. The role must do the first claim, after any catalogue change.
        expect(await queued()).toEqual([{ data: { product: folder, store, runId, confirmed: true } }]);
        expect(await readRun(owner, runId)).toMatchObject({
          admission: { planDigest: acceptedDigest, executor: { agent: null, model: null }, targets: { requested: ['code.directory'] } },
        });
        const waiting = (await operationRequest(part, new Request(`http://localhost/api/fill-runs/${runId}`))).response;
        expect(waiting.status).toBe(200);
        expect((await waiting.json()).run.steps).toEqual(acceptedSteps);
      }

      if (scenario === 'dirty') {
        const saved = (await readRun(owner, runId))!.admission!;
        expect(saved.settings.language).toBe('ru');
        expect(readFolderManifestText(folder)).toBe(catalogueAtStart);
        expect((await readPublishedManifest(owner, saved.manifestPoint))?.language ?? 'en').toBe('en');
      }

      if (scenario === 'retry') {
        const first = await claimFillRun(queue);
        if (first === null) throw new Error('The queue did not yield the confirmed job.');
        expect(first.attempt).toBe(0);
        const database = { transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(EMPTY_CONTRACT) };
        expect((await advanceRun(database, { runId, event: { type: 'plan', at: Date.now(), configuration: 'fixture' } })).ok).toBe(true);
        expect(await queue.fail(FILL_RUN_QUEUE, first, 'fixture worker interrupted during planning')).toBe('retry');
        await owner.run(tx => tx.query('UPDATE pgboss.job SET start_after = clock_timestamp() WHERE id = $1::uuid', [first.id]));
      }
      if (scenario === 'drift' || scenario === 'retry') {
        useFixturePlugins(folder, [], ['code.directory', 'code.repository']);
        const lock = parseDocument(committedLock);
        const entries = lock.toJS().plugins as { id: string }[];
        expect(entries.some(entry => entry.id === 'disk')).toBe(true);
        lock.set('plugins', entries.filter(entry => entry.id !== 'disk'));
        writeFileSync(lockFile, lock.toString());
        commitProduct(folder, 'Remove the producer required for directory inputs');
        await publishFixtureCatalogue(owner, folder);
      }
      const env = { ...process.env, MADARCH_HOME: home };
      writePluginsUnconfined(env, true);
      const logs: string[] = [];
      let done = false;
      const timer = setInterval(() => {
        void readFillEnd(owner!, runId).then(end => { done ||= end !== null; }).catch(() => undefined);
      }, 50);
      try {
        const result = await runFillRole({
          knowledgeRoot: storeRoot, env, idle: () => done, log: line => logs.push(line),
          openStore: async graph => await createDatabaseOwner({ store: graph, connectOnly: true }),
        });
        expect(result, logs.join('\n')).toBe(0);
      } finally {
        clearInterval(timer);
      }
      const response = server === undefined
        ? (await operationRequest(part, new Request(`http://localhost/api/fill-runs/${runId}`))).response
        : await browserFetch(`${server.url}/api/fill-runs/${runId}`);
      const run = (await response.json()).run;
      expect(response.status).toBe(200);
      const actualSteps = run.steps as FillStep[];
      const plannedSteps = (steps: readonly FillStep[]) => steps.map(({ stepKey, dependsOn, forecast }) => ({ stepKey, dependsOn, forecast }));
      expect(plannedSteps(actualSteps)).toEqual(plannedSteps(acceptedSteps));
      expect(actualSteps.every(step => step.state === 'settled' && step.attemptLimit === attemptLimit)).toBe(true);
      if (scenario !== 'drift') {
        expect(actualSteps).toContainEqual(expect.objectContaining({ kind: 'code.directory', attempt: 1 }));
        const repositoryStep = actualSteps.find(step => step.kind === 'code.repository');
        expect(repositoryStep?.changes.availability).toBe('partial');
        expect(repositoryStep?.changes.created).toContainEqual(expect.objectContaining({
          kind: 'code.repository', journal: {
            runId, generation: 1, unitId: 'plugin-turns/disk:code.repository', operationUid: expect.any(String), assertionUid: expect.any(String),
          },
        }));
      }
      expect(run.planDigest).toBe(confirmed ? acceptedDigest : undefined);
      if (!confirmed) {
        const stepPlan = (await readRunConfiguration(owner, runId))?.snapshot.stepPlan;
        expect(stepPlan).toHaveLength(previewSteps.length);
      }
      const plans = await readRunPlans(owner, runId);
      if (scenario === 'drift') {
        expect(run.state).toBe('failed');
        expect(run.publishedUnits).toBe(0);
        expect(run.message).toContain('Prepare a new plan');
        expect(run.message).toContain('selected producer disk has no enabled lock');
        expect(plans).toEqual([]);
        expect((await readProgress(owner, runId)).some(event => event.kind === 'unit-started')).toBe(false);
        await browser?.observeRun(server!.url, runId);
      } else {
        expect(run.state, logs.join('\n')).toBe('succeeded');
        expect(run.publishedUnits).toBeGreaterThan(0);
        const persisted = (await readRun(owner, runId))!.admission!;
        const roots = plans.map(plan => plan.stageUnitId);
        for (const { plugin, kind } of persisted?.declaration.turns ?? []) {
          expect(roots).toContain(`${plugin}:${kind}`);
        }
        const events = await readProgress(owner, runId);
        const repository = plans.find(plan => plan.stageUnitId === 'disk:code.repository')!;
        const directory = plans.find(plan => plan.stageUnitId === 'disk:code.directory')!;
        const published = events.find(event => event.unitId === repository.unitId && event.kind === 'unit-published')!;
        const started = events.find(event => event.unitId === directory.unitId && event.kind === 'unit-started')!;
        expect(published.seq).toBeLessThan(started.seq);
      }
    } finally {
      await server?.stop();
      await product.close();
      await queue?.stop();
      await owner?.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
