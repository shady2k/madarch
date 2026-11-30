import { readRunObservedUsage } from '../src/adapters/agent-usage.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
/** End to end with a scripted ACP peer: one fill plans the agent for a kind's fields, runs it, and the graph carries it. */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { runFill } from '../src/fill/run.js';
import { createHash } from 'node:crypto';
import { readKindAssertions } from '../src/graph/records.js';
import { fillPlanView } from '../src/knowledge/fill-plan.js';
import { kindClosure } from '../src/knowledge/starter-templates.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { traceFiles } from '../src/obs/trace.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { makeProduct } from './knowledge-fixture.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const sandboxProblem = process.env['MADARCH_PLUGIN_SANDBOX'] === 'off' && process.env['MADARCH_SANDBOX_REQUIRED'] !== '1' ? undefined : checkCgroupDelegation(cgroupParent())?.message ?? (await sandboxSetupProblem({ cgroupParent: cgroupParent() }))?.message;
if (sandboxProblem !== undefined && process.env['MADARCH_SANDBOX_REQUIRED'] === '1') throw new Error(sandboxProblem);

const DECISIONS = [
  { path: 'docs/decisions/0001-choose-postgres.md', id: 'ADR-0001', title: 'Use PostgreSQL', body: 'The product stores its graph in PostgreSQL.' },
  { path: 'docs/decisions/0002-split-billing.md', id: 'ADR-0002', title: 'Split billing out', body: 'Billing becomes a service of its own.' },
];

/** A scripted ACP peer: it reads both decisions through the host's file reads and answers them with evidence. */
const FAKE = `import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = 'fake-' + ++sequence; pending.set(id, resolve); send({ id, method, params }); });
let servers = [];
/** The unit's typed submission (ALX-2178, PR 1): the one way its facts and its final marker are stated. */
const submit = async (answer) => {
  const server = servers.find((one) => typeof one.url === 'string');
  if (server === undefined) throw new Error('the session was given no MCP server: ' + JSON.stringify(servers));
  const headers = Object.fromEntries((server.headers ?? []).map((each) => [each.name, each.value]));
  const response = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name: 'submit_result', arguments: answer } }) });
  if (!response.ok) throw new Error('the MCP server answered HTTP ' + response.status + ': ' + await response.text());
  const reply = await response.json();
  return JSON.parse(((reply.result ?? {}).content ?? []).map((block) => block.text ?? '').join(''));
};
const files = ${JSON.stringify(DECISIONS)};
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true, sse: true } } } });
  if (m.method === 'session/new') {
    servers = m.params.mcpServers ?? [];
    send({ id: m.id, result: { sessionId: 'decision-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
  }
  if (m.method === 'session/prompt') {
    const sessionId = m.params.sessionId;
    const read = [];
    for (const file of files) read.push(await ask('fs/read_text_file', { sessionId, path: '/' + 'app/' + file.path }));
    const readable = read.every((answer) => typeof answer.result?.content === 'string');
    const result = readable
      ? { vertices: files.map((file, at) => ({ kind: 'doc.decision', key: { legacy_id: file.id }, values: { title: file.title, body: file.body }, evidence: { target: { kind: 'code.blob', key: { digest: createHash('sha256').update(read[at].result.content).digest('hex') } }, path: file.path, lineStart: 1, lineEnd: 3 } })), end: { state: 'complete' } }
      : { vertices: [], end: { state: 'partial', cause: 'a decision file could not be read: ' + JSON.stringify(read) } };
    // The chat text is no channel for facts: the batch and the final marker go through the typed tool, and its answer
    // is the one thing that says whether the unit's facts stand.
    await submit(result);
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Submitted the decisions of ' + String(files.length) + ' files.' } } } });
    send({ id: m.id, result: { stopReason: 'end_turn', usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 } } });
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
    id: 'practice.decision',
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
  const { kinds: _starterKinds, edges: _starterEdges, plugins: _starterPlugins, 'semantic-bindings': _starterBindings, ...metadata } = starter;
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
      expect(usage.rows).toMatchObject([{ kind: 'doc.decision', field: '', totalTokens: 120, reported: true, attempt: 1, turn: 1, final: true }]);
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
    expect(skip).toEqual({ kind: 'doc.decision', fields: ['body', 'legacy_id', 'title'], reason: 'no producer in the manifest' });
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
