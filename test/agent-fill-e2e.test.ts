import { browserFetch, browserGoto, browserSession, startBrowserServer as startServer } from './browser-session.js';
import { agentFixtureProgram, startAgentFixtureObserver } from './agent-fixture-observer.js';
import { createHash } from 'node:crypto';
import { fillCliPeer } from './fill-cli-peer.js';
import { readRunObservedUsage } from '../src/adapters/agent-usage.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
/** End to end with a scripted ACP peer: one fill plans the agent for a kind's fields, runs it, and the graph carries it. */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { openFillRunQueue } from '../src/fill/run-jobs.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { readFillEnd, readProgress } from '../src/graph/fill-orchestration.js';
import { readRun, readUnit } from '../src/graph/fill-state.js';
import { readKindAssertions } from '../src/graph/records.js';
import type { FillStep } from '../src/model/fill-step-view.js';
import { fillPlanView } from '../src/knowledge/fill-plan.js';
import { runFillRole } from '../src/knowledge/fill-role.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { kindClosure } from '../src/knowledge/starter-templates.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { traceFiles } from '../src/obs/trace.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { manifestWithRepo } from '../src/product/manifest.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import puppeteer from 'puppeteer';
import { resolveBrowserExecutable } from '../scripts/chromium.js';
import { commitProduct, makeProduct } from './knowledge-fixture.js';

import { activateTestProduct, retainTestStorePreparationOwner, startPreparedServer } from './prepared-server.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const sandboxProblem = process.env['MADARCH_PLUGIN_SANDBOX'] === 'off' && process.env['MADARCH_SANDBOX_REQUIRED'] !== '1' ? undefined : checkCgroupDelegation(cgroupParent())?.message ?? (await sandboxSetupProblem({ cgroupParent: cgroupParent() }))?.message;
if (sandboxProblem !== undefined && process.env['MADARCH_SANDBOX_REQUIRED'] === '1') throw new Error(sandboxProblem);

const DECISIONS = [
  { path: 'docs/decisions/0001-choose-postgres.md', id: 'ADR-0001', title: 'Use PostgreSQL', body: 'The product stores its graph in PostgreSQL.' },
  { path: 'docs/decisions/0002-split-billing.md', id: 'ADR-0002', title: 'Split billing out', body: 'Billing becomes a service of its own.' },
];

/** A scripted ACP peer: it reads both decisions through the graph and answers them with evidence. */
const FAKE = `import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
${fillCliPeer}
const gate = undefined;
const identity = crypto.randomUUID();
const notify = (name, sessionId) => fetch(gate + '/' + name, {
  method: 'POST', body: JSON.stringify({ identity, sessionId }),
});
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
let cancelled = false;
const tool = async (name, args) => (await invoke(name, args)).data;
const files = ${JSON.stringify(DECISIONS)};
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'Fixture', version: '18.12.6' }, agentCapabilities: {} } });
  if (m.method === 'session/new') {
    send({ id: m.id, result: { sessionId: 'decision-session', modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] }, models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
  }
  if (m.method === 'session/cancel' && gate !== undefined) {
    await notify('cancelled', m.params.sessionId);
    cancelled = true;
  }
  if (m.method === 'session/prompt') {
    const sessionId = m.params.sessionId;
    if (gate !== undefined) {
      await notify('started', sessionId);
      while (!cancelled && !await (await fetch(gate + '/release')).json()) await Bun.sleep(50);
      if (cancelled) {
        send({ id: m.id, result: { stopReason: 'cancelled' } });
        return;
      }
    }
    const rows = [];
    for (const file of files) {
      const read = await tool('cat', [file.path + ':1-3']);
      const citation = read.data?.files[0]?.evidenceBase;
      if (citation !== undefined) rows.push({
        key: { legacy_id: file.id }, values: { title: file.title, body: file.body },
        evidence: { path: file.path, lineStart: 1, lineEnd: 3, quote: unnumber(read.data.text).split('\\n').slice(0, 3).join('\\n') },
      });
    }
    for (const row of rows) appendFileSync('out/facts.jsonl', JSON.stringify(row) + '\\n');
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: rows.length === files.length ? 'complete' : 'partial' } } } });
    send({ id: m.id, result: { stopReason: 'end_turn', usage: { totalTokens: 720, inputTokens: 100, outputTokens: 20, cachedReadTokens: 600 } } });
  }
});
`;

const DECISION_QUERY = `{ allDocDecision(first: 10, orderBy: [{ field: legacyId }]) { edges { node {
  legacyId title body bodyAssertions { selected source { id } evidence { locator target { kind ... on KindCodeBlob { digest } } } }
} } } }`;

async function evidenceFiles(owner: Parameters<typeof executeGraphql>[0], manifest: Parameters<typeof executeGraphql>[1]) {
  const digests = DECISIONS.map((file) => createHash('sha256').update(`# ${file.title}\n\n${file.body}\n`).digest('hex'));
  // The linked repository's own files are the only source of these rows: keep unrelated ones beyond the first page.
  for (const kind of ['allCodeBlob', 'allCodeFile']) {
    const page = await executeGraphql(owner, manifest, { query: `{ ${kind}(first: 10) { totalCount edges { node { id } } } }` });
    expect(page.status).toBe(200);
    const connection = (page.body as { data: any }).data[kind];
    expect(connection.edges).toHaveLength(10);
    expect(connection.totalCount).toBeGreaterThan(10);
  }
  // Read exactly the expected identities, not an arbitrary page of the whole graph.
  const blobs = await executeGraphql(owner, manifest, {
    query: `query($digests: [String!]!) { allCodeBlob(first: 10, where: {digest: {_in: $digests}}) { totalCount edges { node { digest codeBlobAbout(first: 10) { totalCount edges { node { node { id ... on KindCodeFile { path } } } } } } } } }`,
    variables: { digests },
  });
  const files = await executeGraphql(owner, manifest, {
    query: `query($paths: [String!]!) { allCodeFile(first: 10, where: {path: {_in: $paths}}) { totalCount edges { node { id path codeFileRepository(first: 1) { edges { node { node { ... on KindCodeRepository { name } } } } } } } } }`,
    variables: { paths: DECISIONS.map((file) => file.path) },
  });
  expect(blobs.status).toBe(200);
  expect(files.status).toBe(200);
  const fileConnection = (files.body as { data: any }).data.allCodeFile;
  const blobConnection = (blobs.body as { data: any }).data.allCodeBlob;
  expect(fileConnection.totalCount).toBe(DECISIONS.length);
  expect(blobConnection.totalCount).toBe(DECISIONS.length);
  expect(fileConnection.edges.length).toBe(fileConnection.totalCount);
  expect(blobConnection.edges.length).toBe(blobConnection.totalCount);
  for (const { node } of blobConnection.edges) expect(node.codeBlobAbout.edges.length).toBe(node.codeBlobAbout.totalCount);
  const fileRows = fileConnection.edges.map((edge: any) => edge.node);
  return new Map<string, { repository: string; path: string }[]>(blobConnection.edges.map((edge: any) => [edge.node.digest,
    edge.node.codeBlobAbout.edges.map((held: any) => ({ path: held.node.node.path,
      repository: fileRows.find((file: any) => file.id === held.node.node.id)?.codeFileRepository.edges[0]?.node.node.name })),
  ]));
}

function decisionEvidence(assertion: any, files: Map<string, { repository: string; path: string }[]>) {
  return assertion.evidence.map((ground: any) => ({
    kind: ground.target.kind, digest: ground.target.digest,
    path: ground.locator.path, lineStart: ground.locator.lineStart, lineEnd: ground.locator.lineEnd,
    files: files.get(ground.target.digest),
  }));
}

function expectedEvidence(file: typeof DECISIONS[number]) {
  return [{ kind: 'code.blob', digest: createHash('sha256').update(`# ${file.title}\n\n${file.body}\n`).digest('hex'),
    path: file.path, lineStart: 1, lineEnd: 3, files: [{ repository: 'app', path: file.path }] }];
}

function fixture(options: { readonly agent?: boolean; readonly glossary?: boolean; readonly retirement?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-decisions-'));
  roots.push(root);
  const repository = join(root, 'app');
  if (options.glossary) {
    cpSync(join(import.meta.dir, 'fixtures/observation-relay/repository'), repository, { recursive: true });
  } else {
    mkdirSync(join(repository, 'docs/decisions'), { recursive: true });
    for (const file of DECISIONS) writeFileSync(join(repository, file.path), `# ${file.title}\n\n${file.body}\n`);
    // Twelve more files ensure that the first page does not contain the whole evidence inventory.
    mkdirSync(join(repository, 'docs/notes'), { recursive: true });
    for (let at = 1; at <= 12; at += 1) {
      writeFileSync(join(repository, 'docs/notes', `note-${String(at).padStart(2, '0')}.md`), `# Note ${at}\n\nA note of the linked repository, number ${at}.\n`);
    }
  }
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'add', '-A');
  git(repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'two decisions');
  const home = join(root, 'home');
  const product = makeProduct(home, options.glossary ? 'observation-relay' : 'decision-shop', repository, 'app');
  const starter = parseDocument(readFolderManifestText(product)).toJS() as Record<string, any>;
  const selectedKinds = ['code.repository', 'code.directory', 'code.file', 'code.blob', 'code.gitlink', 'code.commit', 'code.author'];
  // The kinds the selected ones rest on, from the same closure a template uses: code.repository derives from
  // product-profile, and a manifest that declares it without that kind refuses its own derives-from.
  const codeKinds = [...kindClosure(selectedKinds, (name) => starter['kinds'][name]?.['derives-from'])]
    .filter((name) => starter['kinds'][name] !== undefined);
  const kinds: Record<string, unknown> = Object.fromEntries(codeKinds.map((name) => [name, starter['kinds'][name]]));
  if (options.retirement) {
    // This fixture has one file producer. Keep the repository contract writable by disk alone.
    const repositoryKind = starter['kinds']['code.repository'];
    kinds['code.repository'] = {
      ...repositoryKind,
      fields: repositoryKind.fields.filter((field: { name: string }) => field.name !== 'history_shallow'),
    };
  }
  if (options.glossary) kinds['doc.term'] = starter['kinds']['doc.term'];
  if (!options.glossary || options.retirement) kinds['doc.decision'] = {
    id: 'local.decision',
    group: 'rd.decision',
    purpose: 'history',
    audience: ['developer'],
    definition: 'An architecture decision record: what was decided, why, and what follows from it.',
    sources: ['https://adr.github.io/madr/'],
    acquisition: ['document', 'conversation'],
    'relation-constraints': { out: [], in: [] },
    'template-policy': 'page',
    labels: { en: { one: 'Decision', many: 'Decisions' }, ru: { one: 'Решение', many: 'Решения' } },
    description: { en: 'An architecture decision record.', ru: 'Запись об архитектурном решении.' },
    source: 'graph',
    'derives-from': ['code.file'],
    key: ['legacy_id'],
    fields: [
      { name: 'legacy_id', type: 'text', binding: { agent: 'The decision number the record states.' } },
      { name: 'title', type: 'text', binding: { agent: 'The decision title.' } },
      { name: 'body', type: 'text', nullable: true, binding: { agent: 'What was decided and why.' } },
    ],
  };
  // The profile's key edge ends at the engine's protected root, which no product declares.
  const names = new Set([...Object.keys(kinds), 'system.product']);
  const plugins = (starter['plugins'] as { id: string }[]).filter((plugin) => ['disk', ...(options.retirement ? [] : ['git']), ...(options.agent === false ? [] : ['agent-fill'])].includes(plugin.id));
  // This fixture declares the disk/git graph and the immutable blobs that ground the agent's evidence.
  // Reader questions and detector roles belong to other products, not this decision fixture's semantic contract.
  const semanticRoles = ['repository', 'directory', 'file', 'source', 'author', 'commit', 'evidence-support'];
  const semanticBindings = Object.fromEntries(semanticRoles.map((role) => [role, starter['semantic-bindings'][role]]));
  if (options.retirement) {
    const { history_shallow: _history, ...fields } = semanticBindings.repository.fields;
    semanticBindings.repository = { ...semanticBindings.repository, fields };
  }
  const {
    kinds: _starterKinds, edges: _starterEdges, plugins: _starterPlugins,
    'semantic-bindings': _starterBindings, mapping: _trackerMappings, ...metadata
  } = starter;
  writeFolderManifest(product, stringify({
    ...metadata,
    'semantic-bindings': semanticBindings,
    kinds,
    edges: (starter['edges'] as { from: string[]; to: string[] }[]).filter((edge) => [...edge.from, ...edge.to].every((name) => name === 'any' || names.has(name))),
    plugins,
  }, { lineWidth: 0 }));
  writeFileSync(join(product, 'madarch', 'workflows.yaml'), 'workflows:\n  first-fill:\n    status: implemented\n    stages: [plugin-turns]\n');
  git(product, 'add', '-A');
  git(product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'the decision product');
  const fake = join(root, 'fake-acp.ts');
  writeFileSync(fake, FAKE);
  return { root, home, product, repository, fake, starter };
}

function glossaryPeer(agent: string, observer: string): string {
  return `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
${fillCliPeer}
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
let model = ${JSON.stringify(agent === 'claude-code' ? 'fixture-b' : 'fixture-a')};
const models = ['fixture-a', 'fixture-b'].map(modelId => ({ modelId, name: modelId }));
createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line);
  const params = message.params ?? {};
  let result;
  if (message.method === 'initialize') result = { protocolVersion: 1, agentInfo: { name: 'Fixture', version: ${JSON.stringify(agent === 'omp' ? '18.12.6' : '0.93.0')} }, agentCapabilities: {} };
  else if (message.method === 'session/new') result = {
    sessionId: 'glossary', modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] }, models: { currentModelId: model, availableModels: models },
  };
  else if (message.method === 'session/set_model') { model = params.modelId; result = {}; }
  else if (message.method === 'session/prompt') {
    const task = JSON.parse(params.prompt.map(part => part.text ?? '').join('').split('\\nTask: ').at(-1));
    if (task.kind === 'doc.decision') {
      appendFileSync('out/facts.jsonl', JSON.stringify({
        key: { legacy_id: 'unconfirmed-decision' },
        values: { title: 'Unconfirmed relay decision', body: 'This draft has no source.' },
        evidence: { path: 'missing-source.md', lineStart: 1, lineEnd: 1, quote: 'No matching source.' },
      }) + '\\n');
      result = { stopReason: 'end_turn' };
      send({ id: message.id, result });
      return;
    }
    if (task.kind !== 'doc.term') throw new Error('Unexpected agent task ' + task.kind);
    await fetch(${JSON.stringify(observer)} + '/prompt', {
      method: 'POST', body: JSON.stringify({ agent: ${JSON.stringify(agent)}, model }),
    });
    while (!await (await fetch(${JSON.stringify(observer)} + '/release')).json()) await Bun.sleep(50);
    const ranges = [
      ['field-station', 'Station', 1, 2],
      ['review-station', 'Station', 4, 5],
      ['reading', 'Reading', 7, 8],
    ];
    for (const [identifier, name, lineStart, lineEnd] of ranges) {
      const read = (await invoke('cat', ['relay.ts:' + lineStart + '-' + lineEnd])).data;
      const quote = unnumber(read.data.text).trimEnd();
      const definition = quote.split('\\n')[0].slice(4, -3).trim();
      appendFileSync('out/facts.jsonl', JSON.stringify({
        key: { identifier }, values: { name, definition },
        evidence: { path: 'relay.ts', lineStart, lineEnd, quote },
      }) + '\\n');
    }
    result = { stopReason: 'end_turn' };
  } else return;
  send({ id: message.id, result });
});
`;
}

const browserEnabled = process.env['MADARCH_WIKI_E2E'] === '1';
const forecastBrowser = !browserEnabled && (process.env['CI'] === 'true' || process.env['MADARCH_WIKI_E2E'] === 'forecast');
if (forecastBrowser && process.platform === 'linux' && sandboxProblem !== undefined) throw new Error(sandboxProblem);
test.skipIf(sandboxProblem !== undefined || process.platform !== 'linux')('confirmed model and agent choices reach the glossary peer and preserve homonym addresses without domains',
  () => exerciseGlossary(false), browserEnabled || forecastBrowser ? 900_000 : 360_000);
test.skipIf(sandboxProblem !== undefined || process.platform !== 'linux' || !browserEnabled)('open wiki pages follow a last-source retirement while a refused agent draft stays unpublished',
  () => exerciseGlossary(true), 600_000);

async function exerciseGlossary(retirementOnly: boolean) {
  const f = fixture({ glossary: true, retirement: retirementOnly });
  const wiki = browserEnabled || forecastBrowser;
  const app = join(import.meta.dir, '../wiki/app');
  const appFolder = wiki ? join(app, 'dist') : join(f.root, 'wiki-app');
  if (wiki && !existsSync(join(appFolder, 'index.html'))) {
    for (const args of [['install', '--frozen-lockfile'], ['run', 'build']]) {
      const child = Bun.spawn([process.execPath, ...args], { cwd: app, stdout: 'pipe', stderr: 'pipe' });
      const [status, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      if (status !== 0) throw new Error(`${app}: bun ${args.join(' ')} failed
${stderr}
${stdout.slice(-4_000)}`);
    }
  }
  const withdrawn = join(f.repository, 'old-relay.txt');
  if (retirementOnly) {
    writeFileSync(withdrawn, 'An obsolete relay source with no dependants.\n');
    commitProduct(f.repository, 'Add a source owned only by disk');
  }
  const observer = startAgentFixtureObserver<{ agent: string; model: string }>();
  const loginHome = join(f.root, 'login');
  const login = join(loginHome, '.local/share/opencode');
  mkdirSync(login, { recursive: true });
  writeFileSync(join(login, 'auth.json'), '{}');
  const env = { ...process.env, HOME: loginHome, MADARCH_HOME: f.home, ANTHROPIC_API_KEY: 'fixture-only', PATH: [f.root, process.env.PATH ?? ''].join(delimiter) };
  for (const [binary, agent, name] of [
    ['omp', 'omp', '@oh-my-pi/pi-coding-agent'], ['claude-agent-acp', 'claude-code', '@agentclientprotocol/claude-agent-acp'],
  ] as const) {
    const adapter = join(f.root, 'adapters', agent);
    mkdirSync(adapter, { recursive: true });
    writeFileSync(join(adapter, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(adapter, binary), glossaryPeer(agent, observer.url), { mode: 0o755 });
    symlinkSync(join(adapter, binary), join(f.root, binary));
  }
  const knowledgeRoot = knowledgeRootOf(f.home);
  const store = productStoreFolder(f.product, knowledgeRoot);
  const shots = process.env['MADARCH_WIKI_SHOTS'] ?? join(f.root, 'shots');
  if (!wiki) {
    mkdirSync(appFolder);
    writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Fixture wiki</title>');
  }
  const server = await startPreparedServer({
    productFolder: f.product, knowledgeRoot, appFolder, port: 0, fillProcess: false, env,
  });
  const owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
  const queue = await openFillRunQueue(owner);
  const modelA = { agent: 'omp', model: 'fixture-a' };
  const modelB = { agent: 'omp', model: 'fixture-b' };
  const otherAgent = { agent: 'claude-code', model: 'fixture-b' };
  const selected = ['doc.term', 'code.file'];
  const topology = (plan: { steps: FillStep[] }) => plan.steps.map(({ stepKey, dependsOn }) => ({ stepKey, dependsOn }));
  const post = (path: string, body: object) => browserFetch(server.url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const prepare = async (choice: object, kinds = selected) => {
    const response = await post('/api/fill-plans', { selected: kinds, ...choice });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()).plan as { planDigest: string; executor: { agent: string; model: string }; steps: FillStep[] };
  };
  const queued = async () => (await owner.run(tx => tx.query<{ runId: string }>(
    "SELECT data->>'runId' AS \"runId\" FROM pgboss.job WHERE name = 'fill-runs' AND state = 'created'",
  ))).rows;
  const refuse = async (choice: object, planDigest: string) => {
    const response = await post('/api/fill-runs', { selected, ...choice, planDigest });
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await response.json()).toEqual({ error: expect.objectContaining({ code: 'FILL_PLAN_CHANGED' }) });
    expect(await queued()).toEqual([]);
  };
  const execute = async (choice: { agent: string; model: string }, planDigest: string,
    observe?: (runId: string, start: () => void) => Promise<void>, confirmedRun?: string,
    kinds = selected, retries?: number, pluginsOnly = false) => {
    async function pressApi() {
      const response = await post('/api/fill-runs', { selected: kinds, ...(pluginsOnly ? { pluginsOnly } : choice), planDigest, retries });
      expect(response.status, await response.clone().text()).toBe(202);
      return (await response.json() as { runId: string }).runId;
    }
    const runId = confirmedRun ?? await pressApi();
    expect(await queued()).toEqual([{ runId }]);
    expect((await readRun(owner, runId))?.admission).toMatchObject({ planDigest, ...(pluginsOnly ? {} : { executor: choice }) });
    const logs: string[] = [];
    let done = false;
    const timer = setInterval(() => { void readFillEnd(owner, runId).then(end => { done ||= end !== null; }).catch(() => undefined); }, 100);
    if (observe === undefined) observer.release();
    else observer.hold();
    let worker: Promise<number> | undefined;
    const start = () => {
      worker ??= runFillRole({
        knowledgeRoot, env, idle: () => done, log: line => logs.push(line),
        openStore: graph => createDatabaseOwner({ store: graph, connectOnly: true }),
      });
    };
    try {
      try {
        if (observe === undefined) start();
        else await observe(runId, start);
      } finally { observer.release(); }
      expect(await worker, logs.join('\n')).toBe(0);
    } finally {
      done = true;
      clearInterval(timer);
      await worker;
    }
    const { run } = await (await browserFetch(`${server.url}/api/fill-runs/${runId}`)).json();
    if (!pluginsOnly) expect(run, logs.join('\n')).toMatchObject({ executor: choice });
    if (retries === undefined) expect(run.state, logs.join('\n')).toBe('succeeded');
    return runId;
  };
  let chrome: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
  const terms = async () => {
    const answer = await post('/graphql', {
      query: '{ allDocTerm(first: 10, orderBy: [{ field: identifier }]) { edges { node { id identifier name definition } } } }',
    });
    const body = await answer.json();
    expect(body.errors).toBeUndefined();
    return body.data.allDocTerm.edges.map(({ node }: { node: { id: string; identifier: string; name: string; definition: string } }) => node);
  };
  try {
    const catalogue = readKinds(f.product);
    if (!catalogue.present) throw new Error('The observation relay has no catalogue.');
    expect(catalogue.manifest.kinds.has('domain')).toBe(false);

    if (wiki) {
      mkdirSync(shots, { recursive: true });
      const role = await post('/api/settings', { role: 'everything' });
      expect(role.status, await role.clone().text()).toBe(200);
      chrome = await puppeteer.launch({ executablePath: resolveBrowserExecutable(), headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    }
    if (retirementOnly && chrome !== undefined) {
      const seed = await prepare({ pluginsOnly: true }, ['code.file']);
      await execute(otherAgent, seed.planDigest, undefined, undefined, ['code.file'], undefined, true);
      const fileKind = await post('/graphql', { query: '{ catalogueEntity(name: "code.file") { id } }' });
      const { data } = await fileKind.json();
      const paths = await post('/graphql', { query: '{ allCodeFile(first: 2, where: {path: {_eq: "old-relay.txt"}}) { edges { node { id } } } }' });
      const { data: files } = await paths.json();
      expect(files.allCodeFile.edges).toHaveLength(1);
      const retiredId = files.allCodeFile.edges[0].node.id as string;
      rmSync(withdrawn);
      commitProduct(f.repository, 'Withdraw an obsolete relay source');
      const kinds = [...selected, 'doc.decision'];
      const retirement = await prepare({ ...otherAgent, retries: 0 }, kinds);
      expect((retirement.steps as FillStep[]).filter(step => step.plugin === 'agent-fill').map(step => step.kind).sort())
        .toEqual(['doc.decision', 'doc.term']);
      await execute(otherAgent, retirement.planDigest, async (runId, start) => {
        const pages = await Promise.all([chrome!.newPage(), chrome!.newPage(), chrome!.newPage()]);
        const [home, plan, affected] = pages as [typeof pages[number], typeof pages[number], typeof pages[number]];
        try {
          const addresses = ['/', `/p/run?run=${runId}`, `/e/catalogue/${data.catalogueEntity.id}?view=records`];
          for (const [index, page] of pages.entries()) {
            await page.setViewport({ width: 1440, height: 900 });
            await browserGoto(page, server.url + addresses[index]);
          }
          const filePresent = (path: string) => Array.from(document.querySelectorAll('tr'))
            .some(row => row.cells[0]?.textContent?.trim() === path);
          await affected.waitForFunction(filePresent, { polling: 100 }, 'old-relay.txt');
          await home.waitForSelector('[data-testid="product-overview"]', { timeout: 60_000 });
          await plan.bringToFront();
          await plan.waitForSelector('[data-testid="fill-run-page"], [data-testid="fill-run-error"]', { timeout: 60_000 });
          const planError = await plan.$('[data-testid="fill-run-error"]');
          if (planError !== null) throw new Error(`Could not open queued retirement run: ${await planError.evaluate(element => element.textContent)}`);
          const initialCounts = await home.evaluate(() => document.querySelector('[data-testid="overview-fill-counts"]')?.textContent ?? null);
          const documents = await Promise.all(pages.map(page => page.evaluate(() => performance.timeOrigin)));
          start();
          const retired = `[data-testid="fill-step-changes"] a[href*="/e/code.file/${encodeURIComponent(retiredId)}?view=journal"]`;
          await plan.bringToFront();
          try {
            await Promise.all([
              plan.waitForSelector(retired, { timeout: 140_000 }),
              plan.waitForFunction(() => document.querySelector('[data-step-key*="agent-fill:doc.term"][data-state="running"]') !== null,
                { timeout: 140_000, polling: 100 }),
              affected.waitForFunction(() => {
                const paths = Array.from(document.querySelectorAll('tr'), row => row.cells[0]?.textContent?.trim());
                return paths.includes('relay.ts') && !paths.includes('old-relay.txt');
              }, { timeout: 140_000, polling: 100 }),
              home.waitForFunction(before => {
                const counts = document.querySelector('[data-testid="overview-fill-counts"]')?.textContent;
                return counts != null && counts !== before && /[1-9]\d* (?:of|из) /u.test(counts);
              }, { timeout: 140_000, polling: 100 }, initialCounts),
            ]);
          } catch (error) {
            const { run } = await (await browserFetch(`${server.url}/api/fill-runs/${runId}`)).json();
            throw new Error(`Live retirement did not reach the open tabs: ${JSON.stringify({
              state: run.state,
              steps: (run.steps as FillStep[]).map(({ kind, state, outcome, changes }) => ({ kind, state, outcome, counts: changes.counts })),
              events: (await readProgress(owner, runId)).filter(event => /facts.jsonl|retract|retir/i.test(event.summary)).slice(-15),
            })}`, { cause: error });
          }
          const progress = await readProgress(owner, runId);
          const refusal = progress.find(event => event.summary.includes('out/facts.jsonl:1') && event.unitId?.includes('doc.decision'));
          expect(refusal?.summary).toContain('/evidence/path The path is unavailable in this attempt.');
          const decisions = await post('/graphql', { query: '{ allDocDecision { totalCount } }' });
          const decisionCount = await decisions.json();
          expect(decisionCount.data.allDocDecision.totalCount).toBe(0);
          expect(await readFillEnd(owner, runId)).toBeNull();
          const until = Date.now() + 30_000;
          while (observer.observations('prompt').length === 0 && Date.now() < until) await Bun.sleep(100);
          expect(observer.observations('prompt')).toEqual([otherAgent]);
          expect(await Promise.all(pages.map(page => page.evaluate(() => performance.timeOrigin)))).toEqual(documents);
          expect(await plan.evaluate(() => document.body.innerText)).not.toContain('Unconfirmed relay decision');
          expect(await home.evaluate(() => document.body.innerText)).not.toContain('Unconfirmed relay decision');
          await plan.$eval(retired, link => {
            const details = link.closest('details')!;
            details.open = true;
            details.scrollIntoView({ block: 'center' });
          });
          for (const [index, page] of pages.entries()) {
            await page.bringToFront();
            await page.screenshot({ path: join(shots, `live-retirement-${['home', 'plan', 'files'][index]}.png`) });
          }
          await plan.bringToFront();
          await plan.click(retired);
          await plan.waitForFunction(id => new URL(location.href).searchParams.get('run') === id &&
            Array.from(document.querySelectorAll('[data-journal="changes"] td')).some(cell => /^(Retracted|Отозвано)$/u.test(cell.textContent?.trim() ?? '')),
          { timeout: 60_000, polling: 100 }, runId);
          await plan.screenshot({ path: join(shots, 'live-retirement-journal.png') });
          expect(await readFillEnd(owner, runId)).toBeNull();
          console.info(`Live retirement ${runId}: file left the open records, its plan link displayed the run's retraction in the journal, and home updated while the glossary peer was held. ${refusal!.summary}`);
        } finally {
          await Promise.all(pages.map(page => page.close()));
        }
      }, undefined, kinds, 0);
      return;
    }
    const oldModel = await prepare(modelA);
    const newModel = await prepare(modelB);
    expect(topology(newModel)).toEqual(topology(oldModel));
    await refuse(modelB, oldModel.planDigest);
    const defaults = join(store, 'writer.json');
    writeFileSync(defaults, JSON.stringify(modelA));
    const fromDefaults = await prepare({});
    expect(fromDefaults.executor).toMatchObject(modelA);
    writeFileSync(defaults, JSON.stringify(modelB));
    await refuse({}, fromDefaults.planDigest);
    expect(observer.observations('prompt')).toEqual([]);

    const confirmInBrowser = async (before: typeof modelA, choice: typeof modelA, change: 'model' | 'agent', fallback: string) => {
      if (chrome === undefined || !browserEnabled) return { planDigest: fallback };
      writeFileSync(defaults, JSON.stringify(before));
      const page = await chrome.newPage();
      const run = '[data-testid="prepare-run"]';
      const model = '[data-testid="prepare-model"]';
      const agent = (id: string) => `[data-testid="prepare-agent-${id}"]`;
      const rows = () => page.$$eval('[data-step-key]', elements => elements.map(element => element.getAttribute('data-step-key')));
      const enabled = () => page.waitForSelector(run + ':enabled', { timeout: 90_000 });
      const isPost = (request: import('puppeteer').HTTPRequest, path: string) =>
        request.method() === 'POST' && new URL(request.url()).pathname === path;
      const preview = (request: import('puppeteer').HTTPRequest, pair: typeof modelA) => {
        if (!isPost(request, '/api/fill-plans')) return false;
        const body = request.postData() === undefined ? {} : JSON.parse(request.postData()!);
        return body.agent === pair.agent && body.model === pair.model;
      };
      let startRequests = 0;
      let hold = false;
      let held: import('puppeteer').HTTPRequest | undefined;
      try {
        await page.setViewport({ width: 1440, height: 900 });
        await page.setRequestInterception(true);
        page.on('request', request => {
          if (isPost(request, '/api/fill-runs')) startRequests++;
          if (hold && preview(request, choice) && held === undefined) held = request;
          else void request.continue().catch(() => undefined);
        });
        const first = page.waitForResponse(response => preview(response.request(), before), { timeout: 90_000 });
        await browserGoto(page, server.url + '/p/prepare?kinds=code.file%2Cdoc.term');
        const initial = (await (await first).json()).plan;
        await enabled();
        const oldRows = await rows();
        expect(oldRows.length).toBeGreaterThan(0);
        expect(await page.$eval(model, element => element.textContent)).toContain(before.model);
        expect(await page.$eval(agent(before.agent), element => element.getAttribute('data-chosen'))).toBe('true');
        hold = true;
        if (change === 'model') {
          await page.click(model);
          const option = `[data-testid="prepare-model-${choice.model}"]`;
          await page.waitForSelector(option, { visible: true });
          await page.click(option);
        } else {
          await page.click(agent(choice.agent) + ' [role="radio"]');
        }
        await page.waitForSelector(run + ':disabled');
        await page.$eval(run, button => (button as HTMLButtonElement).click());
        const fresh = page.waitForResponse(response => preview(response.request(), choice), { timeout: 90_000 });
        const deadline = Date.now() + 60_000;
        while (held === undefined && Date.now() < deadline) await Bun.sleep(50);
        if (held === undefined) throw new Error('Preparation did not request a preview of the new choice.');
        expect(await rows()).toEqual(oldRows);
        expect(startRequests).toBe(0);
        expect(await queued()).toEqual([]);
        await page.screenshot({ path: join(shots, `prepare-${change}-pending.png`), fullPage: true });
        hold = false;
        await held.continue();
        const refreshed = (await (await fresh).json()).plan;
        await enabled();
        expect(topology(refreshed)).toEqual(topology(initial));
        expect(refreshed.planDigest).not.toEqual(initial.planDigest);
        expect(await rows()).toEqual(oldRows);
        expect(await page.$eval(model, element => element.textContent)).toContain(choice.model);
        expect(await page.$eval(agent(choice.agent), element => element.getAttribute('data-chosen'))).toBe('true');
        await page.screenshot({ path: join(shots, `prepare-${change}-confirmed.png`), fullPage: true });
        const submitted = page.waitForResponse(response => isPost(response.request(), '/api/fill-runs'));
        await page.click(run);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        expect(JSON.parse(response.request().postData()!)).toMatchObject({ ...choice, planDigest: refreshed.planDigest });
        expect(startRequests).toBe(1);
        console.info(`Chromium ${change}: stale press disabled, ${oldRows.length} rows unchanged, fresh press sent ${choice.agent}/${choice.model}.`);
        return { planDigest: refreshed.planDigest, runId: (await response.json()).runId as string };
      } finally {
        await page.close();
      }
    };
    const watchPublication = (change: 'created' | 'updated') => chrome === undefined || !browserEnabled ? undefined : async (runId: string, start: () => void) => {
      const beforeLines = change === 'created' ? null : '13';
      const afterLines = change === 'created' ? '13' : '14';
      const home = await chrome!.newPage();
      const plan = await chrome!.newPage();
      const affected = await chrome!.newPage();
      const catalogue = await post('/graphql', { query: '{ catalogueEntity(name: "code.file") { id } }' });
      const { data } = await catalogue.json();
      const pages = [home, plan, affected];
      const open = async (page: typeof home, path: string) => {
        await page.setViewport({ width: 1440, height: 900 });
        await browserGoto(page, server.url + path);
      };
      try {
        await Promise.all([
          open(home, '/'),
          open(plan, `/p/run?run=${encodeURIComponent(runId)}`),
          open(affected, `/e/catalogue/${encodeURIComponent(data.catalogueEntity.id)}?view=records`),
        ]);
        await plan.bringToFront();
        await plan.waitForSelector('[data-testid="fill-run-page"]', { timeout: 90_000 });
        await affected.waitForSelector('[data-testid="page-title"]', { timeout: 90_000 });
        const relayLines = () => Array.from(document.querySelectorAll('tr'))
          .find(row => row.cells[0]?.textContent?.trim() === 'relay.ts')?.cells[3]?.textContent?.trim() ?? null;
        if (beforeLines === null) expect(await affected.evaluate(relayLines)).toBeNull();
        else await affected.waitForFunction((read, count) =>
          Array.from(document.querySelectorAll('tr')).find(row => row.cells[0]?.textContent?.trim() === read)?.cells[3]?.textContent?.trim() === count,
        { polling: 100 }, 'relay.ts', beforeLines);
        const priorTerms = await terms();
        start();
        await plan.bringToFront();
        await Promise.all([
          plan.waitForFunction(() => !!document.querySelector('[data-step-key*="disk:code.file"][data-state="settled"]'), { timeout: 240_000, polling: 100 }),
          plan.waitForFunction(() => !!document.querySelector('[data-step-key*="agent-fill:doc.term"][data-state="running"]'), { timeout: 240_000, polling: 100 }),
          affected.waitForFunction((path, count) =>
            Array.from(document.querySelectorAll('tr')).find(row => row.cells[0]?.textContent?.trim() === path)?.cells[3]?.textContent?.trim() === count,
          { timeout: 240_000, polling: 100 }, 'relay.ts', afterLines),
        ]).catch(async error => {
          const { run } = await (await browserFetch(`${server.url}/api/fill-runs/${runId}`)).json();
          const steps = (run.steps as FillStep[]).map(({ kind, state, outcome, changes }) =>
            ({ kind, state, outcome, counts: changes.counts, created: changes.created.map(change => change.kind) }));
          throw new Error(`Wiki did not show the published file while the glossary peer was held: ${JSON.stringify({
            state: run.state, message: run.message, prompts: observer.observations('prompt'), steps,
          })}`, { cause: error });
        });
        const live = await (await browserFetch(`${server.url}/api/fill-runs/${runId}`)).json();
        expect(live.run.state).toBe('running');
        expect(live.run.steps).toContainEqual(expect.objectContaining({ kind: 'doc.term', state: 'running' }));
        expect((live.run.steps as FillStep[]).some(step => step.changes[change].some(item => item.kind === 'code.file'))).toBe(true);
        expect(await terms()).toEqual(priorTerms);
        await plan.$eval('[data-step-key*="disk:code.file"][data-state="settled"]', row => {
          const details = row.querySelector<HTMLDetailsElement>('[data-testid="fill-step-changes"]');
          if (details !== null) details.open = true;
          row.scrollIntoView({ block: 'center' });
        });
        for (const [at, page] of pages.entries()) {
          await page.bringToFront();
          await page.screenshot({ path: join(shots, `live-${change}-${['home', 'plan', 'files'][at]}.png`) });
        }
        console.info(`Live wiki: the open plan and file list showed the ${change} file while the glossary peer was still held.`);
        observer.release();
        await home.bringToFront();
        await home.waitForFunction(id => Array.from(document.querySelectorAll('a')).some(anchor =>
          anchor.dataset.testid === 'overview-last-fill' && anchor.href.includes(id)), { timeout: 90_000, polling: 100 }, runId);
        await home.screenshot({ path: join(shots, `live-${change}-home-final.png`) });
      } finally {
        await Promise.all(pages.map(page => page.close()));
      }
    };
    const modelPress = await confirmInBrowser(modelA, modelB, 'model', newModel.planDigest);
    const createdRun = await execute(modelB, modelPress.planDigest, watchPublication('created'), modelPress.runId);
    const initialEvents = await readProgress(owner, createdRun);
    const termUnit = 'plugin-turns/agent-fill:doc.term';
    const same = await prepare(modelB);
    const earlier = await readUnit(owner, termUnit);
    expect(earlier).toMatchObject({ runId: createdRun, generation: 1 });
    const deterministic = same.steps.find(step => step.executorType === 'plugin' && step.forecast?.state === 'reuse');
    if (deterministic === undefined) throw new Error(`No reusable deterministic root in ${JSON.stringify(same.steps.map(step => [step.unitId, step.forecast]))}`);
    const termForecast = same.steps.find(step => step.unitId === termUnit)?.forecast;
    expect(termForecast).toEqual({ state: 'reuse' });
    expect(same.steps.find(step => step.unitId === 'plugin-turns/finalize-retirements')?.forecast)
      .toMatchObject({ state: 'plan' });
    expect((await prepare(modelA)).steps.find(step => step.unitId === termUnit)?.forecast).toEqual({
      state: 'plan', cause: 'the agent executor or its revisions changed',
    });
    expect((await prepare({ agent: null })).steps.find(step => step.unitId === termUnit)?.forecast).toMatchObject({ state: 'unknown' });
    expect(await readUnit(owner, termUnit)).toEqual(earlier);
    expect(initialEvents.some(event => event.unitId === termUnit && event.kind === 'unit-planned')).toBe(true);
    if (chrome !== undefined) {
      writeFileSync(defaults, JSON.stringify(modelB));
      const page = await chrome.newPage();
      try {
        await browserGoto(page, server.url + '/p/prepare?kinds=code.file%2Cdoc.term');
        const selector = `[data-step-key*="${deterministic.unitId.split('/')[1]}"][data-forecast="reuse"]`;
        await page.waitForSelector(selector);
        const row = await page.$eval(selector, element => (element as HTMLElement).innerText);
        expect(row).toMatch(/Will be reused|Переиспользуется/u);
        const termRow = await page.waitForSelector('[data-step-key*="agent-fill:doc.term"][data-forecast="reuse"]');
        expect(await termRow?.evaluate(element => (element as HTMLElement).innerText))
          .toMatch(/Will be reused|Переиспользуется/u);
      } finally {
        await page.close();
      }
    }
    const reusedRun = await execute(modelB, same.planDigest);
    const inherited = (await readProgress(owner, reusedRun)).filter(event => event.kind === 'unit-inherited').map(event => event.unitId);
    expect(inherited).toContain(deterministic.unitId);
    expect(inherited, JSON.stringify(same.steps.map(step => [step.unitId, step.forecast]))).toContain(termUnit);
    const initial = await terms();
    expect(initial).toEqual([
      { id: expect.any(String), identifier: 'field-station', name: 'Station', definition: 'A Station is the field instrument that submits an observation.' },
      { id: expect.any(String), identifier: 'reading', name: 'Reading', definition: 'A Reading is a measured value associated with its originating instrument.' },
      { id: expect.any(String), identifier: 'review-station', name: 'Station', definition: 'A Station is also the receiving workspace where observations are reviewed.' },
    ]);
    expect(new Set(initial.map((term: { id: string }) => term.id)).size).toBe(3);
    expect(observer.observations('prompt')).toEqual([modelB]);
    const source = join(f.repository, 'relay.ts');
    writeFileSync(source, readFileSync(source, 'utf8').replace('submits an observation', 'submits a temperature observation')
      + '// The destination receives only finite temperatures.\n');
    commitProduct(f.repository, 'Clarify what the instrument submits');
    const oldAgent = await prepare(modelB);
    const newAgent = await prepare(otherAgent);
    expect(topology(newAgent)).toEqual(topology(oldAgent));
    await refuse(otherAgent, oldAgent.planDigest);
    const agentPress = await confirmInBrowser(modelB, otherAgent, 'agent', newAgent.planDigest);
    await execute(otherAgent, agentPress.planDigest, watchPublication('updated'), agentPress.runId);
    expect(observer.observations('prompt')).toEqual([modelB, otherAgent]);
    expect(await terms()).toEqual(initial.map((term: typeof initial[number]) => ({
      ...term, definition: term.definition.replace('submits an observation', 'submits a temperature observation'),
    })));
    console.info('Glossary: model, agent and defaults each refused with HTTP 409 and an empty queue; one job per fresh confirmation.');
    console.info('Glossary: prompts omp/fixture-b and claude-code/fixture-b (one each); three stable term addresses, two distinct Station concepts.');
  } finally {
    await chrome?.close();
    await queue.stop();
    await owner.close();
    await server.stop();
    await observer.close();
  }
}

describe.skipIf(sandboxProblem !== undefined)('the agent fills a kind the manifest leaves to it', () => {
  test('a fill of doc.decision plans agent-fill, runs it over two files, and the graph answers its evidence', async () => {
    const f = fixture();
    const declarations = readKinds(f.product);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    // The plan names every producer of every field, and the agent where no deterministic producer claims it.
    const plan = fillPlanView(declarations.manifest, f.product, ['doc.decision'], ['doc.decision']);
    expect(plan.needsAgent).toEqual([{ kind: 'doc.decision', fields: ['legacy_id', 'title', 'body'] }]);
    expect(plan.kinds.find((kind) => kind.kind === 'doc.decision')?.fields).toEqual([
      { field: 'legacy_id', producers: ['agent-fill'] },
      { field: 'title', producers: ['agent-fill'] },
      { field: 'body', producers: ['agent-fill'] },
    ]);
    // A kind deterministic producers fill whole keeps its own producers and leaves the agent no field (the state machines
    // are a kind of their own, madarch-64o5.114).
    const files = fillPlanView(declarations.manifest, f.product, ['code.file'], ['code.file']);
    expect(files.kinds.find((kind) => kind.kind === 'code.file')?.fields.find((field) => field.field === 'path')?.producers).toEqual(['disk', 'git']);
    expect(files.kinds.find((kind) => kind.kind === 'code.file')?.agentFields).toEqual([]);

    const store = productStoreFolder(f.product, knowledgeRootOf(f.home));
    const owner = await createDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
    try {
      const run = await runFill({
        sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); },
        product: f.product, targets: { kinds: ['doc.decision'], requested: ['doc.decision'] }, tokenCap: 1000,
        database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, store, steps: ['plugin-turns'], workers: 2,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] }, connect: connectAcpAgent },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      expect(run.units.map((unit) => unit.unitId)).toContain('plugin-turns/agent-fill:doc.decision');
      const held = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, { query: DECISION_QUERY });
      expect(held.status).toBe(200);
      const rows = (held.body as { data: any }).data.allDocDecision.edges.map((edge: any) => edge.node);
      expect(rows.map((row: any) => [row.legacyId, row.title])).toEqual([['ADR-0001', 'Use PostgreSQL'], ['ADR-0002', 'Split billing out']]);
      const evidence = await evidenceFiles(owner, { manifest: declarations.manifest, folder: f.product });
      for (const [at, file] of DECISIONS.entries()) {
        const selected = rows[at].bodyAssertions.filter((assertion: any) => assertion.selected);
        expect(selected).toHaveLength(1);
        expect(decisionEvidence(selected[0], evidence)).toEqual(expectedEvidence(file));
      }
      // The run keeps what the agent spent, and the cap the press held it to.
      const usage = await readRunObservedUsage(owner, run.runId);
      expect(usage.rows).toMatchObject([{ kind: 'doc.decision', field: '', totalTokens: 720, cachedReadTokens: 600, stopped: null, reported: true, attempt: 1, turn: 1, final: true }]);
      const trace = traceFiles(store).find((file) => file.runId === run.runId);
      if (trace === undefined) throw new Error('the run left no trace');
      const root = readTraceSpans(trace.file).find((span) => span.name === 'fill.run');
      expect(root?.attributes['madarch.tokenCap']).toBe(1000);
    } finally { await owner.close(); }

    // The same opinions answer over /graphql, with the evidence that grounds them: the one executor the route runs, over
    // the store, so the case needs no built app and no server (a test shard builds neither).
    const reader = await createDatabaseOwner({ store: storeDatabasePath(store) });
    try {
      const answer = await executeGraphql(reader, { manifest: declarations.manifest, folder: f.product }, {
        query: DECISION_QUERY,
      });
      expect(answer.status).toBe(200);
      const data = (answer.body as { data: any }).data;
      expect(data.allDocDecision.edges.map((edge: any) => [edge.node.legacyId, edge.node.title])).toEqual([['ADR-0001', 'Use PostgreSQL'], ['ADR-0002', 'Split billing out']]);
      const opinions = data.allDocDecision.edges[0].node.bodyAssertions.filter((assertion: any) => assertion.selected);
      const sources = await reader.transaction('snapshot', async (tx) => await readKindAssertions(tx, 'vertex', 'plugin', ['label']));
      expect(opinions.map((opinion: any) => sources.find((source) => source.uid === opinion.source.id)?.values['label'])).toEqual(['agent-fill']);
      const evidence = await evidenceFiles(reader, { manifest: declarations.manifest, folder: f.product });
      for (const [at, file] of DECISIONS.entries()) {
        const selected = data.allDocDecision.edges[at].node.bodyAssertions.filter((assertion: any) => assertion.selected);
        expect(selected).toHaveLength(1);
        expect(decisionEvidence(selected[0], evidence)).toEqual(expectedEvidence(file));
      }
    } finally { await reader.close(); }
  }, 300_000);

  test('pinned citations accept two or one confirming files and refuse a locator they cannot prove', async () => {
    const f = fixture();
    const workspace = join(f.product, 'workspace.yaml');
    writeFileSync(workspace, manifestWithRepo(readFileSync(workspace, 'utf8'), { name: 'copy', linked: true }));
    symlinkSync(f.repository, join(f.product, 'repos', 'copy'));
    // A product that pins more than one repository names the repository in every read, so the fixture reads the
    // decisions through the one the product was made with, and both repositories still pin the same blobs.
    const code = FAKE
      .replace("await tool('cat', [file.path + ':1-3'])", "await tool('cat', ['app/' + file.path + ':1-3'])")
      .replace("    for (const row of rows) appendFileSync('out/facts.jsonl', JSON.stringify(row) + '\\n');", `
    if (rows.length !== 2) throw new Error('Both source files must be read');
    // A citation names its file the way this attempt names it, repository and path together. One more line names a path
    // this attempt does not hold: the product cannot prove that locator, so the line is refused at the locator rather
    // than taken on the digest it states, and the entity it names never reaches the graph (review ALX-3897).
    const cited = rows.map(row => ({ ...row, evidence: { ...row.evidence, path: 'app/' + row.evidence.path } }));
    appendFileSync('out/facts.jsonl', JSON.stringify({
      key: { legacy_id: 'ADR-0003' }, values: { title: 'Use MySQL', body: 'Not a decision of this repository.' },
      evidence: { ...cited[0].evidence, path: 'app/docs/decisions/0003-not-here.md' },
    }) + '\\n');
    for (const row of cited) appendFileSync('out/facts.jsonl', JSON.stringify(row) + '\\n');
    `);
    writeFileSync(f.fake, code);
    const store = productStoreFolder(f.product, knowledgeRootOf(f.home));
    const owner = await createDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['doc.decision'], requested: ['doc.decision'] },
        database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, store, steps: ['plugin-turns'],
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] }, connect: connectAcpAgent },
      });
      if (!run.ok) throw new Error(JSON.stringify(run));
      // The refused line is named by its place and its reason, the two citations the product can prove still fill the
      // kind, and the unit says how much it published against what it refused.
      expect(run.state).toBe('succeeded');
      expect(run.units.find(unit => unit.unitId === 'plugin-turns/agent-fill:doc.decision')).toMatchObject({ state: 'published', attempts: 1 });
      const events = await readProgress(owner, run.runId);
      expect(events.map(event => event.summary)).toContain('out/facts.jsonl:1 /evidence/path The path is unavailable in this attempt.');
      expect(events.map(event => event.summary)).toContain('the plugin agent-fill answered partly and published what it held (2): 1 fact line(s) refused. See the output line diagnostics.');
    } finally { await owner.close(); }
  }, 180_000);

  test('cache reads do not exhaust the run token cap', async () => {
    const f = fixture();
    const script = join(f.root, 'usage.json');
    const usage = { inputTokens: 18_631, outputTokens: 11_921, cachedReadTokens: 1_218_879, totalTokens: 1_249_431 };
    // The unit's final marker is the words of its answer, not a call: a scripted agent that states one and cites no
    // facts still ends the turn, and what this case measures is the tokens the answer reports (review ALX-3897).
    writeFileSync(script, JSON.stringify({ steps: [
      { say: 'none' },
      { end: { stopReason: 'end_turn', usage } },
    ] }));
    const store = productStoreFolder(f.product, knowledgeRootOf(f.home));
    const owner = await createDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['doc.decision'], requested: ['doc.decision'] }, tokenCap: 300_000,
        database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, store, steps: ['plugin-turns'],
        pluginAgent: {
          adapter: {
            id: 'fixture-acp', command: process.execPath,
            args: [join(import.meta.dir, 'fixtures/acp-fake-agent/acp-fake-agent.ts'), '--scenario', 'script', '--script', script],
          },
          connect: connectAcpAgent,
        },
      });
      if (!run.ok) throw new Error(JSON.stringify(run));
      const unitId = 'plugin-turns/agent-fill:doc.decision';
      // The agent states that it found no facts of this kind: the unit abstains and publishes its abstention, and the run
      // is partial because its one kind stayed unfilled. What this case measures is the spend the answer reports.
      expect(run.state).toBe('completed_partial');
      expect(run.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'published', attempts: 1 });
      // The run budget contract in src/fill/agent-meter.ts counts input, output and cache writes, not cache reads.
      expect((await readProgress(owner, run.runId)).filter(event => event.kind === 'unit-failed' && event.unitId === unitId)).toEqual([]);
      expect((await readRunObservedUsage(owner, run.runId)).rows).toMatchObject([
        { ...usage, stopped: null, stoppedScope: null, turns: 1, reported: true },
      ]);
      const release = await retainTestStorePreparationOwner();
      const product = new KnowledgeProduct({ productFolder: f.product, storeRoot: knowledgeRootOf(f.home) });
      try {
        expect((await product.fillRuns(run.runId))[0]).toMatchObject({
          tokenCap: 300_000,
          agentUsage: { ...usage, stops: [] },
        });
      } finally {
        try { await product.close(); } finally { await release(); }
      }
    } finally { await owner.close(); }
  }, 180_000);

  test('a product whose agent plugin is removed skips the fields it leaves without a producer, and fills the rest', async () => {
    // The agent plugin is missing from the manifest: the fields it would fill have no producer at all. A product without
    // an agent fills what its plugins fill and leaves the rest (decision 0035, item 22), and the plan says so — never a
    // failed kind, a status, a badge or a filter.
    const f = fixture({ agent: false });
    const declarations = readKinds(f.product);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    const plan = fillPlanView(declarations.manifest, f.product, ['code.directory', 'doc.decision'], ['code.directory', 'doc.decision']);
    const skip = plan.skipped.find((one) => one.kind === 'doc.decision');
    // The reason is the command's own English beside the code a page says in the reader's language (ALX-3122).
    expect(skip).toEqual({ kind: 'doc.decision', fields: ['body', 'legacy_id', 'title'], reason: 'no producer in the manifest', code: 'no-producer' });
    expect(plan.errors).toEqual([]);
    expect(plan.skipped.some((one) => one.kind === 'code.directory')).toBe(false);

    const store = productStoreFolder(f.product, knowledgeRootOf(f.home));
    const owner = await createDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
    try {
      const run = await runFill({
        sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); },
        product: f.product, targets: { kinds: ['code.directory', 'doc.decision'], requested: ['code.directory', 'doc.decision'] },
        database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, store, steps: ['plugin-turns'], workers: 2,
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      // The kind with a producer runs and publishes; the kind nothing produces is skipped, so no unit fails.
      expect(run.state).toBe('succeeded');
      expect(run.units.some((unit) => unit.unitId.includes('missing:'))).toBe(false);
      expect(run.units.find((unit) => unit.unitId === 'plugin-turns/disk:code.directory')?.state).toBe('published');
    } finally { await owner.close(); }
  }, 300_000);
});

// The worker fills prerequisites before the first prompt and publishes the graph before settlement.
// In Nomad these phases took 54 s and 27 s while checking the full restart path.
const AGENT_PROGRESS_TIMEOUT_MS = 90_000;
const API_RESTART_CASE_TIMEOUT_MS = 240_000;

async function replaceApiDuringAgentTurn(action: 'complete' | 'stop', bounded = false): Promise<void> {
  const f = fixture();
  const observer = startAgentFixtureObserver<{ identity: string; sessionId: string }>();
  const binary = join(f.root, 'omp');
  writeFileSync(binary, agentFixtureProgram(FAKE.replace('const gate = undefined;', `const gate = ${JSON.stringify(observer.url)};`)), { mode: 0o755 });

  const previousPath = process.env.PATH;
  process.env.PATH = [f.root, previousPath ?? ''].join(delimiter);
  const keepPreparation = await retainTestStorePreparationOwner();
  const appFolder = join(f.root, 'wiki-app');
  mkdirSync(appFolder);
  writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Fixture wiki</title>');
  const options = { productFolder: f.product, knowledgeRoot: knowledgeRootOf(f.home), appFolder, port: 0 };
  const ready = join(f.root, 'original-address');
  const api = join(f.root, 'serve-fixture.ts');
  writeFileSync(api, `
import { writeFileSync } from 'node:fs';
import { startServer } from ${JSON.stringify(new URL('../src/server/http.ts', import.meta.url).href)};
const server = await startServer(${JSON.stringify(options)});
process.once('SIGTERM', () => { void server.stop().catch((error) => { console.error(error); process.exitCode = 1; }); });
writeFileSync(${JSON.stringify(ready)}, server.url);
`);
  let original: Bun.Subprocess | undefined;
  let replacement: Awaited<ReturnType<typeof startServer>> | undefined;
  const waitFor = async <T>(what: string, read: () => T | undefined | Promise<T | undefined>, timeoutMs = 20_000): Promise<T> => {
    const deadline = performance.now() + timeoutMs;
    do {
      const value = await read();
      if (value !== undefined) return value;
      await Bun.sleep(50);
    } while (performance.now() < deadline);
    throw new Error(`${import.meta.path}: the agent restart fixture did not reach ${what}`);
  };
  try {
    await activateTestProduct(f.product, f.home, options.knowledgeRoot);
    original = Bun.spawn([process.execPath, api], { env: process.env, stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' });
    const originalUrl = await waitFor('the original API address', () => {
      if (original!.exitCode !== null) throw new Error(`${api}: the original API exited with ${original!.exitCode} before listening`);
      if (!existsSync(ready)) return undefined;
      return readFileSync(ready, 'utf8') || undefined;
    });
    const originalFetch = await browserSession(originalUrl, dirname(f.product));
    const pressed = await originalFetch(`${originalUrl}/api/fill-runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selected: ['doc.decision'], agent: 'omp', tokenCap: 1_000, ...(bounded ? { maxUnits: 1000, retries: 0 } : {}) }),
    });
    const body = await pressed.json() as { runId?: string };
    if (pressed.status !== 202 || body.runId === undefined) {
      throw new Error(`${import.meta.path}: the fixture fill was refused with HTTP ${pressed.status}: ${JSON.stringify(body)}`);
    }
    const started = () => observer.observations('started');
    const first = await waitFor('session/prompt', () => started()[0], AGENT_PROGRESS_TIMEOUT_MS);
    expect(first).toEqual({ identity: expect.any(String), sessionId: 'decision-session' });
    original.kill('SIGTERM');
    expect(await waitFor('the original API to exit while the prompt is active', () => original!.exitCode ?? undefined)).toBe(0);
    original = undefined;
    replacement = await startServer(options);
    const runPath = `${replacement.url}/api/fill-runs/${encodeURIComponent(body.runId)}`;
    const run = async () => {
      const response = await browserFetch(runPath);
      const payload = await response.json() as { run?: { runId: string; state: string } };
      if (!response.ok || payload.run === undefined) throw new Error(`${import.meta.path}: ${runPath} answered ${response.status}: ${JSON.stringify(payload)}`);
      return payload.run;
    };
    expect(await run()).toMatchObject({ runId: body.runId, state: 'running' });
    expect(started()).toEqual([first]);
    if (action === 'stop') {
      const stop = await browserFetch(`${replacement.url}/api/fill-runs/${encodeURIComponent(body.runId)}/stop`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }),
      });
      expect(stop.status).toBe(409);
      expect(await stop.json()).toMatchObject({ error: { code: 'FILL_CONFLICT', message: `stop for run ${body.runId} is in progress` } });
      // The peer stays blocked in its original prompt. Its cancellation proves the replacement API saved Stop for it.
      await waitFor('the original worker to cancel the reattached run', async () => (await run()).state === 'cancelled' ? true : undefined);
      const notice = await waitFor('session/cancel from the original worker', () => observer.observations('cancelled')[0]);
      expect(notice).toEqual(first);
      expect(started()).toEqual([first]);
      return;
    }
    observer.release();
    const finished = await waitFor('run settlement', async () => {
      const status = await run();
      return status.state === 'running' ? undefined : status;
    }, AGENT_PROGRESS_TIMEOUT_MS);
    if (finished.state !== 'succeeded') {
      throw new Error(`${import.meta.path}: the reattached run did not succeed: ${JSON.stringify(finished)}`);
    }
    const response = await browserFetch(`${replacement.url}/graphql`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: DECISION_QUERY }),
    });
    const result = await response.json() as { data?: { allDocDecision: { edges: { node: { legacyId: string } }[] } } };
    expect(result.data?.allDocDecision.edges.map(({ node }) => node.legacyId)).toEqual(DECISIONS.map(file => file.id));
    expect(started()).toEqual([first]);
  } finally {
    observer.release();
    if (original !== undefined) {
      original.kill('SIGTERM');
      if (!await Promise.race([original.exited.then(() => true), Bun.sleep(3_000).then(() => false)])) {
        original.kill('SIGKILL');
        await original.exited;
      }
    }
    await replacement?.stop();
    await keepPreparation();
    await observer.close();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
}

for (const action of ['complete', 'stop'] as const) {
  test.skipIf(sandboxProblem !== undefined || process.platform !== 'linux')(`the replacement API can ${action} the original worker's queued agent turn`,
    () => replaceApiDuringAgentTurn(action), API_RESTART_CASE_TIMEOUT_MS);
}

test.skipIf(sandboxProblem !== undefined || process.platform !== 'linux')('the replacement API can stop a bounded agent turn',
  () => replaceApiDuringAgentTurn('stop', true), API_RESTART_CASE_TIMEOUT_MS);
