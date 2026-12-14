import { browserFetch, browserSession, startBrowserServer as startServer } from './browser-session.js';
import { agentFixtureProgram, startAgentFixtureObserver } from './agent-fixture-observer.js';
import { createHash } from 'node:crypto';
import { fillCliPeer } from './fill-cli-peer.js';
import { readRunObservedUsage } from '../src/adapters/agent-usage.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
/** End to end with a scripted ACP peer: one fill plans the agent for a kind's fields, runs it, and the graph carries it. */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { readKindAssertions } from '../src/graph/records.js';
import { fillPlanView } from '../src/knowledge/fill-plan.js';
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
import { makeProduct } from './knowledge-fixture.js';

import { activateTestProduct, retainTestStorePreparationOwner } from './prepared-server.js';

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
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === 'session/new') {
    send({ id: m.id, result: { sessionId: 'decision-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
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

function fixture(options: { readonly agent?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-decisions-'));
  roots.push(root);
  const repository = join(root, 'app');
  mkdirSync(join(repository, 'docs/decisions'), { recursive: true });
  for (const file of DECISIONS) writeFileSync(join(repository, file.path), `# ${file.title}\n\n${file.body}\n`);
  // The linked repository alone supplies this graph's code rows (ALX-1937: the product's own checkout is no code input),
  // so the first page of ten has to be shorter than the graph: twelve further files keep more rows behind it.
  mkdirSync(join(repository, 'docs/notes'), { recursive: true });
  for (let at = 1; at <= 12; at += 1) {
    writeFileSync(join(repository, 'docs/notes', `note-${String(at).padStart(2, '0')}.md`), `# Note ${at}\n\nA note of the linked repository, number ${at}.\n`);
  }
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'add', '-A');
  git(repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'two decisions');
  const home = join(root, 'home');
  const product = makeProduct(home, 'decision-shop', repository, 'app');
  const starter = parseDocument(readFolderManifestText(product)).toJS() as Record<string, any>;
  const selectedKinds = ['code.repository', 'code.directory', 'code.file', 'code.blob', 'code.gitlink', 'code.commit', 'code.author'];
  // The kinds the selected ones rest on, from the same closure a template uses: code.repository derives from
  // product-profile, and a manifest that declares it without that kind refuses its own derives-from.
  const codeKinds = [...kindClosure(selectedKinds, (name) => starter['kinds'][name]?.['derives-from'])]
    .filter((name) => starter['kinds'][name] !== undefined);
  const kinds: Record<string, unknown> = Object.fromEntries(codeKinds.map((name) => [name, starter['kinds'][name]]));
  kinds['doc.decision'] = {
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
  const plugins = (starter['plugins'] as { id: string }[]).filter((plugin) => ['disk', 'git', ...(options.agent === false ? [] : ['agent-fill'])].includes(plugin.id));
  // This fixture declares the disk/git graph and the immutable blobs that ground the agent's evidence.
  // Reader questions and detector roles belong to other products, not this decision fixture's semantic contract.
  const semanticRoles = ['repository', 'directory', 'file', 'source', 'author', 'commit', 'evidence-support'];
  const semanticBindings = Object.fromEntries(semanticRoles.map((role) => [role, starter['semantic-bindings'][role]]));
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
  const binary = join(f.root, 'opencode');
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
      body: JSON.stringify({ selected: ['doc.decision'], agent: 'opencode', tokenCap: 1_000, ...(bounded ? { maxUnits: 1000, retries: 0 } : {}) }),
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
  test.skipIf(sandboxProblem !== undefined || process.platform === 'win32')(`the replacement API can ${action} the original worker's queued agent turn`,
    () => replaceApiDuringAgentTurn(action), API_RESTART_CASE_TIMEOUT_MS);
}

test.skipIf(sandboxProblem !== undefined || process.platform === 'win32')('the replacement API can stop a bounded agent turn',
  () => replaceApiDuringAgentTurn('stop', true), API_RESTART_CASE_TIMEOUT_MS);
