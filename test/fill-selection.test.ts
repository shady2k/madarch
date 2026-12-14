import { browserFetch } from './browser-session.js';
import { operationRequest } from './operation-request.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
/** The fill page's press uses the same target resolution and engine as the CLI, without saving a draft selection. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { writeOrchestration, readFillEnd, recordRunConfigurationIn } from '../src/graph/fill-orchestration.js';
import { createRun } from '../src/graph/fill-state.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { createDraft } from '../src/product/draft.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import type { StartedServer } from '../src/server/http.js';
import { startPreparedServer } from './prepared-server.js';
import { createKnowledgePart } from '../src/server/knowledge.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { gitEnv } from './git-env.js';
import { useExtractedGlossary } from './extracted-glossary-fixture.js';
import { parseDocument } from 'yaml';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';

const IDENTITY = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };

/** The glossary the product holds. */
const GLOSSARY = `# Glossary

- **Fill** — the one run that reads a product's repositories and writes its graph.
`;

/** The reason this machine cannot run a plugin, when it cannot: the cases are skipped with it, never passed. */
const sandboxProblem: string | undefined = await (async (): Promise<string | undefined> => {
  if (process.env['MADARCH_PLUGIN_SANDBOX'] === 'off') return undefined;
  const parent = cgroupParent();
  const delegation = checkCgroupDelegation(parent);
  if (delegation !== undefined) return delegation.message;
  const problem = await sandboxSetupProblem({ cgroupParent: parent });
  return problem?.message;
})();

let work: string;
let home: string;
let folder: string;
let product: string;
let server: StartedServer;

/** The product's wiki address of one API path. */
const address = (path: string): string => `${server.url}/products/${product}${path}`;

/** One API answer, parsed. */
async function call(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await browserFetch(address(path), init);
  return { status: response.status, body: await response.json() };
}

describe('fill request settings', () => {
  const part = createKnowledgePart({
    json: (status, body) => Response.json(body, { status }),
    refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
    errorLog: () => undefined,
  }, { folder: join(tmpdir(), 'madarch-fill-selection-settings') } as KnowledgeProduct, () => []);

  test('product settings load without a reset preview and the preview is available on demand', async () => {
    const folder = join(tmpdir(), 'madarch-settings-preview');
    const plan = { store: ['graph'], agentPages: [], keptPages: [], unansweredQuestions: [], keptAnswers: [] };
    let previews = 0;
    const product = Object.assign(Object.create(KnowledgeProduct.prototype) as KnowledgeProduct, {
      options: { productFolder: folder },
      product: () => ({ name: 'shop', id: 'shop', folder }),
      manifestRead: async () => ({ present: false }),
      storeFolder: () => folder,
      chosenAgent: () => null,
      modelRoles: () => ({}),
      editorialRequestsPerPage: () => 2,
      pauseAfterTokens: () => null,
      runTokenCap: () => null,
      runRetries: () => null,
      resetPlan: async () => { previews += 1; return plan; },
    });
    const routes = createKnowledgePart({
      json: (status, body) => Response.json(body, { status }),
      refused: (status, error) => ({ response: Response.json({ error }, { status }) }),
      errorLog: () => undefined,
    }, product, () => []);
    const settings = (await routes.productSettings(new Request('http://wiki.test/api/product-settings'))).response;
    expect(settings.status).toBe(200);
    expect(previews).toBe(0);
    expect(await settings.json()).not.toHaveProperty('danger');
    const preview = (await routes.reset(new Request('http://wiki.test/api/reset'))).response;
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual(plan);
    expect(previews).toBe(1);
  });

  for (const [field, value] of [['agent', 42], ['tokenCap', -1]] as const) {
    test(`refuses invalid ${field} instead of silently ignoring it`, async () => {
      const answer = await operationRequest(part, new Request('http://wiki.test/api/fill-runs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ selected: ['doc.term'], [field]: value }),
      }));
      expect(answer.response.status).toBe(400);
      expect((await answer.response.json()).error).toMatchObject({ path: `/${field}` });
    });
  }

  test('the full fill press passes its bounds through', async () => {
    let options: unknown;
    const product = { folder: '/fixture', startFill: async (input: unknown) => { options = input; return { started: true, runId: 'fixture', fill: { state: 'running' } }; } } as unknown as KnowledgeProduct;
    const routes = createKnowledgePart({ json: (status, body) => Response.json(body, { status }), refused: (status, error) => ({ response: Response.json({ error }, { status }) }), errorLog: () => undefined }, product, () => []);
    for (const asked of [{ maxUnits: 2, retries: 0 }, {}]) {
      const { response } = await operationRequest(routes, new Request('http://wiki.test/api/fill-runs', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(asked),
      }));
      expect(response.status).toBe(202);
      expect(options).toMatchObject(asked);
    }
  });

  // The press's own bounds (madarch-huq3.2): a unit bound or an attempt count it cannot honour is refused by the field's
  // name and the requirement, before any run claims the product.
  for (const [field, value] of [['maxUnits', 0], ['maxUnits', 1.5], ['maxUnits', ''], ['retries', -1], ['retries', 'two']] as const) {
    test(`refuses ${field} = ${JSON.stringify(value)} by its field's name`, async () => {
      for (const route of ['fill', 'fillSelected'] as const) {
        const body = route === 'fill' ? { [field]: value } : { selected: ['doc.term'], [field]: value };
        const answer = await operationRequest(part, new Request('http://wiki.test/api/fill-runs', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }));
        expect(answer.response.status).toBe(400);
        expect((await answer.response.json()).error).toMatchObject({ path: `/${field}`, code: 'INVALID_ARGUMENT' });
      }
    });
  }
});

describe.skipIf(sandboxProblem !== undefined)('the fill page request', () => {
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'madarch-fill-selection-'));
    home = join(work, 'home');
    const draft = createDraft({ home, name: 'selection-shop', gitEnv: gitEnv(IDENTITY) });
    if (draft.outcome !== 'created') throw new Error(`the draft product was not made: ${JSON.stringify(draft)}`);
    folder = draft.folder;
    useExtractedGlossary(folder);
    const kinds = parseDocument(readFolderManifestText(folder));
    // Agent capability alone does not select a producer; this fixture explicitly requests its refinement.
    kinds.setIn(['kinds', 'doc.term', 'agent'], { plugin: 'agent-fill', fields: ['definition'], refines: ['glossary'] });
    writeFolderManifest(folder, kinds.toString());
    product = draft.name;
    const code = join(folder, 'repos', 'app');
    mkdirSync(code, { recursive: true });
    writeFileSync(join(code, 'README.md'), '# App\n');
    execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: code, env: gitEnv(IDENTITY) });
    execFileSync('git', ['add', 'README.md'], { cwd: code, env: gitEnv(IDENTITY) });
    execFileSync('git', ['commit', '--quiet', '-m', 'First commit'], { cwd: code, env: gitEnv(IDENTITY) });
    const manifest = join(folder, 'workspace.yaml');
    writeFileSync(manifest, manifestWithRepo(readFileSync(manifest, 'utf8'), { name: 'app', linked: true }));
    writeFileSync(join(folder, 'docs', 'glossary.md'), GLOSSARY);
    execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(IDENTITY) });
    execFileSync('git', ['commit', '--quiet', '-m', 'The glossary'], { cwd: folder, env: gitEnv(IDENTITY) });
    const appFolder = join(work, 'app');
    mkdirSync(appFolder, { recursive: true });
    writeFileSync(join(appFolder, 'index.html'), '<!doctype html><html><head><title>app</title></head><body><div id="root"></div></body></html>');
    server = await startPreparedServer({ productHome: home, appFolder, port: 0, knowledgeRoot: join(home, '.madarch', 'knowledge'), log: () => undefined, errorLog: () => undefined });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
    rmSync(work, { recursive: true, force: true });
  });

  test('a body the engine cannot honour is refused by name', async () => {
    const unknown = await call('/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['doc.term2'] }) });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.path).toBe('/selected');
    expect(unknown.body.error.message).toContain('doc.term2');
    expect(unknown.body.error.message).toContain('doc.term');
    const cap = await call('/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['doc.term'], tokenCap: -5 }) });
    expect(cap.status).toBe(400);
    expect(cap.body.error.path).toBe('/tokenCap');
    const notJson = await call('/api/fill-runs', { method: 'POST', body: 'selected=doc.term' });
    expect(notJson.status).toBe(415);
  }, 120_000);

  test('a plugins-only directory fill names the repository, never the files an agent would read', async () => {
    const answer = await call('/api/fill-plans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['code.directory'], pluginsOnly: true }) });
    expect(answer.status).toBe(200);
    expect(answer.body.plan.selectedKinds).toEqual(['code.repository', 'code.directory']);
  });

  test('a selected kind the plan leaves to the agent refuses an explicit no-agent, naming the fields', async () => {
    const pressed = await call('/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['doc.term'], agent: null, tokenCap: null }) });
    expect(pressed.status).toBe(409);
    expect(JSON.stringify(pressed.body)).toContain('to an agent, and none is chosen');
    expect(JSON.stringify(pressed.body)).toContain('--agent <id>');
    expect(pressed.body.error.code).toBe('FILL_AGENT_REQUIRED');
  });

  test('a press that chooses an agent and no token cap is not refused for the cap', async () => {
    // A fill takes no cap (owner's decision, 2026-11-30): the pause after a spend is the product's optional setting and
    // is off by default. The press goes on to resolve the agent and stops only there. The agent is one no machine
    // installs, so the answer is the engine's own words and never this box's.
    const settings = await call('/api/product-settings');
    expect(settings.status).toBe(200);
    expect(settings.body.pauseAfterTokens).toBeNull();
    const pressed = await call('/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['doc.term'], agent: 'no-such-agent', tokenCap: null }) });
    expect(pressed.status).toBe(409);
    expect(pressed.body.error.code).not.toBe('fill/token-cap');
    expect(JSON.stringify(pressed.body)).not.toContain('--token-cap');
    // The press reached the agent: the refusal is the unknown id, and the cap was no part of it.
    expect(pressed.body.error.message).toContain('unknown agent');
  });

  test('the agent choices route asks the agent the press picked, saved or not', async () => {
    const settings = await call('/api/product-settings');
    expect(settings.body.chosenAgent).toBeNull();
    // Nothing is saved, yet the named agent is the one asked: the route never answers «no agent is chosen» for a name.
    const named = await call('/api/agent-choices?agent=prime-agent');
    expect(named.status).toBe(409);
    expect(named.body.error.message).not.toContain('no agent is chosen');
    expect(named.body.error.message).toContain('prime');
  });

  test('the optional pause after a spend is a product setting, saved and refused by name', async () => {
    const saved = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pauseAfterTokens: 250_000 }) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.pauseAfterTokens).toBe(250_000);
    const refused = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pauseAfterTokens: 0 }) });
    expect(refused.status).toBe(400);
    expect(refused.body.error.field).toBe('pauseAfterTokens');
    const back = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pauseAfterTokens: null }) });
    expect(back.status).toBe(200);
    expect(back.body.pauseAfterTokens).toBeNull();
  });

  test('the cap and the retries a preparation starts from are product settings, saved and refused by name', async () => {
    const saved = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tokenCap: 300_000, retries: 0 }) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.tokenCap).toBe(300_000);
    expect(saved.body.retries).toBe(0);
    // The next preparation starts from what the last press carried; null is no limit and the engine's own retries.
    const back = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tokenCap: null, retries: null }) });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.tokenCap).toBeNull();
    expect(back.body.retries).toBeNull();
    for (const [field, value] of [['tokenCap', 0], ['tokenCap', -1], ['tokenCap', 1.5], ['retries', -1], ['retries', 2.5]] as const) {
      const refused = await call('/api/product-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: value }) });
      expect(refused.status, `${field}: ${value}`).toBe(400);
      expect(refused.body.error.path).toBe(`/${field}`);
    }
  });

  test('the fill plan answers which plugin fills which field, and which fields the agent fills', async () => {
    const answer = await call('/api/fill-plans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['doc.term'] }) });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const plan = answer.body.plan;
    expect(plan.needsAgent).toEqual([{ kind: 'doc.term', fields: ['definition'] }]);
    const term = plan.kinds.find((kind: { kind: string }) => kind.kind === 'doc.term');
    expect(term.fields).toContainEqual({ field: 'definition', producers: ['glossary', 'agent-fill'] });
    expect(term.fields).toContainEqual({ field: 'name', producers: ['glossary'] });
    expect(term.agentFields).toEqual(['definition']);
  });

  test('the plan for a CLI run uses the requested kinds from its durable configuration', async () => {
    const owner = Object.assign(await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, join(home, '.madarch', 'knowledge'))), btreeGist: true }), { graphContract: withAssertionContract(await readPinnedGraphContract(folder)) });
    const runId = 'cli-selection';
    const targets = { kinds: ['system.product', 'code.repository', 'code.blob'], requested: ['code.blob'] };
    try {
      await createRun(owner, { runId, product, at: 1 });
      await writeOrchestration(owner, tx => recordRunConfigurationIn(tx, {
        runId, digest: 'cli-fixture', at: 2, snapshot: { repository: folder, defaultBranch: 'main', commit: 'fixture', registryHash: 'fixture', targets },
      }));
      const cliRun = await call(`/api/fill-runs/${runId}`);
      expect(cliRun.status).toBe(200);
      const plan = await call('/api/fill-plans', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ selected: cliRun.body.run.selected ?? cliRun.body.run.order }),
      });
      expect(plan.status, JSON.stringify(plan.body)).toBe(200);
      expect(cliRun.body.run).toMatchObject({ selected: targets.requested, order: targets.kinds });
    } finally { await owner.close(); }
  });

  test('durable run selection survives reopening and status readers do not hide store faults', async () => {
    // Durable run metadata is readable even when no plugin execution trace exists.
    const newerOwner = Object.assign(await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, join(home, '.madarch', 'knowledge'))), btreeGist: true }), { graphContract: withAssertionContract(await readPinnedGraphContract(folder)) });
    // Order fixture rows explicitly in the past so they cannot outrank the next native request.
    const createdAt = Date.now() - 2000;
    try {
      await createRun(newerOwner, { runId: 'older-without-trace', product, at: createdAt });
      await createRun(newerOwner, { runId: 'newer-without-trace', product, at: createdAt + 1 });
      expect((await call('/api/run')).body.run.selection).toBeUndefined();
      await writeOrchestration(newerOwner, tx => recordRunConfigurationIn(tx, { runId: 'newer-without-trace', digest: 'fixture', at: Date.now(), snapshot: { repository: folder, defaultBranch: 'main', commit: 'fixture', registryHash: 'fixture', targets: { kinds: ['doc.term'], vertex: 'named-term' } } }));
      const newest = await call('/api/run');
      expect(newest.body.run).toMatchObject({ runId: 'newer-without-trace', state: 'created', spans: 0, selection: { kinds: ['doc.term'], vertex: 'named-term' } });
      const savedHistory = await call('/api/fill-runs');
      expect(savedHistory.body.runs.filter((run: { runId: string }) => run.runId === 'newer-without-trace')).toHaveLength(1);
      const savedDetail = await call('/api/fill-runs/newer-without-trace');
      expect(savedDetail.body.run).toMatchObject({ runId: 'newer-without-trace', state: 'created', selected: null, order: ['doc.term'], vertex: 'named-term', summary: newest.body.run });
      const named = await call('/api/run?run=older-without-trace');
      expect(named.body.run.runId).toBe('older-without-trace');
      const reopened = new (await import('../src/knowledge/product.js')).KnowledgeProduct({ productFolder: folder, storeRoot: join(home, '.madarch', 'knowledge') });
      try {
        expect(await reopened.runView()).toMatchObject({ runId: 'newer-without-trace', state: 'created', selection: newest.body.run.selection });
        expect((await reopened.status()).fill.run?.runId).toBe('newer-without-trace');
      } finally { await reopened.close(); }
      const newestStatus = await call('/api/status');
      expect(newestStatus.body.fill.run.runId).toBe('newer-without-trace');
      expect(newestStatus.body.fill.run.finishedAt).toBeUndefined();
      await createRun(newerOwner, { runId: 'failed-before-configuration', product, at: createdAt + 2 });
      await newerOwner.transaction('write', async (tx) => {
        await tx.query("UPDATE fill_run SET state = 'failed' WHERE run_id = $1", ['failed-before-configuration']);
      });
      const unrecorded = await call('/api/run');
      expect(unrecorded.body.run).toMatchObject({ runId: 'failed-before-configuration', state: 'failed' });
      expect(unrecorded.body.run.selection).toBeUndefined();

    } finally { await newerOwner.close(); }

  }, 600_000);

  test('a precreated native request fails durably when pinned workflow initialization fails', async () => {
    const workflow = join(folder, 'madarch', 'workflows.yaml');
    const previous = readFileSync(workflow, 'utf8');
    writeFileSync(workflow, 'workflows: [broken\n');
    execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(IDENTITY) });
    execFileSync('git', ['commit', '--quiet', '-m', 'Broken workflow fixture'], { cwd: folder, env: gitEnv(IDENTITY) });
    // Acceptance validates the working tree; initialization reads the pinned commit.
    // Keep the checkout valid while the committed workflow exercises that later failure.
    writeFileSync(workflow, previous);
    try {
      const pressed = await call('/api/fill-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selected: ['code.directory'] }) });
      expect(pressed.status, JSON.stringify(pressed.body)).toBe(202);
      const runId = pressed.body.runId as string;
      let detail: any;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        detail = (await call(`/api/fill-runs/${encodeURIComponent(runId)}`)).body.run;
        if (detail.state === 'failed') break;
        await new Promise((rest) => setTimeout(rest, 250));
      }
      expect(detail).toMatchObject({ runId, state: 'failed', selected: ['code.directory'] });
      const owner = Object.assign(await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, join(home, '.madarch', 'knowledge'))), btreeGist: true }), { graphContract: withAssertionContract(await readPinnedGraphContract(folder)) });
      try { expect((await readFillEnd(owner, runId))?.state).toBe('failed'); } finally { await owner.close(); }
      const status = (await call('/api/status')).body;
      expect(status.fill.state).toBe('failed');
      expect(status.fill.run.runId).toBe(runId);
    } finally {
      writeFileSync(workflow, previous);
    }
  }, 120_000);

  test('a warmed status still reads durable runs and refuses a real store fault', async () => {
    const owner = Object.assign(await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, join(home, '.madarch', 'knowledge'))), btreeGist: true }), { graphContract: withAssertionContract(await readPinnedGraphContract(folder)) });
    const reader = new (await import('../src/knowledge/product.js')).KnowledgeProduct({ productFolder: folder, storeRoot: join(home, '.madarch', 'knowledge') });
    try {
      expect((await reader.status()).fill.run?.runId).toBeString();
      await owner.run(async (tx) => { await tx.query('DROP TABLE fill_run CASCADE'); });
      await expect(reader.status()).rejects.toThrow('fill_run');
      await expect(reader.runView()).rejects.toThrow('fill_run');
    } finally { await reader.close(); await owner.close(); }
  }, 120_000);

});
