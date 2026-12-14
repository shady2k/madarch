import { expect } from 'bun:test';
import { parseDocument } from 'yaml';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { claimFillRun, openFillRunQueue } from '../src/fill/run-jobs.js';
import { readFillEnd, readProgress, readRunPlans } from '../src/graph/fill-orchestration.js';
import { runFillRole } from '../src/knowledge/fill-role.js';
import { readRun } from '../src/graph/fill-state.js';
import { writePluginsUnconfined } from '../src/knowledge/settings.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { withStorePreparationOwner } from '../src/product/store-preparation.js';
import { knowledgeRootOf, productStoreFolder } from '../src/product/store.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { commitProduct, makeProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { operationRequest } from './operation-request.js';

export async function exerciseFillAdmission(drift: boolean): Promise<void> {
  await withStorePreparationOwner(async () => {
    const home = mkdtempSync(join(tmpdir(), 'madarch-admission-'));
    const source = join(home, 'source');
    mkdirSync(source);
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: source, env: gitEnv(SAMPLE_IDENTITY) });
    writeFileSync(join(source, 'example.ts'), 'export const value = 1;\n');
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
    const post = async (path: string, input: unknown) => (await operationRequest(part, new Request('http://localhost' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }))).response;
    let owner: Awaited<ReturnType<typeof createDatabaseOwner>> | undefined;
    let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
    try {
      const selection = { selected: ['code.directory'], pluginsOnly: true };
      const preview = await post('/api/fill-plans', selection);
      const body = await preview.json();
      expect(preview.status, JSON.stringify(body)).toBe(200);
      const planDigest = body.plan.planDigest as string;
      expect(typeof planDigest).toBe('string');
      expect(body.plan.executor).toEqual({ agent: null, model: null, reasoning: null });
      owner = await createDatabaseOwner({ store: join(store, 'graph'), connectOnly: true });
      queue = await openFillRunQueue(owner);

      if (drift) {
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

        const words = parseDocument(readFolderManifestText(folder));
        words.setIn(['kinds', 'code.directory', 'labels', 'en', 'one'], 'Directory record');
        writeFolderManifest(folder, words.toString());
        commitProduct(folder, 'Change the directory kind label');
        const labelled = await post('/api/fill-plans', selection);
        const labelledPlan = (await labelled.json()).plan;
        expect(labelledPlan.planDigest).toBe(planDigest);
        expect(labelledPlan.kinds.find((kind: { kind: string }) => kind.kind === 'code.directory').labels.en.one).toBe('Directory record');
      }

      const accepted = await post('/api/fill-runs', { ...selection, planDigest });
      const started = await accepted.json();
      expect(accepted.status, JSON.stringify(started)).toBe(202);
      const { runId } = started;
      // Read the durable job without claiming it. The role must do the first claim, after any catalogue change.
      const { rows: jobs } = await owner.run(tx => tx.query<{ data: unknown }>(
        "SELECT data FROM pgboss.job WHERE name = 'fill-runs' AND state = 'created'",
      ));
      expect(jobs).toEqual([{ data: { product: folder, store, runId, confirmed: true } }]);
      expect(await readRun(owner, runId)).toMatchObject({
        admission: { planDigest, executor: { agent: null, model: null }, targets: { requested: ['code.directory'] } },
      });

      if (drift) {
        const file = join(folder, 'madarch', 'plugins.lock');
        const lock = parseDocument(readFileSync(file, 'utf8'));
        const entries = lock.toJS().plugins as { id: string }[];
        expect(entries.some(entry => entry.id === 'disk')).toBe(true);
        lock.set('plugins', entries.filter(entry => entry.id !== 'disk'));
        writeFileSync(file, lock.toString());
        commitProduct(folder, 'Remove the producer required for directory inputs');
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
      const response = (await operationRequest(part, new Request(`http://localhost/api/fill-runs/${runId}`))).response;
      const run = (await response.json()).run;
      expect(response.status).toBe(200);
      expect(run.planDigest).toBe(planDigest);
      const plans = await readRunPlans(owner, runId);
      if (drift) {
        expect(run.state).toBe('failed');
        expect(run.publishedUnits).toBe(0);
        expect(run.message).toContain('Prepare a new plan');
        expect(run.message).toContain('selected producer disk has no enabled lock');
        expect(plans).toEqual([]);
        expect((await readProgress(owner, runId)).some(event => event.kind === 'unit-started')).toBe(false);
      } else {
        expect(run.state, logs.join('\n')).toBe('succeeded');
        expect(run.publishedUnits).toBeGreaterThan(0);
        const persisted = (await readRun(owner, runId))!.admission!;
        const roots = plans.map(plan => plan.stageUnitId);
        for (const { plugin, kind } of persisted.declaration.turns) {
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
      await product.close();
      await queue?.stop();
      await owner?.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
